import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDict, PDFDocument, PDFName, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { applyFieldValuesToDocument } from "../../src/export/acroform-filler.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import {
  MD_505_2026_FIELD_OVERRIDES,
  MD_505_FIELDS,
  mapMd505Fields,
  md505FieldsForYear,
} from "../../src/export/states/az-md-pynr-field-maps.js";
import {
  MD_502_2026_FIELD_OVERRIDES,
  MD_502_2026_TOTAL_TAX_FIELD,
  MD_502_FIELDS,
  mapMd502Fields,
  md502FieldsForYear,
} from "../../src/export/states/md-502-field-map.js";
import { fillStatePlanSpecs, planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import {
  MD_505_2026_ITEMIZED_CHECKBOX,
  MD_505_2026_STANDARD_CHECKBOX,
  MD_505_ITEMIZED_CHECKBOX,
  MD_505_STANDARD_CHECKBOX,
} from "../../src/export/states/state-checkbox-maps.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import type { FilerIdentity } from "../../src/mcp/filer/input.js";
import { STATE_MFS_SPOUSE_TAGS } from "../../src/mcp/filer/state-mfs-tags.js";
import { STATE_IDENTITY_TAGS, STATE_IDENTITY_TAGS_2026, stateIdentityTagsFor } from "../../src/mcp/filer/state-tags.js";
import type { FilingStatus, StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_2026_STATES_DIR = resolve(process.cwd(), "assets/forms/2026/states");
const MD_502_2026_PATH = resolve(FORMS_2026_STATES_DIR, "md_502.pdf");
const MD_505_2026_PATH = resolve(FORMS_2026_STATES_DIR, "md_505.pdf");
const HAS_2026_MD_PDFS = existsSync(MD_502_2026_PATH) && existsSync(MD_505_2026_PATH);

const SAMPLE_FILER: FilerIdentity = {
  primary: { first: "Alex", last: "Rivera", ssn: "900112222" },
  spouse: { first: "Sam", last: "Example", ssn: "900334444" },
  streetAddress: "123 Harbor Way",
  apt: "Apt 4B",
  city: "Baltimore",
  state: "MD",
  zip: "212011234",
};

async function loadPdf(path: string): Promise<PDFDocument> {
  const doc = await PDFDocument.load(new Uint8Array(readFileSync(path)), { ignoreEncryption: true });
  doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict)?.delete(PDFName.of("XFA"));
  return doc;
}

function readText(doc: PDFDocument, fieldName: string): string {
  const field = doc.getForm().getField(fieldName);
  if (!(field instanceof PDFTextField)) throw new Error(`Expected text field: ${fieldName}`);
  return field.getText() ?? "";
}

function buildMdInput(
  taxYear: 2025 | 2026,
  filingStatus: FilingStatus,
  wagesCents: number,
  options: {
    partYear?: boolean;
    nonresident?: boolean;
    itemized?: boolean;
    senior?: boolean;
    capitalGainCents?: number;
    withholdingCents?: number;
  } = {},
): TaxReturnInputDraft {
  const residency: StateResidency | undefined = options.nonresident
    ? { state: "MD", residency: "nonresident", apportionmentRatio: 0.5, stateSourceIncomeCents: Math.trunc(wagesCents / 2) }
    : options.partYear
      ? {
          state: "MD",
          residency: "part_year",
          residentDays: 180,
          startDate: `${taxYear}-01-01`,
          endDate: `${taxYear}-06-30`,
          stateSourceIncomeCents: Math.trunc(wagesCents / 2),
        }
      : undefined;
  return {
    taxYear,
    filingStatus,
    state: "MD",
    mdCounty: "Baltimore City",
    roundingMode: "wholeDollar",
    ...(options.senior ? { primaryAge: 68 } : {}),
    ...(options.itemized ? { itemizedDeductions: { mortgageInterestCents: 2_500_000, charityCashCents: 800_000 } } : {}),
    ...(options.capitalGainCents ? { longTermCapitalGainsCents: options.capitalGainCents } : {}),
    ...(residency ? { partYearStates: [residency] } : {}),
    w2s: [
      {
        id: "w2-md-1",
        owner: "primary",
        employer: "Harbor Co",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.trunc(wagesCents / 10),
        state: "MD",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: options.withholdingCents ?? Math.trunc(wagesCents / 25),
      },
    ],
  };
}

describe("TY2026 Maryland AcroForm field maps and filer PII tags", () => {
  it("routes md_502 year-specific fields cleanly for both 2025 and 2026", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
        fc.integer({ min: 3_000_000, max: 35_000_000 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        async (filingStatus, wagesCents, partYear, itemized, senior) => {
          for (const taxYear of [2025, 2026] as const) {
            const input = buildMdInput(taxYear, filingStatus, wagesCents, { partYear, itemized, senior });
            const result = calculateReturn(input);
            const stateResult = result.state;
            if (!stateResult) throw new Error("Missing MD state result");
            const residency = input.partYearStates?.[0];
            const mapped = mapMd502Fields(input, stateResult, result, residency);
            if (taxYear === 2025) {
              expect(mapped.text[MD_502_FIELDS.bracketTax]).toMatch(/^\d+$/);
              expect(mapped.text[MD_502_2026_FIELD_OVERRIDES.bracketTax]).toBeUndefined();
              expect(mapped.text[MD_502_2026_TOTAL_TAX_FIELD]).toBeUndefined();
              if (partYear) {
                expect(mapped.text[MD_502_FIELDS.partYearIndicator]).toBe("P");
                expect(mapped.text[MD_502_2026_FIELD_OVERRIDES.partYearIndicator]).toBeUndefined();
              }
            } else {
              expect(mapped.text[MD_502_2026_FIELD_OVERRIDES.bracketTax]).toMatch(/^\d+$/);
              expect(mapped.text[MD_502_FIELDS.bracketTax]).toBeUndefined();
              const expectedBracketDollars = Math.round((stateResult.lines.find((l) => l.line === "21")?.amountCents ?? 0) / 100);
              const expectedSurtaxDollars = Math.round((stateResult.lines.find((l) => l.line === "21b")?.amountCents ?? 0) / 100);
              expect(Number(mapped.text[MD_502_2026_FIELD_OVERRIDES.bracketTax])).toBe(expectedBracketDollars);
              expect(Number(mapped.text[md502FieldsForYear(2026).capitalGainSurtax])).toBe(expectedSurtaxDollars);
              expect(expectedSurtaxDollars).toBe(0);
              expect(Number(mapped.text[MD_502_2026_TOTAL_TAX_FIELD])).toBe(expectedBracketDollars + expectedSurtaxDollars);
              expect(mapped.text[MD_502_FIELDS.otherCredits]).toBeUndefined();
              if (partYear) {
                expect(mapped.text[MD_502_2026_FIELD_OVERRIDES.partYearIndicator]).toBe("P");
                expect(mapped.text[MD_502_FIELDS.partYearIndicator]).toBeUndefined();
              }
            }
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it("routes md_505 year-specific fields and deduction checkboxes cleanly for both 2025 and 2026", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
        fc.integer({ min: 3_000_000, max: 35_000_000 }),
        fc.boolean(),
        async (filingStatus, wagesCents, itemized) => {
          for (const taxYear of [2025, 2026] as const) {
            const input = buildMdInput(taxYear, filingStatus, wagesCents, { nonresident: true, itemized });
            const result = calculateReturn(input);
            const stateResult = result.state;
            if (!stateResult) throw new Error("Missing MD nonresident state result");
            const mapped = mapMd505Fields(input, stateResult, result);
            if (taxYear === 2025) {
              expect(mapped.text[MD_505_FIELDS.taxableIncome31]).toMatch(/^\d+$/);
              expect(mapped.text[MD_505_2026_FIELD_OVERRIDES.taxableIncome31]).toBeUndefined();
              expect(typeof mapped.checkboxes[MD_505_STANDARD_CHECKBOX]).toBe("boolean");
              expect(typeof mapped.checkboxes[MD_505_ITEMIZED_CHECKBOX]).toBe("boolean");
              expect(mapped.checkboxes[MD_505_2026_STANDARD_CHECKBOX]).toBeUndefined();
              expect(mapped.checkboxes[MD_505_2026_ITEMIZED_CHECKBOX]).toBeUndefined();
            } else {
              expect(mapped.text[MD_505_2026_FIELD_OVERRIDES.taxableIncome31]).toMatch(/^\d+$/);
              expect(mapped.text[MD_505_FIELDS.taxableIncome31]).toBeUndefined();
              expect(typeof mapped.checkboxes[MD_505_2026_STANDARD_CHECKBOX]).toBe("boolean");
              expect(typeof mapped.checkboxes[MD_505_2026_ITEMIZED_CHECKBOX]).toBe("boolean");
              expect(mapped.checkboxes[MD_505_STANDARD_CHECKBOX]).toBeUndefined();
              expect(mapped.checkboxes[MD_505_ITEMIZED_CHECKBOX]).toBeUndefined();
              expect(mapped.checkboxes[MD_505_2026_STANDARD_CHECKBOX]).not.toBe(mapped.checkboxes[MD_505_2026_ITEMIZED_CHECKBOX]);
            }
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it("preserves 2025 MD filer identity tags while resolving renamed 2026 SSN and last-name fields", () => {
    expect(stateIdentityTagsFor("md_502", 2025)).toBe(STATE_IDENTITY_TAGS.md_502);
    expect(stateIdentityTagsFor("md_505", 2025)).toBe(STATE_IDENTITY_TAGS.md_505);
    const md502Tags2026 = stateIdentityTagsFor("md_502", 2026);
    expect(md502Tags2026?.["Enter your social security number"]).toBe("ssn");
    expect(md502Tags2026?.["Enter social security number"]).toBeUndefined();
    const md505Tags2026 = stateIdentityTagsFor("md_505", 2026);
    expect(md505Tags2026?.["Enter Social Security Number"]).toBe("ssn");
    expect(md505Tags2026?.["Enter last name"]).toBe("last");
    expect(md505Tags2026?.["Text Box 3"]).toBeUndefined();
    expect(md505Tags2026?.["Enter last name 1"]).toBeUndefined();
  });

  it("reconciles md_502 and md_505 readback across TY2025 and TY2026 residencies and rejects field or checkbox perturbations", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
        fc.integer({ min: 3_000_000, max: 35_000_000 }),
        fc.boolean(),
        fc.constantFrom<"full_year" | "part_year" | "nonresident">("full_year", "part_year", "nonresident"),
        async (filingStatus, wagesCents, itemized, residencyMode) => {
          for (const taxYear of [2025, 2026] as const) {
            const input = buildMdInput(taxYear, filingStatus, wagesCents, {
              partYear: residencyMode === "part_year",
              nonresident: residencyMode === "nonresident",
              itemized,
            });
            const result = calculateReturn(input);
            const plan = planStatePdfExports(input, result).find((p) => p.code === "MD");
            if (!plan) throw new Error("Missing MD export plan");
            expect(plan.specs).toHaveLength(1);
            const spec = plan.specs[0];
            if (!spec) throw new Error("Missing MD template spec");
            const mapped = spec.mapFields(input, plan.stateReturn, result, plan.residency);
            expect(() => reconcileStateReadback(spec, mapped, input, plan.stateReturn, result, plan.residency)).not.toThrow();

            if (spec.key === "md_502" && residencyMode === "part_year") {
              const partYearField = md502FieldsForYear(taxYear).partYearIndicator;
              expect(() =>
                reconcileStateReadback(
                  spec,
                  { ...mapped, text: { ...mapped.text, [partYearField]: "" } },
                  input,
                  plan.stateReturn,
                  result,
                  plan.residency,
                ),
              ).toThrow(ExportReconciliationError);
            }

            if (spec.key === "md_505") {
              const taxableField = md505FieldsForYear(taxYear).taxableIncome31;
              const standardBox = taxYear >= 2026 ? MD_505_2026_STANDARD_CHECKBOX : MD_505_STANDARD_CHECKBOX;
              const itemizedBox = taxYear >= 2026 ? MD_505_2026_ITEMIZED_CHECKBOX : MD_505_ITEMIZED_CHECKBOX;
              const perturbedTaxable = String(Number(mapped.text[taxableField] ?? "0") + 10);
              expect(() =>
                reconcileStateReadback(
                  spec,
                  { ...mapped, text: { ...mapped.text, [taxableField]: perturbedTaxable } },
                  input,
                  plan.stateReturn,
                  result,
                  plan.residency,
                ),
              ).toThrow(ExportReconciliationError);
              expect(() =>
                reconcileStateReadback(
                  spec,
                  { ...mapped, checkboxes: { ...mapped.checkboxes, [standardBox]: !mapped.checkboxes[standardBox] } },
                  input,
                  plan.stateReturn,
                  result,
                  plan.residency,
                ),
              ).toThrow(ExportReconciliationError);
              expect(() =>
                reconcileStateReadback(
                  spec,
                  { ...mapped, checkboxes: { ...mapped.checkboxes, [itemizedBox]: !mapped.checkboxes[itemizedBox] } },
                  input,
                  plan.stateReturn,
                  result,
                  plan.residency,
                ),
              ).toThrow(ExportReconciliationError);
            }
          }
        },
      ),
      { numRuns: 36 },
    );
  });

  it.skipIf(!HAS_2026_MD_PDFS)(
    "fills and reads back every 2026 md_502 and md_505 field, checkbox, and filer PII tag with zero unmapped fields",
    async () => {
      const md502Schema = new Set(
        (await loadPdf(MD_502_2026_PATH))
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      for (const fieldName of [...Object.values(md502FieldsForYear(2026)), MD_502_2026_TOTAL_TAX_FIELD]) {
        expect(md502Schema.has(fieldName), `md_502 missing ${fieldName}`).toBe(true);
      }
      for (const fieldName of Object.keys(STATE_IDENTITY_TAGS_2026.md_502 ?? {})) {
        expect(md502Schema.has(fieldName), `md_502 PII missing ${fieldName}`).toBe(true);
      }
      for (const fieldName of Object.keys(STATE_MFS_SPOUSE_TAGS.md_502 ?? {})) {
        expect(md502Schema.has(fieldName), `md_502 MFS missing ${fieldName}`).toBe(true);
      }

      const md505Schema = new Set(
        (await loadPdf(MD_505_2026_PATH))
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      for (const fieldName of Object.values(md505FieldsForYear(2026))) {
        expect(md505Schema.has(fieldName), `md_505 missing ${fieldName}`).toBe(true);
      }
      for (const fieldName of [MD_505_2026_STANDARD_CHECKBOX, MD_505_2026_ITEMIZED_CHECKBOX]) {
        expect(md505Schema.has(fieldName), `md_505 checkbox missing ${fieldName}`).toBe(true);
      }
      for (const fieldName of Object.keys(STATE_IDENTITY_TAGS_2026.md_505 ?? {})) {
        expect(md505Schema.has(fieldName), `md_505 PII missing ${fieldName}`).toBe(true);
      }
      for (const fieldName of Object.keys(STATE_MFS_SPOUSE_TAGS.md_505 ?? {})) {
        expect(md505Schema.has(fieldName), `md_505 MFS missing ${fieldName}`).toBe(true);
      }

      const stateTemplates = {
        md_502: new Uint8Array(readFileSync(MD_502_2026_PATH)),
        md_505: new Uint8Array(readFileSync(MD_505_2026_PATH)),
      };

      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<FilingStatus>("single", "mfj", "mfs"),
          fc.integer({ min: 4_000_000, max: 30_000_000 }),
          fc.boolean(),
          fc.boolean(),
          async (filingStatus, wagesCents, partYear, itemized) => {
            const md502Input = buildMdInput(2026, filingStatus, wagesCents, { partYear, itemized, senior: true });
            const md502Result = calculateReturn(md502Input);
            const md502State = md502Result.state;
            if (!md502State) throw new Error("Missing MD state result");
            const md502Values = mapMd502Fields(md502Input, md502State, md502Result, md502Input.partYearStates?.[0]);
            const md502Doc = await loadPdf(MD_502_2026_PATH);
            const md502Fill = applyFieldValuesToDocument(md502Doc, "md_502", md502Values);
            expect(md502Fill.diagnostics).toEqual([]);
            expect(md502Fill.appliedCount).toBeGreaterThan(0);
            const md502Pii = applyFilerToStateDocument(md502Doc, "md_502", SAMPLE_FILER, filingStatus === "mfj", filingStatus, 2026);
            expect(md502Pii.filledFields).toBeGreaterThan(0);
            if (filingStatus === "mfs") expect(md502Pii.mfsSpouseStatus).toBe("filled");
            const saved502 = await PDFDocument.load(await md502Doc.save(), { ignoreEncryption: true });
            for (const [fieldName, expected] of Object.entries(md502Values.text)) {
              expect(readText(saved502, fieldName), `md_502 ${fieldName}`).toBe(expected);
            }
            expect(readText(saved502, "Enter your social security number").replaceAll("-", "")).toBe(SAMPLE_FILER.primary.ssn);
            const md502Plan = planStatePdfExports(md502Input, md502Result).find((p) => p.code === "MD");
            if (!md502Plan) throw new Error("Missing MD 502 export plan");
            const md502Strict = await fillStatePlanSpecs(md502Plan, md502Input, md502Result, stateTemplates, {
              includeForms: true,
              flatten: false,
              strict: true,
            });
            expect(md502Strict.unmappedFields).toEqual([]);
            expect(md502Strict.entries).toHaveLength(1);

            const md505Input = buildMdInput(2026, filingStatus, wagesCents, { nonresident: true, itemized });
            const md505Result = calculateReturn(md505Input);
            const md505State = md505Result.state;
            if (!md505State) throw new Error("Missing MD nonresident state result");
            const md505Values = mapMd505Fields(md505Input, md505State, md505Result);
            const md505Doc = await loadPdf(MD_505_2026_PATH);
            const md505Fill = applyFieldValuesToDocument(md505Doc, "md_505", md505Values);
            expect(md505Fill.diagnostics).toEqual([]);
            expect(md505Fill.appliedCount).toBeGreaterThan(0);
            const md505Pii = applyFilerToStateDocument(md505Doc, "md_505", SAMPLE_FILER, filingStatus === "mfj", filingStatus, 2026);
            expect(md505Pii.filledFields).toBeGreaterThan(0);
            if (filingStatus === "mfs") expect(md505Pii.mfsSpouseStatus).toBe("filled");
            const saved505 = await PDFDocument.load(await md505Doc.save(), { ignoreEncryption: true });
            for (const [fieldName, expected] of Object.entries(md505Values.text)) {
              expect(readText(saved505, fieldName), `md_505 ${fieldName}`).toBe(expected);
            }
            expect(readText(saved505, "Enter Social Security Number").replaceAll("-", "")).toBe(SAMPLE_FILER.primary.ssn);
            expect(readText(saved505, "Enter last name")).toBe(SAMPLE_FILER.primary.last);
            const md505Plan = planStatePdfExports(md505Input, md505Result).find((p) => p.code === "MD");
            if (!md505Plan) throw new Error("Missing MD 505 export plan");
            const md505Strict = await fillStatePlanSpecs(md505Plan, md505Input, md505Result, stateTemplates, {
              includeForms: true,
              flatten: false,
              strict: true,
            });
            expect(md505Strict.unmappedFields).toEqual([]);
            expect(md505Strict.entries).toHaveLength(1);
          },
        ),
        { numRuns: 8 },
      );
    },
    60_000,
  );
});
