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

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { TestGroup } from './testGroups';

export function isLptOrderEnabled(): boolean {
  const env = (process.env.IPEWRIGHT_LPT_ORDER || '').toLowerCase();
  if (env === '1' || env === 'true')
    return true;
  if (env === '0' || env === 'false')
    return false;
  const strict = (process.env.IPEWRIGHT_STRICT || '').toLowerCase();
  if (strict === '1' || strict === 'true' || process.env.PWTEST_UNDER_TEST)
    return false;
  return true;
}

export class LptTimingCache {
  private readonly _cacheFile: string;
  private readonly _timings: Record<string, number> = {};
  private readonly _updated: Record<string, number> = {};

  constructor(configDir: string) {
    const dirHash = crypto.createHash('sha1').update(configDir).digest('hex').slice(0, 12);
    this._cacheFile = process.env.IPEWRIGHT_TIMING_CACHE || path.join(os.tmpdir(), `ipewright-timing-${dirHash}.json`);
    try {
      if (fs.existsSync(this._cacheFile)) {
        const parsed = JSON.parse(fs.readFileSync(this._cacheFile, 'utf-8'));
        if (parsed && typeof parsed === 'object') {
          for (const [key, value] of Object.entries(parsed)) {
            if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
              this._timings[key] = value;
          }
        }
      }
    } catch {
      // Ignore corrupt or unreadable timing cache.
    }
  }

  sortGroups(testGroups: TestGroup[]): TestGroup[] {
    if (testGroups.length <= 1)
      return testGroups;
    return [...testGroups].sort((a, b) => {
      const aWeight = this._weightForGroup(a);
      const bWeight = this._weightForGroup(b);
      return bWeight - aWeight;
    });
  }

  recordDuration(group: TestGroup, durationMs: number) {
    if (!Number.isFinite(durationMs) || durationMs < 0)
      return;
    const key = this._keyForGroup(group);
    const prev = this._updated[key] ?? this._timings[key];
    // Exponential weighted moving average to smooth transient noise.
    this._updated[key] = prev !== undefined ? Math.round(prev * 0.4 + durationMs * 0.6) : Math.round(durationMs);
  }

  flush() {
    if (!Object.keys(this._updated).length)
      return;
    const merged = { ...this._timings, ...this._updated };
    try {
      fs.writeFileSync(this._cacheFile, JSON.stringify(merged, null, 2));
    } catch {
      // Ignore read-only directories or permission errors.
    }
  }

  private _keyForGroup(group: TestGroup): string {
    return `${group.projectId}::${group.requireFile}`;
  }

  private _weightForGroup(group: TestGroup): number {
    const known = this._timings[this._keyForGroup(group)];
    if (known !== undefined)
      return known;
    // Heuristic fallback for unseen files: assume 1000ms per test.
    return group.tests.length * 1000;
  }
}
