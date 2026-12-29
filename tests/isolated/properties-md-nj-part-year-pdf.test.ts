import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { MD_502_FIELDS, mapMd502Fields } from "../../src/export/states/md-502-field-map.js";
import { NJ_1040_DIGIT_BOXES } from "../../src/export/states/nj-1040-digit-boxes.js";
import { fillStatePlanSpecs, type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { mapNj1040Fields } from "../../src/export/states/state-field-maps.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { defaultSyntheticStateTemplate } from "../helpers/synthetic-templates.js";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing expected state PDF plan, spec or entry");
  return value;
}

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025/states");
const HAS_MD_NJ_REAL_PDFS = existsSync(resolve(FORMS_DIR, "md_502.pdf")) && existsSync(resolve(FORMS_DIR, "nj_1040.pdf"));

async function loadTemplates(): Promise<OfficialStateTemplates> {
  if (HAS_MD_NJ_REAL_PDFS) {
    return { md_502: readFileSync(resolve(FORMS_DIR, "md_502.pdf")), nj_1040: readFileSync(resolve(FORMS_DIR, "nj_1040.pdf")) };
  }
  return { md_502: await defaultSyntheticStateTemplate("md_502"), nj_1040: await defaultSyntheticStateTemplate("nj_1040") };
}

function makePartYearDraft(
  state: "MD" | "NJ",
  fedWagesCents: number,
  residency: Partial<StateResidency>,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: fedWagesCents,
        box2FedWithheldCents: 1_500_000,
        state,
        box16StateWagesCents: residency.stateSourceIncomeCents ?? fedWagesCents,
        box17StateWithheldCents: 250_000,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 0 },
    partYearStates: [{ state, residency: "part_year", ...residency }],
    ...extra,
  });
}

