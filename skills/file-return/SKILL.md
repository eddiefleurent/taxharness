---
name: file-return
description: Bridge a completed TaxHarness return to an eligible e-file provider (FreeTaxUSA, Cash App Taxes, OLT, IRS Free File Fillable Forms, or TXF) or generate a separated local paper filing packet, with mandatory dollar-for-dollar Summary reconciliation before submitting.
disable-model-invocation: true
---

# File a Return with TaxHarness (Last-Mile Filing Bridge)

Use this skill after the taxpayer has completed their return inputs in TaxHarness and wants to e-file with a third-party provider or mail a paper return.

## 0. Local Workspace + Live Preview (Local Stdio MCP Only, Optional)

On the local stdio MCP server (which starts in compact mode — `tools/list` shows `taxharness_tool_search`, `taxharness_tool_call`, and `taxharness_code_execute`; call any tool by exact name via `taxharness_tool_call` or directly), read `taxharness://guides/workspace` and keep the return in a workspace instead of passing the full `TaxReturnInput` on every call:

1. Call `taxharness_workspace_open` with `{ workspace: "<id>", inputPath }` (or `input`, or `taxYear`/`filingStatus`/`state` for a blank return). Blank drafts default to `wholeDollar` (ready for filing without a `roundingMode` patch, matching `taxharness://guides/workspace` in `src/mcp/core/resources.ts`) and leave dependents unconfirmed. Drafts opened with `rollForwardFromPacket` (and no explicit `roundingMode`) default to `cents`, so those — and any draft explicitly set to `cents` — must be switched to `wholeDollar` before filing export to avoid `CENTS_ESTIMATE`. Enter the confirmed roster in `federalDependentCredits`; use `{dependents:[]}` only after confirming no dependents. Later calls reuse the same `workspace`.
2. Make every change with `taxharness_workspace_patch` (`set`, `add`, `update`, `remove`, or `merge` operations — `field` must be a **top-level `TaxReturnInput` key, never a dotted path**; replace whole nested objects, shallow-merge with `merge`, or use `collection`/`id`/`changes`). A patch is all-or-nothing; pass `expectedRevision` so a stale patch is refused instead of overwriting newer edits. Use `taxharness_workspace_undo` / `taxharness_workspace_redo` to step between revisions. Workspace `intent` is ignored and not saved or echoed; never put sensitive notes in it.
3. Use `taxharness_check_gaps` and `taxharness_explain_line` with `{ workspace }` — and `taxharness_diff_returns` with `{ before: { workspace, revision }, after: { workspace } }` — to explain changes before moving on.
4. If the user wants to watch or edit the same return in their browser, call `taxharness_ui_bridge_start` with `{ workspace }` (optional `uiOrigin` defaults to `http://127.0.0.1:8787`; pass `uiOrigin: "http://localhost:5173"` for Vite `bun run dev:ui`, or allow other loopback origins via `TAXHARNESS_UI_BRIDGE_ORIGINS`) only after they ask for it, while they run `bun run serve` (`http://127.0.0.1:8787`) or `bun run dev:ui` + `bun run serve`. Give them the returned `uiUrl` to open on the same machine. The bridge listens only on `127.0.0.1`, uses a per-session token in the link's `#` fragment, and accepts only loopback UI origins. See [Local UI bridge protocol](../../docs/MCP.md#local-ui-bridge-protocol).
   - Browser edits and MCP patches share the same revision log. Always pass `expectedRevision` from your last read; if refused (`409`), read `taxharness_workspace_status` and patch again.
   - Keep `uiUrl` private and call `taxharness_ui_bridge_stop` when done.
5. Every tool below that takes `input` also accepts `workspace`.

## 1. Pre-Flight Readiness Check

1. Call `taxharness_validate` on the `TaxReturnInput` payload. Fix every issue before continuing: unknown keys fail validation, and `hints` flag amounts that look like whole dollars instead of integer cents.
2. Call `taxharness_calculate` to confirm deterministic totals and zero unresolved `invariants`. Both tools return `filingReadiness` and `blockingReasons` (for example `CENTS_ESTIMATE`: set `roundingMode` to `wholeDollar`; `DEPENDENT_CREDIT_DEPENDENT_ROSTER`: enter the confirmed roster in `federalDependentCredits`). Only `blockingReasons` stop a return from being ready. `taxharness_check_gaps` `clues`, `opportunities`, `eligibleTaxBreaks` and `missingDocRadar` are optional questions to ask, and `manualSteps` are completed on the exported forms.
3. Call `taxharness_filing_plan` with `{ input }` (or `{ workspace }`) using the default `compact: true` for readiness checks.
   - **If `readyToFile === false`:** STOP immediately. Present `blockingReasons` to the user and resolve them before transferring any numbers.
   - Show `manualSteps` even when the return is ready; the user finishes them on the exported forms before filing.
   - Do not assume IRS Direct File is available; see `officialChannels[]` and confirm current status on irs.gov and your state revenue department's portal.

