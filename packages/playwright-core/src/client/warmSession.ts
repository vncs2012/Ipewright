/**
 * Copyright (c) Ipewright Contributors.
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

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import type { Browser } from './browser';
import type { BrowserType } from './browserType';
import type { LaunchOptions } from './types';

function getNodeProcess(): NodeJS.Process | undefined {
  const proc = (globalThis as any).process as NodeJS.Process | undefined;
  return proc && proc.versions?.node ? proc : undefined;
}

function loadNodeBuiltin<T>(name: string): T | undefined {
  if (!getNodeProcess())
    return undefined;
  try {
    // Dynamic require avoids bundling Node-only modules into browser playwright-client.
    return require(name) as T;
  } catch {
    return undefined;
  }
}

type WarmState = {
  wsEndpoint: string;
  pid: number;
  createdAt: number;
  ttlMs: number;
};

const DEFAULT_WARM_TTL_MS = 300_000;

function isTruthy(value: string | undefined): boolean {
  if (!value)
    return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function isFalsy(value: string | undefined): boolean {
  if (!value)
    return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '0' || normalized === 'false' || normalized === 'no';
}

export function isWarmSessionEnabled(): boolean {
  const proc = getNodeProcess();
  if (!proc)
    return false;
  if (proc.env.IPEWRIGHT_WARM_DAEMON === '1')
    return false;
  if (proc.env.PWTEST_UNDER_TEST)
    return false;
  if (isTruthy(proc.env.IPEWRIGHT_STRICT))
    return false;
  if (isTruthy(proc.env.CI))
    return false;
  const raw = proc.env.IPEWRIGHT_WARM_SESSION;
  if (isFalsy(raw))
    return false;
  if (isTruthy(raw))
    return true;
  // Auto-enable for standalone scripts (e.g. single-shot CLI/QA tools) where Chromium
  // cold-start dominates. Inside playwright-test workers, keep in-process transport by
  // default to avoid WebSocket serialization overhead on screenshots/PDFs/traces.
  if (proc.env.TEST_WORKER_INDEX !== undefined)
    return false;
  return proc.platform !== 'win32';
}

function canUseWarmSession(browserName: string, options: LaunchOptions): boolean {
  if (browserName !== 'chromium')
    return false;
  if (options.headless === false)
    return false;
  if ((options as any).devtools || options.slowMo || options.proxy || options.downloadsPath || options.env || options.logger || options.ignoreDefaultArgs || options.chromiumSandbox || options.firefoxUserPrefs)
    return false;
  return true;
}

function isPidAlive(pid: number): boolean {
  const proc = getNodeProcess();
  if (!proc || !Number.isInteger(pid) || pid <= 0)
    return false;
  try {
    proc.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function touchStateFile(stateFile: string) {
  try {
    const now = new Date();
    fs.utimesSync(stateFile, now, now);
  } catch {
    // Ignore race if daemon already exited.
  }
}

function readWarmState(stateFile: string): WarmState | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as WarmState;
    if (!parsed || typeof parsed.wsEndpoint !== 'string' || !isPidAlive(parsed.pid))
      return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function resolveCliPath(): string | undefined {
  const candidate = path.resolve(__dirname, '..', 'cli.js');
  if (fs.existsSync(candidate))
    return candidate;
  return undefined;
}

function computeStatePath(browserName: string, options: LaunchOptions): string | undefined {
  const proc = getNodeProcess();
  const osMod = loadNodeBuiltin<typeof import('os')>('o' + 's');
  if (!proc || !osMod)
    return undefined;
  const uid = typeof proc.getuid === 'function' ? proc.getuid() : 0;
  const workerSlot = proc.env.TEST_PARALLEL_INDEX || '0';
  const key = JSON.stringify({
    browserName,
    executablePath: options.executablePath || '',
    channel: options.channel || '',
    args: options.args || [],
    cliPath: resolveCliPath() || '',
    workerSlot,
  });
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  return path.join(osMod.tmpdir(), `ipewright-warm-${uid}-${hash}.json`);
}

function getWarmTtlMs(): number {
  const raw = getNodeProcess()?.env.IPEWRIGHT_WARM_TTL_MS;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 5_000)
      return Math.floor(parsed);
  }
  return DEFAULT_WARM_TTL_MS;
}

async function waitForWarmState(stateFile: string, timeoutMs: number): Promise<WarmState | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = readWarmState(stateFile);
    if (state)
      return state;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return undefined;
}

function spawnWarmDaemon(cliPath: string, browserName: string, stateFile: string, options: LaunchOptions): boolean {
  const proc = getNodeProcess();
  const cpMod = loadNodeBuiltin<typeof import('child_process')>('child' + '_process');
  if (!proc || !cpMod)
    return false;
  const lockFile = `${stateFile}.lock`;
  let lockFd: number | undefined;
  try {
    lockFd = fs.openSync(lockFile, 'wx', 0o600);
    fs.writeSync(lockFd, String(proc.pid));
  } catch {
    // Another worker is already starting the daemon; check if lock is stale (>15s).
    try {
      const stat = fs.statSync(lockFile);
      if (Date.now() - stat.mtimeMs > 15_000)
        fs.unlinkSync(lockFile);
    } catch {
      // Ignore.
    }
    return false;
  }

  try {
    const launchConfig: Record<string, any> = {
      headless: true,
    };
    if (options.executablePath)
      launchConfig.executablePath = options.executablePath;
    if (options.channel)
      launchConfig.channel = options.channel;
    if (options.args?.length)
      launchConfig.args = options.args;

    const configFile = `${stateFile}.${proc.pid}.cfg.json`;
    fs.writeFileSync(configFile, JSON.stringify(launchConfig), { mode: 0o600 });

    const child = cpMod.spawn(proc.execPath, [
      cliPath,
      'warm-daemon',
      '--browser', browserName,
      '--state', stateFile,
      '--ttl', String(getWarmTtlMs()),
      '--config', configFile,
    ], {
      detached: true,
      stdio: 'ignore',
      env: {
        ...proc.env,
        IPEWRIGHT_WARM_DAEMON: '1',
      },
    });
    child.unref();
    return true;
  } finally {
    if (lockFd !== undefined) {
      try {
        fs.closeSync(lockFd);
      } catch {
        // Ignore.
      }
    }
    setTimeout(() => {
      try {
        fs.unlinkSync(lockFile);
      } catch {
        // Ignore.
      }
    }, 3_000).unref();
  }
}

export async function tryConnectWarmSession(browserType: BrowserType, options: LaunchOptions): Promise<Browser | undefined> {
  if (!browserType._serverLauncher || !isWarmSessionEnabled() || !canUseWarmSession(browserType.name(), options))
    return undefined;
  const cliPath = resolveCliPath();
  if (!cliPath)
    return undefined;

  const stateFile = computeStatePath(browserType.name(), options);
  if (!stateFile)
    return undefined;
  let state = readWarmState(stateFile);
  if (!state) {
    spawnWarmDaemon(cliPath, browserType.name(), stateFile, options);
    state = await waitForWarmState(stateFile, 4_000);
    if (!state)
      return undefined;
  }

  try {
    touchStateFile(stateFile);
    const browser = await browserType._connect({
      endpoint: state.wsEndpoint,
      timeout: 5_000,
    });
    browser.on('disconnected', () => touchStateFile(stateFile));
    return browser;
  } catch {
    // Stale or unreachable daemon — clean up state and let caller fall back to regular launch.
    try {
      if (!isPidAlive(state.pid))
        fs.unlinkSync(stateFile);
    } catch {
      // Ignore.
    }
    return undefined;
  }
}
