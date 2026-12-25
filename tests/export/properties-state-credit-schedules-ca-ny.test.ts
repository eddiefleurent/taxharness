import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { CA_540_S_FIELDS } from "../../src/export/states/ca-schedule-s-field-map.js";
import { NY_IT203_FIELDS, NY_IT203_LOCAL_FIELDS } from "../../src/export/states/ny-field-maps.js";
import { NY_IT112R_FIELDS } from "../../src/export/states/ny-it112r-field-map.js";
import { fillStatePlanSpecs, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { wholeDollarDigits } from "../../src/export/states/state-field-map-kit.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");

function loadTemplate(rel: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORMS_DIR, rel)));
}

const REQUIRED_FILES = [
  "f1040.pdf",
  "states/ca_540.pdf",
  "states/ca_540_s.pdf",
  "states/ny_it201.pdf",
  "states/ny_it203.pdf",
  "states/ny_it112r.pdf",
  "states/nj_1040nr.pdf",
  "states/ca_540nr.pdf",
] as const;

const HAS_TEMPLATES = REQUIRED_FILES.every((rel) => existsSync(resolve(FORMS_DIR, rel)));

async function readTextFields(pdfBytes: Uint8Array, fields: readonly string[]): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const form = doc.getForm();
  const out: Record<string, string> = {};
  for (const field of fields) {
    out[field] = form.getTextField(field).getText() ?? "";
  }
  return out;
}

