---
name: project-goals
description: Measure TaxHarness subsystem success, inspect ceilings vs. missing targets, and decide which metrics a change must move. Use before planning features, perf, or research.
---

# TaxHarness Project Goals & Success Metrics

## Dual North Star
1. **Zero silent tax errors or false-ready returns** across Federal Form 1040 and all 50 states + DC.
2. **Frictionless agent-driven MCP filing** — local stdio MCP Code Mode (`src/mcp/`) is primary UI; ergonomics, discovery, schema/token efficiency, and clean-agent reliability rank beside tax accuracy.

## Subsystem Scorecard (Bun 1.5.0, 20 Warm Iterations)

| Subsystem | Measured Baseline / Current Gate | Target / Missing Target |
| :--- | :--- | :--- |
| **Federal & Shared Kernels** (`src/tax/`, `formal/`) | `20,171/20,171` Z3-replay kills across `139/139` anchored modules + `17/17` state anchors (`0` probe ceilings, `0` surviving, `0` anchor-only); `STATE_PENDING_CEILING_RELS` locked empty (#624); `make golden`: `0` `invariants`. | `0` regressions; keep `STATE_PENDING_ANCHORS` empty and gate each new shared state anchor with Z3 replay and mutation checks in the same PR. |
| **State Parity & 2026** (`src/tax/states/`, `scripts/verify/evidence-matrix-readiness.ts`) | `51` jurisdictions (`42` holdouts); covered profiles: `0` PolicyEngine-US diffs; TaxCalcBench TY2025 replay `50/50` households, `820/820` corrected cells; TY2026 blocking provisional params: `5` (3 states: `ID`, `MD`, `OR`; `AR`+`CA` confirmed #634). | Preserve replay (`scripts/eval/taxcalcbench/run-tcb.ts`); blocking params `0` before filing season. |
| **MCP Server** (`src/mcp/`, `src/workspace/`, `src/pipeline/`) | Full `tools/list` `29,995 B` (`38` tools); Compact `tools/list` `2,152 B` (`3` tools). 7-call `folder_to_filed` payload: `17,028 B` (`filing_plan` `4,263–4,517 B`, `receipts` `1,756 B`, `-82.6%` vs includeAll). MCP call p50/p95: `22.9 / 190.5 ms`; 7-call workflow p50/p95: `290.1 / 309.1 ms`. Smoke (`scripts/dev/test-mcp-live.ts`), parity (`scripts/dev/replay-parity.ts`), E2E (`tests/pipeline/properties-household-e2e-benchmark.test.ts`). | Full `tools/list <= 32 KB`; Compact `tools/list <= 2,200 B`. 7-call `folder_to_filed <= 20 KB` (`filing_plan <= 6 KB`, filtered `receipts` `-70%`). Tool call `p95 <= 225 ms`; 7-call workflow `p95 <= 400 ms`. `0` dead-end `taxharness_tool_search` queries for modeled tax concepts/forms; self-describing schema docs for non-obvious statutory input units/rules. |
| **Code-Mode Sandbox** (`src/mcp/sandbox/`) | `52/52` isolation checks pass (`0` bypasses); worker-path stack (`256 KB`), memory (`128 MB`), timeout (`30 s`), call (`100`), and result (`256 KB`) limits enforced with clean recovery; 5-tool read-only chain wire reduction `-87.4%` inline (`32.6 KB -> 4.1 KB`) / `-89.3%` workspace (`27.4 KB -> 2.9 KB`), `5 -> 1` round trips. Known gap: at `256 KB`, deep native recursion (`JSON.stringify`/`JSON.parse`, parser nesting, `toString`, `flat`) still aborts the WASM instance and returns `Script failed.`; the next call succeeds. | `0` sandbox bypasses or WASM aborts; worker-path limit enforcement verified on every limit; `>= 80%` wire-byte reduction on multi-tool read-only chains; Code-Mode blind workflow `0` outer MCP errors and `<= 125 KB/sc`. |
| **Clean Agent E2E** (`src/mcp/`, `skills/`) | 50-scenario eval (W1–10, no repo, Code Mode MCP + `skills/` + `docs/MCP.md`, `gemini-helium` med): `50/50` (`100%`), exact oracle math, `45` states (`42/42` income-tax), `65+` forms; W8 `12.6` calls/sc, `2/63` err, `119.3 KB`; W9 `15.0`, `1/75`, `127.5 KB`; W10 `12.2`, `1/61`, `116.1 KB`; p50/p95 W1 `5.7/15.8`, W8–10 `4.9–7.4/32.8–39.4` KB. | Preserve `100%` per-wave (`5/5`, `50/50` total), exact math; err `<= 3.5%`; `<= 25` calls/sc; wire `<= 175 KB`/sc; p50 `<= 10 KB`, W1 p95 `<= 16 KB`. |
| **Exports & Packets** (`src/export/`) | 2025 AcroForms: `64` federal + `77` state templates in `38` jurisdictions (`make verify-export-gates`, `make audit-pdf-visuals`). TY2026 state AcroForms: `23` templates in `10` jurisdictions (`AR`, `AZ`, `IN`, `KS`, `MD`, `MN`, `MT`, `NJ`, `VA`, `WI`), gated in `src/export/acroform-years.ts`. | `>= 38` verified TY2026 state AcroForms before unlocking `2026` in `src/export/acroform-years.ts`. |
| **Engine & Pipeline Performance** (`src/tax/`, `src/pipeline/`) | `5,000`-lot multi-state recalc `< 5,000 ms` (`tests/tax/properties-large-return-perf.test.ts`); matcher `<= 32N` work + `4,000` lots `< 1,500 ms` (`tests/pipeline/properties-same-amount-scaling.test.ts`); 10-doc ingest + full packet (commit `4ac90436`, official 2025 federal + NC AcroForms, 20 warm iters after 3 warmup): Variant A (5 CSV, 2 XLSX, 2 TXF, 1 carryforward JSON; 240 lots, 53 PDF pages) ingest p95 `71.5–82.9 ms`, combined p95 `2.16–3.19 s`; Variant B (4 files + 6 `submit_extraction` transcriptions; 90 lots, 40 PDF pages) ingest p95 `99.3–115.1 ms`, combined p95 `1.43–2.53 s`; warm combined p95 `1.4–3.2 s` (`ingest p95 72–115 ms`). | Keep deterministic `O(N)` bounds + wall-clock limits. 10-doc ingest + packet (240 lots) combined p95 `<= 5,000 ms` (ingest p95 `<= 250 ms`). |
| **Browser Workbench** (`src/ui/`) | Cold-entry `< 100 KB` gzip JS / `< 10 KB` CSS; Workspace `< 355 KB` gzip (`< 1,190 KB` raw); dynamic JS `< 1.67 MB` gzip (`scripts/verify/check-bundle-budget.ts`); headless `make e2e`. | Stay under all ceilings; never raise cold-entry budgets for non-review features. |
| **Engineering & CI** (`.github/workflows/ci.yml`, `scripts/verify/`) | `ubuntu-24.04-arm` runners (#620), hourly `main` CI (#608), custom path-filtered CodeQL (#609), `pr-plan` pre-flight lane gating (#611); `make check-fast`: `7.10 s` (15 checks incl. `lint-wall-clock`); last 15 PR CI p50/p95: `7.90 / 12.67 min` (non-tax `3.3–3.5 m`, state `5.2–6.7 m`, federal+Z3+mutation `7.6–12.7 m`); `AGENTS.md <= 2,500` B; zero-comment/wall-clock/filesize gates. `Protect main` (`30374777`) sets `strict_required_status_checks_policy: true` (GitHub restricts `merge_queue` to org repos). | `make check-fast <= 15 s`; PR CI `p50 <= 10 min`, `p95 <= 15 min`. Keep `on.merge_group` in `.github/workflows/ci.yml`. |

## State parity benchmark

TaxCalcBench TY2025 (`column-tax/tax-calc-bench` at `69907a4a`) replayed offline transcriptions of 214 current-year PDFs, 50 households.

- Corrected key (22 rows, Pramaana Labs MIT ledger, 0 TaxHarness-only rows): 50/50 households, 820/820 cells (100.0%).
- Raw XML: 44/50 households, 798/820 cells (97.3%); US/IL/CA 10/10. Ledger & Column Tax README document 6 XML errors (3 NY, 3 VA).
- Questionnaire-only (`--no-pdf`): 2/50 households, 324/820 corrected (39.5%), 327/820 raw (39.9%).

## How to Use
- Every feature PR must state its row and prove zero regression on hard ceilings.
- Never invent a target; if a row says **MISSING TARGET**, run the listed baseline first via `.agents/skills/empirical-research/SKILL.md`.
