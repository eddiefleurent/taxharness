import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/server.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { makeZip } from "../helpers/import-fixtures.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-ingest-ergonomics-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const payloadSchema = z.object({
  warnings: z.array(z.unknown()).default([]),
  input: z.object({ capitalLots: z.array(z.object({ proceedsCents: z.number(), costBasisCents: z.number() })) }).optional(),
  dryRun: z.boolean().optional(),
  rows: z.array(z.unknown()).optional(),
  revision: z.number().optional(),
  error: z.string().optional(),
});

function payloadOf(result: McpToolCallResult) {
  return payloadSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

async function ingest(name: string, content: string | Uint8Array, args: Record<string, unknown> = {}) {
  const path = join(tempDir(), name);
  writeFileSync(path, content);
  return payloadOf(await dispatchLocalIngestFiles({ paths: [path], taxYear: 2025, ...args }));
}

const warningText = (payload: ReturnType<typeof payloadOf>) => JSON.stringify(payload.warnings);

const salesHeader = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis";

describe("ingest ergonomics properties", () => {
  it("points PDF uploads to the direct filed-return comparison, and leaves images alone", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("f1040-filed", "return-packet", "scan"), async (stem) => {
        const pdf = await ingest(`${stem}.pdf`, "%PDF-1.4\n%%EOF\n");
        expect(warningText(pdf)).toContain("taxharness_second_opinion({ packetPdfPath })");
        const image = await ingest(`${stem}.png`, "png");
        expect(warningText(image)).not.toContain("packetPdfPath");
      }),
      { numRuns: 3 },
    );
  });

  it("routes acquisition-history CSVs to capitalAcquisitions in real, dry-run and zipped uploads", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("Date Acquired", "Purchase Date", "Acquisition Date"),
        fc.constantFrom("Quantity", "Cost Basis"),
        fc.boolean(),
        fc.boolean(),
        async (dateHeader, amountHeader, dryRun, zipped) => {
          const csv = `Asset,${dateHeader},${amountHeader}\nBTC,2024-01-02,5\n`;
          const content = zipped ? makeZip([{ name: "wallet-basis.csv", content: csv }]) : csv;
          const payload = await ingest(zipped ? "wallet.zip" : "wallet-basis.csv", content, { dryRun });
          expect(warningText(payload)).toContain("capitalAcquisitions");
          expect(warningText(payload)).toContain("taxharness_fill_wallet_basis");
        },
      ),
      { numRuns: 24 },
    );
  });

  it("does not suggest acquisition history for broken sales exports", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("Description,Date Acquired,Date Sold,Cost Basis", "Description,Date Acquired,Proceeds,Quantity", "Name,Color"),
        fc.boolean(),
        async (header, dryRun) => {
          const payload = await ingest("sales.csv", `${header}\nBTC,2024-01-02,3,4\n`, { dryRun });
          expect(warningText(payload)).not.toContain("capitalAcquisitions");
        },
      ),
      { numRuns: 6 },
    );
  });

  it("gives dry-run PDF previews the same filed-return comparison guidance as a real ingest", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("f1040-filed", "return-packet"), fc.boolean(), fc.boolean(), async (stem, includeInput, zipped) => {
        const pdf = "%PDF-1.4\n%%EOF\n";
        const content = zipped ? makeZip([{ name: `${stem}.pdf`, content: pdf }]) : pdf;
        const payload = await ingest(zipped ? `${stem}.zip` : `${stem}.pdf`, content, { dryRun: true, includeInput });
        expect(payload.dryRun).toBe(true);
        expect(warningText(payload)).toContain("taxharness_second_opinion({ packetPdfPath })");
        expect(warningText(payload)).toContain("pdfPages");
        const image = await ingest(`${stem}.png`, "png", { dryRun: true, includeInput });
        expect(warningText(image)).not.toContain("packetPdfPath");
      }),
      { numRuns: 8 },
    );
  });

  it("treats a generic timestamp column in a purchase log as no evidence of a sale", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("Timestamp", "Timestamp UTC", "Date Time"),
        fc.constantFrom("Purchase Date", "Date Acquired"),
        fc.boolean(),
        fc.boolean(),
        async (timeHeader, dateHeader, dryRun, hasSaleDate) => {
          const header = [timeHeader, "Asset", dateHeader, "Cost Basis", ...(hasSaleDate ? ["Date Sold"] : [])].join(",");
          const payload = await ingest("log.csv", `${header}\n2024-01-02,BTC,2024-01-02,5\n`, { dryRun });
          expect(payload.warnings).not.toHaveLength(0);
          expect(warningText(payload).includes("capitalAcquisitions")).toBe(!hasSaleDate);
        },
      ),
      { numRuns: 16 },
    );
  });

  it("keeps purchase guidance with its own file when a broken sales export shares the filename", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), fc.boolean(), async (purchaseFirst, dryRun, zipped) => {
        const purchases = "Asset,Purchase Date,Cost Basis\nBTC,2024-01-02,5\n";
        const sales = `Description,Date Acquired,Date Sold,Cost Basis\nETH,2024-01-02,2025-02-01,4\n`;
        const paths = (purchaseFirst ? [purchases, sales] : [sales, purchases]).map((csv) => {
          const path = join(tempDir(), zipped ? "export.zip" : "export.csv");
          writeFileSync(path, zipped ? makeZip([{ name: "export.csv", content: csv }]) : csv);
          return path;
        });
        const payload = payloadOf(await dispatchLocalIngestFiles({ paths, taxYear: 2025, dryRun }));
        const hinted = payload.warnings.map((warning) => JSON.stringify(warning).includes("capitalAcquisitions"));
        expect(hinted).toEqual(purchaseFirst ? [true, false] : [false, true]);
      }),
      { numRuns: 8 },
    );
  });

  it("returns the input a real ingest would produce on dryRun with includeInput, without writing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ proceeds: fc.integer({ min: 1, max: 9999 }), basis: fc.integer({ min: 1, max: 9999 }) }), {
          minLength: 1,
          maxLength: 4,
        }),
        async (trades) => {
          const root = tempDir();
          const path = join(tempDir(), "trades.csv");
          const rows = trades.map((trade, i) => `Fund ${i},2024-01-10,2025-02-01,${trade.proceeds}.00,${trade.basis}.00`);
          writeFileSync(path, [salesHeader, ...rows].join("\n"));
          await dispatchWorkspaceTool(
            "taxharness_workspace_open",
            { workspace: "preview", create: true, taxYear: 2025, filingStatus: "single", state: "NC" },
            { root },
          );
          const call = async (extra: Record<string, unknown>) =>
            payloadOf(await dispatchLocalIngestFiles({ paths: [path], workspace: "preview", ...extra }, { root }));
          const compact = await call({ dryRun: true });
          expect(compact.input).toBe(undefined);
          const preview = await call({ dryRun: true, includeInput: true });
          expect(preview.dryRun).toBe(true);
          expect(preview.rows).toHaveLength(trades.length);
          expect(preview.input?.capitalLots.map((lot) => [lot.proceedsCents, lot.costBasisCents])).toEqual(
            trades.map((trade) => [trade.proceeds * 100, trade.basis * 100]),
          );
          const committed = await call({ includeInput: true });
          expect(committed.revision).toBe((preview.revision ?? Number.NaN) + 1);
          expect(committed.input).toEqual(preview.input);
        },
      ),
      { numRuns: 8 },
    );
  });

  it("explains that pdfPages paths must be exactly one PDF and separate from other files", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constant([] as string[]), fc.array(fc.string({ minLength: 1, maxLength: 32 }), { minLength: 2, maxLength: 4 })),
        fc.constantFrom("triage", "read", "render"),
        async (paths, mode) => {
          const documentId = "taxharness-pdf-v1:1:deadbeef";
          const pdfPages =
            mode === "triage"
              ? { mode }
              : mode === "read"
                ? { mode, documentId, firstPage: 1, lastPage: 1 }
                : { mode, documentId, pageNumber: 1 };
          const result = await dispatchLocalIngestFiles({ paths, pdfPages });
          expect(result.isError).toBe(true);
          expect(payloadOf(result).error).toBe("pdfPages requires exactly one PDF path in paths (call separately from CSV/other files).");
        },
      ),
      { numRuns: 18 },
    );
  });

  it("explains that read and render modes need documentId from a prior triage", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("read", "render"), fc.integer({ min: 1, max: 200 }), async (mode, page) => {
        const pdfPages = mode === "read" ? { mode, firstPage: page, lastPage: page } : { mode, pageNumber: page };
        const result = await dispatchLocalIngestFiles({ paths: ["statement.pdf"], pdfPages });
        expect(result.isError).toBe(true);
        expect(payloadOf(result).error).toBe(
          `pdfPages mode "${mode}" requires documentId from a prior pdfPages: { mode: "triage" } call on that PDF.`,
        );
        const leaked = await dispatchLocalIngestFiles({ paths: ["statement.pdf"], pdfPages: { mode: "triage", password: "never" } });
        expect(leaked.isError).toBe(true);
        expect(payloadOf(leaked).error).toContain("Never send passwords");
      }),
      { numRuns: 6 },
    );
  });
});
