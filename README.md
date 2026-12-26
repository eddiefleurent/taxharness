# TaxHarness

**Local-first, integer-cent US federal and state tax engine** — built MCP-first for AI agents (Claude Code, Codex, Cursor, etc.), with an optional local browser UI if you don't use an MCP client.

No hosted backend. No account. No subscription. TaxHarness has no external model client or API-key path. Manual calculations, structured imports (CSV, XLS/XLSX, TXF, JSON), and local MCP run **100% offline with zero API keys**. For PDFs or images, use local `taxharness_ingest_files` `pdfPages` triage/read and submit typed records with `taxharness_submit_extraction` through your MCP agent, or enter amounts manually.

> **Disclaimer:** Not tax advice. Not an IRS-authorized e-file transmitter. TaxHarness is an independent open-source tax calculator and filing-packet generator, not a CPA, tax attorney, or IRS-authorized MeF e-file provider. Review all figures against official IRS and state instructions before filing.

## Coverage & Verification Matrix

| Area | Scope | Notes |
| :--- | :--- | :--- |
| **Tax Calculations** | Federal Form 1040 (plus common schedules/forms) + all 50 states and DC, tax years **2022–2026** | Includes the 9 states that don't tax wages (`AK`, `FL`, `NV`, `NH`, `SD`, `TN`, `TX`, `WA`, `WY`). Ten 2026 parameters across six states (`AR`, `CA`, `ID`, `MD`, `NY`, `OR`) remain provisional/blocking until those states publish final 2026 forms; three others are confirmed — see [docs/VERIFICATION_GAPS.md](docs/VERIFICATION_GAPS.md). |
| **Official Filled PDF Packets** | Tax year **2025** (`63` federal templates + `77` official state templates across **38 jurisdictions** — 37 states + DC — plus `2` credit schedules and `13` state amendments) | Templates are downloaded locally on demand via `make fetch-forms` (not committed to git). Tax year **2026** exports transfer sheets and calculation worksheets until official 2026 IRS/state AcroForms are finalized and verified. |
| **Verification** | Exact integer-cent arithmetic (`sumSafeCents`), golden return fixtures, independent-oracle property tests, Z3 formal proofs on selected federal/state worksheet kernels, and mutation testing | Current formal baseline: `136/136` anchored modules, `17,015/17,015` killable live mutants, and `132/136` modules at a zero `ast-check` ceiling. Z3 proofs and mutation gates cover targeted tax modules (not every form or filing scenario). See [formal/README.md](formal/README.md) and [docs/VERIFICATION_GAPS.md](docs/VERIFICATION_GAPS.md). |

## Test-Drive on Your Already-Filed 2025 Return

Already filed your 2025 taxes with TurboTax, FreeTaxUSA, H&R Block, or a CPA? The safest way to try TaxHarness — and help catch real tax-law edge cases — is to run a local cross-check against your filed 2025 return and source W-2/1099 folder. TaxHarness itself has no external model client, does not file your return, and does not upload documents to model providers; note that cloud-hosted AI assistants may transmit document contents you share with them to their model providers (use a self-hosted/offline MCP client or the local browser UI for fully offline processing).

Put your filed 2025 Form 1040 (plus any schedules/state return) and source W-2/1099/CSV files in a local folder outside this repo (for example `~/Downloads/2025-taxes`), then paste this into **Claude Code**, **Codex**, or **Cursor**:

```text
Clone https://github.com/eddiefleurent/taxharness (requires Bun >= 1.5.0), read skills/cross-check-return/SKILL.md, and run a local cross-check of my already-filed 2025 return and source documents in ~/Downloads/2025-taxes using TaxHarness's local stdio MCP server.

First explain the privacy boundaries (including any cloud-LLM caveat if my client is cloud-hosted) before reading my files. Compare Federal 1040, schedules, and state lines against TaxHarness's integer-cent engine, and triage any difference over $1.

If you find a real TaxHarness bug (not a missing input), build a minimal synthetic reproducer with invented numbers (no PII, real labels, or real amounts), verify it reproduces locally, and show me a ready-to-file draft matching .github/ISSUE_TEMPLATE/tax_law_discrepancy.md for my approval before opening any GitHub issue.
```