## 2. Present All Eligible Filing Options

Before presenting the provider comparison, call `taxharness_filing_plan` with `compact: false` (the default `compact: true` omits `pros` and portal guidance) so every option returns its full benefits. Show every option from `plan.options[]` side-by-side with its **eligibility**, **estimated cost (`estimatedCostUsd`)**, **pros**, **cons**, and any **disqualifiers** (prices as of 2026 — verify current pricing on each portal):

- **FreeTaxUSA** ($0 federal / ~$15.99 state; full federal + multi-state + part-year; supports 1099-B summary + Form 8949 PDF upload)
- **OLT (OnLine Taxes)** ($0 federal / ~$9.95 state, or $0 state under IRS Free File AGI limits)
- **Cash App Taxes** ($0 federal / $0 state; standard single-state returns only)
- **IRS Free File Fillable Forms** ($0 federal-only, Jan–Oct; best for federal-only or no-income-tax states)
- **Paper Filing (TaxHarness 2025 PDF Packet)** ($0 federal + state, year-round, zero third-party account; local stdio MCP via `taxharness_filing_packet` after a scoped `make fetch-forms YEAR=2025 STATE=<CODE>` or `STATE=none` for federal-only)
- **TXF Export** (W-2, 1099-INT/DIV/R/NEC/MISC/G, SSA-1099, 1098-E, 1099-B lots, Schedule A/C/E, and K-1 records via `taxharness_txf` for desktop software or a CPA)

Let the user choose their preferred path before transferring numbers.

## 3. Execute the Chosen Path

### Mode A: Chat-Guided E-File Entry + Mandatory Reconciliation (Recommended)

