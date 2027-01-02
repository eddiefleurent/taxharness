# Verification Gaps & Open Coverage

Public tracker of verification coverage, provisional parameters, and open technical gaps.

## 1. Tax-Year Coverage & AcroForm Export Status

- **2025 official PDF packets:** `make fetch-forms` downloads `64` federal templates and `77` official state templates across **38 jurisdictions** (37 states + DC), plus `2` state credit schedules (CA Schedule S, NY Form IT-112-R) and `13` full-year state amendments. Fill-and-readback verification checks mapped AcroForm fields against engine outputs.
- **Flat-PDF state exceptions (2025):** Several states publish flat PDFs with zero interactive AcroForm fields (including CT-1040, NM PIT-1/PIT-B, SC, and WV); those jurisdictions export a `DO-NOT-MAIL` calculation worksheet instead of a mail-ready form.
- **2026 official PDF packets (blocked on upstream):** Tax year 2026 calculations run for federal and all 50 states + DC, but official filled PDF packet export remains gated to 2025 in `src/export/acroform-years.ts` until the remaining final 2026 IRS and state AcroForm PDFs publish and pass fill-and-readback verification. Tax year 2026 exports transfer sheets and calculation worksheets in the meantime.

## 2. Provisional 2026 State Parameters

Tracked in `src/tax/states/provisional-params.ts` (12 confirmed, 2 blocking pending final 2026 state forms):

