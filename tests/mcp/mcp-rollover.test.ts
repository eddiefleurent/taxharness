import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { startHeadless } from "../helpers/mcp-headless-client.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-rollover-")));
  dirs.push(dir);
  return dir;
}

const PAGES: Array<[string[], string]> = [
  [["Form 1040", "U.S. Individual Income Tax Return 2024", "Attach Forms W-2 and 1099-R if tax was withheld."], "form_1040"],
  [["SCHEDULE D (Form 1040)", "Capital Gains and Losses", "Totals reported on Form 1099-B", "Attachment Sequence No. 12"], "schedule_d"],
  [
    ["Form 8949", "Sales and Other Dispositions of Capital Assets", "Form 1099-B basis reported", "Attachment Sequence No. 12A"],
    "form_8949",
  ],
  [["Form 1116", "Foreign Tax Credit (Individual, Estate, or Trust)"], "form_1116"],
  [["Form 8582", "Passive Activity Loss Limitations"], "form_8582"],
  [["Form 8801", "Credit for Prior Year Minimum Tax"], "form_8801"],
  [["Form 540", "California Resident Income Tax Return"], "state_return"],
  [["Form 1099-B", "Proceeds From Broker and Barter Exchange Transactions", "Report on Form 8949"], "1099-b"],
];