- **Strict Human-Owned Boundaries:** The taxpayer always owns login, 2FA, CAPTCHAs, bot checks, SSN/ITIN entry, bank routing/account numbers, e-signature, and clicking **Submit / File**. Never ask for passwords, SSNs, or bank credentials unless the user explicitly chooses local-stdio `filer` PDF pre-fill in Mode B below.
- Walk the user screen-by-screen using `plan.sections[]` in wizard order (*Personal/Filing Status → Wages (W-2) → Interest (1099-INT) → Dividends (1099-DIV) → Capital Gains (1099-B / 1099-DA) → Self-Employment / Schedule C → Retirement → Deductions → Credits → State Returns*) and `taxharness_transfer_sheet` for exact Form 1040 line verification.
- **Common portal tax & reconciliation tips (especially FreeTaxUSA):**
  - **Pre-credits `TOTAL TAX`:** Some portal Summary tables (including FreeTaxUSA's Federal Tax Summary) display **pre-nonrefundable-credit tax** as `TOTAL TAX` (before subtracting `TOTAL CREDITS`). Pass **`TOTAL TAX − TOTAL CREDITS`** as `external.federal.totalTaxCents` to compare apples-to-apples with Form 1040 Line 24, or read Line 24 directly from the portal's Form 1040 preview.
  - **RSU / Code B corrected basis:** When entering a Code B adjustment in portals that ask for **corrected basis** rather than a signed negative adjustment, enter the corrected basis amount (not `-adjustment`).
  - **1099-DIV U.S. Treasury dividends on state returns:** Federal 1099-INT Box 3 usually flows automatically to state U.S. obligation subtractions, but some portals do not have a U.S. Treasury dividend field on the federal 1099-DIV screen. Check the state return's subtractions screen — if U.S. government obligation dividends from mutual funds/ETFs are missing, `taxharness_reconcile_external` will show an exact `dividend × stateRate` difference.
  - **Form 8949 PDF upload:** When using 1099-B summary entry, keep `03-form-8949-freetaxusa.pdf` (from `taxharness_filing_packet`) ready for the portal's attachment step if required.
- **Mandatory Summary Reconciliation:** On the portal's Summary / Review screen, ask the user for the displayed Federal and State totals and call `taxharness_reconcile_external` with `{ input, external: { federal, states }, toleranceCents: 100 }`. `federal` requires `agiCents`, `taxableIncomeCents`, `totalTaxCents`, and `refundOrOwedCents`; each `states[]` entry requires `code`, `totalTaxCents`, and `refundOrOwedCents` (positive = refund, negative = owed). Use the bottom-line federal Form 1040 line 35a (+) or line 37 (−) *including* any Form 1040 line 38 estimated-tax penalty.
  - You **must** obtain `readyToSubmit === true` before confirming the return is ready for the taxpayer to sign and submit.
  - If `readyToSubmit === false`, triage using `likelyCauses` and resolve every mismatch before proceeding.

### Mode B: Local Paper Filing Packet (Local Stdio MCP Only, Tax Year 2025)

Requires official 2025 PDF templates downloaded with a scoped `make fetch-forms YEAR=2025 STATE=<CODE>` (or `STATE=none` for federal-only) instead of downloading all years and all states by default. Full coverage across all states is `64` federal templates and `77` official state templates across 38 jurisdictions — 37 states + DC — plus `2` credit schedules and `13` full-year state amendments. For filing-only / constrained-disk sandboxes, install with `make install-runtime` (`bun install --production`, skipping ~166 MB of Biome/Vitest devDependencies; Bun `1.4+` works for local MCP, while contributors/tests require Bun `>= 1.5.0`). Tax year 2026 exports transfer sheets and worksheets until official 2026 AcroForms are verified.

1. Call `taxharness_filing_packet` with `{ input, outputDir }` (or `{ workspace, outputDir }`) using an explicit absolute path in the user's home directory (for example `~/taxharness-2025-packet`, expanded to `/home/<you>/taxharness-2025-packet` or `/Users/<you>/taxharness-2025-packet`):
   - `00-cover-checklist.pdf` (**DO NOT MAIL TO IRS** — transfer summary, attachment checklist, IRS mailing addresses, and IRS Direct Pay URL)
   - `01-federal-1040-packet.pdf` (Form 1040 + triggered schedules in IRS Attachment Sequence Order)
   - `02-state-<CODE>-packet.pdf` (official filled state return PDF, `isOfficialForm: true`) **or** `02-state-<CODE>-worksheet-DO-NOT-MAIL.pdf` (`isOfficialForm: false` — **NOT mail-ready**; transcribe onto the official state form or file via the state's online portal)
   - Optional `03-form-8949-freetaxusa.pdf` (when capital lots exist) and applicable payment vouchers (`04-form-1040v-payment-voucher.pdf`, `05-form-4868-extension.pdf`, `06-form-1040es-quarterly.pdf`)
   - **Optional `filer` pre-fill (local stdio only):** Pass `filer: { firstName, lastName, ssn, streetAddress, city, state, zip }` (plus optional `apt`, spouse fields, and Form 1040 direct-deposit fields) to pre-fill Name, SSN, address, and direct deposit in memory on the downloaded IRS and official state PDF templates without storing, logging, or echoing them. For **`mfj`** returns without QSS, `spouseFirstName`, `spouseLastName`, and `spouseSsn` are **required**; spouse fields are rejected on non-joint returns (including QSS returns where `qualifyingSurvivingSpouse: true`) except community-property MFS. `routingNumber` and `accountNumber` must be provided together (`accountType` requires both). Note that if your MCP client uses a cloud-hosted LLM, passing `filer` in chat sends it to that LLM provider — omit `filer` and hand-fill on paper if you prefer to keep SSNs out of cloud chat.
2. Print the exact filing instructions from the tool response:
   - Identity fields to hand-write (`handFillPiiFields`) or verify if pre-filled, then sign and date in wet ink
   - Physical attachments (`requiredAttachments`, such as W-2 Copy B and 1099-R with federal withholding)
   - Exact IRS mailing address (`mailingAddress.mailWithoutPaymentEnclosed` when expecting a refund, owing $0, or paying electronically; `mailingAddress.mailWithPaymentEnclosed` only when enclosing a check/money order with Form 1040-V)
   - Electronic payment via [IRS Direct Pay](https://www.irs.gov/payments/direct-pay) or [IRS Online Account](https://www.irs.gov/payments/online-account-for-individuals)

## 4. Optional Post-Filing Archive (Local Stdio MCP Only)

After filing, you can archive a verifiable workpaper ZIP locally using `taxharness_workspace_export_workpaper` (`{ workspace, mode: "full" | "redacted", outputPath | outputDir }`) and verify its SHA-256 manifest with `taxharness_workpaper_verify`. Keep even `mode: "redacted"` bundles private — redaction strips PII and proves $0.00 calculation drift, but still retains exact dollar amounts, trade dates, and security symbols/CUSIPs.
