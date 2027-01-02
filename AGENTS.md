# TaxHarness

Local-first integer-cent US tax engine (`src/tax/`) with deterministic structured imports (`src/parsers/`), agent-supplied transcriptions (`src/ai/`, `src/pipeline/`), local stdio/HTTP MCP (`src/mcp/`), and a local Review & Export Workbench (`src/ui/`, `src/server/local-server.ts`).

## Architecture & Tax-Law Rules
- **No LLM arithmetic:** Sum cents deterministically with `sumSafeCents`; copy tax-year parameters directly from IRS Revenue Procedures (never derive Single or MFS values from MFJ).
- **Privacy boundary:** Never log, store, or commit private taxpayer data or credentials. Manual calculations, structured imports, and local MCP make zero network calls. Never call an external model from TaxHarness.
- **Readiness:** Put advisory/filing warnings in `warnings`, never `invariants` (`make golden` requires empty `invariants`).

## Code & Testing Rules
- **Zero-comment & filesize gates:** `make lint-comments` forbids new comments in `src/`, `scripts/`, `tests/`; `make lint-filesize` enforces 400 lines on `src/` & `.py` (350 `scripts/`, 600 `tests/`, `formal/`, CSS). Split first (`make lint-filesize-near`), never compress to fit.
- **Property tests:** Require a minimal failing repro before bug fixes, then turn every bug fix or tax-law change into an observable-behavior property test in `tests/**/properties*.test.ts` with independent oracles. Never mirror `src/`, use `vi.mock`, or test via `readFileSync("src/...")`.
- **Verification:** Use Bun. Run `make format`, then `make check-fast` (`TAXHARNESS_CHECK_KEEP_GOING=1` shows all failures), then `bunx vitest run --maxWorkers=2 --reporter=dot ...`, and `make verify-all` before finishing. Check `make anchored-files` & `formal/z3/anchor_definitions.py` before editing anchored helpers.
- **Proactive DevEx fixes:** When a repo script, worktree helper, CI flake, weight file, or harness gate slows down or blocks agents, open a dedicated fix PR immediately instead of working around it.
