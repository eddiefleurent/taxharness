# FAQ

## What are my filing options once TaxHarness computes my return?

TaxHarness computes your return locally and outputs a line-by-line Transfer Sheet, filled 2025 IRS/state PDFs (after `make fetch-forms`), and `.txf` files. It is **not** an IRS-authorized e-file transmitter. Pick the last-mile path that fits your return:

1. **E-file portal + reconciliation (`taxharness_reconcile_external`).**
   - **FreeTaxUSA** ($0 federal / ~$15.99 state as of 2026; supports multi-state, part-year, and 1099-B summary + Form 8949 PDF upload).
   - **OLT (OnLine Taxes)** ($0 federal / ~$9.95 state as of 2026, or $0 state under IRS Free File AGI limits).
   - **Cash App Taxes** ($0 federal / $0 state as of 2026; standard single-state returns only).
   - **IRS Free File Fillable Forms** ($0 federal-only; best for federal-only or no-income-tax state returns).
   - Walk through the portal using TaxHarness's Transfer Sheet while keeping login, 2FA, SSN/ITIN, bank details, e-signature, and final **Submit** strictly in your own hands. Before submitting, run `taxharness_reconcile_external` against the portal's Summary screen so federal and state totals match dollar-for-dollar. See [`skills/file-return/SKILL.md`](../skills/file-return/SKILL.md).

2. **Paper filing with TaxHarness's 2025 PDF packet + electronic payment.**
   - Generate the separated packet with `taxharness_filing_packet` (local stdio MCP only): cover checklist (`00-cover-checklist.pdf`), federal packet (`01-federal-1040-packet.pdf`), optional Form 8949 (`03-form-8949-freetaxusa.pdf`), applicable payment vouchers (`04-form-1040v-payment-voucher.pdf`, `05-form-4868-extension.pdf`, `06-form-1040es-quarterly.pdf`), and one `02-state-<CODE>-*.pdf` per income-tax state.
   - Official 2025 PDF templates (downloaded via `make fetch-forms`) cover `63` federal forms and `77` state templates across **38 jurisdictions (37 states + DC)** plus `2` credit schedules and `13` full-year state amendments. Jurisdictions without a fillable official template export a `DO-NOT-MAIL` calculation worksheet. The local workbench exports a combined PDF plus separate Form 8949 and voucher downloads.
   - Print, sign in wet ink, attach physical forms (such as W-2 Copy B and any 1099-R with federal withholding), and mail via **USPS Certified Mail with Return Receipt**.
   - If you owe a balance, pay electronically via [IRS Direct Pay](https://www.irs.gov/payments/direct-pay) or your [IRS Online Account](https://www.irs.gov/payments/online-account-for-individuals) by the filing deadline (typically April 15, or the next business day if April 15 falls on a weekend or holiday), and mail the return to the "without payment enclosed" IRS address listed on your cover checklist.

3. **Import `.txf` into desktop tax software, or hand off to a CPA/EA.**
   - Export investment items (1099-INT, 1099-DIV, 1099-B) with `taxharness_txf` for desktop software such as TurboTax Desktop or H&R Block Desktop.
   - Or give your Transfer Sheet, source documents, and PDF/TXF exports to a CPA or Enrolled Agent (EA).

## What are the tradeoffs of paper filing?

Paper filing is a valid, free fallback (especially when you owe a balance and pay electronically by the filing deadline so you are not waiting on a refund), but it has real operational tradeoffs compared to e-file:

- **Slower processing:** Paper returns typically take 6–8+ weeks (or longer during peak season) vs. ~2–3 weeks for e-file.
- **Manual key-entry risk:** IRS staff transcribe paper returns, so printed digits can occasionally be miskeyed and trigger a follow-up notice.
- **No instant acceptance receipt:** Use **USPS Certified Mail with Return Receipt** and keep a complete copy of your signed packet and payment confirmation.
- **State worksheets:** For jurisdictions without downloaded official fillable templates (or for 2026 returns before official forms are verified), the exported state file is a `DO-NOT-MAIL` calculation worksheet that must be transcribed onto the official state form or filed through the state's portal.

## Why use TaxHarness instead of just giving my PDFs to an LLM?

1. **Deterministic integer-cent math vs. LLM arithmetic drift.** LLMs routinely miscalculate multi-step worksheets, RSU Code B basis adjustments, wash-sale chains, AMT/NIIT/phaseouts, and state rules without warning. TaxHarness computes everything in exact integer cents backed by golden return fixtures, independent-oracle property tests, Z3 formal proofs on selected worksheet kernels, and mutation testing.
2. **Independent cross-check (`taxharness_reconcile_external`).** Comparing TaxHarness against your e-file portal catches both entry mistakes and portal display quirks (such as pre-credit vs. post-credit tax totals or missing state U.S. Treasury dividend subtractions).
3. **Glassbox provenance and local-first control.** Every computed line traces back to source inputs (`taxharness_explain_line` and calculation receipts) on your own machine with no vendor lock-in.
4. **Diffs, amendments, and rollover.** Compare revisions (`taxharness_diff_returns`), roll carryforwards into next year (`taxharness_roll_forward`), and draft Form 1040-X (`taxharness_amend_return`) locally.

## Can a CPA e-file a return prepared with TaxHarness?

Yes. Authorized IRS e-file Providers (CPAs and Enrolled Agents) can review your TaxHarness Transfer Sheet, source documents, and PDF/TXF exports, enter and verify the return in their professional software, and e-file it. Because they sign as the paid preparer, they independently confirm the figures in their own system.

## Does TaxHarness host anything, charge money, or upload my tax data?

No. TaxHarness has no hosted backend and no subscription.

- **Offline by default:** Manual calculations, structured imports (CSV, XLS/XLSX, TXF, JSON), the local workbench, and local MCP make zero network calls and require no API key unless you opt in to PDF extraction.
- **Optional BYOK PDF extraction:** Extracting unstructured PDFs/images via OpenRouter requires your own `OPENROUTER_API_KEY` and explicit opt-in (`useByokAi: true` in MCP or UI consent). Unredacted pages go to OpenRouter with `provider.zdr: true` (a Zero Data Retention routing preference), and provider charges may apply.
- **Cloud-LLM MCP clients:** If you connect a cloud-hosted AI assistant to the local MCP server, data passed through the conversation may be sent to that assistant's provider.

See [docs/PRIVACY.md](PRIVACY.md) for full details.

## Disclaimer

Not tax advice. Not an IRS-authorized e-file transmitter. TaxHarness is an open-source tax calculation and preparation tool, not a CPA, tax attorney, financial advisor, or e-file provider. Review all figures against official IRS and state instructions before filing.
