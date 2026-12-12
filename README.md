# Ipewright

[![Chromium version](https://img.shields.io/badge/chromium-160.0.8195.19-blue.svg?logo=google-chrome)](https://www.chromium.org/Home) [![License](https://img.shields.io/badge/license-Apache--2.0-green.svg)](LICENSE) [![CI](https://github.com/vncs2012/Ipewright/actions/workflows/ipewright-ci.yml/badge.svg)](https://github.com/vncs2012/Ipewright/actions/workflows/ipewright-ci.yml)

**Ipewright** is a high-speed fork of [Playwright](https://github.com/microsoft/playwright) focused on **maximum execution speed** and **deterministic `BrowserContext` isolation** (zero state leaks), while keeping **100% RPC protocol compatibility** so the compiled Node.js driver works directly with unmodified **`playwright-python`**.

---

## Benchmarks: Playwright vs Ipewright

All numbers below are measured on Linux (Node v24, Chromium 159) against stock Playwright using the same browser binary.

### 1. Real-World React + Vite SPA Suite (34–40 UI, Navigation, and 3D Tests)

| Configuration | Stock Playwright | Ipewright | Speedup |
|---|---:|---:|---:|
| `workers=1` (`patient-preview.spec.ts`, 40 tests) | `96.68s` | **`52.64s`** | **-45.6% (1.84x faster)** |
| `workers=4`, `--fully-parallel` + LPT (34 tests) | `35.40s` | **`18.99s`** | **-46.4% (1.86x faster)** |
| Single-worker stock vs `workers=4` Ipewright | `96.68s` | **`18.99s`** | **~5.0x faster** |

*0 regressions and 0 residual state warnings with `IPEWRIGHT_AUDIT_LEAKS=warn`.*

### 2. Core Engine & Microbenchmarks

| Benchmark | Stock Playwright | Ipewright | Improvement |
|---|---:|---:|---:|
| Recycled contexts (50 iterations) | `1490.14 ms` (`p95: 41.39 ms`) | **`842.58 ms`** (`p95: 17.70 ms`) | **-43.5% total / -57.2% p95** |
| Fresh `newContext()` + `newPage()` (`IPEWRIGHT_CONTEXT_POOL=1`, 50x) | `1703.10 ms` | **`1175.18 ms`** | **-31.0%** *(zero state sharing)* |
| Tainted context replacement (30 iterations) | `1379.6 ms` | **`696.7 ms`** | **-49.5% (2.0x faster)** |
| Reactive wait wakeup (`MutationObserver`, mutation at `t=290 ms`) | `~480 ms` idle sleep | **`3.58 ms`** overshoot | **-99.2% idle wait** |
| Click actionability (`IPEWRIGHT_SMART_STABILITY=1`, 30 clicks) | `1162.49 ms` (`38.75 ms`/click) | **`311.65 ms`** (`10.39 ms`/click) | **3.73x faster (-73.2%)** |
| `getByRole('button').count()` on 5,000-node DOM (20x) | `12.71 ms` mean | **`7.81 ms`** mean | **-38.5%** |
| Cached 500 KB JS bundle (`IPEWRIGHT_KEEP_HTTP_CACHE=1`, 30x) | `637.93 ms` | **`538.22 ms`** | **-15.6%** |

### 3. Unmodified `playwright-python` + `pytest` (20 E2E Tests)

| Driver | Tests Passed | Total Time | Framework Overhead *(excl. 5.60s app timers)* | Improvement |
|---|---:|---:|---:|---:|
| Official `playwright-python` driver | 20 / 20 | `10.30s` | `4.70s` | — |
| **Ipewright Node driver** (`IPEWRIGHT_CONTEXT_POOL=1`, `IPEWRIGHT_SMART_STABILITY=1`) | 20 / 20 | **`8.84s`** | **`3.24s`** | **-31.1% overhead** |

### 4. Isolation & Memory Stability Stress Test (200 Continuous Tests)

- **Test mix:** cookies, `localStorage`, `sessionStorage`, IndexedDB, periodic tainting (`grantPermissions`, `addInitScript`, `setExtraHTTPHeaders`, `setOffline`), and `maxReuses=25` rotation.
- **Result:** `leakCount: 0` with `IPEWRIGHT_AUDIT_LEAKS=strict` (`6.51s` total, `32.54 ms`/test).
- **Node RSS curve:** `140.1 MB` (iter 50) -> `141.7 MB` (iter 100) -> `143.5 MB` (iter 150) -> `145.2 MB` (iter 200).

---

## Key Improvements Over Stock Playwright

1. **Deterministic Deep Reset via CDP (Zero State Leaks):**
   - Clears all mutable origin storage via `Storage.clearDataForOrigin` (while preserving GPU `shader_cache`), resets permissions via `Browser.resetPermissions`, clears cookies via `Storage.clearCookies`, unregisters active Service Workers, removes residual route interceptors, and skips redundant `about:blank` / page CDP calls.
2. **Automatic Taint Tracking & Replacement:**
   - Automatically marks a context as tainted and discards it in the background if user code mutates hard-to-reset state (`addInitScript`, `exposeBinding`/`exposeFunction`, `grantPermissions`, `setGeolocation`, `setExtraHTTPHeaders`, `setOffline`, or custom `proxy`). Internal Playwright mechanisms (`tracing`, `clock`) are excluded from tainting.
3. **Pre-warmed Async `ContextPool` (`Context + Page`):**
   - Pre-warms standby contexts (and pages) asynchronously in the background with configurable `maxReuses` and TTL limits across Chromium, Firefox, and WebKit.
4. **Self-Healing Strict Retry Isolation:**
   - First attempt (`retry === 0`) runs with a recycled context for maximum speed; retries (`retry > 0`) automatically use a 100% fresh isolated `BrowserContext` and attach a warning annotation if the test passes only on retry.
5. **Reactive Waits, Faster Locators & Parallel Scheduling:**
   - `MutationObserver` wakeup inside `waitFor`/`expect` eliminates blind 50–500 ms backoff sleeps.
   - Candidate tag pre-filtering in `roleSelectorEngine` and `aria-hidden="true"` short-circuit before `getComputedStyle()`.
   - Opt-in smart animation stability (`IPEWRIGHT_SMART_STABILITY=1`) and LPT (Longest Processing Time first) parallel spec scheduling (`IPEWRIGHT_LPT_ORDER=1`).

---

## Quick Start

### Install via npm (1 command, no clone or build needed)

```bash
npm i -D @playwright/test@https://github.com/vncs2012/Ipewright/releases/download/v0.1.6/ipewright-test-0.1.6.tgz
```

All core Ipewright speed optimizations (`REUSE_CONTEXT`, `CONTEXT_POOL`, `KEEP_HTTP_CACHE`, `SMART_STABILITY`, `LPT_ORDER`, `MutationObserver` wakeup, and `getByRole` pre-filtering) are **enabled by default** — just run `npx playwright test` normally. Set `IPEWRIGHT_STRICT=1` if you ever need stock Playwright defaults.

### Build from Source

```bash
npm ci
npm run build
node packages/playwright-core/cli.js install chromium
```

### Use as Drop-in in a Node.js Project

Pack local `.tgz` tarballs and install them in your project:

```bash
node scripts/pack-ipewright.mjs
```

Run tests with recommended flags:

```bash
IPEWRIGHT_REUSE_CONTEXT=1 \
IPEWRIGHT_KEEP_HTTP_CACHE=1 \
IPEWRIGHT_SMART_STABILITY=1 \
IPEWRIGHT_LPT_ORDER=1 \
IPEWRIGHT_AUDIT_LEAKS=warn \
npx playwright test --workers=4
```

### Use with Unmodified `playwright-python` + `pytest`

No fork of `playwright-python` is required. Point your existing `pytest` suite to the compiled Ipewright Node.js driver using `scripts/ipewright_python_driver.py`:

```bash
IPEWRIGHT_CONTEXT_POOL=1 \
IPEWRIGHT_SMART_STABILITY=1 \
python3 scripts/ipewright_python_driver.py -m pytest tests/
```

See [benchmarks/python_pytest_example/conftest.py](benchmarks/python_pytest_example/conftest.py) for a retry-isolated `pytest` fixture example.

---

## Environment Variables

All core speed features are **on by default** in production. Set `IPEWRIGHT_STRICT=1` to disable all of them at once, or set any flag to `0` to disable it individually.

| Variable | Default | Purpose |
|---|---|---|
| `IPEWRIGHT_STRICT` | `0` | Set `1` to disable all Ipewright speed optimizations and fall back to stock Playwright defaults. |
| `IPEWRIGHT_REUSE_CONTEXT` | `1` | Context reuse in `playwright-test` (set `0` or `reuseContext: false` to disable). |
| `IPEWRIGHT_CONTEXT_POOL_SIZE` | `1` | Number of pre-warmed standby contexts per `Browser` (Chromium, Firefox, WebKit). Set `0` to disable. |
| `IPEWRIGHT_CONTEXT_POOL` | `1` | Serves `browser.newContext()` + `context.newPage()` from the pre-warmed `Context + Page` pool (ideal for `playwright-python`). |
| `IPEWRIGHT_CONTEXT_MAX_REUSES` | `50` | Maximum reuses per `BrowserContext` before rotation. |
| `IPEWRIGHT_CONTEXT_MAX_AGE_MS` | `300000` (5 min) | Maximum lifetime (TTL) for reused/pooled contexts. |
| `IPEWRIGHT_KEEP_HTTP_CACHE` | `1` | Keeps HTTP/V8 bytecode cache across recycled contexts (cookies, storage, IndexedDB, CacheStorage, Service Workers, and permissions are still cleared). |
| `IPEWRIGHT_AUDIT_LEAKS` | `off` | Set `warn` (or `1`) to log residual state after reset; set `strict` to fail immediately on any leak. |
| `IPEWRIGHT_SMART_STABILITY` | `1` | Skips extra stability RAF waits when `getAnimations()` reports no active animations on the element or its ancestors. |
| `IPEWRIGHT_ZERO_FRAME_TAX` | `1` | Skips extra stability RAF frames on clicks/hovers while keeping visibility, enabled, and hit-target checks intact. |
| `IPEWRIGHT_WARM_SESSION` | `1` (standalone) | Keeps a local headless Chromium daemon warm for 5 min between standalone script runs (`1` forces on in `playwright-test`, `0` disables). |
| `IPEWRIGHT_FAST_POLLING` | `off` | Set `1` for tighter retry polling backoff (`[10, 20, 40, 80, 150]` ms). |
| `IPEWRIGHT_POLL_BACKOFF` | *(unset)* | Custom comma-separated polling backoff in ms (e.g. `10,25,50,100`). |
| `IPEWRIGHT_STABLE_RAF_COUNT` | Browser default | Override stability animation frame count (`0` disables RAF stability waits). |
| `IPEWRIGHT_LPT_ORDER` | `1` | Schedules longest-running spec files first across parallel workers (timing cache stored in OS temp dir). |

---

## Running Benchmarks Locally

```bash
node benchmarks/baseline.mjs
node benchmarks/phase5-features.mjs
node benchmarks/stress-isolation.mjs
python3 benchmarks/python_driver_smoke.py
```

For architecture details, see [docs/IPEWRIGHT.md](docs/IPEWRIGHT.md).

## License

Licensed under the [Apache License 2.0](LICENSE). Based on [Microsoft Playwright](https://github.com/microsoft/playwright).
