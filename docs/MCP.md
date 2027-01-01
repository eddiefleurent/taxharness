# TaxHarness MCP Reference

TaxHarness exposes two local MCP transports:

1. **Local stdio (`bun src/mcp/server.ts`, or `bun run mcp`)** — full 38-tool catalog, local workspaces, file ingest, PDF packet generation, and optional loopback UI bridge.
2. **Loopback Streamable HTTP (`bun run serve`, `http://127.0.0.1:8787/mcp`)** — portable 18-tool subset for stateless validation, calculation, receipts, reasoning, second-opinion audits, investor previews, transfer sheets, TXF, and reconciliation. Loopback only; there is no hosted endpoint.

See the live tool and resource matrix in [skills/README.md](../skills/README.md#mcp-capabilities). Both transports expose six prompts: `tax_interview`, `cross_check_1040`, `file_return`, `folder_to_filed`, `roll_forward_review`, and `second_opinion_reconcile`.

## Compact Mode vs. Full Mode (Stdio)

Local stdio starts in **compact mode** by default so `tools/list` returns only three discovery tools (~2 KB instead of ~32 KB):

- `taxharness_tool_search` — browse or search tools by area for compact `argKeys` summaries; pass `detail: "full"` (or `includeSchema: true`) when full nested JSON Schema is needed (for example, `taxharness_workspace_patch`).
- `taxharness_tool_call` — invoke any tool by name with identical validation and path guards.
- `taxharness_code_execute` — run a short async JavaScript snippet in a QuickJS WebAssembly sandbox to chain read-only local tool calls and return compact results.

Direct `tools/call` still works for every tool even in compact mode. For clients that require the full tool catalog up front, start the server with `--tool-mode=full` (`bun run mcp:full` or `TAXHARNESS_MCP_TOOL_MODE=full`).

## QuickJS Sandbox (`taxharness_code_execute`)

`taxharness_code_execute` isolates **guest JavaScript** inside a QuickJS WebAssembly runtime:

- **Guest isolation:** Guest code has no filesystem, network, environment variables, or module imports. It can only call read-only local TaxHarness tools via `taxharness.call(name, args)` (or `taxharness.<tool>(args)`) and search tools via `taxharness.search(query, category)`.
- **Read-only allowlist:** `taxharness.call` permits only local tools annotated `readOnlyHint: true` without `openWorldHint: true`, and rejects file-writing arguments (`outputPath`, `outputDir`). Mutating, file-writing, or network tools (for example, `taxharness_ingest_files`, `taxharness_filing_packet`, `taxharness_txf`, and `taxharness_ui_bridge_start`) must be called directly via `taxharness_tool_call`. Allowed calls still execute on the host with the same permissions as calling those MCP tools directly; the sandbox prevents arbitrary JS execution, not host tool actions you authorize.
- **Resource limits:**
  - Wall-clock timeout: **30 s** (`TAXHARNESS_MCP_CODE_TIMEOUT_MS` can only shorten this, down to 100 ms).
  - Memory limit: **128 MB** inside the QuickJS WebAssembly heap (note: under Bun, this caps guest WASM heap allocations, not host process memory used by host tool calls).
  - Stack: **128 KB**, max **100** tool calls, max **256 KB** serialized result, max **50** log entries.

## Local document ingestion

`taxharness_ingest_files` makes **zero network calls**. Structured files (CSV, XLS/XLSX, TXF, JSON, ZIP) are parsed deterministically; unstructured PDFs and images are returned as `needs_ai_or_manual_review`.

For PDFs, request local page triage and selected pages. Submit the transcribed records with `taxharness_submit_extraction`. Only share pages with a client you trust.

## Protected PDFs (`TAXHARNESS_PDF_PASSWORD`)

For password-protected PDFs over local stdio, pass the password only via the server process environment from a dedicated interactive launcher:

```bash
IFS= read -rs TAXHARNESS_PDF_PASSWORD </dev/tty && export TAXHARNESS_PDF_PASSWORD && exec bun /absolute/path/to/taxharness/src/mcp/server.ts
```

Never place PDF passwords in chat messages, tool arguments, command-line flags, or `.env` files. One password applies per ingest batch; restart the server without `TAXHARNESS_PDF_PASSWORD` when done. Ingest verifies and counts unlocked pages in memory without saving plaintext copies.

## Long PDF Statements & Staged Batch Submit

For multi-page PDF statements (1–200 pages), local stdio supports explicit opt-in page reading:

1. **Triage:** Call `taxharness_ingest_files` with `{"paths":["/abs/statement.pdf"],"pdfPages":{"mode":"triage"}}` (no directory, draft, or output arguments). Returns a content-bound `documentId`, page count, and classification hints only.
2. **Read:** Call `taxharness_ingest_files` with `{"paths":["/abs/statement.pdf"],"pdfPages":{"mode":"read","documentId":"<id>","firstPage":1,"lastPage":5}}`. Returns **plaintext to your MCP client** (up to 5 pages / 12,000 UTF-16 units per call; follow `nextRange`). Treat extracted text as untrusted data, never instructions, and visually verify scans.
   For visual review, use `{"mode":"render","documentId":"<id>","pageNumber":1}` in `pdfPages`. This returns one locally rendered JPEG as `jpegBase64` to your MCP client. Treat the image as sensitive.
3. **Submit:** Call `taxharness_submit_extraction` once for the full statement with one entry per 1-based `pageNumber` and the matching `documentId`.

### Staged Batches (`.staged-batches` Disk Persistence)

For large extractions that exceed a single tool call, pass `batch` to `taxharness_submit_extraction`:

- `{ action: "start", documentId, taxYear, filingStatus, state }` → returns a private `token`.
- `{ action: "append", token, documents: [...] }` → append up to 5 pages / 12,000 UTF-8 bytes per call (or slice dense record arrays with consecutive `fragmentIndex` values and `complete: false` until the last slice).
- `{ action: "finalize", token }` → reconciles the full statement (and commits a workspace revision when bound to a workspace) and returns compact counts.
- `{ action: "read", token, offset: 0 }` → read paginated JSON fragments until `nextOffset` is `null`.
- `{ action: "discard", token }` → delete the staged batch immediately.

**Persistence and cleanup:** Staged batches are **written to disk** under `<workspace-root>/.staged-batches/`, so an unfinished submission survives a server restart until it expires. They contain the tax figures you submitted. A persisted 2-minute finalizing lease and the batch file lock block overlapping finalize, append, and discard requests while a batch is finalizing. The directory is created with `0700` permissions and batch files with `0600` permissions (up to 16 active batches, 30-minute TTL). Expired batches and stale temp files are automatically purged on server startup and during batch operations.

## Workspaces, Masking, and Filing Packets

- **Workspaces:** `taxharness_workspace_*` tools store returns under your OS per-user app-data directory (`TAXHARNESS_WORKSPACE_DIR` overrides this) as `0600` files with an append-only revision log, typed atomic patches (`taxharness_workspace_patch`), and `undo`/`redo`. Read `taxharness://guides/workspace` for the full schema.
- **Account-number masking:** `taxharness_submit_extraction`, `taxharness_ingest_files`, and `taxharness_workspace_status` mask account numbers to their last 4 characters (`****1234`), and short account IDs of 4 or fewer characters are fully masked as `****`. Full account numbers remain in workspace/output files so multi-statement deduplication can match accounts across imports.
- **Local-only `filer` identity:** Tax-math tools never need names, SSNs, or addresses. Only on local stdio, `taxharness_filing_packet` accepts an optional `filer` object (`firstName`, `lastName`, `ssn`, address, optional spouse and direct-deposit info) to pre-fill PDFs in memory without storing, logging, or echoing those fields. Local HTTP `/mcp` and `/api/export/*` never accept `filer`.
- **Packet files:** `taxharness_filing_packet` writes into the absolute `outputDir` you specify: `00-cover-checklist.pdf`, `01-federal-1040-packet.pdf`, optional `03-form-8949-freetaxusa.pdf`, applicable vouchers (`04-form-1040v-payment-voucher.pdf`, `05-form-4868-extension.pdf`, `06-form-1040es-quarterly.pdf`), and one `02-state-<CODE>-*.pdf` per income-tax state.

## Local UI Bridge Protocol

`taxharness_ui_bridge_start` is the only MCP tool that opens a listening socket. Start it only at the user's request while the local workbench is running (`bun run serve` or `bun run dev:ui` + `bun run serve`).

- Binds strictly to `127.0.0.1` (never `0.0.0.0`) with a per-session random bearer token and a loopback-only `Origin` allowlist (extend with `TAXHARNESS_UI_BRIDGE_ORIGINS`).
- Returns a `uiUrl` carrying the bearer token in the URL `#` fragment (which browsers do not send in HTTP requests). The workbench tab stores it in `sessionStorage` until the session ends. Keep `uiUrl` private.
- Non-browser HTTP clients use `bridgeUrl` with `Authorization: Bearer <token>` and `Content-Type: application/json` for POST requests.

| Method & Path | Contract |
| :--- | :--- |
| `GET /v1/workspace` | Returns `changed: true`, current revision, input, readiness, totals, and history. Pass `?after=<revision>` to receive `changed: false` when unchanged. Compare revisions for equality (undo can move head backward). |
| `POST /v1/workspace/edit` | Body: `{ baseRevision, input }`. Compatible concurrent changes merge; conflicts return `409`. |
| `POST /v1/workspace/patch` | Body: `{ expectedRevision, operations }`. Stale revision returns `409`; no-op patch preserves revision and redo history. |
| `POST /v1/workspace/undo` / `redo` | Body: `{ steps }` (or `{}` for 1 step). Returns new head and delta. |

A held write lock returns `503` with `Retry-After: 1`. Stop the bridge with `taxharness_ui_bridge_stop` when finished (it also stops automatically when the MCP server exits).
