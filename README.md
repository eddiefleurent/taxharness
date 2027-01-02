# TaxHarness

**Give your AI agent the tools to prepare your US tax return.**

TaxHarness is an open-source US tax engine and local MCP server. Use it with Claude Code, Codex, Cursor, Grok, Gemini or OpenCode through a client that supports local MCP. Your agent reads documents and asks follow-up questions. TaxHarness calculates federal and state taxes in integer cents, checks for missing information and prepares a return for your review.

We use [formal verification with Z3](formal/README.md) to prove properties of selected tax worksheets and check the code your agent runs.

## Prepare your 2026 return

> **Before sharing documents** — TaxHarness runs locally and makes no model calls. A cloud-backed agent may send documents and tool results to its provider. Keep tax files outside the repository. For fully offline use, choose an offline agent or the [local workbench](#local-workbench). [Privacy guide](docs/PRIVACY.md)

Paste this into your agent. It can handle [setup](#get-started) and use the [interview skill](skills/taxharness-interview/SKILL.md) to work out which documents you need.

```text
Help me prepare my 2026 federal and state tax returns with TaxHarness.
Clone https://github.com/eddiefleurent/taxharness if needed, install
dependencies with Bun 1.5.0 or newer and start the local MCP server.

Read skills/taxharness-interview/SKILL.md. Before opening tax documents,
explain what data could leave my computer and ask which folder to use.
Interview me about what changed in 2026 and identify missing documents.

Follow the folder_to_filed MCP prompt. Use TaxHarness for all calculations.
Show me the federal and state results, any uncertain amounts, provisional
rules and filing blockers. Stop for my review without submitting anything.
```

**2026 status** — Some state figures remain provisional. You can generate transfer sheets and worksheets while [official 2026 PDF forms await verification](docs/VERIFICATION_GAPS.md).

**Want to help test TaxHarness?** [Compare a filed 2025 return](#test-taxharness-with-your-2025-return) and [report a discrepancy](#help-us-find-the-next-bug).

## From a folder of documents to a return

Say you changed jobs, moved states and sold stock. Give your agent access to the folder you choose and ask it to prepare your return. Here’s what the harness gives it.

1. **A return it can edit.** The agent imports brokerage spreadsheets, transcribes W-2s and asks you for missing facts such as your move date. Each change creates a revision you can inspect or undo.
2. **A calculator it can call.** The engine computes federal and state results, flags incomplete records and reports what still needs review. Ask “Why did I go from a refund to owing money?” The agent can compare revisions and trace individual lines to their inputs.
3. **A way to check its work.** The agent can compare against a previously filed return or reconcile your e-file provider’s summary before you submit. You can review the same workspace in a local browser.
4. **A filing handoff.** Generate a transfer sheet, export to desktop software or fill supported official PDFs. You review, sign and submit. TaxHarness cannot e-file for you.

## Get started

Use [Bun](https://bun.sh/) `1.5.0` or newer (`bun upgrade`) for contributing and running the full test/typecheck suites on Linux, macOS or WSL. The filing-only local MCP runtime uses no 1.5-only APIs and works on Bun `1.4+` in constrained sandboxes. TaxHarness requires no account or API key.

```bash
git clone https://github.com/eddiefleurent/taxharness.git
cd taxharness
bun install              # contributors, tests, and local UI
# bun install --production   # filing-only / constrained-disk sandboxes (skips ~166 MB of Biome/Vitest devDependencies)
```

<details>
<summary><strong>Connect your agent to TaxHarness over MCP</strong></summary>

Use the configuration for your client. Replace the example path with the absolute path to your checkout. Make sure the client can find `bun`.

**Claude Code** (`.mcp.json`) or **Cursor** (`.cursor/mcp.json`)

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

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.taxharness]
command = "bun"
args = ["/absolute/path/to/taxharness/src/mcp/server.ts"]
```

</details>

See the [agent tools and guides](skills/README.md), [MCP reference](docs/MCP.md) and [filing handoff](skills/file-return/SKILL.md).

## Test TaxHarness with your 2025 return

Already filed for 2025? Help us test the harness against a return you know. Use the [cross-check skill](skills/cross-check-return/SKILL.md) to compare individual lines, even when the refund matches.

```text
Read skills/cross-check-return/SKILL.md. Explain the privacy implications
before opening files. Rebuild my 2025 return from source documents without
looking at the filed amounts first. Then compare federal and state lines.
Show the first difference over $1 and any lines you couldn't check.
If you suspect a bug, draft a fictional reproducer for me. Don't post it.
```

## TY2025 benchmark results

TaxCalcBench TY2025 covered all 50 households in [Column Tax's benchmark](https://github.com/column-tax/tax-calc-bench/tree/69907a4a) at `69907a4a`. Offline replay used frozen transcriptions of all 214 current-year PDFs.

| Input and answer key | Exact households | Exact cells |
| --- | ---: | ---: |
| Replay with corrected key | **50/50** | **820/820 (100.0%)** |
| Replay with raw published XML | 44/50 | 798/820 (97.3%) |
| Questionnaire-only baseline (`--no-pdf`), corrected | 2/50 | 324/820 (39.5%) |
| Questionnaire-only baseline (`--no-pdf`), raw | 2/50 | 327/820 (39.9%) |

The corrected key uses 22 rows from Pramaana Labs’ independent MIT-licensed ledger and zero TaxHarness-only rows. Replay had zero unavailable cells and zero corrected discrepancies. Raw XML matched 10/10 households (100.0%) each for US, IL and CA. The six raw mismatches (three NY and three VA) reflect upstream XML issues documented in the ledger and Column Tax’s README. See the [evaluation methodology and ledger](scripts/eval/taxcalcbench/README.md).

## Help us find the next bug

**One surprising line is enough to start.** You can help without writing code. Try a situation you know well, such as a move between states, a corrected 1099 or a stock sale with a wash adjustment.

- [Report a wrong amount or filing warning](https://github.com/eddiefleurent/taxharness/issues/new?template=tax_law_discrepancy.md). Include the year, filing status, state, form and line, expected and actual amounts in cents, and the instructions you used.
- [Request a missing rule](https://github.com/eddiefleurent/taxharness/issues/new?template=missing-rule.yml) or [report a broken import, export or UI step](https://github.com/eddiefleurent/taxharness/issues/new?template=bug_report.md). Tell us the smallest set of steps that reproduces it.
- **Want to write code?** Pick a [known gap](docs/VERIFICATION_GAPS.md), build a failing test with invented inputs and an independently worked answer, then follow the [contributor guide](CONTRIBUTING.md).

**GitHub issues are public.** Reproduce the problem with invented numbers and labels. Never post real returns, screenshots of tax records, raw PDFs, identifying information or credentials. [Report security and privacy issues privately](SECURITY.md).

## Local workbench

Run `bun run dev` and open [the workbench](http://127.0.0.1:8787) to enter amounts, import structured files or [compare filed lines](docs/SECOND-OPINION.md) without an agent. The browser UI is still in development. To review an agent’s live workspace, ask it to [start the local UI bridge](docs/MCP.md) and keep the session link private.

## Coverage and filing limits

- **Calculations** cover federal Form 1040 and supported schedules for 2022–2026, with rules for all 50 states and DC. Coverage varies by year, form and jurisdiction. [Some 2026 state figures remain provisional](docs/VERIFICATION_GAPS.md).
- **Exports** include transfer sheets, TXF files and workpapers. For supported **2025** official PDFs, run `make fetch-forms YEAR=2025 STATE=<CODE>` (or `STATE=none` for federal-only) instead of downloading all years and all states by default. Some states get calculation worksheets only. **2026** filled official PDFs are pending final templates and verification.
- **Filing** stays with you. TaxHarness does not transmit returns to the IRS or states. Review figures against official instructions before filing or sharing them with your preparer. This software does not provide tax advice. [Filing options and FAQ](docs/FAQ.md)

[Roadmap](docs/ROADMAP.md) · [Changelog](CHANGELOG.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [AGPL-3.0-only](LICENSE) · [Notice](NOTICE) · [Third-party licenses](THIRD_PARTY_NOTICES.md)
