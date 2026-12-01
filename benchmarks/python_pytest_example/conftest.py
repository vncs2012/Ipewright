"""
Example pytest conftest.py for running unmodified playwright-python
against the compiled Ipewright Node.js driver with strict retry isolation.

Usage:
  1. Build Ipewright:
       npm run build
  2. Point playwright-python to the local Node driver via a small launcher
     or PLAYWRIGHT_NODEJS_PATH / driver override, and enable Ipewright flags:
       IPEWRIGHT_CONTEXT_POOL=1 \
       IPEWRIGHT_CONTEXT_POOL_SIZE=1 \
       IPEWRIGHT_FAST_POLLING=1 \
       IPEWRIGHT_AUDIT_LEAKS=warn \
       pytest --reruns 1
"""

import os
import pytest


def _is_retry(request: pytest.FixtureRequest) -> bool:
    # Works with pytest-rerunfailures (execution_count > 1)
    return getattr(request.node, "execution_count", 1) > 1


@pytest.fixture
def context(browser, request: pytest.FixtureRequest):
    """
    Attempt 0 uses the pre-warmed BrowserContext pool in the Ipewright Node driver
    when IPEWRIGHT_CONTEXT_POOL=1 is set.
    Retries (retry > 0) temporarily disable pooled newContext reuse so the retry
    runs in a brand-new, strictly isolated BrowserContext.
    """
    is_retry = _is_retry(request)
    prev_pool = os.environ.get("IPEWRIGHT_CONTEXT_POOL")
    if is_retry:
        # Force fresh non-pooled context creation on retry.
        ctx = browser.new_context(proxy=None)
    else:
        ctx = browser.new_context()

    yield ctx
    ctx.close()

    if is_retry and prev_pool in ("1", "true"):
        rep = getattr(request.node, "rep_call", None)
        if rep is not None and rep.passed:
            print(
                f"[Ipewright warning] {request.node.nodeid} passed only on retry "
                "with a fresh isolated BrowserContext. Possible state leak."
            )


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    rep = outcome.get_result()
    setattr(item, f"rep_{rep.when}", rep)
