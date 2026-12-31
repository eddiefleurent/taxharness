import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, describe, expect, it } from "vitest";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { pdfTextPages } from "../../src/parsers/pdf-text-pages.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms } from "../helpers/official-forms.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type StateCase = { code: "CA" | "NC" | "NY"; sectionHeader: string; stateMarker: string };

const STATE_CASES: readonly StateCase[] = [
  { code: "CA", sectionHeader: "FORM 540", stateMarker: "540" },
  { code: "NC", sectionHeader: "NC D-400", stateMarker: "D-400" },
  { code: "NY", sectionHeader: "FORM IT-201", stateMarker: "IT-201" },
];

type PacketPayload = {
  error?: string;
  files: Array<{ kind: string; path: string; bytes: number; isOfficialForm: boolean }>;
  stateExports: Array<{ code: string; formName: string | null; isOfficialForm: boolean }>;
};

async function pdfTextFromBytes(bytes: Uint8Array): Promise<string> {
  const task = getDocument({
    data: bytes.slice(),
    standardFontDataUrl: fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url)),
  });
  const pdf = await task.promise;
  try {
    const pages = await pdfTextPages(pdf);
    if (pages === null) throw new Error("Unexpected rotated page in PDF");
    return pages
      .flat()
      .map((item) => item.str)
      .join(" ")
      .replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

async function pdfTextOf(path: string): Promise<string> {
  return pdfTextFromBytes(new Uint8Array(readFileSync(path)));
}

function makeInput(taxYear: 2025 | 2026, state: "CA" | "NC" | "NY", wagesDollars: number): TaxReturnInputDraft {
  const wagesCents = wagesDollars * 100;
  return {
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    primaryAge: 34,
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 900_000,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 400_000,
      },
    ],
  };
}

async function runPacket(input: TaxReturnInputDraft, includeState: boolean): Promise<PacketPayload> {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-mcp-include-states-"));
  tempDirs.push(outputDir);
  const res = await dispatchLocalFilingPacket({ input, outputDir, includeState });
  const payload = JSON.parse(String(res.content[0]?.text)) as PacketPayload;
  if (res.isError) throw new Error(payload.error ?? "Packet export failed");
  return payload;
}

