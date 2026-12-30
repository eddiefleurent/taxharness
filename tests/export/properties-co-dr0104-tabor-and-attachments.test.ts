import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { fillStatePlanSpecs, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { stateScheduleAttachments } from "../../src/export/states/state-schedule-attachments.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const template = (key: string) => readFileSync(resolve(process.cwd(), `assets/forms/2025/states/${key}.pdf`));

async function fill(draft: TaxReturnInputDraft, code: string, key: string) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === code);
  if (!plan) throw new Error(`Missing ${code} plan`);
  const templates = Object.fromEntries(plan.specs.map((spec) => [spec.key, template(spec.key)]));
  const filled = await fillStatePlanSpecs(plan, input, result, templates, { includeForms: false, flatten: false, strict: true });
  const entry = filled.entries.find((candidate) => candidate.key === key) ?? filled.entries[0];
  if (!entry) throw new Error(`Missing ${key} entry`);
  return {
    result,
    notices: filled.entries.flatMap((candidate) => candidate.warnings.map((warning) => warning.split(":")[0] ?? "")),
    planNotices: stateScheduleAttachments(plan.stateReturn, input).map((item) => item.code),
    dollars: (question: number) => Number(entry.readback.text[`Form Question ${question}`] ?? "0"),
  };
}

function draft(state: "CO" | "GA" | "MN", wagesDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: 300_000,
        state,
        box16StateWagesCents: wagesDollars * 100,
        box17StateWithheldCents: 100_000,
      },
    ],
    ...extra,
  };
}

const exemptInt = (dollars: number) => [
  { id: "int1", payer: "Synthetic Muni", box1InterestCents: 0, box8TaxExemptInterestCents: dollars * 100, state: "CO" },
];

const exemptDiv = (dollars: number) => [
  {
    id: "div1",
    payer: "Synthetic Fund",
    box1aOrdinaryDividendsCents: 0,
    box1bQualifiedDividendsCents: 0,
    box2aCapitalGainDistCents: 0,
    exemptInterestDividendsCents: dollars * 100,
    state: "CO",
    inStateMuniAssetPercent: 100,
  },
];

const TABOR_SINGLE_2025: readonly (readonly [number, number])[] = [
  [52_000, 19],
  [105_000, 25],
  [168_000, 29],
  [233_000, 35],
  [299_000, 37],
];

const taborDollars = (modifiedAgi: number) => TABOR_SINGLE_2025.find(([ceiling]) => modifiedAgi <= ceiling)?.[1] ?? 59;