- **Confirmed (12):**
  - **AR (3):** regular tax tables and `$2,540`/`$5,080` standard deduction (`AR_TAX_TABLES_2026_ESTIMATE`), low-income tables (`AR_LOW_INCOME_TABLE_2026_ESTIMATE`), and additional qualified credit `$27,300`–`$28,400` phaseout (`AR_ADDITIONAL_CREDIT_2026_ESTIMATE`) — confirmed by 2026 Form AR1000F instructions.
  - **CA (1):** CalEITC `$50`-band table and YCTC `$1,229` max / `$21.58` per `$100` phaseout (`CA_CALEITC_YCTC_2026_ESTIMATE`) — confirmed by 2026 Form FTB 3514 and booklet.
  - **DC (1):** standard deduction (`DC_STANDARD_DEDUCTION_2026_ESTIMATE`, `$15,000/$22,500/$30,000`).
  - **MD (1):** CDCC eligibility and refund limits (`MD_CDCC_AGI_CAP_2026_ESTIMATE`) — [2026 Form 502CR, Part B and Worksheet 21B](https://www.marylandcomptroller.gov/content/dam/mdcomp/tax/forms/2026/502cr.pdf).
  - **MI (1):** pre-1946 senior investment subtraction cap (`MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE`, `$15,070`/`$30,140`) — [2026 Form MI-1040 Schedule 1 (Form 3423), Line 32](https://www.michigan.gov/taxes/-/media/Project/Websites/taxes/Forms/IIT/TY2026/Schedule-1.pdf).
  - **NY (1):** IT-214 real property tax credit (`NY_IT214_2026_ESTIMATE`).
  - **OR (4):** Form OR-40 tax tables, rate charts, standard deduction (`$2,910`/`$5,820`/`$4,685`), federal tax subtraction cap (`$8,750`/`$4,375`), and `$263` exemption credit (`OR_TAX_TABLES_2026_ESTIMATE`), Oregon Kids Credit (`$1,050`/child, `$27,250`–`$32,250`, `OR_KIDS_CREDIT_2026_ESTIMATE`), WFHDC 300% FPL limits `$64,920`–`$167,160` (`OR_WFHDC_2026_ESTIMATE`), and Multnomah County PFA (`OR_MULTNOMAH_PFA_2026_RATE_REVIEW`, 1.5%/3.0%) — confirmed by 2026 Form OR-40 Instructions, Form OR-40-N/OR-40-P Instructions, and Publication OR-17 (published 2026-12-31).
- **Provisional / blocking (2 across 2 states):**
  - **DC (1):** childless EITC worksheet (`DC_CHILDLESS_EITC_2026_ESTIMATE`) — awaiting 2026 Form D-40 instructions.
  - **ID (1):** zero-tax thresholds (`ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE`) — awaiting 2026 Form 40 rate schedule.

## 3. Federal Engine & External Oracles

- **Scope fences:** MFS itemizing, Form 2210 underpayment review (`FORM_2210_UNDERPAYMENT_REVIEW`, `FORM_2210_PENALTY_UNRESOLVED`), and Form 6251 private-activity bond review (`FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW`) emit readiness gates for manual review.
- **Partial form depth (open tails):**
  - **Form 6251 / 8801 (AMT/ISO):** Z3 + Bun replay cover all five filing statuses (2025–2026) and both rounding modes; upstream entity-level AMT eligibility remains open.
  - **Form 1116 (FTC):** Passive, general, foreign branch, and §951A/GILTI baskets with 10-year FIFO vintages and Lines 4a/4b interest apportionment are Z3 + Bun verified; Line 16 losses, §911 branch income, K-3 gross, prior-year recomputation, amended carrybacks, and AMT FTC carryovers remain open.
  - **Schedule K-1 / Forms 7203, 6198, 8801:** Basis, at-risk, passive (Form 8582), QBI, over-basis gain, and §1231(c) are Z3 + mutation verified; uncommon Box 13 codes, PTP loss carryforwards, §751, and K-2/K-3 remain fenced.
  - **Form 2555 (FEIE):** §911 limits (2022–2026), daily proration, housing exclusion/deduction, and QDCG stacking are Z3 + mutation verified; the official 2025 fillable Form 2555 is filled per person, read back, and reconciled to Schedule 1 lines 8d and 24j. Parts I–III stay hand-completed. Worksheet Line 2b, uncommon MAGI adjustments, part-year lines 29b and 32 (exact proration can differ by a few dollars from the IRS rounded daily rates), and the 2026 fillable PDF remain open.
  - **Form 8938 / FBAR:** Threshold checks and Schedule B Part III answers feed the transfer sheet; FX valuation, Form 8938 exceptions/PDF, and Form 3520 remain manual.
  - **Schedule 8812:** Lines `2a`–`2d` territory exclusions and Part II-B RRTA/uncollected FICA are computed deterministically; unmodeled `specialSituations` without structured inputs remain manual-review.
- **Cross-account / IRA wash sales:** Applied deterministically when both sides include share counts, dates, a symbol or CUSIP, and distinct known accounts, with open-position deferred basis persisted in `deferredWashSaleBasisCents`/`deferredWashSaleLots`. Crypto, description-only, unquantified, unknown-account, and broker-adjusted lots stay advisory.
- **External oracle coverage:**
  - **PolicyEngine-US (state-rich 2024–2025, pass-through 2024–2026, multi-state 2025):** Differential sweeps pass with zero discrepancies on covered profiles.
  - **NBER TAXSIM-35:** Live sweeps cover 2022–2024; 2025–2026 live execution remains blocked upstream (TAXSIM-35 beta rejects `>= 2025`), and multi-trade SSTB / W-2 / UBIA QBI limits have no TAXSIM-35 input columns. Reference threshold checks (`scripts/taxsim/oracle-taxsim.ts --reference`) pass for 2025–2026.

## 4. State Engine & Parity Gaps

- **Holdout & BigInt oracle coverage:** Booklet holdouts (`tests/fixtures/holdout/states/*.json`) cover 42 income-tax jurisdictions across filing statuses, and `tests/tax/properties-whole-return-cross-checks.test.ts` plus `formal/states/check-state-tax.ts` verify exact-rational brackets, cliffs, and statutory apportionment/OSTC rules.
- **TY2026 state holdout tail:** Four cases each for ME, MT, NJ, PA, RI, ND, and WV. ME, PA, and ND use TY2026 estimated-tax worksheets to verify annual liability, not estimated installments. WV uses the finalized TY2026 rate schedule with the IT-140ESI worksheet. The remaining states have no new cases:
  - **MS:** The [DOR rate summary](https://www.dor.ms.gov/general-information) confirms 4% above $10,000 for TY2026, but the [resident-return listing](https://www.dor.ms.gov/taxonomy/term/29) did not provide a TY2026 Form 80-105 or Form 80-100 instructions for line-by-line fixtures.
  - **NM:** The [TRD personal income tax forms listing](https://www.tax.newmexico.gov/individuals/online-services-overview/personal-income-tax-forms/) did not provide a TY2026 PIT-1 booklet or tax table.
  - **VT:** [Form IN-114](https://tax.vermont.gov/sites/tax/files/documents/IN-114-Instr-2026.pdf) labels its TY2026 rates preliminary. The [resident rate schedules and tax tables listing](https://tax.vermont.gov/individuals/personal-income-tax/rates) still stopped at TY2025; the separately published [2026 VT Tax Tables](https://tax.vermont.gov/document/2026-vt-tax-tables) are payroll withholding tables.
- **Open state parity areas:**
  - Local city/county taxes, PTE entity-level credits, and state-specific retirement/pension or property-tax credits across several states.
  - Table-rounding edge cases vs. state tax tables (for example RI/CA/AL/OR whole-dollar boundary quirks) and state-specific basis/carryover divergence.
  - Independent real-world filed-return cross-checks across additional states and non-MFJ filing statuses.

## 5. Structured Imports, Agent Transcription & Local Tooling

- **Structured CSV, TXF & Excel imports:** Synthetic TXF v042 (2025–2026, crypto 1099-DA, ESPP, wash sales) is verified by `formal/export/check-txf-export.ts`; real-world broker format variations (custom Excel templates, missing coverage columns, non-standard fee/timestamp columns) remain an ongoing parser expansion area.
- **Agent transcription** — Check printed amounts, missing pages and duplicated totals against the source. Schema validation cannot establish transcription accuracy.
- **Filed-return PDF import & Form 1040-X:** MCP page triage provides printed-title hints only; text-free scans still require visual review. Rolled-over `CarryoverLedger` balances remain unreviewed until explicitly confirmed. Form 1040-X handoff pre-fills the baseline and differing lines; full narrative review remains the user's responsibility.
