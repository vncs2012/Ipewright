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

import { getContextReuseConfig } from './contextReuse';
import { nullProgress } from './progress';

import type { Browser } from './browser';
import type { BrowserContext } from './browserContext';
import type { Progress } from './progress';
import type * as types from './types';

export interface ContextPoolConfig {
  poolSize: number;
  poolNewContext: boolean;
  maxAgeMs: number;
}

export function getContextPoolConfig(browserName: string): ContextPoolConfig {
  const reuseConfig = getContextReuseConfig();
  const supportedBrowser = browserName === 'chromium' || browserName === 'firefox' || browserName === 'webkit';
  const rawSize = process.env.IPEWRIGHT_CONTEXT_POOL_SIZE;
  let poolSize = supportedBrowser ? 1 : 0;
  if (rawSize !== undefined && rawSize !== '') {
    const parsed = Number(rawSize);
    if (Number.isFinite(parsed) && parsed >= 0)
      poolSize = Math.floor(parsed);
  }
  const poolNewContextEnv = (process.env.IPEWRIGHT_CONTEXT_POOL || '').toLowerCase();
  const poolNewContext = supportedBrowser && (poolNewContextEnv === '1' || poolNewContextEnv === 'true');
  return {
    poolSize,
    poolNewContext,
    maxAgeMs: reuseConfig.maxAgeMs,
  };
}

export function canPoolContextOptions(options: types.BrowserContextOptions): boolean {
  if (options.recordVideo || options.proxy || options.proxyOverride)
    return false;
  if (options.clientCertificates?.length)
    return false;
  if (options.storageState && (options.storageState.cookies?.length || options.storageState.origins?.length || options.storageState.credentials?.length))
    return false;
  if ((options as any).__testHookBeforeSetStorageState)
    return false;
  return true;
}

interface PooledContextEntry {
  context: BrowserContext;
  createdAt: number;
  hasPage: boolean;
}

export class ContextPool {
  private readonly _browser: Browser;
  private readonly _ready = new Map<string, PooledContextEntry[]>();
  private readonly _warming = new Map<string, Promise<PooledContextEntry | undefined>>();
  private _disposed = false;

  constructor(browser: Browser) {
    this._browser = browser;
  }

  config(): ContextPoolConfig {
    return getContextPoolConfig(this._browser.options.name);
  }

  async take(progress: Progress, hash: string, withPage: boolean): Promise<BrowserContext | undefined> {
    if (this._disposed || !this._browser.isConnected())
      return undefined;
    const { maxAgeMs } = this.config();
    const key = this._poolKey(hash, withPage);

    const queue = this._ready.get(key);
    while (queue && queue.length > 0) {
      const entry = queue.shift()!;
      if (this._isEntryValid(entry, maxAgeMs))
        return entry.context;
      entry.context.close(nullProgress, { reason: 'Pooled context expired' }).catch(() => {});
    }

    const inflight = this._warming.get(key);
    if (inflight) {
      this._warming.delete(key);
      const entry = await progress.race(inflight.catch(() => undefined));
      if (entry && this._isEntryValid(entry, maxAgeMs))
        return entry.context;
      entry?.context.close(nullProgress, { reason: 'Pooled context expired' }).catch(() => {});
    }

    return undefined;
  }

  prewarm(hash: string, options: types.BrowserContextOptions, withPage: boolean) {
    if (this._disposed || !this._browser.isConnected())
      return;
    const { poolSize } = this.config();
    if (poolSize <= 0 || !canPoolContextOptions(options))
      return;

    const key = this._poolKey(hash, withPage);
    const readyCount = this._ready.get(key)?.length ?? 0;
    if (readyCount >= poolSize || this._warming.has(key))
      return;

    const optionsCopy: types.BrowserContextOptions = { ...options };
    const promise = this._createStandby(optionsCopy, withPage).then(entry => {
      if (this._warming.get(key) === promise)
        this._warming.delete(key);
      if (!entry)
        return undefined;
      if (this._disposed || !this._browser.isConnected()) {
        entry.context.close(nullProgress, { reason: 'Browser closed during prewarm' }).catch(() => {});
        return undefined;
      }
      // If nobody consumed `promise` directly via take(), store in ready queue.
      return entry;
    });

    this._warming.set(key, promise);
    void promise.then(entry => {
      if (!entry)
        return;
      // Only enqueue if it was not already taken from _warming.
      if (this._disposed || !this._browser.isConnected()) {
        entry.context.close(nullProgress, { reason: 'Browser closed during prewarm' }).catch(() => {});
        return;
      }
      if (!entry.context.isClosingOrClosed() && !entry.context.reuseState.isTainted()) {
        // Check if already claimed via take(): when take() claims inflight, it deletes from _warming
        // BEFORE promise resolves. We detect unclaimed entries via a small flag on entry.
        if (!(entry as any)._claimed) {
          let queue = this._ready.get(key);
          if (!queue) {
            queue = [];
            this._ready.set(key, queue);
          }
          if (queue.length < poolSize)
            queue.push(entry);
          else
            entry.context.close(nullProgress, { reason: 'Context pool full' }).catch(() => {});
        }
      }
    });
  }

  private async _createStandby(options: types.BrowserContextOptions, withPage: boolean): Promise<PooledContextEntry | undefined> {
    let context: BrowserContext | undefined;
    try {
      context = await this._browser.doCreateNewContext(options);
      if (this._disposed || !this._browser.isConnected()) {
        await context.close(nullProgress, { reason: 'Browser closed during prewarm' }).catch(() => {});
        return undefined;
      }
      if (withPage)
        await context.newPage(nullProgress);
      return { context, createdAt: Date.now(), hasPage: withPage };
    } catch {
      await context?.close(nullProgress, { reason: 'Failed to prewarm context' }).catch(() => {});
      return undefined;
    }
  }

  async dispose() {
    this._disposed = true;
    const toClose: BrowserContext[] = [];
    for (const queue of this._ready.values()) {
      for (const entry of queue)
        toClose.push(entry.context);
    }
    this._ready.clear();
    this._warming.clear();
    await Promise.all(toClose.map(ctx => ctx.close(nullProgress, { reason: 'Context pool disposed' }).catch(() => {})));
  }

  private _poolKey(hash: string, withPage: boolean): string {
    return `${withPage ? 'p1:' : 'p0:'}${hash}`;
  }

  private _isEntryValid(entry: PooledContextEntry, maxAgeMs: number): boolean {
    if (entry.context.isClosingOrClosed())
      return false;
    if (entry.context.reuseState.isTainted())
      return false;
    if (Date.now() - entry.createdAt >= maxAgeMs)
      return false;
    (entry as any)._claimed = true;
    return true;
  }
}
