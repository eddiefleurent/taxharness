# Privacy & Local Data Flows

TaxHarness is designed to run on your own machine with no hosted backend, no telemetry, and no account.

## 1. Default Offline Mode

Setup commands (`bun install`, `make fetch-forms`) download files but send no tax data. After that, TaxHarness makes **zero network calls** by default:

- Manual data entry and built-in sample returns run entirely in local TypeScript (`src/tax/`).
- Deterministic structured imports (CSV, XLS/XLSX, TXF, JSON, ZIP) are parsed locally (`src/parsers/`).
- Local MCP (`bun run mcp`) and the local workbench (`bun run serve`) require no API keys and never phone home.

## 2. Optional BYOK OpenRouter Extraction

Unstructured PDF and image extraction is **opt-in**:

- **Local workbench:** Nothing is sent until you configure `OPENROUTER_API_KEY` in the local server environment and explicitly consent in the UI.
- **Local stdio MCP:** `taxharness_ingest_files` makes outbound requests to OpenRouter **only** when called with `useByokAi: true` and `OPENROUTER_API_KEY` is set in the server process environment.
- **What is sent:** Unredacted PDF/image page content is sent directly from your local server to OpenRouter (`src/ai/gateway.ts`). Provider charges may apply.
- **ZDR routing preference:** Every OpenRouter request sets `provider: { zdr: true }` (enforced by structural invariant tests in `tests/infra/structural-invariants.test.ts`). This is a **routing preference** instructing OpenRouter to route only to Zero Data Retention endpoints — it depends on OpenRouter and upstream provider compliance, not cryptographic isolation. Review OpenRouter's ZDR documentation before enabling BYOK extraction.
- **Key placement:** Keep `OPENROUTER_API_KEY` in the server process environment or a gitignored `.env` file. It is never needed in browser configuration.

## 3. Cloud-LLM Host Caveat (MCP)

Running the TaxHarness MCP server locally does **not** make your AI client local. If you connect a cloud-hosted AI assistant to local stdio MCP:

- Any tool arguments, workspace snapshots, `pdfPages` plaintext reads, or `filer` details (names, SSNs, addresses, bank routing/account numbers) passed through the conversation may be transmitted to and processed by your AI client's model provider under their privacy policy.
- If you do not want SSNs or raw tax documents sent to a cloud LLM provider, omit `filer` (hand-fill identity fields on the printed PDF) and avoid passing raw PDFs or PII through cloud chat sessions.

## 4. Local Disk & Browser Storage

TaxHarness stores working state locally on your device:

- **Workspaces:** Stored under your OS per-user app-data directory by default (not inside the git repository):
  - Linux: `$XDG_DATA_HOME/taxharness/workspaces` (or `~/.local/share/taxharness/workspaces`)
  - macOS: `~/Library/Application Support/taxharness/workspaces`
  - Windows: `%LOCALAPPDATA%/taxharness/workspaces` (or `%APPDATA%/taxharness/workspaces`)
  - Override with `TAXHARNESS_WORKSPACE_DIR`. Workspace directories use `0700` permissions and files use `0600` permissions.
- **Staged MCP batches:** Large multi-call `taxharness_submit_extraction` batches are persisted under `<workspace-root>/.staged-batches/` (`0700` directory, `0600` files, 30-minute TTL). Expired batches and stale temp files are purged automatically on server startup and during batch operations, or immediately via `action: "discard"`.
- **Browser storage:** When using the local workbench, draft returns can be saved in browser `localStorage` on your device. If you start a live MCP UI bridge (`taxharness_ui_bridge_start`), the per-session bearer token is kept in that tab's `sessionStorage` until the session ends.
- **Exports & backups:** Exported PDFs, `.txf` files, workpaper ZIPs, and Workspace Backup JSONs contain sensitive tax figures and stay wherever you save them. Never commit them to git.

## 5. Local HTTP Security Model

The local server (`src/server/local-server.ts`) and optional UI bridge (`taxharness_ui_bridge_start`) follow a **single-user, trusted-device** model:

- Both bind to `127.0.0.1` by default, refuse non-loopback hosts, and enforce loopback `Origin` checks and strict CSP headers.
- The local UI bridge adds a per-session random bearer token and accepts only allowed loopback origins (extendable with `TAXHARNESS_UI_BRIDGE_ORIGINS` for local dev servers like Vite).
- Do not expose the local server or MCP HTTP endpoint to a LAN, reverse proxy, or public internet.