describe("MD and NJ part-year PDF fields and strict readback reconciliation", () => {
  test("exports 2025 MD part-year Form 502 with P box, MM/DD/YYYY dates, Line 12 nonresidence income, and $0 Line 13", async () => {
    const input = makePartYearDraft(
      "MD",
      10_000_000,
      { startDate: "2025-07-01", endDate: "2025-12-31", residentDays: 184, stateSourceIncomeCents: 5_000_000 },
      { mdCounty: "Montgomery" },
    );
    const result = calculateReturn(input);
    const plan = planStatePdfExports(input, result).find((p) => p.code === "MD");
    if (!plan) throw new Error("expected MD state PDF plan");
    expect(plan.tier).toBe("official");
    expect(plan.specs.map((s) => s.key)).toEqual(["md_502"]);

    const templates = await loadTemplates();
    const { entries, unmappedFields } = await fillStatePlanSpecs(plan, input, result, templates, {
      includeForms: true,
      flatten: false,
      strict: true,
    });
    expect(unmappedFields).toEqual([]);
    expect(entries).toHaveLength(1);
    const entry = required(entries[0]);
    expect(entry.warnings.map((w) => w.split(":")[0])).toEqual(["MD_FORM_PV_REQUIRED"]);
    expect(entry.readback.text[MD_502_FIELDS.partYearIndicator]).toBe("P");
    expect(entry.readback.text[MD_502_FIELDS.residenceFrom]).toBe("07/01/2025");
    expect(entry.readback.text[MD_502_FIELDS.residenceTo]).toBe("12/31/2025");
    expect(entry.readback.text[MD_502_FIELDS.nonresidenceIncome]).toBe("50000");
    expect(entry.readback.text[MD_502_FIELDS.otherSubtractions]).toBe("0");
    expect(entry.readback.text[MD_502_FIELDS.subtractionsTotal]).toBe("50000");
    expect(entry.readback.text[MD_502_FIELDS.mdAgi]).toBe("50000");
  });

  test("exports 2025 NJ part-year NJ-1040 with From/To MM/DD digit boxes Text21-Text28", async () => {
    const input = makePartYearDraft("NJ", 10_000_000, {
      startDate: "2025-07-01",
      endDate: "2025-12-31",
      residentDays: 184,
      apportionmentRatio: 0.50411,
    });
    const result = calculateReturn(input);
    const plan = planStatePdfExports(input, result).find((p) => p.code === "NJ");
    if (!plan) throw new Error("expected NJ state PDF plan");
    expect(plan.tier).toBe("official");
    expect(plan.specs.map((s) => s.key)).toEqual(["nj_1040"]);

    const templates = await loadTemplates();
    const { entries, unmappedFields } = await fillStatePlanSpecs(plan, input, result, templates, {
      includeForms: true,
      flatten: false,
      strict: true,
    });
    expect(unmappedFields).toEqual([]);
    expect(entries).toHaveLength(1);
    const entry = required(entries[0]);
    expect(entry.warnings).toEqual([]);
    expect(NJ_1040_DIGIT_BOXES.residencyFrom.map((field) => entry.readback.text[field])).toEqual(["0", "7", "0", "1"]);
    expect(NJ_1040_DIGIT_BOXES.residencyTo.map((field) => entry.readback.text[field])).toEqual(["1", "2", "3", "1"]);
  });

  test("warns and skips only omitted date checks when MD or NJ part-year dates are omitted", async () => {
    const templates = await loadTemplates();

    const mdInput = makePartYearDraft("MD", 10_000_000, { stateSourceIncomeCents: 5_000_000 }, { mdCounty: "Montgomery" });
    const mdResult = calculateReturn(mdInput);
    const mdPlan = required(planStatePdfExports(mdInput, mdResult).find((p) => p.code === "MD"));
    const mdFilled = await fillStatePlanSpecs(mdPlan, mdInput, mdResult, templates, { includeForms: false, flatten: false, strict: true });
    expect(mdFilled.unmappedFields).toEqual([]);
    const mdEntry = required(mdFilled.entries[0]);
    expect(mdEntry.readback.text[MD_502_FIELDS.partYearIndicator]).toBe("P");
    expect(mdEntry.readback.text[MD_502_FIELDS.residenceFrom] ?? "").toBe("");
    expect(mdEntry.readback.text[MD_502_FIELDS.residenceTo] ?? "").toBe("");
    expect(mdEntry.readback.text[MD_502_FIELDS.nonresidenceIncome]).toBe("50000");
    expect(mdEntry.readback.text[MD_502_FIELDS.otherSubtractions]).toBe("0");
    expect(mdEntry.warnings.some((w) => w.includes("MD_PART_YEAR_DATES_MISSING"))).toBe(true);

    const njInput = makePartYearDraft("NJ", 10_000_000, { apportionmentRatio: 0.5 });
    const njResult = calculateReturn(njInput);
    const njPlan = required(planStatePdfExports(njInput, njResult).find((p) => p.code === "NJ"));
    const njFilled = await fillStatePlanSpecs(njPlan, njInput, njResult, templates, { includeForms: false, flatten: false, strict: true });
    expect(njFilled.unmappedFields).toEqual([]);
    const njEntry = required(njFilled.entries[0]);
    for (const box of [...NJ_1040_DIGIT_BOXES.residencyFrom, ...NJ_1040_DIGIT_BOXES.residencyTo]) {
      expect(njEntry.readback.text[box] ?? "").toBe("");
    }
    expect(njEntry.warnings.some((w) => w.includes("NJ_PART_YEAR_DATES_MISSING"))).toBe(true);
  });

  test("throws ExportReconciliationError when any verified MD or NJ part-year field is cleared or tampered with", async () => {
    const templates = await loadTemplates();

    const mdInput = makePartYearDraft(
      "MD",
      10_000_000,
      { startDate: "2025-07-01", endDate: "2025-12-31", stateSourceIncomeCents: 5_000_000 },
      { mdCounty: "Montgomery" },
    );
    const mdResult = calculateReturn(mdInput);
    const mdPlan = required(planStatePdfExports(mdInput, mdResult).find((p) => p.code === "MD"));
    const mdSpec = required(mdPlan.specs[0]);
    const mdBase = required(
      (await fillStatePlanSpecs(mdPlan, mdInput, mdResult, templates, { includeForms: false, flatten: false, strict: true })).entries[0],
    ).readback;

    for (const [field, expectedCode] of [
      [MD_502_FIELDS.partYearIndicator, "text_mismatch"],
      [MD_502_FIELDS.residenceFrom, "text_mismatch"],
      [MD_502_FIELDS.residenceTo, "text_mismatch"],
      [MD_502_FIELDS.nonresidenceIncome, "line_mismatch"],
    ] as const) {
      const tampered = { ...mdBase, text: { ...mdBase.text, [field]: "" } };
      let caught: unknown;
      try {
        reconcileStateReadback(mdSpec, tampered, mdInput, mdPlan.stateReturn, mdResult, mdPlan.residency);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      if (!(caught instanceof ExportReconciliationError)) throw caught;
      expect(caught.issues.some((i) => i.code === expectedCode && i.field === `md_502:${field}`)).toBe(true);
    }

    const mdTampered13 = { ...mdBase, text: { ...mdBase.text, [MD_502_FIELDS.otherSubtractions]: "50000" } };
    expect(() => reconcileStateReadback(mdSpec, mdTampered13, mdInput, mdPlan.stateReturn, mdResult, mdPlan.residency)).toThrow(
      ExportReconciliationError,
    );

    const njInput = makePartYearDraft("NJ", 10_000_000, { startDate: "2025-07-01", endDate: "2025-12-31", apportionmentRatio: 0.5 });
    const njResult = calculateReturn(njInput);
    const njPlan = required(planStatePdfExports(njInput, njResult).find((p) => p.code === "NJ"));
    const njSpec = required(njPlan.specs[0]);
    const njBase = required(
      (await fillStatePlanSpecs(njPlan, njInput, njResult, templates, { includeForms: false, flatten: false, strict: true })).entries[0],
    ).readback;

    for (const box of [...NJ_1040_DIGIT_BOXES.residencyFrom, ...NJ_1040_DIGIT_BOXES.residencyTo]) {
      const tampered = { ...njBase, text: { ...njBase.text, [box]: "" } };
      let caught: unknown;
      try {
        reconcileStateReadback(njSpec, tampered, njInput, njPlan.stateReturn, njResult, njPlan.residency);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      if (!(caught instanceof ExportReconciliationError)) throw caught;
      expect(caught.issues.some((i) => i.code === "text_mismatch" && i.field === `nj_1040:${box}`)).toBe(true);
    }
  });

  test("preserves full-year MD and NJ exports without part-year markers or warnings", async () => {
    const templates = await loadTemplates();

    const mdFull = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "MD",
      mdCounty: "Montgomery",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          state: "MD",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 500_000,
        },
      ],
      form1099Ints: [{ id: "int1", payer: "TreasuryDirect", box1InterestCents: 300_000, box3UsTreasuryInterestCents: 300_000 }],
    });
    const mdResult = calculateReturn(mdFull);
    const mdPlan = required(planStatePdfExports(mdFull, mdResult).find((p) => p.code === "MD"));
    const mdFilled = await fillStatePlanSpecs(mdPlan, mdFull, mdResult, templates, { includeForms: false, flatten: false, strict: true });
    expect(mdFilled.unmappedFields).toEqual([]);
    expect(required(mdFilled.entries[0]).warnings.map((w) => w.split(":")[0])).toEqual(["MD_FORM_502SU_REQUIRED", "MD_FORM_PV_REQUIRED"]);
    expect(required(mdFilled.entries[0]).readback.text[MD_502_FIELDS.partYearIndicator] ?? "").toBe("");
    expect(required(mdFilled.entries[0]).readback.text[MD_502_FIELDS.residenceFrom] ?? "").toBe("");
    expect(required(mdFilled.entries[0]).readback.text[MD_502_FIELDS.residenceTo] ?? "").toBe("");
    expect(required(mdFilled.entries[0]).readback.text[MD_502_FIELDS.nonresidenceIncome] ?? "").toBe("");
    expect(required(mdFilled.entries[0]).readback.text[MD_502_FIELDS.otherSubtractions]).toBe("3000");

    const njFull = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NJ",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          state: "NJ",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 500_000,
        },
      ],
    });
    const njResult = calculateReturn(njFull);
    const njPlan = required(planStatePdfExports(njFull, njResult).find((p) => p.code === "NJ"));
    const njFilled = await fillStatePlanSpecs(njPlan, njFull, njResult, templates, { includeForms: false, flatten: false, strict: true });
    expect(njFilled.unmappedFields).toEqual([]);
    expect(required(njFilled.entries[0]).warnings).toEqual([]);
    for (const box of [...NJ_1040_DIGIT_BOXES.residencyFrom, ...NJ_1040_DIGIT_BOXES.residencyTo]) {
      expect(required(njFilled.entries[0]).readback.text[box] ?? "").toBe("");
    }
  });

  it("satisfies date formatting and MD subtraction balance invariants across arbitrary part-year dates and wages", () => {
    const pad2 = (n: number): string => String(n).padStart(2, "0");
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: 20_000, max: 250_000 }),
        fc.integer({ min: 0, max: 100 }),
        (m1, d1, m2, d2, fedDollars, mdPct) => {
          const startDate = `2025-${pad2(m1)}-${pad2(d1)}`;
          const endDate = `2025-${pad2(m2)}-${pad2(d2)}`;
          const fedCents = fedDollars * 100;
          const mdCents = Math.round((fedDollars * mdPct) / 100) * 100;

          const mdInput = makePartYearDraft("MD", fedCents, { startDate, endDate, stateSourceIncomeCents: mdCents });
          const mdRes = calculateReturn(mdInput);
          const mdState = mdRes.stateReturns?.[0] ?? mdRes.state;
          const mdMapped = mapMd502Fields(mdInput, mdState, mdRes, mdInput.partYearStates?.[0]);
          expect(mdMapped.text[MD_502_FIELDS.partYearIndicator]).toBe("P");
          expect(mdMapped.text[MD_502_FIELDS.residenceFrom]).toBe(`${pad2(m1)}/${pad2(d1)}/2025`);
          expect(mdMapped.text[MD_502_FIELDS.residenceTo]).toBe(`${pad2(m2)}/${pad2(d2)}/2025`);
          expect(mdMapped.warnings.map((w) => w.split(":")[0])).toEqual(mdState.amountOwedCents > 0 ? ["MD_FORM_PV_REQUIRED"] : []);
          const line7 = Number(mdMapped.text[MD_502_FIELDS.additionsAndAgi]);
          const line12 = Number(mdMapped.text[MD_502_FIELDS.nonresidenceIncome]);
          const line13 = Number(mdMapped.text[MD_502_FIELDS.otherSubtractions]);
          const line15 = Number(mdMapped.text[MD_502_FIELDS.subtractionsTotal]);
          const line16 = Number(mdMapped.text[MD_502_FIELDS.mdAgi]);
          expect(line13).toBe(0);
          expect(line12 + line13).toBe(line15);
          expect(line7 - line15).toBe(line16);

          const njInput = makePartYearDraft("NJ", fedCents, { startDate, endDate, apportionmentRatio: mdPct / 100 });
          const njRes = calculateReturn(njInput);
          const njState = njRes.stateReturns?.[0] ?? njRes.state;
          const njMapped = mapNj1040Fields(njInput, njState, njRes, njInput.partYearStates?.[0]);
          expect(NJ_1040_DIGIT_BOXES.residencyFrom.map((b) => njMapped.text[b]).join("")).toBe(`${pad2(m1)}${pad2(d1)}`);
          expect(NJ_1040_DIGIT_BOXES.residencyTo.map((b) => njMapped.text[b]).join("")).toBe(`${pad2(m2)}${pad2(d2)}`);
          expect(njMapped.warnings).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });
});