Prefer a browser UI? Run `bun run dev` and use **Cross-check against a filed 1040** or **Second Opinion · compare a filed packet** locally at `http://127.0.0.1:8787`.

## Quickstart (Linux, macOS, or WSL)

Prerequisite: [Bun](https://bun.sh) (`>= 1.5.0`, pinned in `.bun-version`). Contributors running the Playwright browser E2E suite also need Node.js for Playwright's postinstall/browser runner.

```bash
git clone https://github.com/eddiefleurent/taxharness.git
cd taxharness
bun install
```

Offline calculations, Transfer Sheets, TXF exports, and e-file reconciliation work immediately for **2022–2026** — no template download or API key needed. To also generate filled official IRS and state AcroForm PDFs (currently tax year 2025 while final 2026 templates publish), download the official PDF templates once:

```bash
make fetch-forms
```

### Path A — Connect an AI Agent (Local Stdio MCP — Strongly Recommended)

You do not need the browser UI at all. Your AI agent can run the entire workflow over local stdio MCP — ingest CSV/XLSX/TXF/PDFs, ask follow-up questions for missing details, calculate federal + state returns, cross-check an already-filed 1040, draft Form 1040-X amendments, and write filled 2025 PDF packets, Transfer Sheets, TXF files, or workpaper ZIPs straight to disk.

Point your MCP client at the absolute path to `src/mcp/server.ts` (avoid relying on `cwd`):

**JSON** (Claude Code: `.mcp.json` in your project; Cursor: `.cursor/mcp.json`; other clients: their MCP config file):

```json
{
  "mcpServers": {
    "taxharness": {
      "command": "bun",
      "args": ["/absolute/path/to/taxharness/src/mcp/server.ts"]
    }
  }
}
```

**TOML** (Codex: `~/.codex/config.toml`):

```toml
[mcp_servers.taxharness]
command = "bun"
args = ["/absolute/path/to/taxharness/src/mcp/server.ts"]
```

Then invoke [`skills/file-return/SKILL.md`](skills/file-return/SKILL.md) explicitly (it is manual-invoke-only via `disable-model-invocation: true`) for guided end-to-end preparation and reconciliation.

> **Compact / Code-Mode by default:** `src/mcp/server.ts` starts in compact code-mode (`tools/list` is ~2 KB / 3 meta-tools instead of ~32 KB / 38 schemas): `taxharness_tool_search`, `taxharness_tool_call`, and `taxharness_code_execute` (a QuickJS WebAssembly sandbox for chaining multi-step calls and what-if comparisons in a single turn). Pass `--tool-mode=full` only if your client requires all 38 schemas up front. See [docs/MCP.md](docs/MCP.md) for full details.

Typical agent flow:
1. `taxharness_workspace_open` → `taxharness_ingest_files` or `taxharness_workspace_patch`
2. `taxharness_validate` → `taxharness_calculate` (`filingReadiness`: `draft` vs `ready`)
3. `taxharness_filing_plan` → `taxharness_transfer_sheet`, `taxharness_txf`, or `taxharness_filing_packet` (filled official PDFs for 2025; transfer sheets/worksheets for 2026)
4. `taxharness_reconcile_external` against your e-file portal's Summary screen before submitting

### Path B — Optional Local Browser UI (Work in Progress)

> **Note:** The local browser UI is an early work-in-progress fallback and is far more limited and rougher than the MCP agent workflow above. Use **Path A (MCP)** if you have an AI coding agent; only reach for the browser UI if you don't use an MCP client.

```bash
bun run dev     # builds the UI and serves http://127.0.0.1:8787
bun run serve   # serves an already-built UI on http://127.0.0.1:8787
```

> If you develop the UI with Vite hot reload (`bun run dev:ui` on `http://localhost:5173`), run `bun run serve` in a second terminal so `/api/*` requests proxy to the local backend. MCP clients should use port 8787 directly; Vite does not proxy `/mcp`.

The workbench listens on loopback (`127.0.0.1`) only. It ships with built-in sample returns, structured file import, Glassbox line receipts, Second Opinion comparison, and PDF/TXF/snapshot export.

## How You Actually File

TaxHarness computes your return locally and prepares verified outputs; you choose the last mile (see [docs/FAQ.md](docs/FAQ.md)):

- **E-file portal + reconciliation (recommended):** Enter amounts from the Transfer Sheet into **FreeTaxUSA** ($0 federal / ~$15.99 state as of 2026), **OLT** ($0 federal / ~$9.95 state as of 2026), **Cash App Taxes** ($0 federal / $0 state for standard single-state returns as of 2026), or **IRS Free File Fillable Forms** ($0 federal-only). Run `taxharness_reconcile_external` against the portal's Summary screen before you sign and submit.
- **Paper filing:** Generate a separated PDF packet with `taxharness_filing_packet` (official filled IRS/state AcroForms for 2025; worksheets for 2026 until final forms publish), print, sign in wet ink, attach physical copies (such as W-2 Copy B), and mail via USPS Certified Mail. Pay any balance due electronically via [IRS Direct Pay](https://www.irs.gov/payments/direct-pay) or your [IRS Online Account](https://www.irs.gov/payments/online-account-for-individuals). Paper returns take longer to process, carry manual key-entry risk, and have no instant e-file receipt.
- **Desktop software or CPA handoff:** Export supported return items (W-2, 1099s, 1099-B lots, Schedule A/C/E, and K-1 records) via `taxharness_txf` (`.txf` v042) for desktop tax software, or hand the Transfer Sheet, source documents, and exports to a CPA or Enrolled Agent.

## Privacy Summary

- **Offline by default:** Manual entry, structured imports, local workspaces, and local MCP make zero network calls.
- **Local storage:** Workspaces are stored under your OS per-user app-data directory (`0700` dirs / `0600` files, override with `TAXHARNESS_WORKSPACE_DIR`).
- **PDFs and images:** `taxharness_ingest_files` local `pdfPages` triage/read and `taxharness_submit_extraction` run locally with no external model client or API-key path; the calling MCP client receives requested page content. Use an offline/self-hosted client for a fully offline workflow.
- **Cloud-LLM caveat:** Connecting a cloud-hosted AI agent to local MCP means anything the agent reads or receives in tool output (including `pdfPages` text or rendered pages) may be sent to that agent's provider.

Read [docs/PRIVACY.md](docs/PRIVACY.md) for the complete data-flow and threat model.

## Architecture & Docs

| Path | Role |
| :--- | :--- |
| `src/tax/` | Pure integer-cent federal and state tax engine, statutory parameters, interview |
| `src/export/` | PDF packets, AcroForm filling, Transfer Sheet, TXF v042, workpaper bundles |
| `src/parsers/` | Deterministic CSV, XLS/XLSX, TXF, and JSON importers (no regex PDF form parsers) |
| `src/pipeline/` | Document ingest, deduplication, and validation of agent-supplied records |
| `src/ai/` | Agent-supplied transcription schemas and untrusted-record normalization (no model client) |
| `src/mcp/core/`, `src/mcp/` | Portable MCP core and local stdio server, QuickJS sandbox, UI bridge |
| `src/ui/`, `src/server/` | Local Review & Export Workbench (React) and loopback Hono server |
| `formal/` | Z3 worksheet proofs, mutation fidelity gate, state/TXF/export verifiers |

Further reading:
- [docs/MCP.md](docs/MCP.md) — MCP transports, compact vs. full mode, QuickJS sandbox, staged batches, UI bridge protocol
- [docs/PRIVACY.md](docs/PRIVACY.md) — Local storage, agent data flow, cloud-LLM caveats
- [docs/FAQ.md](docs/FAQ.md) — Filing options, paper filing tradeoffs, CPA handoff
- [docs/SECOND-OPINION.md](docs/SECOND-OPINION.md) — Comparing filed returns and preparing Form 1040-X
- [docs/VERIFICATION_GAPS.md](docs/VERIFICATION_GAPS.md) — Open gaps and provisional 2026 state parameters
- [docs/ROADMAP.md](docs/ROADMAP.md) — Current priorities and non-goals
- [skills/README.md](skills/README.md) — Agent skills and live MCP capability matrix
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [CHANGELOG.md](CHANGELOG.md)

## License

Licensed under [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and third-party license details.
