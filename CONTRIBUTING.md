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

# Fast static + build checks (secret scan, Biome, Ruff, Semguard, typecheck, comments, filesize, structural invariants, active docs, Vite build)
make check-fast
TAXHARNESS_CHECK_KEEP_GOING=1 make check-fast   # report every failure, not just the first

# Format with Biome
make format                  # wraps `bun run format`

# Cached Vitest suite (uses scripts/verify/run-tests-cached.ts; bypass with TAXHARNESS_TEST_NOCACHE=1)
make test
make golden

# Targeted Vitest run (preferred while iterating in feature branches/worktrees)
bunx vitest run --maxWorkers=2 --reporter=dot tests/tax/golden.test.ts

# Full verification graph: static checks, build, all Vitest files, export gates, state/TXF, and Z3 formal checks
make verify-all

# Cold uncached full run
TAXHARNESS_TEST_NOCACHE=1 TAXHARNESS_FORMAL_NOCACHE=1 make verify-all

# Release verification: E2E browser suite, live MCP smoke, replay parity, eval harness, export gates
make verify-release
```

Both `make test` and `make verify-all` use content-hash caching (`scripts/verify/run-tests-cached.ts` and `scripts/verify/verify-all.ts`) keyed by each file's import graph, configs, fixtures, and runtime versions (24-hour TTL; bypassed in CI push/schedule runs or with `TAXHARNESS_TEST_NOCACHE=1` / `TAXHARNESS_FORMAL_NOCACHE=1`).

Biome is pinned in `package.json` (`biome.json`) and enforces `--error-on-warnings` (`make check-biome`, `make lint`, `make format-check`). CI runs `pr-check` on PRs as parallel lanes (`bun scripts/verify/pr-check.ts --base origin/main --lane <checks|formal|tests:1/3|mutation:1/3>` runs one locally; omit `--lane` for all of them), and the full sharded suite on `main` pushes, `merge_group`, and `workflow_dispatch` (`.github/workflows/ci.yml`).

### Environment variables

Every variable is optional. Set flags to `1`; any other value leaves them off.

| Variable | Effect |
| :--- | :--- |
| `TAXHARNESS_WORKSPACE_DIR` | Root directory for workspaces (default: `taxharness/workspaces` in the OS app-data directory). Point it at a temp directory when testing. |
| `TAXHARNESS_PORT` | Local server port (default `8787`; `--port` wins). |
| `TAXHARNESS_MCP_TOOL_MODE` | MCP tool listing: `compact` (default) or `full`. |
| `TAXHARNESS_CHECK_KEEP_GOING` | Flag: `make check-fast` and `make check-static` run every check and report all failures instead of stopping at the first. |
| `TAXHARNESS_CHECK_CONCURRENCY` | Parallel steps in `check-fast`, `check-static`, and `verify-all` (default: CPU count, at most 4). |
| `TAXHARNESS_PR_CHECK_CONCURRENCY` | Parallel light steps in `scripts/verify/pr-check.ts`. |
| `TAXHARNESS_TEST_WORKERS` | Vitest workers in the cached and fast runners (default: CPU count, at most 4). |
| `TAXHARNESS_MAX_WORKERS` | Vitest workers in `make verify-all`, capped at the CPU count. |
| `TAXHARNESS_TEST_NOCACHE` | Flag: ignore cached test verdicts. |
| `TAXHARNESS_FORMAL_NOCACHE` | Flag: ignore cached formal and test verdicts. |
| `TAXHARNESS_FAIL_ON_STDERR` | Flag: fail a test run that writes unexpected stderr (on by default in `pr-check` test steps). |
| `TAXHARNESS_FORMAL_WORKERS` | Worker processes for the state and export formal checks. |
| `TAXHARNESS_FORMAL_CHECK_TIMEOUT_MS` | Time limit for each check in `run-formal-z3.ts` (default `600000`; `0` disables it). |
| `TAXHARNESS_PROOF_CACHE` | `read-write` or `write-only` reuse of finished Z3 proofs (off by default; see [formal/README.md](formal/README.md)). |
| `TAXHARNESS_Z3_WORKERS` | Proof processes in `check-tax.py` (default: CPU count, at most 8). |
| `TAXHARNESS_Z3_TIMEOUT_MS` | Solver budget per proof (default `180000`). |
| `TAXHARNESS_Z3_MUTANT_TIMEOUT_MS` | Solver budget per mutant without its own limit (default `60000`). |
| `TAXHARNESS_Z3_FAST_PATH_MS` | Budget for the first single-solver attempt before the fallback strategies (default `200`; `0` skips it). |
| `TAXHARNESS_Z3_RACE_THREADS` | Fallback strategies raced at once, up to 3. With more than one proof worker the default is 1, which tries them in turn. |
| `TAXHARNESS_Z3_RETRY_TIMEOUT_MS` | Diagnostic retry budget for a timed-out proof. Keep it at `0` (default): a retried proof still fails the check. |

If a proof times out, `check-tax.py` prints that task last and names it as `[task <name>]`. Split the proof into smaller domains or clauses (see `CLIFF_CUTS` in `formal/z3/state_cliffs.py`) instead of raising the budget.

## Engineering & Tax-Law Rules

All contributions must follow [AGENTS.md](AGENTS.md) and [SECURITY.md](SECURITY.md):

1. **Zero LLM tax arithmetic:** Sum cents deterministically with `sumSafeCents` in `src/tax/`; never let an LLM compute tax figures.
2. **No regex PDF form parsers:** Structured files (CSV, XLS/XLSX, TXF, JSON) use deterministic parsers in `src/parsers/`. Unstructured PDFs/images go through the calling MCP agent.
3. **Legibility-only escalation:** Ask `needs_escalation` about document legibility only, never tax-law interpretation.
4. **Authoritative tax parameters:** Copy new tax-year parameters directly from IRS Revenue Procedures; never derive Single or MFS values from MFJ.
5. **Warnings vs. invariants:** Put advisory or filing warnings in `warnings`, never `invariants` (`make golden` requires empty `invariants`).
6. **Property tests for every fix:** Turn every bug fix or tax-law change into an observable-behavior property test in `tests/**/properties*.test.ts` using independent oracles (`tests/helpers/property-harness.ts`). Never mirror `src/` formulas, use `vi.mock`, or test behavior via `readFileSync("src/...")`. Name test files by domain, not wave/PR.
7. **Formal checks & anchors:** Check `formal/**/check-*.ts` and `formal/z3/anchor_definitions.py` before renaming anchored tax, export, workspace, or pipeline helpers.

## Contributing Anonymized Fixtures

- **Never commit real private data:** No real names, SSNs, EINs, addresses, account numbers, employer/broker names, or files under `data/private/`.
- **Scrub & synthesize:** Replace names with fictional placeholders (`Jane Doe`), IDs with synthetic patterns (`000-00-0000`, `12-3456789`, `XXXX-1234`), and preserve column headers/structure while adjusting dollar amounts.
- **Add a domain-named test:** Add a test under `tests/` verifying the parsed output against the synthetic fixture.
