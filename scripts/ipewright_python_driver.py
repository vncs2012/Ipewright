#!/usr/bin/env python3
"""
Drop-in launcher that runs unmodified `playwright-python` (including pytest)
against the compiled Ipewright Node.js driver (`packages/playwright-core/cli.js`).

Usage:
  # Run pytest with Ipewright driver + context pool enabled:
  IPEWRIGHT_CONTEXT_POOL=1 python3 scripts/ipewright_python_driver.py -m pytest tests/

  # Or import in conftest.py before launching Playwright:
  import ipewright_python_driver
  ipewright_python_driver.patch_playwright_driver()
"""

import os
import runpy
import sys


def default_driver_cli() -> str:
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(repo_root, "packages", "playwright-core", "cli.js")


def patch_playwright_driver(driver_cli: str | None = None, node_executable: str = "node") -> tuple[str, str]:
    """
    Monkey-patches playwright._impl._driver.compute_driver_executable so unmodified
    playwright-python spawns the compiled Ipewright Node.js driver instead of the
    bundled upstream driver.
    """
    cli_path = driver_cli or os.environ.get("IPEWRIGHT_DRIVER_CLI") or default_driver_cli()
    if not os.path.exists(cli_path):
        raise FileNotFoundError(f"Ipewright driver CLI not found at {cli_path}. Run `npm run build` first.")

    import playwright._impl._driver as pw_driver

    def _compute_driver_executable() -> tuple[str, str]:
        return (node_executable, cli_path)

    pw_driver.compute_driver_executable = _compute_driver_executable
    return (node_executable, cli_path)


def main() -> None:
    patch_playwright_driver()
    args = sys.argv[1:]
    if not args:
        print("Usage: python3 scripts/ipewright_python_driver.py [-m module | script.py] [args...]")
        sys.exit(2)

    if args[0] == "-m" and len(args) >= 2:
        module_name = args[1]
        sys.argv = [module_name, *args[2:]]
        runpy.run_module(module_name, run_name="__main__", alter_sys=True)
    else:
        script_path = args[0]
        sys.argv = args
        runpy.run_path(script_path, run_name="__main__")


if __name__ == "__main__":
    main()
