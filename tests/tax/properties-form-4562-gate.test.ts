import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { supportingFormDivergenceReasons, triggeredSupportingForms } from "../../src/export/federal/supporting-forms.js";
import { FORM_4562_FIELDS, formatIrsDollarString, mapForm4562Fields } from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SUPPORTING_FORMS } from "../../src/tax/supporting-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const BLOCKED = "SUPPORTING_FORM_EXPORT_INCOMPLETE:4562";
const FORM_4562_ENTRY = SUPPORTING_FORMS.find((entry) => entry.formCode === "4562")!;

type Asset = NonNullable<NonNullable<TaxReturnInputDraft["form4562"]>["assets"]>[number];

function baseInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: dollars(90_000),
        box2FedWithheldCents: dollars(15_000),
        state: "NC",
        box16StateWagesCents: dollars(90_000),
        box17StateWithheldCents: dollars(4_000),
      },
    ],
    ...overrides,
  };
}

const withAssets = (assets: Asset[]): TaxReturnInputDraft => baseInput({ form4562: { assets } });

function inspect(input: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(input);
  const result = calculateReturn(parsed);
  const divergenceReasons = supportingFormDivergenceReasons(parsed, result);
  const gate = evaluateExportGate(parsed, result, divergenceReasons);
  const triggered = triggeredSupportingForms(parsed, result);
  const mapped = mapForm4562Fields(parsed, result);
  return {
    form: result.federal.form4562,
    required: FORM_4562_ENTRY.isRequired(result.federal),
    triggered: triggered.includes("f4562"),
    mapped,
    codes: gate.readiness.reasons.map((reason) => reason.code),
    status: gate.readiness.status,
  };
}

const priorYearAsset = (activity: "scheduleC" | "scheduleE", costBasisCents: number, year: number): Asset => ({
  activity,
  costBasisCents,
  recoveryPeriodYears: activity === "scheduleE" ? 27.5 : 5,
  placedInServiceYear: year,
  priorDepreciationCents: Math.floor(costBasisCents / 5),
});