describe("MCP filing packet state isolation across fallback and official years", () => {
  it("excludes state sections from TY2026 fallback federal PDF when includeState is false", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...STATE_CASES), fc.integer({ min: 45_000, max: 140_000 }), async (stateCase, wagesDollars) => {
        const payload = await runPacket(makeInput(2026, stateCase.code, wagesDollars), false);
        const federal = payload.files.find((file) => file.kind === "federal_packet");
        const stateFiles = payload.files.filter((file) => file.kind === "state_packet" || file.kind === "state_worksheet");
        expect(federal?.path ?? "").not.toBe("");
        expect(stateFiles).toEqual([]);
        expect(payload.stateExports).toEqual([]);
        const federalText = await pdfTextOf(federal?.path ?? "");
        expect(federalText).toContain("Federal-only");
        expect(federalText).not.toContain(stateCase.sectionHeader);
        expect(federalText).not.toContain("State withholding");
        expect(federalText).not.toContain("State-only");
      }),
      { numRuns: 6 },
    );
  });

  it("places TY2026 state worksheet content only in the state artifact when includeState is true", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...STATE_CASES), fc.integer({ min: 45_000, max: 140_000 }), async (stateCase, wagesDollars) => {
        const payload = await runPacket(makeInput(2026, stateCase.code, wagesDollars), true);
        const federal = payload.files.find((file) => file.kind === "federal_packet");
        const stateFile = payload.files.find((file) => file.kind === "state_packet" || file.kind === "state_worksheet");
        expect(federal?.path ?? "").not.toBe("");
        expect(stateFile?.path ?? "").not.toBe("");
        expect(payload.stateExports.map((entry) => entry.code)).toEqual([stateCase.code]);
        const federalText = await pdfTextOf(federal?.path ?? "");
        const stateText = await pdfTextOf(stateFile?.path ?? "");
        expect(federalText).toContain("Federal-only");
        expect(federalText).not.toContain(stateCase.sectionHeader);
        expect(federalText).not.toContain("State withholding");
        expect(federalText).not.toContain("State-only");
        expect(stateText.toUpperCase()).toContain(stateCase.stateMarker);
      }),
      { numRuns: 6 },
    );
  });

  testWithOfficialForms("excludes state content from TY2025 official federal PDF when includeState is false", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...STATE_CASES), fc.integer({ min: 45_000, max: 140_000 }), async (stateCase, wagesDollars) => {
        const payload = await runPacket(makeInput(2025, stateCase.code, wagesDollars), false);
        const federal = payload.files.find((file) => file.kind === "federal_packet");
        const stateFiles = payload.files.filter((file) => file.kind === "state_packet" || file.kind === "state_worksheet");
        expect(federal?.path ?? "").not.toBe("");
        expect(stateFiles).toEqual([]);
        expect(payload.stateExports).toEqual([]);
        const federalText = await pdfTextOf(federal?.path ?? "");
        expect(federalText).not.toContain("STATE RETURN WORKSHEET");
        expect(federalText).not.toContain(stateCase.sectionHeader);
      }),
      { numRuns: 4 },
    );
  });

  testWithOfficialForms("places TY2025 state content only in the state artifact when includeState is true", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...STATE_CASES), fc.integer({ min: 45_000, max: 140_000 }), async (stateCase, wagesDollars) => {
        const payload = await runPacket(makeInput(2025, stateCase.code, wagesDollars), true);
        const federal = payload.files.find((file) => file.kind === "federal_packet");
        const stateFile = payload.files.find((file) => file.kind === "state_packet" || file.kind === "state_worksheet");
        expect(federal?.path ?? "").not.toBe("");
        expect(stateFile?.path ?? "").not.toBe("");
        expect(payload.stateExports.map((entry) => entry.code)).toEqual([stateCase.code]);
        const federalText = await pdfTextOf(federal?.path ?? "");
        const stateText = await pdfTextOf(stateFile?.path ?? "");
        expect(federalText).not.toContain("STATE RETURN WORKSHEET");
        expect(federalText).not.toContain(stateCase.sectionHeader);
        expect(stateText.toUpperCase()).toContain(stateCase.stateMarker);
      }),
      { numRuns: 4 },
    );
  });

  it("omits state lines and multi-state summary in fallback transfer sheets only when includeStates is false", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 50_000, max: 140_000 }), async (wagesDollars) => {
        const input = TaxReturnInputSchema.parse({
          ...makeInput(2026, "CA", wagesDollars),
          partYearStates: [
            { state: "CA", residency: "part_year", apportionmentRatio: 0.4 },
            { state: "NC", residency: "part_year", apportionmentRatio: 0.6 },
          ],
        });
        const result = calculateReturn(input);
        const federalOnly = await generateValidatedFilingPacket(result, { input, includeStates: false, strict: true });
        const combined = await generateValidatedFilingPacket(result, { input, strict: true });
        const federalOnlyText = await pdfTextFromBytes(federalOnly.pdf);
        const combinedText = await pdfTextFromBytes(combined.pdf);
        expect(federalOnlyText).toContain("Federal-only");
        expect(federalOnlyText.toUpperCase()).not.toContain("FORM 540");
        expect(federalOnlyText.toUpperCase()).not.toContain("D-400");
        expect(federalOnlyText).not.toContain("MULTI-STATE SUMMARY");
        expect(combinedText.toUpperCase()).toContain("FORM 540");
        expect(combinedText.toUpperCase()).toContain("D-400");
        expect(combinedText).toContain("MULTI-STATE SUMMARY");
        const federalPageCount = (await PDFDocument.load(federalOnly.pdf)).getPageCount();
        const combinedPageCount = (await PDFDocument.load(combined.pdf)).getPageCount();
        expect(federalPageCount).toBeLessThanOrEqual(combinedPageCount);
      }),
      { numRuns: 4 },
    );
  });
});
