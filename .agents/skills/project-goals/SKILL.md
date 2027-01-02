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
|**Federal & Shared Kernels** (`src/tax/`, `formal/`)|22,371/22,371 Z3-replay kills across 150/150 anchored modules + 27/27 state anchors (177/177 total; 0 probe ceilings/surviving/anchor-only); `TRANSITIVE_IMPORT_ALLOWLIST` empty (`MAX_TRANSITIVE_IMPORT_ALLOWLIST = 0`); `STATE_PENDING_CEILING_RELS` locked empty (#624); `make golden`: 0 `invariants`.|0 regressions; `STATE_PENDING_ANCHORS` empty; new shared state anchors gated by Z3 replay + mutation checks in same PR.|
|**State Parity & 2026** (`src/tax/states/`, `scripts/verify/evidence-matrix-readiness.ts`)|51 jurisdictions (42 holdouts); 0 PolicyEngine-US profile diffs; TaxCalcBench TY2025 replay 50/50 households, 820/820 corrected cells; TY2026 blocking provisional params 6 (`DC`, `ID`, `MI`, `OR`; 8 confirmed).|Keep replay (`scripts/eval/taxcalcbench/run-tcb.ts`); blocking params 0 pre-filing season.|
|**MCP Server** (`src/mcp/`)|Full `tools/list` 29,995 B/38 tools; Compact 2,152 B/3 tools. 7-call `folder_to_filed` payload 17,028 B (`filing_plan` 4,263–4,517 B, `receipts` 1,756 B, `-82.6%` vs includeAll). MCP call p50/p95 22.9/190.5 ms; 7-call workflow 290.1/309.1 ms.|Full `tools/list <= 32 KB`; Compact <= 2,200 B; 7-call folder_to_filed <= 20 KB (filing_plan <= 6 KB, filtered `receipts` `-70%`); tool call p95 <= 225 ms; workflow p95 <= 400 ms; 0 dead-end `taxharness_tool_search` queries for modeled concepts/forms; self-describing schema docs for non-obvious statutory units/rules.|
|**Code-Mode Sandbox** (`src/mcp/sandbox/`)|52/52 isolation checks (0 bypasses); worker-path limits enforced, clean recovery: 128 KB stack, memory 128 MB, timeout 30 s, call 100, result 256 KB; 5-tool read-only wire `-87.4%` inline (`32.6->4.1 KB`) / `-89.3%` workspace (`27.4->2.9 KB`), `5->1` round trips. Gap: deep native recursion (`JSON.stringify`/`JSON.parse`, parser nesting, `toString`, `flat`) aborts WASM (`Script failed.`); next call succeeds.|0 sandbox bypasses or WASM aborts; worker-path limits verified for all; >= 80% wire-byte reduction on multi-tool read-only chains; Code-Mode blind workflow 0 outer MCP errors and <= 125 KB/sc.|
|**Clean Agent E2E** (`src/mcp/`, `skills/`)|50-scenario eval (W1–10, no repo, Code Mode MCP + `skills/` + `docs/MCP.md`, `gemini-helium` med): 50/50 (100%), exact oracle math, 45 states (42/42 income-tax), 65+ forms; W8 12.6 calls/sc, 2/63 err, 119.3 KB; W9 15.0, 1/75, 127.5 KB; W10 12.2, 1/61, 116.1 KB; p50/p95 W1 5.7/15.8, W8–10 4.9–7.4/32.8–39.4 KB.|Preserve 100% per-wave (5/5, 50/50 total), exact math; err <= 3.5%; <= 25 calls/sc; wire <= 175 KB/sc; p50 <= 10 KB, W1 p95 <= 16 KB.|
|**Exports & Packets** (`src/export/`)|2025 AcroForms: 64 federal + 77 state templates, 38 jurisdictions (`make verify-export-gates`, `make audit-pdf-visuals`). TY2026 AcroForms: 54 federal + 40 official state templates (plus 4 amendments), 20 jurisdictions (`AR`, `AZ`, `DE`, `GA`, `HI`, `IA`, `IN`, `KS`, `MD`, `MI`, `MN`, `MO`, `MT`, `NE`, `NJ`, `OH`, `OK`, `OR`, `VA`, `WI`), gated in `src/export/acroform-years.ts`.|>= 38 verified TY2026 state AcroForms before unlocking 2026.|
|**Engine & Pipeline Performance** (`src/tax/`, `src/pipeline/`)|5,000-lot multi-state recalc < 5,000 ms; matcher <= 32N + 4,000 lots < 1,500 ms; 10-doc ingest + full packet (`4ac90436`, 2025 federal + NC AcroForms, 20 warm iters/3 warmup): Variant A (5 CSV, 2 XLSX, 2 TXF, 1 carryforward JSON; 240 lots, 53 PDF pages) ingest p95 71.5–82.9 ms, combined 2.16–3.19 s; Variant B (4 files + 6 `submit_extraction` transcriptions; 90 lots, 40 PDF pages) ingest p95 99.3–115.1 ms, combined 1.43–2.53 s; warm combined 1.4–3.2 s (ingest 72–115 ms).|Keep deterministic `O(N)` bounds + wall-clock limits; 10-doc ingest + packet (240 lots) combined p95 <= 5,000 ms, ingest p95 <= 250 ms.|
|**Browser Workbench** (`src/ui/`)|Cold-entry < 100 KB gzip JS / < 10 KB CSS; Workspace < 355 KB gzip (< 1,190 KB raw); dynamic JS < 1.67 MB gzip; headless `make e2e`.|Stay under all ceilings; never raise cold-entry budgets for non-review features.|
|**Engineering & CI** (`.github/workflows/ci.yml`, `scripts/verify/`)|`ubuntu-24.04-arm` runners (#620), hourly `main` CI (#608), path-filtered CodeQL (#609), `pr-plan` pre-flight lane (#611); `make check-fast` 7.10 s (15 checks incl. `lint-wall-clock`); last 15 PR CI p50/p95 7.90/12.67 min (non-tax 3.3–3.5 m, state 5.2–6.7 m, federal+Z3+mutation 7.6–12.7 m); AGENTS.md <= 2,500 B; zero-comment/wall-clock/filesize gates. `Protect main` (30374777) sets `strict_required_status_checks_policy: true` (merge_queue is org-only).|make check-fast <= 15 s; PR CI p50 <= 10 min, p95 <= 15 min. Keep `on.merge_group` in CI yml.|

## State parity benchmark

TaxCalcBench TY2025 (`column-tax/tax-calc-bench` @ `69907a4a`), offline replay: 214 current-year PDFs, 50 households:

- Corrected key (22 rows, Pramaana Labs MIT ledger, 0 TaxHarness-only): 50/50 households, 820/820 cells (100.0%).
- Raw XML: 44/50 households, 798/820 cells (97.3%); US/IL/CA 10/10; README lists 6 XML errors (3 NY, 3 VA).
- Questionnaire-only (`--no-pdf`): 2/50 households, 324/820 corrected (39.5%), 327/820 raw (39.9%).

## How to Use
- Every feature PR states its row and proves zero regression on hard ceilings.
- Never invent a target; if a row says **MISSING TARGET**, run listed baseline first via `.agents/skills/empirical-research/SKILL.md`.
