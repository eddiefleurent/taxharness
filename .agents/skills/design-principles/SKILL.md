---
name: design-principles
description: Resolve architectural, tax-law, MCP, verification, and UI tradeoffs in TaxHarness using the project's concrete priority order. Use whenever two good goals conflict during design, implementation, or review.
---

# TaxHarness Design Principles

When two good things conflict in TaxHarness, the higher-priority principle wins.

## 1. Zero Silent Tax Errors Over User Convenience (Fail Closed on Filing, Never on Calculation)
- Always compute the return and allow transfer sheets and workpapers with explicit `warnings` (never `invariants`, which `make golden` requires empty).
- Block `"ready"` filing status and official AcroForm PDF packet export whenever a rule is provisional, a required supporting form is unmapped, or an extracted record is ambiguous or conflicting—until resolved or explicitly confirmed by the user.
- **Examples in this repo:**
  - `src/tax/scope-fences.ts` blocks official filing readiness on incomplete Form 8863/8962/EIC details, MFS itemizing ambiguity, and unmapped `SUPPORTING_FORMS` while still returning computed numbers.
  - `src/tax/states/provisional-params.ts` separates confirmed vs. blocking 2026 state parameters (`6` blocking across `DC`, `ID`, `MI`, `OR`).
  - `src/mcp/submit/owner.ts` flags uncertain MFJ owners for review rather than silently guessing primary vs. spouse.
  - `src/export/acroform-years.ts` keeps 2026 official PDF packets gated until final templates pass fill-and-readback verification, while allowing 2026 transfer sheets and calculation worksheets.

## 2. Deterministic Integer-Cent Engine Over LLM Arithmetic or Regex Shortcuts
- Compute every dollar and cent deterministically in `src/tax/` with `sumSafeCents` (`src/tax/core/money.ts`). Copy tax-year parameters verbatim from IRS Revenue Procedures; never derive Single or MFS values from MFJ.
- Parse structured files (CSV, XLS/XLSX, TXF, JSON) deterministically in `src/parsers/`; route unstructured PDFs and images to the calling MCP agent with legibility-only `needs_escalation` (never ask the model to interpret tax law).
- Extraction schemas in `src/ai/` never invent defaults (`null` for blank, `0` only for a printed zero; enforced by `tests/infra/structural-invariants.test.ts`).

## 3. Engine & MCP Code Mode First Over Workbench UI Parity
- **MCP Code Mode (`compact`, default in `src/mcp/tool-discovery.ts`)** is the primary interaction model: expose 3 meta-tools (`taxharness_tool_search`, `taxharness_tool_call`, `taxharness_code_execute`, ~2.2 KB) instead of loading all 38 schemas (~30 KB). Run read-only inspection, chaining, and filtering inside `taxharness_code_execute` so large payloads (`filing_plan`, `receipts`) never bloat context; route mutations and writes through `taxharness_tool_call`.
- **Tool Description & Clean-Agent Ergonomics:** Optimize MCP tool descriptions, parameter schemas, and structured errors for a clean ("unpoisoned") client agent with zero repo knowledge—never rely on repo-specific tribal knowledge.
- Build new capabilities in the pure engine (`src/tax/`, `src/workspace/`, `src/pipeline/`) and expose them cleanly over MCP first. Keep `src/ui/` lean and review/offline-focused without raising cold-entry bundle budgets (`scripts/verify/check-bundle-budget.ts`: `< 100 KB` gzip JS, `< 10 KB` CSS) or weakening `tests/infra/structural-invariants.test.ts`.

## 4. Tiered Formal Rigor Over Unverified Speed (Shift Left on Shared Kernels)
- Never weaken existing verification: keep `150/150` anchored modules and `27/27` state anchors (`177/177` total) at `0` probe ceilings and `0` surviving mutants (`formal/README.md`, `formal/mutation/coverage-manifest.ts`).
- **Same-PR Z3 + mutation gating** applies to all anchored federal/pipeline kernels and to shared multi-state kernels (OSTC, PTET, shared apportionment helpers like `src/tax/states/part-year-methods.ts`, and the 27 state anchors in `formal/mutation/coverage-manifest.ts`).
- **Every state-law fix** requires randomized independent-oracle property tests across filing statuses, income ranges, and residency/rounding modes, same-PR `src/tax/state-citations.ts` and `src/tax/state-receipt.ts` contract updates, and fast deterministic `formal/states/check-state-tax.ts` plus checked-in publication holdouts on PRs. Live PolicyEngine-US and TaxCalcBench sweeps run on the weekly/dispatch lane (`.github/workflows/oracle-nightly.yml`).

## 5. Local-First Privacy Over Convenience
- Zero outbound network calls and zero external model clients inside `src/` (enforced by `tests/infra/structural-invariants.test.ts`).
- Loopback-only local server and UI bridge (`127.0.0.1`, per-session bearer token, strict `Origin`/CSP checks; see `docs/PRIVACY.md` and `docs/MCP.md`).
- Mask account numbers to last 4 in status/ingest payloads; keep `filer` identity in memory only; never commit private taxpayer data, raw PDFs, or credentials.

## 6. Executable Invariants Over Prose
- Enforce conventions with lints, types, structural invariants, and property tests rather than growing `AGENTS.md` (capped at `<= 2,500` bytes). Keep zero comments in `src/`, `scripts/`, and `tests/`, and split modules before hitting line ceilings (`scripts/lint/lint-filesize.ts`).

## 7. Tax Year 2025+ Active Focus (2022–2024 Maintenance-Only)
- Scope all new tax-law parity, PDF/TXF export work, audits, and automated bug-hunting strictly to **tax year 2025 and later (`2025+`)**.
- Keep existing `2022–2024` engine code, parameters, and tests intact so prior-year amendments and carryforwards continue to pass, but do not chase historical-only `2022–2024` gaps unless a real user reports a regression.
