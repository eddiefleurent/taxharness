import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, describe, expect } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { buildCoverChecklistPdf } from "../../src/mcp/packet/cover-checklist.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { pdfTextPages } from "../../src/parsers/pdf-text-pages.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function pdfTextOf(bytes: Uint8Array): Promise<string> {
  const task = getDocument({
    data: bytes,
    standardFontDataUrl: fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url)),
  });
  const pdf = await task.promise;
  try {
    const pages = await pdfTextPages(pdf);
    if (pages === null) throw new Error("Unexpected rotated page in cover checklist PDF");
    return pages
      .flat()
      .map((item) => item.str)
      .join(" ")
      .replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

function makeInput(state: "OR" | "CA", wagesDollars: number, partYearRatio: number): TaxReturnInputDraft {
  const wagesCents = wagesDollars * 100;
  return {
    taxYear: 2025,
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
    ...(state === "OR"
      ? {
          partYearStates: [{ state: "OR" as const, residency: "part_year" as const, apportionmentRatio: partYearRatio, residentDays: 200 }],
        }
      : {}),
  };
}

async function packetCoverText(input: TaxReturnInputDraft): Promise<{ text: string; warnings: string[]; stateCodes: string[] }> {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-cover-warnings-"));
  tempDirs.push(outputDir);
  const res = await dispatchLocalFilingPacket({ input, outputDir });
  const payload = JSON.parse(String(res.content[0]?.text)) as {
    error?: string;
    warnings?: string[];
    stateExports?: Array<{ code: string }>;
  };
  if (res.isError) throw new Error(payload.error ?? "Packet export failed");
  const text = await pdfTextOf(new Uint8Array(readFileSync(join(outputDir, "00-cover-checklist.pdf"))));
  return { text, warnings: payload.warnings ?? [], stateCodes: (payload.stateExports ?? []).map((entry) => entry.code) };
}

describe("cover checklist state export warnings", () => {
  test("renders Oregon part-year OR-40-P state export warnings on 00-cover-checklist.pdf", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 45_000, max: 110_000 }),
        fc.double({ min: 0.2, max: 0.9, noNaN: true }),
        async (wagesDollars, partYearRatio) => {
          const { text, warnings, stateCodes } = await packetCoverText(makeInput("OR", wagesDollars, partYearRatio));
          expect(stateCodes).toContain("OR");
          expect(warnings.some((warning) => warning.includes("OR_40P_INCOME_AGGREGATED"))).toBe(true);
          expect(warnings.some((warning) => warning.includes("OR_40P_DEDUCTION_BUNDLED"))).toBe(true);
          expect(text).toContain("OR state export warning: OR_40P_INCOME_AGGREGATED:");
          expect(text).toContain("OR state export warning: OR_40P_DEDUCTION_BUNDLED:");
        },
      ),
      { numRuns: 3 },
    );
  });

  test("deduplicates repeated state export warnings on 00-cover-checklist.pdf", async () => {
    const parsed = TaxReturnInputSchema.parse(makeInput("OR", 60_000, 0.7));
    const result = calculateReturn(parsed);
    const plan = buildFilingPlan(parsed, result);
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(fc.stringMatching(/^[A-Z][A-Z0-9_]{3,11}$/), { minLength: 1, maxLength: 4 }), async (codes) => {
        const warnings = codes.flatMap((code) => [
          `${code}: verify state figures before filing.`,
          ` ${code}: verify state figures before filing. `,
        ]);
        const bytes = await buildCoverChecklistPdf(parsed.taxYear, plan, [{ code: "OR", isOfficialForm: true, warnings }]);
        const text = await pdfTextOf(bytes);
        const rendered = text.match(/OR state export warning:/g) ?? [];
        expect(rendered).toHaveLength(codes.length);
        for (const code of codes) {
          expect(text).toContain(`OR state export warning: ${code}: verify state figures before filing.`);
        }
      }),
      { numRuns: 8 },
    );
  });

  test("emits no state export warning lines when a packet has zero state warnings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 45_000, max: 110_000 }),
        fc.integer({ min: 0, max: 500 }),
        async (wagesDollars, withheldDollars) => {
          const input = makeInput("CA", wagesDollars, 1);
          input.w2s = [{ ...input.w2s![0]!, box17StateWithheldCents: withheldDollars * 100 }];
          const { text, warnings, stateCodes } = await packetCoverText(input);
          expect(stateCodes).toContain("CA");
          expect(warnings.filter((warning) => warning.includes("state export warning"))).toEqual([]);
          expect(text).not.toContain("state export warning");
        },
      ),
      { numRuns: 3 },
    );
  });

  test("renders no warning lines for cover checklists built with clean state outputs", async () => {
    const parsed = TaxReturnInputSchema.parse(makeInput("CA", 60_000, 1));
    const result = calculateReturn(parsed);
    const plan = buildFilingPlan(parsed, result);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("CA", "WI", "NY"), async (stateCode) => {
        const text = await pdfTextOf(
          await buildCoverChecklistPdf(parsed.taxYear, plan, [
            { code: stateCode, isOfficialForm: true },
            { code: stateCode, isOfficialForm: false, warnings: [] },
          ]),
        );
        expect(text).not.toContain("state export warning");
      }),
      { numRuns: 3 },
    );
  });
});