describe("Colorado DR 0104 gross tax, TABOR modified AGI, and state schedule attachments", () => {
  test("Lines 34-37 foot and Line 38 follows the tier for wages, Social Security and exempt interest", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 20_000, max: 180_000 }),
        fc.integer({ min: 0, max: 40_000 }),
        fc.integer({ min: 0, max: 30_000 }),
        fc.integer({ min: 0, max: 30_000 }),
        async (wages, benefits, interest, dividends) => {
          const filled = await fill(
            draft("CO", wages, {
              primaryAge: 68,
              ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: benefits * 100 }],
              form1099Ints: exemptInt(interest),
              form1099Divs: exemptDiv(dividends),
            }),
            "CO",
            "co_dr0104",
          );
          const taxableSs = Math.round((filled.result.federal.socialSecurityTaxableCents ?? 0) / 100);
          const excludedSs = Math.max(0, benefits - taxableSs);
          expect(filled.dollars(35)).toBe(excludedSs);
          expect(filled.dollars(36)).toBe(interest + dividends);
          expect(filled.dollars(37)).toBe(filled.dollars(34) + excludedSs + interest + dividends);
          expect(filled.dollars(38)).toBe(taborDollars(filled.dollars(37)));
        },
      ),
      { numRuns: 12 },
    );
  });

  test("Lines 34-37 foot in cents mode when individual lines round down", async () => {
    const filled = await fill(
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "CO",
        roundingMode: "cents",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 5_000_040,
            box2FedWithheldCents: 300_000,
            state: "CO",
            box16StateWagesCents: 5_000_040,
            box17StateWithheldCents: 100_000,
          },
        ],
        form1099Ints: [{ id: "int1", payer: "Synthetic Muni", box1InterestCents: 0, box8TaxExemptInterestCents: 10_040, state: "CO" }],
      },
      "CO",
      "co_dr0104",
    );
    expect(filled.dollars(34)).toBe(50_000);
    expect(filled.dollars(35)).toBe(0);
    expect(filled.dollars(36)).toBe(100);
    expect(filled.dollars(37)).toBe(filled.dollars(34) + filled.dollars(35) + filled.dollars(36));
    expect(filled.dollars(37)).toBe(50_100);
  });

  test("tax-exempt interest moves a filer out of the first TABOR tier", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 40_000, max: 52_000 }), fc.integer({ min: 1, max: 5_000 }), async (wages, over) => {
        const without = await fill(draft("CO", wages), "CO", "co_dr0104");
        const withInterest = await fill(draft("CO", wages, { form1099Ints: exemptInt(52_000 - wages + over) }), "CO", "co_dr0104");
        expect(without.dollars(38)).toBe(19);
        expect(withInterest.dollars(38)).toBe(25);
        expect(withInterest.dollars(34)).toBe(without.dollars(34));
      }),
      { numRuns: 6 },
    );
  });

  test("engine line 4 is gross tax before refundable credits and matches PDF Line 13", async () => {
    const reference = await fill(draft("CO", 31_750), "CO", "co_dr0104");
    expect(reference.result.state.lines.find((row) => row.line === "4")?.amountCents).toBe(70_400);
    expect(reference.dollars(13)).toBe(704);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 20_000, max: 200_000 }), async (wages) => {
        const filled = await fill(draft("CO", wages), "CO", "co_dr0104");
        const gross = Math.round(((wages - 15_750) * 44) / 1_000);
        expect(filled.result.state.lines.find((row) => row.line === "4")?.amountCents).toBe(gross * 100);
        expect(filled.dollars(13)).toBe(gross);
        expect(filled.result.state.totalTaxCents).toBe((gross - taborDollars(wages)) * 100);
      }),
      { numRuns: 8 },
    );
  });

  test("Colorado subtractions require DR 0104AD and their absence does not", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 5_000 }), async (treasury) => {
        const filled = await fill(
          draft("CO", 60_000, {
            form1099Ints: [{ id: "t", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: treasury * 100 }],
          }),
          "CO",
          "co_dr0104",
        );
        expect(filled.notices.includes("CO_DR_0104AD_REQUIRED")).toBe(treasury > 0);
        expect(filled.planNotices.includes("CO_DR_0104AD_REQUIRED")).toBe(treasury > 0);
      }),
      { numRuns: 6 },
    );
  });

  test("Georgia child care credits require Form IND-CR", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 40_000, max: 120_000 }), fc.boolean(), async (wages, hasCare) => {
        const filled = await fill(
          draft("GA", wages, {
            filingStatus: "hoh",
            federalDependentCredits: { dependents: [{ age: 6 }], primaryTin: "work_ssn" },
            ...(hasCare ? { dependentCareExpensesCents: 300_000, dependentCareQualifyingPersons: 1 } : {}),
          }),
          "GA",
          "ga_500",
        );
        expect(filled.notices.includes("GA_FORM_IND_CR_REQUIRED")).toBe(hasCare);
        expect(filled.planNotices.includes("GA_FORM_IND_CR_REQUIRED")).toBe(hasCare);
      }),
      { numRuns: 6 },
    );
  });

  test("Minnesota refundable credits require Schedule M1REF even when fully absorbed by tax", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 45_000, max: 60_000 }), fc.boolean(), fc.boolean(), async (wages, hasCare, nonresident) => {
        const filled = await fill(
          draft("MN", wages, {
            ...(nonresident
              ? { partYearStates: [{ state: "MN" as const, residency: "nonresident" as const, stateSourceIncomeCents: wages * 100 }] }
              : {}),
            ...(hasCare
              ? {
                  filingStatus: "hoh",
                  federalDependentCredits: { dependents: [{ age: 6 }], primaryTin: "work_ssn" },
                  dependentCareExpensesCents: 300_000,
                  dependentCareQualifyingPersons: 1,
                }
              : {}),
          }),
          "MN",
          "mn_m1",
        );
        expect(filled.notices.includes("MN_SCHEDULE_M1REF_REQUIRED")).toBe(hasCare);
        expect(filled.planNotices.includes("MN_SCHEDULE_M1REF_REQUIRED")).toBe(hasCare);
      }),
      { numRuns: 16 },
    );
  });
});
