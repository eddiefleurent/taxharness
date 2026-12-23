# Security & Privacy Policy

TaxHarness is a local-first tax tool: manual calculations, structured imports (CSV, XLS/XLSX, TXF, JSON), golden fixtures, and local MCP run on your machine with zero network calls and no API key by default. Optional PDF/image extraction uses your own `OPENROUTER_API_KEY` and sends unredacted document content to OpenRouter with `provider.zdr: true` (a Zero Data Retention routing preference). The local workbench, loopback HTTP MCP, and optional UI bridge listen on `127.0.0.1` only.

## Privacy & Git Hygiene

- **Never paste real taxpayer data into issues, PRs, discussions, or public chats.** That includes names, SSNs, EINs, addresses, account numbers, employer/payer/broker names, raw PDFs, workspace backups, and API keys. See [docs/PRIVACY.md](docs/PRIVACY.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
- The following sensitive/generated paths are gitignored in `.gitignore` — never force-add them:
  - `.env` and `.env.*` (except `.env.example`)
  - `data/private/`, `tests/fixtures/private/`, `assets/forms`, `reports/`
  - `*.pdf`, `*.csv` (except `scripts/eval/taxcalcbench/key-corrections.csv`), `*.txf`, `*.xlsx`
  - `*.taxharness.json`, `taxharness-workpaper-*.zip`, `filed-*.json`
- If you believe a real secret or personal tax record was committed, rotate the credential immediately and report the incident privately.

## Reporting a Security Vulnerability

Use GitHub's **private vulnerability reporting** (repository **Security** tab → **Report a vulnerability**, or <https://github.com/eddiefleurent/taxharness/security/advisories/new>) rather than a public issue. Include:

- affected commit or version and platform,
- a minimal reproduction using synthetic data only,
- security impact (for example: PII or API-key exfiltration, non-loopback listener binding, an OpenRouter request path omitting `provider.zdr: true`, path-traversal outside workspace roots, QuickJS sandbox escape, or unintended persistence of unlocked PDF plaintext),
- any suggested fix.

Do not include real credentials, personal tax data, or live third-party responses. This is a volunteer open-source project and no bug bounty is offered; we aim to acknowledge reports within a few days and coordinate disclosure.

## Reporting Tax-Accuracy Issues

Tax math discrepancies are not treated as security vulnerabilities unless they leak sensitive data. Open a public issue with the **Tax Law Discrepancy** template citing the tax year, form/line, statutory or Revenue Procedure authority, expected vs. actual integer-cent amounts, and a minimal synthetic reproducer.

## Scope

- **In scope:** Local Hono server and loopback origin/CSP guards, workbench UI, local MCP (stdio, loopback HTTP, UI bridge, and `taxharness_code_execute` QuickJS guest isolation), PDF unlock/decrypt/preflight, workspace and `.staged-batches` file permissions (`0700`/`0600`) and path guards, export gates, BYOK OpenRouter transport (`zdr: true`), and the deterministic tax engine.
- **Out of scope:** Third-party OpenRouter or upstream model-provider retention behavior, cloud-hosted MCP client privacy policies (anything you pass to a cloud AI assistant is governed by that assistant's provider), local browser extensions, and issues requiring a user to deliberately publish their own data.
