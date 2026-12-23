---
name: try-taxharness
description: First-time local setup, privacy verification, and sandbox evaluation of TaxHarness using the built-in sample return, a local stdio MCP smoke test, or local CSV/TXF/Excel/PDF files. If the user wants to cross-check an already-filed return (such as their 2025 Form 1040), use cross-check-return instead.
---

# Try TaxHarness Locally

Follow these steps to help a first-time user install TaxHarness locally, verify its privacy model, and run a quick evaluation. If the user has an already-filed return they want to verify (especially 2025), hand off to [`skills/cross-check-return/SKILL.md`](../cross-check-return/SKILL.md) instead.

## 1. Prerequisites, Clone & Install

1. Check Bun `>= 1.5.0` (`bun --version`; pinned in `.bun-version`).
2. If not already inside a checkout, clone and install dependencies:
   ```bash
   git clone https://github.com/eddiefleurent/taxharness.git
   cd taxharness
   bun install
   ```
3. Confirm that **no hosted account, cloud database, or API key is required** for manual entry, sample returns, structured CSV/TXF/Excel imports, local MCP, or cross-checks. Run `make fetch-forms` once only if the user also wants filled official 2025 IRS/state AcroForm PDFs.

## 2. Explain the Privacy Model Clearly

Before loading any personal files, point the user to the inspectable AGPL-3.0 source in their workspace (`LICENSE`, `docs/PRIVACY.md`, `docs/MCP.md`, `src/server/local-server.ts`):

- **100% local deterministic tax math:** All calculations run locally in integer cents in `src/tax/` — never in an LLM.
- **No silent uploads:** Structured imports (`CSV`, `XLS`/`XLSX`, `TXF`, `JSON`), workspaces (`0700` dirs / `0600` files under the OS per-user app-data directory), and local MCP make zero network calls unless `OPENROUTER_API_KEY` is configured and `useByokAi: true` (or UI consent) is explicitly enabled.
- **Optional BYOK PDF extraction:** Only runs when explicitly enabled, sending unredacted pages to OpenRouter with `provider.zdr: true` (Zero Data Retention routing preference); provider charges may apply.
- **Cloud-LLM caveat:** Calling local MCP from a cloud-hosted AI client sends whatever the agent reads or receives in tool output (including `pdfPages: { mode: "read" }` plaintext) to that client's LLM provider.

## 3. Pick a Quick Evaluation Path

Start with the safest, fastest option:

| Path | How to Run | What It Demonstrates |
| :--- | :--- | :--- |
| **1. Built-in sample return (Browser UI)** | `bun run dev` → open `http://127.0.0.1:8787` | Form 1040, schedules, Form 8949/8960/8959, Transfer Sheet, Glassbox receipts, and PDF/TXF exports with zero personal data. |
| **2. Local stdio MCP smoke test** | Connect your MCP client to `bun src/mcp/server.ts` (or run `bun run mcp`). Note compact mode: `tools/list` shows `taxharness_tool_search`, `taxharness_tool_call`, and `taxharness_code_execute` (use `bun run mcp:full` to list all 38). | Call `taxharness_template` (`taxYear: 2025`) → `taxharness_calculate` → `taxharness_receipts` to confirm exact integer-cent math offline. |
| **3. Zero-AI local file import** | Import brokerage 1099-B CSV, TXF, or Excel files in the workbench or via `taxharness_ingest_files` (`useByokAi: false`). | Deterministic structured parsing with zero network calls. |
| **4. Already-filed 2025 return** | Switch to [`skills/cross-check-return/SKILL.md`](../cross-check-return/SKILL.md). | Line-by-line cross-check across Form 1040, schedules, and state returns + triage + zero-PII discrepancy workflow. |

### Testing PDFs Without an API Key

`OPENROUTER_API_KEY` is **not** required to test PDFs:
- **Local stdio MCP (zero API key):** Read `taxharness://guides/extraction-records`, triage/read pages with `taxharness_ingest_files` (`pdfPages: { mode: "triage" }` then `{ mode: "read" }`, subject to the cloud-LLM caveat above), and submit typed records via `taxharness_submit_extraction`.
- **Local browser UI (zero API key):** The **Cross-check against a filed 1040** and **Second Opinion · compare a filed packet** panels read text-layer and TaxHarness AcroForm PDFs locally in-browser.
- **Optional BYOK OpenRouter extraction:** Only needed if you want TaxHarness itself to extract arbitrary unstructured/scanned PDFs server-side via `OPENROUTER_API_KEY` (`useByokAi: true`, `provider.zdr: true`).

## 4. Reporting Bugs or Discrepancies (Explicit Approval Required)

- For **tax-law, calculation, or readiness discrepancies**, follow **Section 5** of [`skills/cross-check-return/SKILL.md`](../cross-check-return/SKILL.md): build a **minimal synthetic reproducer** (no real names, SSNs, EINs, addresses, employer/broker names, account numbers, tickers/CUSIPs, raw PDFs, or exact real-return amounts), verify it reproduces locally, format for `.github/ISSUE_TEMPLATE/tax_law_discrepancy.md`, and show the complete draft for explicit user approval before opening any issue.
- For **general UI/CLI/parser bugs**, format for `.github/ISSUE_TEMPLATE/bug_report.md` with the same zero-PII review and explicit user approval. Never submit issues automatically.