describe.runIf(HAS_TEMPLATES)("official 2025 CA Schedule S and NY Form IT-112-R credit schedules", () => {
  const baseTemplates = () => ({
    f1040: loadTemplate("f1040.pdf"),
    stateTemplates: {
      ca_540: loadTemplate("states/ca_540.pdf"),
      ca_540_s: loadTemplate("states/ca_540_s.pdf"),
      ca_540nr: loadTemplate("states/ca_540nr.pdf"),
      ny_it201: loadTemplate("states/ny_it201.pdf"),
      ny_it203: loadTemplate("states/ny_it203.pdf"),
      ny_it112r: loadTemplate("states/ny_it112r.pdf"),
      nj_1040nr: loadTemplate("states/nj_1040nr.pdf"),
    },
  });

  it("attaches and reconciles CA Schedule S behind Form 540 and suppresses the generic manual-attachment warning", async () => {
    const input: TaxReturnInputDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Corp",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 2_000_000,
          state: "CA",
          box16StateWagesCents: 12_000_000,
          box17StateWithheldCents: 700_000,
        },
        {
          id: "w-ny",
          owner: "primary",
          employer: "NY Corp",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 1_400_000,
          state: "NY",
          box16StateWagesCents: 8_000_000,
          box17StateWithheldCents: 450_000,
        },
      ],
      partYearStates: [
        { state: "CA", residency: "full_year", apportionmentRatio: 1 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 8_000_000, doubleTaxedIncomeCents: 8_000_000 },
      ],
    });

    const result = calculateReturn(input);
    const caReturn = result.stateReturns?.find((entry) => entry.code === "CA");
    expect(caReturn?.status).toBe("calculated");
    expect(caReturn?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);

    const plans = planStatePdfExports(input, result);
    const caPlan = plans.find((plan) => plan.code === "CA");
    expect(caPlan?.specs.map((spec) => spec.key)).toEqual(["ca_540", "ca_540_s"]);

    const filled = await fillOfficialIrsForms(input, result, baseTemplates(), { strict: true });
    const caExport = filled.stateExports?.find((entry) => entry.code === "CA");
    expect(caExport?.tier).toBe("official");
    expect(caExport?.templateKeys).toEqual(["ca_540", "ca_540_s"]);

    const scheduleSBytes = filled.stateForms?.ca_540_s;
    expect(scheduleSBytes instanceof Uint8Array).toBe(true);
    if (!scheduleSBytes || !caReturn) return;

    const readback = await readTextFields(scheduleSBytes, [
      CA_540_S_FIELDS.row1CaIncome,
      CA_540_S_FIELDS.totalCaIncome,
      CA_540_S_FIELDS.caDoubleTaxedIncome,
      CA_540_S_FIELDS.caAgi,
      CA_540_S_FIELDS.caRatio,
      CA_540_S_FIELDS.otherStateAbbrev,
      CA_540_S_FIELDS.otherRatio,
      CA_540_S_FIELDS.credit,
    ]);

    expect(readback[CA_540_S_FIELDS.row1CaIncome]).toBe("80000");
    expect(readback[CA_540_S_FIELDS.totalCaIncome]).toBe("80000");
    expect(readback[CA_540_S_FIELDS.caDoubleTaxedIncome]).toBe("80000");
    expect(readback[CA_540_S_FIELDS.caAgi]).toBe("200000");
    expect(readback[CA_540_S_FIELDS.caRatio]).toBe("04000");
    expect(readback[CA_540_S_FIELDS.otherStateAbbrev]).toBe("NY");
    expect(readback[CA_540_S_FIELDS.otherRatio]).toBe("10000");
    expect(readback[CA_540_S_FIELDS.credit]).toBe(wholeDollarDigits(caReturn.otherStateTaxCreditCents));

    expect(filled.warnings.some((warning) => warning.includes("CA_OTHER_STATE_CREDIT_ATTACHMENT_REQUIRED"))).toBe(false);
    expect(filled.warnings.some((warning) => warning.includes("CA_SCHEDULE_S_OTHER_STATE_RETURN_COPY"))).toBe(true);
  });

  it("attaches and reconciles NY Form IT-112-R behind Form IT-201 including Part 4 from the other state return", async () => {
    const input: TaxReturnInputDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [
        {
          id: "w-ny",
          owner: "primary",
          employer: "NY Corp",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_800_000,
          state: "NY",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 600_000,
        },
        {
          id: "w-nj",
          owner: "primary",
          employer: "NJ Corp",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_800_000,
          state: "NJ",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 500_000,
        },
      ],
      partYearStates: [
        { state: "NY", residency: "full_year", apportionmentRatio: 1 },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000, doubleTaxedIncomeCents: 10_000_000 },
      ],
    });

    const result = calculateReturn(input);
    const nyReturn = result.stateReturns?.find((entry) => entry.code === "NY");
    const njReturn = result.stateReturns?.find((entry) => entry.code === "NJ");
    expect(nyReturn?.status).toBe("calculated");
    expect(nyReturn?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);

    const plans = planStatePdfExports(input, result);
    const nyPlan = plans.find((plan) => plan.code === "NY");
    expect(nyPlan?.specs.map((spec) => spec.key)).toEqual(["ny_it201", "ny_it112r"]);

    const filled = await fillOfficialIrsForms(input, result, baseTemplates(), { strict: true });
    const nyExport = filled.stateExports?.find((entry) => entry.code === "NY");
    expect(nyExport?.tier).toBe("official");
    expect(nyExport?.templateKeys).toEqual(["ny_it201", "ny_it112r"]);

    const it112rBytes = filled.stateForms?.ny_it112r;
    expect(it112rBytes instanceof Uint8Array).toBe(true);
    if (!it112rBytes || !nyReturn || !njReturn) return;

    const readback = await readTextFields(it112rBytes, [
      NY_IT112R_FIELDS.wagesA,
      NY_IT112R_FIELDS.wagesB,
      NY_IT112R_FIELDS.line22A,
      NY_IT112R_FIELDS.line22B,
      NY_IT112R_FIELDS.otherStateAbbrev,
      NY_IT112R_FIELDS.ratio,
      NY_IT112R_FIELDS.creditThisForm,
      NY_IT112R_FIELDS.allowableCredit,
      NY_IT112R_FIELDS.otherWithholdingAndEst,
      NY_IT112R_FIELDS.otherOverpayment,
      NY_IT112R_FIELDS.otherBalanceDue,
    ]);

    expect(readback[NY_IT112R_FIELDS.wagesA]).toBe("200000");
    expect(readback[NY_IT112R_FIELDS.wagesB]).toBe("100000");
    expect(readback[NY_IT112R_FIELDS.line22A]).toBe("200000");
    expect(readback[NY_IT112R_FIELDS.line22B]).toBe("100000");
    expect(readback[NY_IT112R_FIELDS.otherStateAbbrev]).toBe("NJ");
    expect(readback[NY_IT112R_FIELDS.ratio]).toBe("0.5000");
    expect(readback[NY_IT112R_FIELDS.creditThisForm]).toBe(wholeDollarDigits(nyReturn.otherStateTaxCreditCents));
    expect(readback[NY_IT112R_FIELDS.allowableCredit]).toBe(wholeDollarDigits(nyReturn.otherStateTaxCreditCents));
    expect(readback[NY_IT112R_FIELDS.otherWithholdingAndEst]).toBe(wholeDollarDigits(njReturn.withholdingCents));
    expect(readback[NY_IT112R_FIELDS.otherOverpayment]).toBe(wholeDollarDigits(njReturn.refundCents));
    expect(readback[NY_IT112R_FIELDS.otherBalanceDue]).toBe(wholeDollarDigits(njReturn.amountOwedCents));

    expect(filled.warnings.some((warning) => warning.includes("NY_OTHER_STATE_CREDIT_ATTACHMENT_REQUIRED"))).toBe(false);
    expect(filled.warnings.some((warning) => warning.includes("NY_IT112R_PART4_MANUAL_CHECK"))).toBe(false);
  });

  it("emits multi-state advisory warnings when more than one other state generates a credit", async () => {
    const input: TaxReturnInputDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [
        {
          id: "w-ny",
          owner: "primary",
          employer: "NY Corp",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          state: "NY",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 500_000,
        },
        {
          id: "w-nj",
          owner: "primary",
          employer: "NJ Corp",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 800_000,
          state: "NJ",
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 200_000,
        },
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Corp",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 800_000,
          state: "CA",
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 250_000,
        },
      ],
      partYearStates: [
        { state: "NY", residency: "full_year", apportionmentRatio: 1 },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 5_000_000, doubleTaxedIncomeCents: 5_000_000 },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 5_000_000, doubleTaxedIncomeCents: 5_000_000 },
      ],
    });

    const result = calculateReturn(input);
    const nyReturn = result.stateReturns?.find((entry) => entry.code === "NY");
    expect(nyReturn?.otherStateTaxCredits.length).toBe(2);

    const filled = await fillOfficialIrsForms(input, result, baseTemplates(), { strict: true });
    const it112rBytes = filled.stateForms?.ny_it112r;
    expect(it112rBytes instanceof Uint8Array).toBe(true);
    if (!it112rBytes || !nyReturn) return;

    const readback = await readTextFields(it112rBytes, [
      NY_IT112R_FIELDS.creditThisForm,
      NY_IT112R_FIELDS.additionalCredits,
      NY_IT112R_FIELDS.totalCreditBeforeCap,
      NY_IT112R_FIELDS.allowableCredit,
    ]);
    const secondCredit = nyReturn.otherStateTaxCredits[1]?.creditCents ?? 0;
    expect(secondCredit).toBeGreaterThan(0);
    expect(readback[NY_IT112R_FIELDS.additionalCredits]).toBe(wholeDollarDigits(secondCredit));
    expect(readback[NY_IT112R_FIELDS.totalCreditBeforeCap]).toBe(wholeDollarDigits(nyReturn.otherStateTaxCreditCents));
    expect(readback[NY_IT112R_FIELDS.allowableCredit]).toBe(wholeDollarDigits(nyReturn.otherStateTaxCreditCents));
    expect(filled.warnings.some((warning) => warning.includes("NY_IT112R_MULTIPLE_STATES"))).toBe(true);
  });

  it("keeps the main CA Form 540 official and restores the manual-attachment warning if ca_540_s bytes are omitted", async () => {
    const input: TaxReturnInputDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Corp",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          state: "CA",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 500_000,
        },
        {
          id: "w-ny",
          owner: "primary",
          employer: "NY Corp",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 800_000,
          state: "NY",
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 250_000,
        },
      ],
      partYearStates: [
        { state: "CA", residency: "full_year", apportionmentRatio: 1 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 5_000_000, doubleTaxedIncomeCents: 5_000_000 },
      ],
    });

    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(
      input,
      result,
      {
        f1040: loadTemplate("f1040.pdf"),
        stateTemplates: { ca_540: loadTemplate("states/ca_540.pdf"), ny_it203: loadTemplate("states/ny_it203.pdf") },
      },
      { strict: true },
    );
    const caExport = filled.stateExports?.find((entry) => entry.code === "CA");
    expect(caExport?.tier).toBe("official");
    expect(caExport?.templateKeys).toEqual(["ca_540"]);
    expect(filled.warnings.some((warning) => warning.includes("CA_OTHER_STATE_CREDIT_ATTACHMENT_REQUIRED"))).toBe(true);
  });

  it("does not attach credit schedules when otherStateTaxCreditCents is zero", () => {
    for (const state of ["CA", "NY"] as const) {
      const input: TaxReturnInputDraft = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Local Corp",
            box1WagesCents: 9_000_000,
            box2FedWithheldCents: 1_000_000,
            state,
            box16StateWagesCents: 9_000_000,
            box17StateWithheldCents: 400_000,
          },
        ],
      });
      const result = calculateReturn(input);
      const plans = planStatePdfExports(input, result);
      expect(plans[0]?.specs.map((spec) => spec.key)).toEqual([state === "CA" ? "ca_540" : "ny_it201"]);
    }
  });

  const wages = (state: "CA" | "NY" | "OR" | "NJ", cents: number) => ({
    id: `w-${state}`,
    owner: "primary",
    employer: `${state} Corp`,
    box1WagesCents: cents,
    box2FedWithheldCents: cents / 10,
    state,
    box16StateWagesCents: cents,
    box17StateWithheldCents: cents / 25,
  });

  async function printedSchedule(code: "CA" | "NY", fields: Record<string, string>, draft: Record<string, unknown>) {
    const input: TaxReturnInputDraft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: code, ...draft });
    const result = calculateReturn(input);
    const plan = planStatePdfExports(input, result).find((entry) => entry.code === code);
    const spec = plan?.specs.find((entry) => entry.optionalSchedule === "ostc");
    if (!plan || !spec) throw new Error(`${code} credit schedule was not planned`);
    const stateTemplates: Record<string, Uint8Array> = {};
    for (const entry of plan.specs) stateTemplates[entry.key] = loadTemplate(`states/${entry.key}.pdf`);
    const { entries } = await fillStatePlanSpecs(plan, input, result, stateTemplates, { includeForms: true, flatten: false, strict: true });
    const schedule = entries.find((entry) => entry.key === spec.key);
    if (!schedule?.savedBytes) throw new Error(`${code} credit schedule was not filled`);
    const text = await readTextFields(schedule.savedBytes, Object.values(fields));
    return { line: (field: string) => Number(text[field]), text, warnings: schedule.warnings };
  }

  const near = (actual: number, expected: number, base: number) =>
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.abs(base) * 0.0001 + 2);

  it.each([
    {
      label: "Oregon resident filing Form 540NR with explicit double-taxed income",
      draft: {
        state: "OR",
        w2s: [wages("OR", 12_000_000), wages("CA", 8_000_000)],
        partYearStates: [
          { state: "OR", residency: "full_year", apportionmentRatio: 1 },
          { state: "CA", residency: "nonresident", stateSourceIncomeCents: 8_000_000, doubleTaxedIncomeCents: 8_000_000 },
        ],
      },
      expected: { caAgi: 80_000, doubleTaxed: 80_000, otherAgi: 200_000, source: "CA" },
    },
    {
      label: "Oregon resident filing Form 540NR from an apportionment ratio",
      draft: {
        state: "OR",
        w2s: [wages("OR", 12_000_000), wages("CA", 8_000_000)],
        partYearStates: [
          { state: "OR", residency: "full_year", apportionmentRatio: 1 },
          { state: "CA", residency: "nonresident", apportionmentRatio: 0.4 },
        ],
      },
      expected: { caAgi: 80_000, doubleTaxed: 80_000, otherAgi: 200_000, source: "CA" },
    },
    {
      label: "part-year California resident with New York source wages",
      draft: {
        w2s: [wages("CA", 12_000_000), wages("NY", 8_000_000)],
        partYearStates: [
          {
            state: "CA",
            residency: "part_year",
            stateSourceIncomeCents: 15_000_000,
            otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: 3_000_000 }],
          },
          { state: "NY", residency: "nonresident", stateSourceIncomeCents: 8_000_000 },
        ],
      },
      expected: { caAgi: 150_000, doubleTaxed: 30_000, otherAgi: 80_000, source: "NY" },
    },
  ])("prints a Schedule S that foots line by line: $label", async ({ draft, expected }) => {
    const F = CA_540_S_FIELDS;
    const { line, text, warnings } = await printedSchedule("CA", F, draft);
    expect(text[F.row1Desc]).toBe(`${expected.source}-source double-taxed income`);
    expect(line(F.caAgi)).toBe(expected.caAgi);
    expect(line(F.caDoubleTaxedIncome)).toBe(expected.doubleTaxed);
    expect(line(F.otherStateAgi)).toBe(expected.otherAgi);
    expect(line(F.caTaxLiability)).toBeGreaterThan(0);
    expect(text[F.caRatio]).toBe(String(Math.round((expected.doubleTaxed / expected.caAgi) * 10_000)).padStart(5, "0"));
    near(line(F.caTaxOnDoubleTaxed), (line(F.caTaxLiability) * line(F.caRatio)) / 10_000, line(F.caTaxLiability));
    near(line(F.otherTaxOnDoubleTaxed), (line(F.otherStateTaxPaid) * line(F.otherRatio)) / 10_000, line(F.otherStateTaxPaid));
    expect(line(F.credit)).toBe(Math.min(line(F.caTaxOnDoubleTaxed), line(F.otherTaxOnDoubleTaxed)));
    expect(warnings.some((warning) => warning.startsWith("CA_SCHEDULE_S_CALCULATION_REVIEW"))).toBe(false);
  });

  it("warns when an entered other-state tax makes Schedule S line 11 differ from line 7 times line 10", async () => {
    const { warnings } = await printedSchedule("CA", CA_540_S_FIELDS, {
      w2s: [wages("CA", 12_000_000), wages("NY", 8_000_000)],
      partYearStates: [
        { state: "CA", residency: "full_year", apportionmentRatio: 1 },
        {
          state: "NY",
          residency: "nonresident",
          stateSourceIncomeCents: 8_000_000,
          doubleTaxedIncomeCents: 5_000_000,
          actualOtherStateTaxPaidCents: 300_000,
        },
      ],
    });
    const review = warnings.find((warning) => warning.startsWith("CA_SCHEDULE_S_CALCULATION_REVIEW"));
    expect(review).toContain("line 11");
    expect(review).not.toContain("line 6 (");
  });

  it("uses the Form IT-203 Federal amount column and base tax for a part-year New York resident", async () => {
    const F = NY_IT112R_FIELDS;
    const { line, warnings } = await printedSchedule("NY", F, {
      w2s: [wages("NY", 10_000_000), wages("NJ", 10_000_000)],
      partYearStates: [
        {
          state: "NY",
          residency: "part_year",
          stateSourceIncomeCents: 14_000_000,
          otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 4_000_000 }],
        },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    expect(line(F.nyAgiA)).toBe(200_000);
    expect(line(F.nyAdjustmentsA)).toBe(0);
    expect(line(F.ratio)).toBe(0.2);
    near(line(F.taxDueBeforeCredits), line(F.nyTaxPayable) * 0.7, line(F.nyTaxPayable));
    near(line(F.nyTaxOnOverlap), line(F.nyTaxPayable) * line(F.ratio), line(F.nyTaxPayable));
    expect(line(F.creditThisForm)).toBe(Math.min(line(F.taxPaidTotal), line(F.nyTaxOnOverlap)));
    expect(warnings.some((warning) => warning.startsWith("NY_IT112R_CALCULATION_REVIEW"))).toBe(false);
  });

  it("separates IRA, pension, unemployment and other income so IT-112-R lines 1-15 add to line 16", async () => {
    const F = NY_IT112R_FIELDS;
    const { line, warnings } = await printedSchedule("NY", F, {
      w2s: [wages("NY", 10_000_000), wages("NJ", 5_000_000)],
      form1099Rs: [
        {
          id: "ira",
          owner: "primary",
          payer: "IRA Custodian",
          box1GrossDistributionCents: 700_000,
          box2aTaxableAmountCents: 700_000,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
        {
          id: "pension",
          owner: "primary",
          payer: "Pension Plan",
          box1GrossDistributionCents: 900_000,
          box2aTaxableAmountCents: 900_000,
          box7DistributionCode: "7",
        },
      ],
      form1099Gs: [{ id: "g", owner: "primary", box1UnemploymentCents: 400_000 }],
      partYearStates: [
        { state: "NY", residency: "full_year", apportionmentRatio: 1 },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 5_000_000, doubleTaxedIncomeCents: 5_000_000 },
      ],
    });
    expect(line(F.iraA)).toBe(7_000);
    expect(line(F.pensionsA)).toBe(9_000);
    expect(line(F.unemploymentA)).toBe(4_000);
    expect(line(F.otherIncomeA)).toBe(0);
    expect(line(F.wagesA) + line(F.iraA) + line(F.pensionsA) + line(F.unemploymentA)).toBe(line(F.totalIncomeA));
    expect(warnings.some((warning) => warning.startsWith("NY_IT112R_PART1_COL_A_REVIEW"))).toBe(false);
  });

  it("fills official 2025 NY Form IT-203 MCTMT lines 52b-52f and reconciles lines 50, 52a, 52f, 54, 55, and 58", async () => {
    const scenarios = [
      {
        residency: "part_year" as const,
        ratio: 0.5,
        profit: 40_000_000,
        local: { nycPartYearResident: true, nycMonthsResident: 6 },
        zone: 1 as const,
        expectedBase: "184700",
        expectedMctmt: "1108",
      },
      {
        residency: "nonresident" as const,
        ratio: 0.4,
        profit: 20_000_000,
        local: { mctmtZone: "zone2" as const },
        zone: 2 as const,
        expectedBase: "73880",
        expectedMctmt: "251",
      },
    ];
    const nyTemplate = loadTemplate("states/ny_it203.pdf");
    const L = NY_IT203_LOCAL_FIELDS;
    for (const s of scenarios) {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "NY",
        roundingMode: "wholeDollar",
        w2s: [],
        scheduleCNetProfitCents: s.profit,
        partYearStates: [{ state: "NY", residency: s.residency, apportionmentRatio: s.ratio }],
        nyLocalResidency: s.local,
      });
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((p) => p.code === "NY");
      expect(plan?.code).toBe("NY");
      const filled = await fillStatePlanSpecs(
        plan!,
        input,
        result,
        { ny_it203: nyTemplate },
        { includeForms: true, flatten: false, strict: true },
      );
      expect(filled.unmappedFields).toEqual([]);
      const nyEntry = filled.entries[0];
      expect(nyEntry?.key).toBe("ny_it203");
      const f = await readTextFields(nyEntry!.savedBytes!, [
        NY_IT203_FIELDS.totalNysTax,
        L.nycPartYearNetTax,
        L.mctmtZone1Base,
        L.mctmtZone2Base,
        L.mctmtZone1Tax,
        L.mctmtZone2Tax,
        L.mctmtTotal,
        L.yonkersPartYearSurcharge,
        L.totalLocalTaxes,
        NY_IT203_FIELDS.totalTax,
      ]);
      expect(f[L.mctmtTotal]).toBe(s.expectedMctmt);
      expect(f[s.zone === 1 ? L.mctmtZone1Base : L.mctmtZone2Base]).toBe(s.expectedBase);
      expect(f[s.zone === 1 ? L.mctmtZone1Tax : L.mctmtZone2Tax]).toBe(s.expectedMctmt);
      expect(f[s.zone === 1 ? L.mctmtZone2Base : L.mctmtZone1Base]).toBe("");
      expect(f[s.zone === 1 ? L.mctmtZone2Tax : L.mctmtZone1Tax]).toBe("");
      const num = (k: string) => Number(f[k] || "0");
      expect(num(L.nycPartYearNetTax) + num(L.mctmtTotal) + num(L.yonkersPartYearSurcharge)).toBe(num(L.totalLocalTaxes));
      expect(num(NY_IT203_FIELDS.totalNysTax) + num(L.totalLocalTaxes)).toBe(num(NY_IT203_FIELDS.totalTax));
    }
  });
});
