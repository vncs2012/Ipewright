/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { debugLogger } from '@utils/debugLogger';
import { isUnderTest } from '@utils/debug';

import type { BrowserContext } from './browserContext';
import type { Progress } from './progress';

export type ContextAuditMode = 'off' | 'warn' | 'strict';

export function isIpewrightStrictMode(): boolean {
  const env = (process.env.IPEWRIGHT_STRICT || '').toLowerCase();
  return env === '1' || env === 'true';
}

export function isIpewrightFeatureEnabled(envValue: string | undefined, defaultInProd = true): boolean {
  const normalized = (envValue || '').toLowerCase();
  if (normalized === '1' || normalized === 'true')
    return true;
  if (normalized === '0' || normalized === 'false')
    return false;
  if (isIpewrightStrictMode() || isUnderTest())
    return false;
  return defaultInProd;
}

export interface ContextReuseConfig {
  maxReuses: number;
  maxAgeMs: number;
  auditMode: ContextAuditMode;
  keepHttpCache: boolean;
}

export function getContextReuseConfig(): ContextReuseConfig {
  const maxReusesRaw = Number(process.env.IPEWRIGHT_CONTEXT_MAX_REUSES);
  const maxAgeMsRaw = Number(process.env.IPEWRIGHT_CONTEXT_MAX_AGE_MS);
  const auditEnv = (process.env.IPEWRIGHT_AUDIT_LEAKS || '').toLowerCase();

  let auditMode: ContextAuditMode = 'off';
  if (auditEnv === 'strict')
    auditMode = 'strict';
  else if (auditEnv === '1' || auditEnv === 'true' || auditEnv === 'warn')
    auditMode = 'warn';

  return {
    maxReuses: Number.isFinite(maxReusesRaw) && maxReusesRaw > 0 ? maxReusesRaw : 50,
    maxAgeMs: Number.isFinite(maxAgeMsRaw) && maxAgeMsRaw > 0 ? maxAgeMsRaw : 5 * 60_000,
    auditMode,
    keepHttpCache: isIpewrightFeatureEnabled(process.env.IPEWRIGHT_KEEP_HTTP_CACHE, true),
  };
}

export class ContextReuseState {
  private _initialized = false;
  private _taintReasons = new Set<string>();
  private _visitedOrigins = new Set<string>();
  private _reuseCount = 0;
  private readonly _createdAt = Date.now();
  private _initialInitScriptCount = 0;

  markInitialized(hasCustomProxy: boolean, initialInitScriptCount: number) {
    this._initialized = true;
    this._initialInitScriptCount = initialInitScriptCount;
    if (hasCustomProxy)
      this._taintReasons.add('proxy');
  }

  initialInitScriptCount(): number {
    return this._initialInitScriptCount;
  }

  markTainted(reason: string) {
    if (!this._initialized)
      return;
    this._taintReasons.add(reason);
  }

  isTainted(): boolean {
    return this._taintReasons.size > 0;
  }

  taintReasons(): string[] {
    return [...this._taintReasons];
  }

  recordOrigin(url: string) {
    if (!url || url === 'about:blank')
      return;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        this._visitedOrigins.add(parsed.origin);
    } catch {
      // Ignore malformed or non-hierarchical URLs.
    }
  }

  visitedOrigins(): Set<string> {
    return new Set(this._visitedOrigins);
  }

  consumeVisitedOrigins(): Set<string> {
    const origins = new Set(this._visitedOrigins);
    this._visitedOrigins.clear();
    return origins;
  }

  recordReuse() {
    this._reuseCount++;
  }

  reuseCount(): number {
    return this._reuseCount;
  }

  canResetForReuse(config: ContextReuseConfig = getContextReuseConfig()): boolean {
    if (this._taintReasons.size > 0)
      return false;
    if (this._reuseCount >= config.maxReuses)
      return false;
    if (Date.now() - this._createdAt >= config.maxAgeMs)
      return false;
    return true;
  }
}

export interface ContextAuditFinding {
  kind: 'cookies' | 'pages' | 'workers' | 'serviceWorkers' | 'requestInterceptors' | 'initScripts' | 'bindings';
  detail: string;
}

export async function auditContextAfterReset(progress: Progress, context: BrowserContext): Promise<ContextAuditFinding[]> {
  const { auditMode } = getContextReuseConfig();
  if (auditMode === 'off')
    return [];

  const findings: ContextAuditFinding[] = [];

  try {
    const cookies = await context.cookies(progress, []);
    if (cookies.length > 0)
      findings.push({ kind: 'cookies', detail: `${cookies.length} cookie(s) still present after reset` });
  } catch {
    // Ignore if context is closing.
  }

  const pages = context.pages();
  if (pages.length > 1)
    findings.push({ kind: 'pages', detail: `${pages.length} pages still open after reset` });

  let workerCount = 0;
  for (const page of pages)
    workerCount += page.activeWorkersCount();
  if (workerCount > 0)
    findings.push({ kind: 'workers', detail: `${workerCount} dedicated worker(s) still active after reset` });

  const sws = typeof (context as any).serviceWorkers === 'function' ? (context as any).serviceWorkers() : [];
  if (sws.length > 0)
    findings.push({ kind: 'serviceWorkers', detail: `${sws.length} service worker(s) still active after reset` });

  if (context.requestInterceptors.length > 0)
    findings.push({ kind: 'requestInterceptors', detail: `${context.requestInterceptors.length} request interceptor(s) still registered` });

  if (context.initScripts.length > context.reuseState.initialInitScriptCount())
    findings.push({ kind: 'initScripts', detail: `${context.initScripts.length} init script(s) still registered` });

  if (context._pageBindings.size > 0)
    findings.push({ kind: 'bindings', detail: `${context._pageBindings.size} exposed binding(s) still registered` });

  if (findings.length > 0) {
    const summary = findings.map(f => `[${f.kind}] ${f.detail}`).join('; ');
    const message = `[Ipewright audit] Residual state detected after BrowserContext reset: ${summary}`;
    debugLogger.log('api', message);
    // eslint-disable-next-line no-console
    console.warn(message);
    if (auditMode === 'strict')
      throw new Error(message);
  }

  return findings;
}
