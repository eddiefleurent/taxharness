# TaxHarness Portable Agent Skills

These skills follow the open [Agent Skills](https://agentskills.io) `SKILL.md` format (`name` + `description` YAML frontmatter + step-by-step instructions) and work with **Claude Code**, **Codex**, **Cursor**, and any MCP client.

## Available Skills

| Skill | Path | Purpose |
| :--- | :--- | :--- |
| **taxharness-interview** | [`skills/taxharness-interview/SKILL.md`](taxharness-interview/SKILL.md) | Identify missing documents and household changes with the TaxHarness interview MCP tools. |
| **try-taxharness** | [`skills/try-taxharness/SKILL.md`](try-taxharness/SKILL.md) | First-time local setup, privacy inspection, and evaluation with the built-in sample return, a local stdio MCP smoke test, or your own CSV/TXF/Excel/PDF files (routes already-filed returns to **cross-check-return**). |
| **cross-check-return** | [`skills/cross-check-return/SKILL.md`](cross-check-return/SKILL.md) | Cross-check an already-filed return (especially 2025 Form 1040, schedules, and state returns) against TaxHarness locally via `taxharness_second_opinion`, `taxharness_cross_check`, and `taxharness_reconcile_external` (or the **Cross-check against a filed 1040** / **Second Opinion · compare a filed packet** panels), triage differences > $1, and draft a zero-PII discrepancy report only when a real engine bug is found. |
| **file-return** | [`skills/file-return/SKILL.md`](file-return/SKILL.md) | Manual-invoke-only (`disable-model-invocation: true`). Bridge a completed TaxHarness return to an eligible e-file provider (FreeTaxUSA, OLT, Cash App Taxes, IRS Free File Fillable Forms, or TXF) or generate a separated local 2025 paper packet (`taxharness_filing_packet`), with mandatory Summary reconciliation (`taxharness_reconcile_external`). |

---

## Copy-Paste Prompts

### Zero-Clone Prompt — Test-Drive on Your Already-Filed 2025 Return

Download your already-filed 2025 Form 1040 (plus any schedules/state return) and source W-2/1099/CSV files from TurboTax, FreeTaxUSA, H&R Block, or your CPA into a local folder outside the repo (e.g. `~/Downloads/2025-taxes`), then paste this into **Claude Code**, **Codex**, or **Cursor**:

```text
Clone https://github.com/eddiefleurent/taxharness (Bun >= 1.5.0 for contributors/tests; Bun 1.4+ works for filing-only local MCP with `make install-runtime` / `bun install --production`), read skills/cross-check-return/SKILL.md, and run a local cross-check of my already-filed 2025 return and source documents in ~/Downloads/2025-taxes using TaxHarness's local stdio MCP server.

First explain the privacy boundaries (including any cloud-LLM caveat if my client is cloud-hosted) before reading my files. Compare Federal 1040, schedules, and state lines against TaxHarness's integer-cent engine, and triage any difference over $1.

If you find a real TaxHarness bug (not a missing input), build a minimal synthetic reproducer with invented numbers (no PII, real labels, or real amounts), verify it reproduces locally, and show me a ready-to-file draft matching .github/ISSUE_TEMPLATE/tax_law_discrepancy.md for my approval before opening any GitHub issue.
```

### Inside a TaxHarness Checkout — Cross-Check a Filed Form 1040

```text
Read skills/cross-check-return/SKILL.md and automatically cross-check my already-filed Form 1040 against TaxHarness locally, line by line.
```

### Inside a TaxHarness Checkout — Try TaxHarness Locally

```text
Read skills/try-taxharness/SKILL.md and walk me through running TaxHarness locally with zero cloud setup, verifying its privacy model in the code, and testing a return.
```

### Installing into Your Global or Project Skills Directory (Optional)

If you want your agent to discover these skills automatically from any directory, copy or symlink them into your tool's skills folder (for example `.claude/skills/`, `.codex/skills/`, `.agents/skills/`, or `.cursor/skills/`).

---

## Local MCP Server (`bun run mcp`)

Run the server locally from a checkout with Bun and dependencies installed (`bun install`, or `make install-runtime` / `bun install --production` for filing-only / constrained-disk agent sandboxes to skip ~166 MB of Biome/Vitest devDependencies). Contributors and full test/typecheck suites require Bun `>= 1.5.0` (`bun upgrade`); the filing-only local MCP runtime uses no 1.5-only APIs and works on Bun `1.4+`. Use an absolute path in `args` so the client does not depend on `cwd`. Review [docs/MCP.md](../docs/MCP.md) and [docs/PRIVACY.md](../docs/PRIVACY.md) before use.

**JSON (`Claude Code`, `Cursor`, generic MCP clients):**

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

**TOML (`Codex` `~/.codex/config.toml`):**

```toml
[mcp_servers.taxharness]
command = "bun"
args = ["/absolute/path/to/taxharness/src/mcp/server.ts"]
```

### Local HTTP MCP

The local server (`bun run dev` or `bun run serve`, `http://127.0.0.1:8787/mcp`) serves the portable 18-tool subset over Streamable HTTP on loopback only. Non-browser clients may omit `Origin`; browser calls are allowed only from the same loopback origin that serves `/mcp`. There is no hosted endpoint.

Only local stdio accepts `filer` for `taxharness_filing_packet`. Run `bun run test:mcp:live` for a live-socket smoke test of both modes.

## MCP capabilities

Run `tools/list` on the selected transport for its exact input schemas. Regenerate this matrix with `bun scripts/verify/check-active-docs.ts --write`.

<!-- BEGIN generated MCP capabilities -->
Local stdio starts in compact mode: `tools/list` shows only `taxharness_tool_search`, `taxharness_tool_call`, `taxharness_code_execute`. Every tool below is found with the first, run with the second, and can still be called directly; read-only local tools can also be chained in the sandboxed third. Start it with `--tool-mode=full` (`bun run mcp:full`) to list all 39 tools up front.

| Tool | Local stdio (39) | Local HTTP (19) |
| :--- | :---: | :---: |
| `taxharness_amend_return` | Yes | No |
| `taxharness_calculate` | Yes | Yes |
| `taxharness_check_gaps` | Yes | Yes |
| `taxharness_cross_check` | Yes | Yes |
| `taxharness_diff_returns` | Yes | Yes |
| `taxharness_explain_line` | Yes | Yes |
| `taxharness_filing_packet` | Yes | No |
| `taxharness_filing_plan` | Yes | Yes |
| `taxharness_fill_wallet_basis` | Yes | Yes |
| `taxharness_hub_archive` | Yes | No |
| `taxharness_hub_lineage` | Yes | No |
| `taxharness_hub_list` | Yes | No |
| `taxharness_hub_manage` | Yes | No |
| `taxharness_ingest_files` | Yes | No |
| `taxharness_inspect_wash_sales` | Yes | Yes |
| `taxharness_interview` | Yes | Yes |
| `taxharness_receipts` | Yes | Yes |
| `taxharness_reconcile_equity_comp` | Yes | Yes |
| `taxharness_reconcile_external` | Yes | Yes |
| `taxharness_roll_forward` | Yes | No |
| `taxharness_scenario_plan` | Yes | Yes |
| `taxharness_second_opinion` | Yes | Yes |
| `taxharness_submit_extraction` | Yes | No |
| `taxharness_template` | Yes | Yes |
| `taxharness_transfer_sheet` | Yes | Yes |
| `taxharness_txf` | Yes | Yes |
| `taxharness_ui_bridge_start` | Yes | No |
| `taxharness_ui_bridge_stop` | Yes | No |
| `taxharness_validate` | Yes | Yes |
| `taxharness_workpaper_verify` | Yes | Yes |
| `taxharness_workspace_confirm` | Yes | No |
| `taxharness_workspace_export_carryforward` | Yes | No |
| `taxharness_workspace_export_snapshot` | Yes | No |
| `taxharness_workspace_export_workpaper` | Yes | No |
| `taxharness_workspace_open` | Yes | No |
| `taxharness_workspace_patch` | Yes | No |
| `taxharness_workspace_redo` | Yes | No |
| `taxharness_workspace_status` | Yes | No |
| `taxharness_workspace_undo` | Yes | No |

Read these [MCP resources](../src/mcp/core/resources.ts) with `resources/read`:

- `taxharness://catalog` (both modes)
- `taxharness://guides/extraction-records` (local stdio only)
- `taxharness://guides/filing` (both modes)
- `taxharness://guides/interview` (both modes)
- `taxharness://guides/workspace` (local stdio only)
- `taxharness://schema/tax-return-input` (both modes)
<!-- END generated MCP capabilities -->

Exposed prompts (6): `tax_interview`, `cross_check_1040`, `file_return`, `folder_to_filed`, `roll_forward_review`, and `second_opinion_reconcile`.
