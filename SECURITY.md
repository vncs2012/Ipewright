# Security Policy

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

- **Ipewright-specific issues** (context pool, CDP reset, taint tracking, retry isolation, Python driver wrapper, or CI scripts): report privately using [GitHub Security Advisories](https://github.com/vncs2012/Ipewright/security/advisories/new) on `vncs2012/Ipewright`.
- **Upstream Playwright or browser engine issues** (issues that reproduce identically on stock Microsoft Playwright of the same version): report directly to upstream via the [Microsoft Security Response Center (MSRC)](https://msrc.microsoft.com/create-report) or the respective browser vendor.

## What to Include

Please provide as much detail as possible to help reproduce and triage the issue:

- Description of the vulnerability and affected component/file path
- Commit SHA, tag, or version where the issue occurs
- Step-by-step reproduction instructions or minimal proof-of-concept
- Potential impact (e.g., cross-test state leak, credential exposure, code execution)
