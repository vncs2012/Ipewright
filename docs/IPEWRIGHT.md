# Ipewright — Performance and Isolation Architecture

Ipewright is a Playwright fork focused on fast execution and deterministic `BrowserContext` isolation for Chromium, while keeping full RPC protocol compatibility with unmodified `playwright-python`.

## Architecture Separation

| Layer | Package | Responsibilities |
|---|---|---|
| Core Driver / Server (Node.js) | `packages/playwright-core` | Deep CDP reset (`Storage.clearDataForOrigin`, `Browser.resetPermissions`, `ServiceWorker.unregister`, `Storage.clearCookies`), taint tracking, pre-warmed `ContextPool`, optional leak audit, configurable polling backoff and stability RAF count. |
| Injected Scripts (Browser) | `packages/injected` | Candidate tag pre-filtering before `getAriaRole()` and `aria-hidden="true"` fast path before `getComputedStyle()`. |
| Node Test Runner | `packages/playwright` | Strict isolation on retry (`testInfo.retry > 0` uses a fresh `BrowserContext`) and warning annotation if a test passes only on retry. |
| Python Client (Unmodified) | `playwright-python` + `pytest` | Connects to `packages/playwright-core/cli.js run-driver` over standard JSON-RPC PipeTransport. Controlled via `IPEWRIGHT_*` environment variables. See `benchmarks/python_pytest_example/conftest.py`. |

## Environment Variables

All options have safe defaults and preserve standard Playwright behavior when unset.

| Variable | Default | Purpose |
|---|---|---|
| `IPEWRIGHT_REUSE_CONTEXT` | `off` | Set `1` to enable context reuse in `playwright-test` (equivalent to `PW_TEST_REUSE_CONTEXT=1`). |
| `IPEWRIGHT_CONTEXT_MAX_REUSES` | `50` | Maximum number of reuses per `BrowserContext` before discarding and replacing it. |
| `IPEWRIGHT_CONTEXT_MAX_AGE_MS` | `300000` (5 min) | Maximum lifetime (TTL) of a reused or pooled `BrowserContext`. |
| `IPEWRIGHT_CONTEXT_POOL_SIZE` | `1` (Chromium, Firefox, WebKit) | Number of standby pre-warmed contexts per `Browser`. Set `0` to disable prewarming. |
| `IPEWRIGHT_CONTEXT_POOL` | `off` | Set `1` to serve standard `browser.newContext()` + `context.newPage()` calls from the pre-warmed `Context + Page` standby pool (ideal for `playwright-python`). |
| `IPEWRIGHT_KEEP_HTTP_CACHE` | `off` | Set `1` to preserve HTTP/V8 bytecode cache across recycled contexts (opt-in; cookies, storage, IndexedDB, CacheStorage, Service Workers, and permissions are still cleared). |
| `IPEWRIGHT_AUDIT_LEAKS` | `off` | Set `warn` (or `1`) to log residual cookies, pages, workers, service workers, interceptors, init scripts, or bindings after reset. Set `strict` to throw an error on any finding. |
| `IPEWRIGHT_FAST_POLLING` | `off` | Set `1` to use a tighter polling backoff (`[10, 20, 40, 80, 150]` ms instead of `[20, 50, 100, 100, 500]` ms). |
| `IPEWRIGHT_POLL_BACKOFF` | *(unset)* | Custom comma-separated polling backoff in ms (e.g. `10,25,50,100`). |
| `IPEWRIGHT_STABLE_RAF_COUNT` | Browser default (`1` on Chromium) | Number of animation frames to wait for element stability. Set `0` only for static UIs without CSS transitions. |
| `IPEWRIGHT_SMART_STABILITY` | `off` | Set `1` to skip waiting for extra animation frames when `getAnimations()` reports no active animations on the target element or its ancestors. |
| `IPEWRIGHT_LPT_ORDER` | `off` | Set `1` to schedule longest-running spec files first across parallel workers using `.ipewright-timing.json`. |

## Taint Tracking

A reused `BrowserContext` is automatically marked tainted and discarded after the test if user code calls any of:
- `context.addInitScript` / `page.addInitScript`
- `context.exposeBinding` / `context.exposeFunction` / `page.exposeBinding` / `page.exposeFunction`
- `context.grantPermissions`
- `context.setGeolocation`
- `context.setExtraHTTPHeaders`
- `context.setOffline`
- Custom `proxy` option

Internal Playwright mechanisms (tracing snapshotter, clock emulation) are excluded from tainting so tracing and clock remain compatible with context reuse.

## Running Benchmarks and Python Smoke Test

```bash
npm run build
node benchmarks/baseline.mjs
IPEWRIGHT_AUDIT_LEAKS=strict BENCH_ITERATIONS=10 node benchmarks/baseline.mjs
python3 benchmarks/python_driver_smoke.py
```