async function filedReturnPdf(dir: string): Promise<string> {
  const doc = await PDFDocument.create();
  for (const [lines] of PAGES) {
    const page = doc.addPage();
    lines.forEach((line, row) => {
      page.drawText(line, { x: 20, y: 760 - row * 14, size: 9 });
    });
  }
  const path = join(dir, "filed-2024.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

const PRIOR_PACKET = {
  taxYear: 2024,
  confirmed: true,
  lines: [
    {
      form: "Form 1040",
      line: "24",
      amountCents: 1_200_000,
      evidence: { page: 1, printedLabel: "Form 1040 line 24 Total tax", legibility: "clear" },
    },
  ],
  warnings: [],
  carryovers: {
    shortTermLossCarryforwardCents: 300_000,
    longTermLossCarryforwardCents: 150_000,
    foreignTaxCreditVintages: [{ basket: "passive", originYear: 2022, amountCents: 40_000 }],
    safeHarbor: { priorYearAgiCents: 9_000_000, priorYearTaxCents: 1_200_000, priorYearFilingStatus: "single" },
  },
};

const ledger = z.object({
  reviewed: z.boolean(),
  sourceYear: z.number(),
  entries: z.array(z.object({ kind: z.string(), amountCents: z.number(), provenance: z.string() })),
});
const statusInput = z.object({ input: z.object({ taxYear: z.number(), carryoverLedger: ledger }).passthrough() });
const rows = z.array(
  z.object({
    index: z.number(),
    status: z.string(),
    workspaceCents: z.number().nullable(),
    evidence: z.object({ page: z.number(), printedLabel: z.string(), legibility: z.string() }).optional(),
  }),
);
const readiness = z.object({
  candidate: z.boolean(),
  ready: z.boolean(),
  actionableIndexes: z.array(z.number()),
  degradedIndexes: z.array(z.number()),
  unsourcedIndexes: z.array(z.number()),
  hints: z.array(z.string()),
});

describe("local MCP rollover flow over stdio", () => {
  it("triages filed-return pages, rolls a confirmed packet forward and returns evidence with 1040-X readiness", async () => {
    const dir = tempDir();
    const pdfPath = await filedReturnPdf(dir);
    const client = await startHeadless(dir, []);
    try {
      const triage = await client.call("taxharness_ingest_files", { paths: [pdfPath], pdfPages: { mode: "triage" } });
      const pages = z.array(z.object({ pageNumber: z.number(), classification: z.string() })).parse(triage.pages);
      expect(pages.map((page) => page.classification)).toEqual(PAGES.map(([, expected]) => expected));

      const unconfirmed = await client.error("taxharness_workspace_open", {
        workspace: "next-year",
        rollForwardFromPacket: { ...PRIOR_PACKET, confirmed: false },
      });
      expect(String(unconfirmed.error)).toContain("confirmed");
      const mixed = await client.error("taxharness_workspace_open", {
        workspace: "next-year",
        rollForwardFromPacket: PRIOR_PACKET,
        input: { taxYear: 2025 },
      });
      expect(String(mixed.error)).toContain("Provide only one");

      const opened = await client.call("taxharness_workspace_open", {
        workspace: "next-year",
        rollForwardFromPacket: PRIOR_PACKET,
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
      });
      expect(opened.created).toBe(true);
      const rollover = z
        .object({ safeHarbor: z.object({ percentOfPriorYearTax: z.number() }).nullable(), warnings: z.array(z.string()) })
        .parse(opened.rollover);
      expect(rollover.safeHarbor?.percentOfPriorYearTax).toBe(100);
      expect(rollover.warnings.join(" ")).toContain("omitted amounts are not zero");

      const status = statusInput.parse(await client.call("taxharness_workspace_status", { workspace: "next-year", includeInput: true }));
      expect(status.input.taxYear).toBe(2025);
      expect(status.input.carryoverLedger.reviewed).toBe(false);
      expect(status.input.carryoverLedger.sourceYear).toBe(2024);
      const kinds = status.input.carryoverLedger.entries.map((row) => [row.kind, row.amountCents, row.provenance]);
      expect(kinds).toEqual(
        expect.arrayContaining([
          ["shortTerm", 300_000, "user_attested"],
          ["longTerm", 150_000, "user_attested"],
          ["ftcPassive", 40_000, "user_attested"],
        ]),
      );

      const entryCount = status.input.carryoverLedger.entries.length;
      const stale = await client.error("taxharness_workspace_confirm", {
        workspace: "next-year",
        confirmCarryoverLedger: { sourceYear: 2024, entryCount: entryCount + 1 },
      });
      expect(String(stale.error)).toContain("changed");
      const wrongYear = await client.error("taxharness_workspace_confirm", {
        workspace: "next-year",
        confirmCarryoverLedger: { sourceYear: 2023, entryCount },
      });
      expect(String(wrongYear.error)).toContain("taxharness_workspace_status");
      const confirmed = await client.call("taxharness_workspace_confirm", {
        workspace: "next-year",
        confirmCarryoverLedger: { sourceYear: 2024, entryCount },
      });
      expect(confirmed.carryoverLedgerReviewed).toBe(true);
      const reviewed = statusInput.parse(await client.call("taxharness_workspace_status", { workspace: "next-year", includeInput: true }));
      expect(reviewed.input.carryoverLedger.reviewed).toBe(true);
      expect(reviewed.input.carryoverLedger.entries).toEqual(status.input.carryoverLedger.entries);
      const again = await client.error("taxharness_workspace_confirm", {
        workspace: "next-year",
        confirmCarryoverLedger: { sourceYear: 2024, entryCount },
      });
      expect(String(again.error)).toContain("already confirmed");

      const evidence = { page: 1, printedLabel: "Form 1040 line 11 Adjusted gross income", legibility: "degraded" };
      const baseline = await client.call("taxharness_second_opinion", {
        workspace: "next-year",
        packet: { taxYear: 2025, lines: [{ form: "Form 1040", line: "11", amountCents: 0, evidence }] },
      });
      const workspaceCents = rows.parse(baseline.rows)[0]?.workspaceCents ?? 0;
      const opinion = await client.call("taxharness_second_opinion", {
        workspace: "next-year",
        packet: {
          taxYear: 2025,
          lines: [
            { form: "Form 1040", line: "11", amountCents: workspaceCents + 50_000, evidence },
            { form: "Form 1040", line: "15", amountCents: 1 },
          ],
        },
      });
      const opinionRows = rows.parse(opinion.rows);
      expect(opinionRows[0]?.evidence).toEqual(evidence);
      expect(opinionRows[1]?.evidence).toBeUndefined();
      const hints = readiness.parse(opinion.amendReadiness);
      expect(hints.candidate).toBe(true);
      expect(hints.ready).toBe(false);
      expect(hints.degradedIndexes).toEqual([0]);
      expect(hints.actionableIndexes).toContain(0);
      expect(hints.hints.join(" ")).toContain("hard to read");

      const tinLabel = await client.error("taxharness_second_opinion", {
        workspace: "next-year",
        packet: {
          taxYear: 2025,
          lines: [{ form: "Form 1040", line: "11", amountCents: 1, evidence: { ...evidence, printedLabel: "SSN 123-45-6789" } }],
        },
      });
      expect(JSON.stringify(tinLabel)).not.toContain("123-45-6789");
    } finally {
      await client.stop();
    }
  }, 90_000);
});
