# Contributing to Ipewright

Thank you for your interest in contributing to **Ipewright**.

Ipewright is a fork of [Microsoft Playwright](https://github.com/microsoft/playwright) focused on execution speed, deterministic `BrowserContext` isolation, and full RPC protocol compatibility with unmodified `playwright-python`.

## Design Principles

- **Keep upstream diffs minimal:** Isolate new Ipewright features in dedicated modules (such as `contextReuse.ts`, `contextPool.ts`, `lptOrder.ts`) so rebasing on newer Playwright releases stays straightforward.
- **Safe defaults:** Aggressive speed options (`IPEWRIGHT_KEEP_HTTP_CACHE`, `IPEWRIGHT_SMART_STABILITY`, `IPEWRIGHT_FAST_POLLING`, `IPEWRIGHT_LPT_ORDER`) must remain opt-in via environment variables.
- **Preserve Python compatibility:** Do not make breaking changes to `packages/protocol/spec/*.yml` that break unmodified `playwright-python` clients.
- **Measure before and after:** Every performance change should include reproducible benchmark numbers from `benchmarks/`.

## Local Development Setup

Make sure you are running Node.js 20 or later:

```bash
git clone https://github.com/vncs2012/Ipewright.git
cd Ipewright
npm ci
npm run build
node packages/playwright-core/cli.js install chromium
```

## Validation Before Opening a Pull Request

Run the build, linters, type checks, and verification suites:

```bash
npm run build
npm run eslint
npm run tsc
npm run check-deps

# Core Chromium regression tests
npm run ctest tests/library/browsercontext-reuse.spec.ts tests/page/selectors-role.spec.ts tests/page/page-wait-for-selector-1.spec.ts -- --reporter=line

# Test-runner reuse and retry isolation tests
npm run ttest tests/playwright-test/playwright.reuse.spec.ts -- --reporter=line

# 200-iteration strict leak audit stress test
node benchmarks/stress-isolation.mjs

# Python RPC driver smoke test
python3 benchmarks/python_driver_smoke.py
```

## Commit Style

Use semantic commit messages (`feat(scope): ...`, `fix(scope): ...`, `perf(scope): ...`, `docs(scope): ...`, `test(scope): ...`).
