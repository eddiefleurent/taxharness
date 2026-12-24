# Contributing to TaxHarness

Thank you for helping improve TaxHarness! Please read the code constraints, prerequisites, and verification workflow below before opening a PR.

## Upfront Code Rules (Read First)

Two repo-wide automated lints surprise first-time contributors:

1. **Zero-comment rule (`make lint-comments`):** Source files under `src/`, `scripts/`, and `tests/` may not contain comments, except for `// @ts-expect-error` and `/// <reference ...>` directives. Write self-explanatory names, types, and tests instead of inline comments.
2. **400-line file ceiling (`make lint-filesize`):** Files under `src/` (`.ts`/`.tsx`) and all `.py` files must stay at or below **400 lines** (`scripts/` is 350 lines; `tests/`, `formal/`, and `src/**/*.css` are 600 lines; legacy exceptions are shrink-only in `config/.filesize-ratchet.json`). Split cohesive modules early.

## Prerequisites

| Tool | Required for | How to install / version |
| :--- | :--- | :--- |
| **Bun** | Package install, scripts, builds, MCP, local server | `>= 1.5.0` (pinned in `.bun-version`) |
| **Node.js** | Vitest runtime compatibility | `>= 22.23.0` (pinned in `.node-version`) |
| **Make, Bash, curl** | `Makefile` targets and form downloads | OS package manager (Linux, macOS, WSL) |
| **Ruff** | `make lint-python`, `check-fast`, `verify-all` | `make install-ruff` (pinned `0.15.1`) |
| **Semguard** | `make lint-semguard`, `check-fast`, `verify-all` | `make install-semguard` (pinned `0.11.0`) |
| **Gitleaks** | `make secret-scan` (falls back to Bun scanner unless `REQUIRE_GITLEAKS=1`) | `make install-gitleaks` (pinned `8.30.1`) |
| **Python + Z3** | `make verify-formal-z3`, `verify-formal-mutation`, `verify-all` | `python3 -m venv formal/.venv && formal/.venv/bin/pip install z3-solver==5.4.1.0` |
| **Poppler** (`pdftotext`, `pdftoppm`) | PDF visual audits (`make audit-pdf-visuals`) and text extraction | `brew install poppler` / `apt install poppler-utils` |
| **Official 2025 PDF templates** | Export gates (`make verify-export-gates`) and filled PDF packets | `make fetch-forms` (downloads into gitignored `assets/forms/`) |

## Setup & Verification Commands

TaxHarness uses **Bun** exclusively (`bun install` / `bun run`). Do not use `npm install` or commit a `package-lock.json`.

```bash
bun install                  # install dependencies (does not modify git config)
make install-hooks           # opt-in: set core.hooksPath to .githooks
make fetch-forms             # download official 2025 IRS & state PDF templates

# Fast static + build checks (secret scan, Biome, Ruff, Semguard, typecheck, comments, filesize, active docs, Vite build)
make check-fast

# Format with Biome (there is no `make format` target)
bun run format

# Cached Vitest suite (uses scripts/verify/run-tests-cached.ts; bypass with TAXHARNESS_TEST_NOCACHE=1)
make test
make golden

# Targeted Vitest run (preferred while iterating in feature branches/worktrees)
bunx vitest run --maxWorkers=2 tests/tax/golden.test.ts

# Full verification graph: static checks, build, all Vitest files, export gates, state/TXF, and Z3 formal checks
make verify-all

# Cold uncached full run
TAXHARNESS_TEST_NOCACHE=1 TAXHARNESS_FORMAL_NOCACHE=1 make verify-all

# Release verification: E2E browser suite, live MCP smoke, replay parity, eval harness, export gates
make verify-release
```

Both `make test` and `make verify-all` use content-hash caching (`scripts/verify/run-tests-cached.ts` and `scripts/verify/verify-all.ts`) keyed by each file's import graph, configs, fixtures, and runtime versions (24-hour TTL; bypassed in CI push/schedule runs or with `TAXHARNESS_TEST_NOCACHE=1` / `TAXHARNESS_FORMAL_NOCACHE=1`).

Biome is pinned in `package.json` (`biome.json`) and enforces `--error-on-warnings` (`make check-biome`, `make lint`, `make format-check`). CI runs `pr-check` on PRs as parallel lanes (`bun scripts/verify/pr-check.ts --base origin/main --lane <checks|formal|tests:1/3|mutation:1/3>` runs one locally; omit `--lane` for all of them), and the full sharded suite on `main` pushes, `merge_group`, and `workflow_dispatch` (`.github/workflows/ci.yml`).

## Engineering & Tax-Law Rules

All contributions must follow [AGENTS.md](AGENTS.md) and [SECURITY.md](SECURITY.md):

1. **Zero LLM tax arithmetic:** Sum cents deterministically with `sumSafeCents` in `src/tax/`; never let an LLM compute tax figures.
2. **No regex PDF form parsers:** Structured files (CSV, XLS/XLSX, TXF, JSON) use deterministic parsers in `src/parsers/`. Unstructured PDFs/images go through optional BYOK OpenRouter extraction (`provider.zdr: true`) or the calling MCP agent.
3. **Legibility-only escalation:** Ask `needs_escalation` about document legibility only, never tax-law interpretation.
4. **Authoritative tax parameters:** Copy new tax-year parameters directly from IRS Revenue Procedures; never derive Single or MFS values from MFJ.
5. **Warnings vs. invariants:** Put advisory or filing warnings in `warnings`, never `invariants` (`make golden` requires empty `invariants`).
6. **Property tests for every fix:** Turn every bug fix or tax-law change into an observable-behavior property test in `tests/**/properties*.test.ts` using independent oracles (`tests/helpers/property-harness.ts`). Never mirror `src/` formulas, use `vi.mock`, or test behavior via `readFileSync("src/...")`. Name test files by domain, not wave/PR.
7. **Formal checks & anchors:** Check `formal/**/check-*.ts` and `formal/z3/anchor_definitions.py` before renaming anchored tax, export, workspace, or pipeline helpers.

## Contributing Anonymized Fixtures

- **Never commit real private data:** No real names, SSNs, EINs, addresses, account numbers, employer/broker names, or files under `data/private/`.
- **Scrub & synthesize:** Replace names with fictional placeholders (`Jane Doe`), IDs with synthetic patterns (`000-00-0000`, `12-3456789`, `XXXX-1234`), and preserve column headers/structure while adjusting dollar amounts.
- **Add a domain-named test:** Add a test under `tests/` verifying the parsed output against the synthetic fixture.
