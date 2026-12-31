import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { startUiBridge } from "../../src/mcp/bridge/ui-bridge.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool, readWorkspaceInput } from "../../src/mcp/workspace/tools.js";
import { maskAccountId } from "../../src/redaction/index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-accounts-")));
  roots.push(root);
  return root;
}

const lotRows = z.array(z.looseObject({ id: z.string(), accountId: z.string().optional(), proceedsCents: z.number() }));
const lotsOf = z.object({ capitalLots: lotRows });
const submitted = z.object({
  draft: z.looseObject({ capitalLots: lotRows }),
  deduplicatedCount: z.number(),
  warnings: z.array(z.object({ code: z.string() })),
});

type Reply = { isError?: boolean; content: ReadonlyArray<{ text: string }>; structuredContent?: unknown };
function payloadOf(reply: Reply): { text: string; payload: Record<string, unknown> } {
  if (reply.isError) throw new Error(reply.content[0]?.text);
  return { text: JSON.stringify(reply), payload: z.record(z.string(), z.unknown()).parse(JSON.parse(reply.content[0]?.text ?? "{}")) };
}

const digits = (length: number) => fc.stringMatching(new RegExp(`^[1-9][0-9]{${length - 1}}$`));
const account = fc.record({ shape: fc.constantFrom("plain", "dashed", "hash"), head: digits(8), tail: digits(4) });
const accountText = ({ shape, head, tail }: { shape: string; head: string; tail: string }) =>
  shape === "plain" ? `${head}${tail}` : shape === "dashed" ? `ZQ-${head}-${tail}` : `Acct #${head}${tail}`;

const FULL = "ZQ-99817263";
const MASKED = "****7263";
const lot = {
  source: "1099-b",
  broker: "Synthetic Brokerage",
  description: "100 sh Alpha",
  term: "short",
  covered: true,
  dateAcquired: "2025-01-06",
  dateSold: "2025-06-02",
  proceedsCents: 400_000,
  costBasisCents: 300_000,
};
const statement = (path: string, accountId = FULL, copies = 1) => ({
  sourcePath: path,
  capitalLots: Array.from({ length: copies }, () => ({ ...lot, accountId })),
});
const setup = { taxYear: 2025, filingStatus: "single", state: "TX" };

async function submit(args: Record<string, unknown>) {
  return submitted.parse(payloadOf(await dispatchLocalSubmitExtraction({ ...setup, ...args })).payload);
}

