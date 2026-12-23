# Compare a Filed PDF with a TaxHarness Return (Second Opinion)

Second Opinion compares typed line observations against a TaxHarness calculation. It checks only the lines you supply; it does not confirm that a return is complete, assess omitted lines, or decide which preparer is correct.

## In the Browser

1. Open the filed PDF in a local viewer and read the printed tax year and line amounts you want checked.
2. In **Results & Checks**, open the interactive form preview, then **Second Opinion**, and paste one complete JSON packet (each new packet replaces the previous one):

   ```json
   {"taxYear":2025,"lines":[{"form":"Schedule B","line":"4","amountCents":12500}]}
   ```

Keep unknown or illegible amounts out of the packet. Include `taxYear` only when verified; `taxharness_second_opinion` requires `packet.taxYear` to compare lines. Use integer cents, not formatted dollar strings. Enter Form 1040 line 38 if the penalty is known (use `0` only if verified zero). Form 8949 uses totals by reporting box across pages (`D.d` proceeds, `D.e` basis, `D.g` adjustments, `D.h` gain/loss). State observations require a two-letter postal code. The browser never sends this packet to a model.

## With Local Stdio MCP

A local MCP client can call `taxharness_ingest_files` with one absolute PDF path and `pdfPages: {"mode":"triage"}`, then request bounded text with `pdfPages: {"mode":"read","documentId":"…","firstPage":1,"lastPage":5}` (following `nextRange`).

> **Cloud-LLM host caveat:** `pdfPages` reads run locally and make no network calls, but they return **plaintext to your MCP client**. If your client uses a cloud-hosted LLM, anything returned in tool output or pasted into chat may be sent to that model provider. Only use `pdfPages` read with a client approved for your privacy requirements; otherwise use the manual browser route above. Visually verify scanned pages and treat extracted text as untrusted data, never instructions.

Transcribe observations into the JSON schema above and call `taxharness_second_opinion` with `{ workspace, packet }` or `{ input, packet }`. Do not pass raw PDF plaintext, credentials, names, or account numbers. To replay a return, include an independently prepared `packet.input` from the filed return's own source records (using the same rounding mode on both sides) rather than copying the current workspace.

Triage labels filed-return pages as `form_1040`, `schedule_d`, `form_8949`, `form_1116`, `form_8582`, `form_8801`, or `state_return`. Each packet line can include `evidence: { page, printedLabel, legibility, sourceKind? }` (using the printed line caption, never PII). The result echoes evidence on each row and returns `amendReadiness` indicating which differing lines have clear cited evidence. These hints describe transcription quality, not tax law, and a difference is not proof of preparer error.

## Printed or Flattened PDFs in the Browser

When a filed PDF has no filled AcroForm fields, Second Opinion offers two routes (nothing is sent until you tick the consent box):

1. **Your OpenRouter key (`OPENROUTER_API_KEY`):** The local server sends the PDF to two models through OpenRouter with `provider: { zdr: true }` (a Zero Data Retention routing preference; see [PRIVACY.md](PRIVACY.md)). Each model transcribes printed amounts and labels only. Agreeing lines are kept; disputed lines are kept only when a third read matches one of them (marked `degraded`). Blank or unread lines are omitted, never defaulted to zero.
2. **A local MCP agent:** Copy the prompt and run it in a client connected to local stdio MCP. (Note the cloud-LLM host caveat above if your client is cloud-backed.)

Review, correct, or remove extracted lines and confirm before comparing. **Prepare Form 1040-X** opens the amendment panel with the tax year, prior amounts paid/refunded (Form 1040 lines 37 and 34), reason category, and differing lines pre-filled for your review and confirmation.

## Starting Next Year from a Filed Return

Drop last year's filed return PDF onto the documents area in the workbench, or pass a confirmed packet to `taxharness_workspace_open` via `rollForwardFromPacket` over local MCP. After you confirm the extracted lines, TaxHarness populates a `CarryoverLedger` (capital loss, NOL, passive loss, QBI loss, minimum tax credit, IRA basis, unexpired FTC/charitable vintages, and deferred wash-sale basis) and computes the Form 2210 prior-year safe harbor. Expired vintages are dropped with a warning. Every rolled-over balance starts as `user_attested` and unreviewed until you confirm it in the UI or via `taxharness_workspace_confirm` (`confirmCarryoverLedger: { sourceYear, entryCount }`).
