---
name: project-goals
description: Measure subsystem success vs. ceilings/targets and decide which metrics a change must move. Use before planning features, perf, or research.
---

# TaxHarness Project Goals & Success Metrics

## Dual North Star
1. **Zero silent tax errors or false-ready returns** across Federal Form 1040 and all 50 states + DC.
2. **Frictionless agent-driven MCP filing** — local stdio MCP Code Mode (`src/mcp/`) is primary UI; ergonomics, discovery, token efficiency, and clean-agent reliability rival accuracy.

## Subsystem Scorecard (Bun 1.5.0, 20 Warm Iterations)

|Subsystem|Measured Baseline / Current Gate|Target / Missing Target|
|:---|:---|:---|
|**Federal & Shared Kernels** (`src/tax/`, `formal/`)|24,659/24,659 Z3-certified kills, 196 targets (167 anchored; 0 ast-check/allowlisted/surviving); `TRANSITIVE_IMPORT_ALLOWLIST` empty; `STATE_PENDING_CEILING_RELS` empty (#624); `make golden`: 0 `invariants`.|0 regressions; `STATE_PENDING_ANCHORS` empty; new anchors Z3-replayed.|
|**Formal Pilots** (`formal/pipeline/`, `tests/workspace/`)|Pilot #1 (#1121): crash-recovery BFS (4,560 states) + real-FS trace replay (`<= 5.0s`). Pilot #2 (#1125+#1150): `check-return-merge.ts` algebra (`1,094` cases, `<= 2.0s`).|Keep Pilot #1 `<= 5.0s`, Pilot #2 `<= 2.0s`; 0 counterexamples.|
|**State Parity & 2026** (`src/tax/states/`, `scripts/verify/evidence-matrix-readiness.ts`)|51 jurisdictions (42 holdouts; 215 fixtures, 55 TY2026 / 17 states); 0 PolicyEngine-US diffs; TaxCalcBench TY2025 50/50, 820/820 corrected; TY2026 blocking provisional params 2 (`DC`, `ID`; 12 confirmed).|Keep replay (`scripts/eval/taxcalcbench/run-tcb.ts`); blocking params 0 pre-filing.|
|**MCP Server** (`src/mcp/`)|Full `tools/list` 29,995 B/38 tools; Compact 2,152 B/3 tools; `taxharness_scenario_plan` shipped (#1129). 7-call `folder_to_filed` 17,028 B (`filing_plan` 4.3–4.5 KB, `receipts` 1,756 B, `-82.6%`). Call p50/p95 22.9/190.5 ms; 7-call 290.1/309.1 ms.|Full <= 32 KB; Compact <= 2,200 B; 7-call <= 20 KB (`filing_plan` <= 6 KB); call p95 <= 225 ms; workflow p95 <= 400 ms; 0 dead-end searches.|
|**Code-Mode Sandbox** (`src/mcp/sandbox/`)|52/52 isolation (0 bypasses); 0 native WASM stack aborts (#1136); 128 KB stack, 128 MB mem, 30 s timeout, 100 calls, 256 KB result; 5-tool read-only wire `-87.4%` inline / `-89.3%` workspace, `5->1` trips.|0 bypasses or WASM aborts; >= 80% wire cut; blind workflow 0 outer errors, <= 125 KB/sc.|
|**Clean Agent E2E** (`src/mcp/`, `skills/`)|50-scenario eval (W1–10, Code Mode + `skills/` + `docs/MCP.md`, `gemini-helium` med): 50/50 (100%), exact math, 45 states (42/42 income-tax), 65+ forms; W8–10 12.2–15.0 calls/sc, 1–2 err, 116–128 KB.|100% (5/5, 50/50), exact math; err <= 3.5%; <= 25 calls/sc; wire <= 175 KB/sc; p50 <= 10 KB, W1 p95 <= 16 KB.|
|**Exports & Packets** (`src/export/`)|2025 AcroForms: 64 federal + 77 state, 38 jurisdictions (`make verify-export-gates`, `make audit-pdf-visuals`). TY2026: 105 pinned SHA-256 PDFs (`scripts/dev/forms-2026.sha256`, #1148: 56 fed, 49 state, 22 states); `SUPPORTED_ACROFORM_YEARS` `[2025]`.|>= 38 verified TY2026 state AcroForms before unlocking 2026.|
|**Engine & Pipeline Performance** (`src/tax/`, `src/pipeline/`)|5,000-lot recalc < 5 s; matcher <= 32N+4k lots < 1.5 s; 10-doc ingest + packet (2025 fed+NC): Var A (240 lots, 53 pp) ingest p95 71.5–82.9 ms, total 2.16–3.19 s; Var B (90 lots, 40 pp) p95 99.3–115.1 ms, total 1.43–2.53 s.|Keep `O(N)` bounds; 10-doc (240 lots) total p95 <= 5 s, ingest p95 <= 250 ms.|
|**Browser Workbench** (`src/ui/`)|Cold-entry < 100 KB gzip JS / < 10 KB CSS; Workspace < 355 KB gzip (< 1,190 KB raw); dynamic JS < 1.67 MB gzip; `make e2e`.|Stay under all ceilings; never raise cold-entry budgets for non-review features.|
|**Engineering & CI** (`.github/workflows/ci.yml`, `scripts/verify/`)|`ubuntu-24.04-arm` (#620), hourly `main` (#608), path-filtered CodeQL (#609), `pr-plan` (#611); `make check-fast` 7.10 s (15 checks); PR CI p50/p95 7.90/12.67 m; AGENTS.md <= 2,500 B; zero-comment/wall-clock/filesize gates; `Protect main` (30374777).|check-fast <= 15 s; PR CI p50 <= 10 m, p95 <= 15 m; keep `on.merge_group`.|

## State parity benchmark

TaxCalcBench TY2025 (`column-tax/tax-calc-bench` @ `69907a4a`), offline replay: 214 current-year PDFs, 50 households:

- Corrected key (22 rows, Pramaana Labs MIT ledger, 0 TaxHarness-only): 50/50 households, 820/820 cells (100.0%).
- Raw XML: 44/50 households, 798/820 cells (97.3%); US/IL/CA 10/10; README lists 6 XML errors (3 NY, 3 VA).
- Questionnaire-only (`--no-pdf`): 2/50 households, 324/820 corrected (39.5%), 327/820 raw (39.9%).

## How to Use
- Every feature PR states its row and proves zero regression on hard ceilings.
- Never invent a target; if a row says **MISSING TARGET**, run listed baseline first via `.agents/skills/empirical-research/SKILL.md`.
