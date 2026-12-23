# TaxHarness

Local-first integer-cent US tax engine (`src/tax/`) with deterministic structured imports (`src/parsers/`), optional BYOK OpenRouter PDF extraction (`src/ai/`, `src/pipeline/`), local stdio/HTTP MCP (`src/mcp/`), and a local Review & Export Workbench (`src/ui/`, `src/server/local-server.ts`).

## Architecture & Tax-Law Rules
- **No LLM arithmetic:** Sum cents deterministically with `sumSafeCents`; copy tax-year parameters directly from IRS Revenue Procedures (never derive Single or MFS values from MFJ).
- **No regex PDF form parsers:** Parse structured files (CSV, XLS/XLSX, TXF, JSON) deterministically; route unstructured PDFs/images to optional BYOK OpenRouter extraction (`provider.zdr: true`) or the calling MCP agent.
- **Legibility-only escalation:** Ask `needs_escalation` about document legibility only, never tax-law interpretation.
- **Privacy boundary:** Never log, store, or commit private taxpayer data or credentials. Manual calculations, structured imports, and local MCP make zero network calls unless `useByokAi: true` (or UI consent) is explicitly enabled with `OPENROUTER_API_KEY`.
- **Readiness:** Put advisory/filing warnings in `warnings`, never `invariants` (`make golden` requires empty `invariants`).

## Code & Testing Rules
- **Zero-comment & filesize gates:** `make lint-comments` forbids new comments under `src/`, `scripts/`, and `tests/`; `make lint-filesize` enforces a 400-line ceiling on `src/` and `.py` files (350 for `scripts/`, 600 for `tests/`, `formal/`, and CSS).
- **Property tests:** Turn every bug fix or tax-law change into an observable-behavior property test in `tests/**/properties*.test.ts` using independent oracles — never mirror `src/` formulas, use `vi.mock`, or test behavior via `readFileSync("src/...")`.
- **Verification commands:** Use Bun (`bun install` / `bun run`). Run `make check-fast` + targeted `bunx vitest run --maxWorkers=2 ...` while iterating, and `make verify-all` before finishing on `main`. Check `formal/z3/anchor_definitions.py` before renaming anchored tax helpers.