describe("Form 4562 export gate follows IRS Who Must File", () => {
  it("property: prior-year-only MACRS on Schedule C or E never blocks export", () => {
    runProperty({
      name: "continuing MACRS is not a 4562 trigger",
      runs: 30,
      baseSeed: 0x4562_0001,
      generate: (rng) => ({
        activity: rng.pick(["scheduleC", "scheduleE"] as const),
        costBasis: dollars(rng.int(5_000, 400_000)),
        year: rng.int(2021, 2024),
      }),
      check: ({ activity, costBasis, year }) => {
        const outcome = inspect(withAssets([priorYearAsset(activity, costBasis, year)]));
        expect(outcome.form?.totalDepreciationCents).toBeGreaterThan(0);
        expect(outcome.form?.section179AllowedCents).toBe(0);
        expect(outcome.form?.bonusDepreciationCents).toBe(0);
        expect(outcome.required).toBe(false);
        expect(outcome.triggered).toBe(false);
        expect(outcome.codes).not.toContain(BLOCKED);
        expect(outcome.status).toBe("ready");
      },
    });
  });

  it("property: a current-year placed-in-service asset triggers Form 4562 and exports ready", () => {
    runProperty({
      name: "current-year asset is a 4562 trigger",
      runs: 30,
      baseSeed: 0x4562_0002,
      generate: (rng) => ({ activity: rng.pick(["scheduleC", "scheduleE"] as const), costBasis: dollars(rng.int(5_000, 400_000)) }),
      check: ({ activity, costBasis }) => {
        const outcome = inspect(
          withAssets([
            { activity, costBasisCents: costBasis, recoveryPeriodYears: activity === "scheduleE" ? 27.5 : 5, placedInServiceYear: 2025 },
          ]),
        );
        expect(outcome.required).toBe(true);
        expect(outcome.triggered).toBe(true);
        expect(outcome.mapped.divergence).toBeUndefined();
        expect(outcome.mapped.text[FORM_4562_FIELDS.line22TotalDepreciation]).toBe(
          formatIrsDollarString(outcome.form!.totalDepreciationCents, "wholeDollar"),
        );
        expect(outcome.codes).not.toContain(BLOCKED);
        expect(outcome.codes.filter((code) => code.startsWith("SUPPORTING_FORM_EXPORT_INCOMPLETE:"))).toEqual([]);
      },
    });
  });

  it("property: a section 179 election triggers Form 4562 and exports ready", () => {
    runProperty({
      name: "section 179 is a 4562 trigger",
      runs: 20,
      baseSeed: 0x4562_0003,
      generate: (rng) => ({ costBasis: dollars(rng.int(20_000, 200_000)) }),
      check: ({ costBasis }) => {
        const input = baseInput({
          scheduleCNetProfitCents: dollars(300_000),
          form4562: {
            assets: [
              {
                activity: "scheduleC",
                costBasisCents: costBasis,
                recoveryPeriodYears: 5,
                placedInServiceYear: 2025,
                section179ElectedCents: Math.floor(costBasis / 2),
              },
            ],
          },
        });
        const outcome = inspect(input);
        expect(outcome.form?.section179AllowedCents).toBeGreaterThan(0);
        expect(outcome.required).toBe(true);
        expect(outcome.triggered).toBe(true);
        expect(outcome.mapped.divergence).toBeUndefined();
        expect(outcome.codes).not.toContain(BLOCKED);
        expect(outcome.codes.filter((code) => code.startsWith("SUPPORTING_FORM_EXPORT_INCOMPLETE:"))).toEqual([]);
      },
    });
  });

  it("property: a prior-year section 179 carryforward triggers Form 4562 and exports ready", () => {
    runProperty({
      name: "section 179 carryforward is a 4562 trigger",
      runs: 20,
      baseSeed: 0x4562_0004,
      generate: (rng) => ({ carryforward: dollars(rng.int(1_000, 50_000)), costBasis: dollars(rng.int(5_000, 100_000)) }),
      check: ({ carryforward, costBasis }) => {
        const input = baseInput({
          scheduleCNetProfitCents: dollars(300_000),
          form4562: { priorYearSection179CarryforwardCents: carryforward, assets: [priorYearAsset("scheduleC", costBasis, 2022)] },
        });
        const outcome = inspect(input);
        expect(outcome.form?.section179PriorCarryforwardInCents).toBe(carryforward);
        expect(outcome.required).toBe(true);
        expect(outcome.triggered).toBe(true);
        expect(outcome.mapped.divergence).toBeUndefined();
        expect(outcome.codes).not.toContain(BLOCKED);
        expect(outcome.codes.filter((code) => code.startsWith("SUPPORTING_FORM_EXPORT_INCOMPLETE:"))).toEqual([]);
      },
    });
  });

  it("property: bonus depreciation triggers Form 4562 and exports ready", () => {
    runProperty({
      name: "bonus depreciation is a 4562 trigger",
      runs: 20,
      baseSeed: 0x4562_0005,
      generate: (rng) => ({ costBasis: dollars(rng.int(5_000, 300_000)) }),
      check: ({ costBasis }) => {
        const outcome = inspect(
          withAssets([
            { activity: "scheduleC", costBasisCents: costBasis, recoveryPeriodYears: 5, placedInServiceYear: 2025, bonusEligible: true },
          ]),
        );
        expect(outcome.form?.bonusDepreciationCents).toBeGreaterThan(0);
        expect(outcome.required).toBe(true);
        expect(outcome.triggered).toBe(true);
        expect(outcome.mapped.divergence).toBeUndefined();
        expect(outcome.codes).not.toContain(BLOCKED);
        expect(outcome.codes.filter((code) => code.startsWith("SUPPORTING_FORM_EXPORT_INCOMPLETE:"))).toEqual([]);
      },
    });
  });

  it("keeps non-4562 supporting codes independent of the prior-year exemption", () => {
    const outcome = inspect(withAssets([priorYearAsset("scheduleE", dollars(200_000), 2020)]));
    expect(outcome.codes.filter((code) => code.startsWith("SUPPORTING_FORM_EXPORT_INCOMPLETE:"))).toEqual([]);
  });
});
