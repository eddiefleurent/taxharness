---
name: project-goals
description: Measure success for TaxHarness and each major subsystem, inspect hard ceilings vs. missing targets, and decide which metrics a proposed change must move. Use before planning features, perf work, or research experiments.
---

# TaxHarness Project Goals & Success Metrics

## Dual North Star
1. **Zero silent tax errors or false-ready returns** across Federal Form 1040 and all 50 states + DC.
2. **Frictionless agent-driven MCP filing** — local stdio MCP Code Mode (`src/mcp/`) is the primary user interface; improving MCP ergonomics, discovery, schema/token efficiency, and clean-agent workflow reliability is a top-level goal alongside tax accuracy.

## Subsystem Scorecard (Baselines: Bun 1.5.0, 20 Warm Iterations)

| Subsystem | Measured Baseline / Current Gate | Target / Missing Target |
| :--- | :--- | :--- |
| **Federal & Shared Kernels** (`src/tax/`, `formal/`) | `17,116/17,116` Z3-replay mutant kills across `136/136` anchored modules (`0` probe ceilings, `0` surviving, `0` anchor-only); `make golden` requires `0` `invariants`. | `0` regressions; graduate shared multi-state kernels (OSTC, PTET, `src/tax/states/part-year-methods.ts`, 16 state anchors in `formal/mutation/coverage-manifest.ts`) to same-PR Z3 + mutation gating. |
| **State Parity & 2026 Readiness** (`src/tax/states/`, `scripts/verify/evidence-matrix-readiness.ts`) | `51` jurisdictions calculated (`42` holdouts); `0` PolicyEngine-US discrepancies on covered profiles; TaxCalcBench TY2025 offline replay (see below) matched 50/50 households and 820/820 corrected cells; TY2026 blocking provisional params: `9` across 5 states (`src/tax/states/provisional-params.ts`). | Preserve corrected replay accuracy (`scripts/eval/taxcalcbench/run-tcb.ts`). TY2026 blocking provisional params: `0` before filing season. |
| **MCP Server — Primary Surface** (`src/mcp/`, `src/workspace/`, `src/pipeline/`) | Full `tools/list`: `30,039 B` (`38` tools); Compact Code Mode `tools/list`: `2,169 B` (`3` tools). Synthetic 7-call `folder_to_filed` response payload: `33,225 B` (`filing_plan` `20,814 B`, `receipts` `27,261 B`). Warm MCP tool call p50/p95: `22.9 / 190.5 ms`; 7-call workflow p50/p95: `290.1 / 309.1 ms`. Live smoke (`scripts/dev/test-mcp-live.ts`), parity (`scripts/dev/replay-parity.ts`), E2E (`tests/pipeline/properties-household-e2e-benchmark.test.ts`). | Full `tools/list <= 32 KB`; Compact Code Mode `tools/list <= 2,200 B`. 7-call `folder_to_filed <= 20 KB` (`filing_plan <= 6 KB`, filtered `receipts` `-70%`). Warm tool call `p95 <= 225 ms`; 7-call workflow `p95 <= 400 ms`. |
| **Unpoisoned ("Clean") Client-Agent E2E Filing Eval** (`src/mcp/`, `skills/`) | 5-scenario synthetic clean-agent benchmark on `4ac90436` (zero repo access, default Code Mode stdio MCP + `skills/` + `docs/MCP.md`, 5 scenarios: NY brokerage/wash-sales, CA MFJ/Sch C, CA→OR part-year/1095-A/HSA, filed 1040 second-opinion cross-check, K-1/RSU/1099-DA/1040-X): `5/5` (`100%`) E2E completion & exact oracle math; `120` calls (`24.0`/scenario, down from `33.4`); `4/120` (`3.33%`) error rate (`4/5` scenarios at `0` errors); `838,568 B` total wire bytes (`167.7 KB`/scenario, `-35.5%` vs Run 1; p50/p95 `5.7 / 15.8 KB`; `template` `-60.9%`, `filing_plan` max `-48.3%`, `receipts` `-89.4%`); cold-CLI latency p50/p95 `222.5 / 410.8 ms`. | Preserve `5/5` (`100%`) E2E completion and `5/5` exact oracle math; keep error rate `<= 3.5%`, mean calls `<= 25`/scenario, and mean wire response bytes `<= 175 KB`/scenario (`p95 <= 16 KB`). |
| **Exports & Official Packets** (`src/export/`) | 2025 official AcroForms: `63` federal + `77` state templates across `38` jurisdictions (`make verify-export-gates`, `make audit-pdf-visuals`). TY2026 official state AcroForms: `13` templates across `6` jurisdictions in manifest (`AZ`, `KS`, `MN`, `NJ`, `VA`, `WI`), gated in `src/export/acroform-years.ts`. | `>= 38` verified TY2026 official state AcroForms before unlocking `2026` in `src/export/acroform-years.ts`. |
| **Engine & Pipeline Performance** (`src/tax/`, `src/pipeline/`) | `5,000`-lot multi-state recalc `< 5,000 ms` (`tests/tax/properties-large-return-perf.test.ts`); matcher `<= 32N` work + `4,000` lots `< 1,500 ms` (`tests/pipeline/properties-same-amount-scaling.test.ts`). | Keep deterministic work bounds (`O(N)`) alongside wall-clock limits. **MISSING TARGET:** 10-document ingest + full PDF packet build p95 latency → *baseline:* benchmark offline. |
| **Local Browser Workbench** (`src/ui/`) | Cold-entry `< 100 KB` gzip JS / `< 10 KB` CSS; Workspace `< 355 KB` gzip (`< 1,190 KB` raw); dynamic JS `< 1.67 MB` gzip (`scripts/verify/check-bundle-budget.ts`); headless `make e2e`. | Stay under all bundle ceilings; never raise cold-entry budgets for non-review features. |
| **Engineering & CI Velocity** (`.github/workflows/ci.yml`, `scripts/verify/`) | `make check-fast`: `7.10 s` (15 checks including `lint-wall-clock`); last 15 PR CI runs p50/p95: `7.90 / 12.67 min` (non-tax `3.3–3.5 m`, state-tax `5.2–6.7 m`, federal + Z3 + mutation `7.6–12.7 m`); `AGENTS.md <= 2,500` B; zero-comment, wall-clock, and filesize gates. GitHub `Protect main` (`30374777`) enforces `strict_required_status_checks_policy: true` (personal repos cannot enable native `merge_queue`, which GitHub restricts to org repos). | `make check-fast <= 15 s`; PR CI `p50 <= 10 min`, `p95 <= 15 min`. Keep `on.merge_group` wired in `.github/workflows/ci.yml` for future org migration. |

## State parity benchmark

TaxCalcBench TY2025 (`column-tax/tax-calc-bench` at `69907a4a`) replayed offline transcriptions of all 214 current-year PDFs across 50 households.

- Corrected key (22 rows from Pramaana Labs’ independent MIT ledger, zero TaxHarness-only rows) matched 50/50 households and 820/820 cells (100.0% exact), with zero unavailable or discrepant cells.
- Raw published XML matched 44/50 households and 798/820 cells (97.3% exact). US, IL and CA each matched 10/10 (100.0%). The ledger and Column Tax README document the six upstream XML errors (3 NY, 3 VA).
- Questionnaire-only baseline (`--no-pdf`) matched 2/50 households on both keys, 324/820 corrected cells (39.5%) and 327/820 raw (39.9%).

## How to Use This Scorecard
- Every feature PR must state which row above it improves and prove zero regression on hard ceilings.
- Never invent a target in a PR; if a row says **MISSING TARGET**, run the listed baseline measurement first via `.agents/skills/empirical-research/SKILL.md`.