describe("account numbers in local MCP responses", () => {
  it("returns only the last four characters of any account number submitted or stored in a draft", async () => {
    await fc.assert(
      fc.asyncProperty(account, account, async (first, second) => {
        const [incoming, drafted] = [accountText(first), accountText(second)];
        const acquisition = { id: "a", broker: "B", description: "Coin", accountId: drafted, dateAcquired: "2025-01-02" };
        const { text, payload } = payloadOf(
          await dispatchLocalSubmitExtraction({
            draft: { ...setup, capitalLots: [{ ...lot, id: "kept", accountId: drafted }], capitalAcquisitions: [acquisition] },
            documents: [statement("/tmp/a.pdf", incoming)],
          }),
        );
        expect(text).not.toContain(first.head);
        expect(text).not.toContain(second.head);
        expect(submitted.parse(payload).draft.capitalLots.map((row) => row.accountId)).toEqual([`****${second.tail}`, `****${first.tail}`]);
      }),
      { numRuns: 40 },
    );
  });

  it("shortens other masks to the same form and leaves tokens and short labels as they are", () => {
    for (const value of ["XXXX-1234", "ending in 1234", "x1234", "Acct #AB1234"]) expect(maskAccountId(value)).toBe("****1234");
    for (const value of ["****1234", "<ACCOUNT_ab12cd34>"]) expect(maskAccountId(value)).toBe(value);
  });

  it("keeps full account numbers in the workspace and out of the submit, ingest, preview and status replies", async () => {
    const root = tempRoot();
    const csvPath = join(root, "sales.csv");
    writeFileSync(
      csvPath,
      `Account,Security Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered\n${FULL},Beta,2025-01-06,2025-06-02,90.00,80.00,Short Term,Yes\n`,
    );
    const opened = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "w", ...setup }, { root }));
    const outputPath = join(root, "draft.json");
    const replies = [
      opened,
      payloadOf(await dispatchLocalIngestFiles({ workspace: "w", paths: [csvPath], dryRun: true }, { root })),
      payloadOf(await dispatchLocalIngestFiles({ workspace: "w", paths: [csvPath], includeInput: true }, { root })),
      payloadOf(await dispatchLocalIngestFiles({ ...setup, paths: [csvPath] }, { root })),
      payloadOf(await dispatchLocalIngestFiles({ ...setup, paths: [csvPath], outputPath, includeInput: true }, { root })),
      payloadOf(
        await dispatchLocalSubmitExtraction({ workspace: "w", includeInput: true, documents: [statement("/tmp/a.pdf")] }, { root }),
      ),
      payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "w", includeInput: true }, { root })),
    ];
    expect(replies.map((reply) => reply.text.includes("998172"))).toEqual(replies.map(() => false));
    expect(replies.map((reply) => reply.text.includes(MASKED))).toEqual([false, true, true, true, true, true, true]);
    const stored = readWorkspaceInput("w", root);
    expect(lotsOf.parse(stored.ok ? stored.input : {}).capitalLots.map((row) => row.accountId)).toEqual([FULL, FULL]);
    expect(lotsOf.parse(JSON.parse(readFileSync(outputPath, "utf8"))).capitalLots.map((row) => row.accountId)).toEqual([FULL]);
  });

  it("masks a staged batch result while the UI bridge still reads the full number", async () => {
    const root = tempRoot();
    const staged = createStagedSubmit({ root });
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "w", ...setup }, { root });
    const documentId = `taxharness-pdf-v1:1:${"a".repeat(64)}`;
    const { token } = z
      .object({ token: z.string() })
      .parse(payloadOf(await staged.dispatch({ action: "start", documentId, workspace: "w", includeInput: true })).payload);
    const page = { documentId, pageNumber: 1, pageKind: "tax_form", legibility: "clear", capitalLots: [{ ...lot, accountId: FULL }] };
    payloadOf(await staged.dispatch({ action: "append", token, documents: [page] }));
    payloadOf(await staged.dispatch({ action: "finalize", token }));
    const read = payloadOf(await staged.dispatch({ action: "read", token, offset: 0 })).text;
    expect(read).toContain(MASKED);
    expect(read).not.toContain("998172");

    const started = await startUiBridge({ workspace: "w", root, origins: ["https://example.org", "http://localhost:5173"] });
    if (!started.ok) throw new Error(started.error);
    try {
      expect(started.bridge.origins).toEqual(["http://localhost:5173"]);
      const response = await fetch(`${started.bridge.url}/v1/workspace`, { headers: { authorization: `Bearer ${started.bridge.token}` } });
      const body = z.object({ input: lotsOf }).parse(await response.json());
      expect(body.input.capitalLots.map((row) => row.accountId)).toEqual([FULL]);
    } finally {
      await started.bridge.close();
    }
  });

  it("recognizes the same statement again after its draft came back masked", async () => {
    for (const accountId of [FULL, "Acct #99817263", "XXXX-7263"]) {
      const documents = [statement("/tmp/a.pdf", accountId, 2)];
      const first = await submit({ documents });
      expect(first.draft.capitalLots).toHaveLength(2);
      const again = await submit({ draft: first.draft, documents });
      expect(again).toMatchObject({ draft: first.draft, deduplicatedCount: 2, warnings: [] });
      const grown = await submit({ draft: first.draft, documents: [statement("/tmp/a.pdf", accountId, 3)] });
      expect(grown.draft.capitalLots).toHaveLength(3);
    }
  });

  it("keeps and flags a matching sale from another statement when the draft only holds a masked number", async () => {
    for (const accountId of [FULL, "Acct #99817263"]) {
      const first = await submit({ documents: [statement("/tmp/a.pdf", accountId)] });
      const second = await submit({ draft: first.draft, documents: [statement("/tmp/b.pdf", accountId)] });
      expect(second.draft.capitalLots).toHaveLength(2);
      expect(second.warnings.map((warning) => warning.code)).toEqual(["ambiguous_duplicate_lot"]);
      const other = await submit({ draft: first.draft, documents: [statement("/tmp/b.pdf", "ZQ-99810000")] });
      expect(other.warnings.map((warning) => warning.code)).not.toContain("ambiguous_duplicate_lot");
    }
  });

  it("recognizes a file again when the saved base draft came from a masked reply, one sale per account", async () => {
    const root = tempRoot();
    const csvPath = join(root, "sales.csv");
    const basePath = join(root, "base.json");
    const row = (accountId: string) => `${accountId},Beta,2025-01-06,2025-06-02,90.00,80.00,Short Term,Yes`;
    writeFileSync(
      csvPath,
      ["Account,Security Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered", row(FULL), row("ZQ-11112222")].join("\n"),
    );
    const ingested = z.object({ input: z.looseObject({ capitalLots: lotRows }) });
    const first = ingested.parse(payloadOf(await dispatchLocalIngestFiles({ ...setup, paths: [csvPath] }, { root })).payload).input;
    expect(first.capitalLots.map((entry) => entry.accountId)).toEqual([MASKED, "****2222"]);
    writeFileSync(basePath, JSON.stringify(first));
    const replayed = payloadOf(await dispatchLocalIngestFiles({ paths: [csvPath], baseInputPath: basePath, includeInput: true }, { root }));
    expect(replayed.payload).toMatchObject({ duplicatesDropped: 2, input: { capitalLots: first.capitalLots } });
    const preview = payloadOf(await dispatchLocalIngestFiles({ paths: [csvPath], baseInputPath: basePath, dryRun: true }, { root }));
    expect(preview.payload).toMatchObject({ newCount: 0, onReturnCount: 2 });
  });

  it("keeps the stored number when a masked draft is patched back and accepts a real change", async () => {
    const root = tempRoot();
    const capitalLots = [{ ...lot, id: "s", accountId: FULL }];
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "w", input: { ...setup, capitalLots } }, { root });
    const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "w", includeInput: true }, { root }));
    const [echoed] = z.object({ input: lotsOf }).parse(status.payload).input.capitalLots;
    expect(echoed?.accountId).toBe(MASKED);
    const patch = async (changes: unknown) =>
      payloadOf(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "w", operations: [{ op: "update", collection: "capitalLots", id: "s", changes }] },
          { root },
        ),
      );
    const storedLots = () => {
      const stored = readWorkspaceInput("w", root);
      return lotsOf.parse(stored.ok ? stored.input : {}).capitalLots;
    };
    await patch({ ...echoed, proceedsCents: 410_000 });
    expect(storedLots()).toMatchObject([{ id: "s", accountId: FULL, proceedsCents: 410_000 }]);
    await patch({ accountId: "ZQ-55500000" });
    expect(storedLots()).toMatchObject([{ accountId: "ZQ-55500000" }]);
  });
});
