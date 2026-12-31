import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapDe20002Fields } from "../../../src/export/states/pynr-de-field-map.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { filingReadiness } from "../../../src/tax/filing-readiness.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const RESIDENCIES = ["nonresident", "part_year"] as const;
const SEPARATE_CODE = "DE_PYNR_SEPARATE_TAX_ELECTION";
const usd = (dollars: number) => Math.round(dollars * 100);

function halfUp(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

const DE_SCHEDULE = [
  { over: 2_000, baseCents: 0, ratePerMillion: 22_000n },
  { over: 5_000, baseCents: 6_600, ratePerMillion: 39_000n },
  { over: 10_000, baseCents: 26_100, ratePerMillion: 48_000n },
  { over: 20_000, baseCents: 74_100, ratePerMillion: 52_000n },
  { over: 25_000, baseCents: 100_100, ratePerMillion: 55_500n },
  { over: 60_000, baseCents: 294_350, ratePerMillion: 66_000n },
];

function tableTaxCents(taxableDollars: number): number {
  const row = DE_SCHEDULE.filter((entry) => taxableDollars > entry.over).at(-1);
  return row ? row.baseCents + halfUp(BigInt(usd(taxableDollars - row.over)) * row.ratePerMillion, 1_000_000n) : 0;
}

const prorate = (cents: number, ratioBps: number) => halfUp(BigInt(cents) * BigInt(ratioBps), 10_000n);

function draft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  primaryWages: number,
  spouseWages: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  const w2 = (owner: "primary" | "spouse", wages: number) => ({
    id: owner,
    owner,
    employer: "Synthetic Corp",
    box1WagesCents: usd(wages),
    box2FedWithheldCents: 0,
    state: "DE",
  });
  return {
    taxYear,
    filingStatus,
    state: "DE",
    roundingMode: "cents",
    primaryAge: 40,
    spouseAge: 40,
    w2s: [...(primaryWages > 0 ? [w2("primary", primaryWages)] : []), ...(spouseWages > 0 ? [w2("spouse", spouseWages)] : [])],
    ...extra,
  };
}

function sourced(residency: (typeof RESIDENCIES)[number], ratioBps: number): Partial<TaxReturnInputDraft> {
  return { partYearStates: [{ state: "DE", residency, apportionmentRatio: ratioBps / 10_000 }] };
}

function deRow(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const row = result.stateReturns?.find((entry) => entry.code === "DE") ?? (result.state.code === "DE" ? result.state : undefined);
  if (!row) throw new Error("Missing DE return");
  return { row, result };
}

const wagesArb = fc.integer({ min: 0, max: 400_000 });
const yearArb = fc.constantFrom(...YEARS);
const residencyArb = fc.constantFrom(...RESIDENCIES);
const ratioArb = fc.integer({ min: 0, max: 10_000 });

describe("Delaware PIT-NON separate tax election for joint federal filers (30 Del. C. 1162(a)(2))", () => {
  it("taxes a $60,000 + $60,000 couple half sourced to Delaware at the separate figure", () => {
    for (const taxYear of YEARS) {
      for (const residency of RESIDENCIES) {
        const { row } = deRow(draft(taxYear, "mfj", 60_000, 60_000, sourced(residency, 5_000)));
        expect(row.totalTaxCents).toBe(265_313);
        expect(row.warnings.some((warning) => warning.code === SEPARATE_CODE)).toBe(true);
      }
    }
  });

  it("does not transfer an unused lower-earner personal credit to the higher earner", () => {
    for (const [primary, spouse] of [
      [120_000, 4_000],
      [4_000, 120_000],
    ] as const) {
      for (const residency of RESIDENCIES) {
        const { row } = deRow(draft(2025, "mfj", primary, spouse, sourced(residency, 5_000)));
        expect(row.totalTaxCents).toBe(325_925);
        expect(row.warnings.some((warning) => warning.code === SEPARATE_CODE)).toBe(false);
      }
    }

    for (const [primary, spouse] of [
      [120_000, 7_000],
      [7_000, 120_000],
    ] as const) {
      for (const residency of RESIDENCIES) {
        const { row } = deRow(draft(2025, "mfj", primary, spouse, sourced(residency, 5_000)));
        expect(row.totalTaxCents).toBe(328_950);
        expect(row.warnings.some((warning) => warning.code === SEPARATE_CODE)).toBe(true);
      }
    }
  });

  it("apportions the lower after-personal-credit tax without cross-spouse credit transfer", () => {
    fc.assert(
      fc.property(yearArb, residencyArb, wagesArb, wagesArb, ratioArb, (taxYear, residency, primary, spouse, ratioBps) => {
        const joint = tableTaxCents(primary + spouse - 6_500);
        const primaryTax = tableTaxCents(primary - 3_250);
        const spouseTax = tableTaxCents(spouse - 3_250);
        const separate = primaryTax + spouseTax;
        const separateCredit = Math.min(primaryTax, usd(110)) + Math.min(spouseTax, usd(110));
        const useSeparate = Math.max(0, separate - separateCredit) < Math.max(0, joint - usd(220));
        const jointSettled = Math.max(0, prorate(joint, ratioBps) - prorate(usd(220), ratioBps));
        const separateSettled = Math.max(0, prorate(separate, ratioBps) - prorate(separateCredit, ratioBps));
        const { row } = deRow(draft(taxYear, "mfj", primary, spouse, sourced(residency, ratioBps)));

        expect(row.totalTaxCents).toBe(useSeparate ? separateSettled : jointSettled);
        expect(row.totalTaxCents).toBeLessThanOrEqual(jointSettled);
        expect(row.warnings.some((warning) => warning.code === SEPARATE_CODE)).toBe(useSeparate);
      }),
      { numRuns: 200 },
    );
  });

  it("leaves single, head of household, separate and one-earner joint returns on their own-column tax", () => {
    fc.assert(
      fc.property(
        yearArb,
        residencyArb,
        fc.constantFrom<FilingStatus>("single", "hoh", "mfs", "mfj"),
        wagesArb,
        ratioArb,
        (taxYear, residency, filingStatus, wages, ratioBps) => {
          const joint = filingStatus === "mfj";
          const full = tableTaxCents(wages - (joint ? 6_500 : 3_250));
          const { row } = deRow(draft(taxYear, filingStatus, wages, 0, sourced(residency, ratioBps)));

          expect(row.totalTaxCents).toBe(Math.max(0, prorate(full, ratioBps) - prorate(usd(joint ? 220 : 110), ratioBps)));
          expect(row.warnings.some((warning) => warning.code === SEPARATE_CODE)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("matches the full-year resident tax when all income is Delaware-source", () => {
    fc.assert(
      fc.property(yearArb, residencyArb, wagesArb, wagesArb, (taxYear, residency, primary, spouse) => {
        const resident = deRow(draft(taxYear, "mfj", primary, spouse)).row;
        const allSource = deRow(draft(taxYear, "mfj", primary, spouse, sourced(residency, 10_000))).row;
        expect(allSource.totalTaxCents).toBe(resident.totalTaxCents);
      }),
      { numRuns: 60 },
    );
  });

  it("tells the PDF preparer to file two separate forms only when the separate figure applies", () => {
    const warningsFor = (spouseWages: number) => {
      const input = draft(2025, "mfj", 60_000, spouseWages, sourced("nonresident", 5_000));
      const { row, result } = deRow(input);
      return mapDe20002Fields(input, row, result, input.partYearStates?.[0]).warnings ?? [];
    };
    expect(warningsFor(60_000).some((text) => text.startsWith("DE_200_02_SEPARATE_RETURNS_REQUIRED"))).toBe(true);
    expect(warningsFor(0).some((text) => text.startsWith("DE_200_02_SEPARATE_RETURNS_REQUIRED"))).toBe(false);
  });

  it("blocks filing readiness when separate computation wins on an otherwise-ready DE PY/NR return", () => {
    expect(warningReadinessPolicy(SEPARATE_CODE)?.disposition).toBe("blocking");
    const separateInput = draft(2025, "mfj", 60_000, 60_000, sourced("nonresident", 5_000));
    const separateResult = calculateReturn(separateInput);
    const separateReadiness = filingReadiness(separateInput, separateResult);
    expect(separateReadiness.status).toBe("draft");
    expect(separateReadiness.reasons.some((reason) => reason.code === SEPARATE_CODE)).toBe(true);
    expect(separateReadiness.manualSteps.some((step) => step.code === SEPARATE_CODE)).toBe(true);

    const bypassReadiness = filingReadiness({ ...separateInput, reviewedWarnings: [SEPARATE_CODE] }, separateResult);
    expect(bypassReadiness.status).toBe("draft");
    expect(bypassReadiness.reasons.some((reason) => reason.code === SEPARATE_CODE)).toBe(true);

    const jointInput = draft(2025, "mfj", 120_000, 4_000, sourced("nonresident", 5_000));
    const jointReadiness = filingReadiness(jointInput, calculateReturn(jointInput));
    expect(jointReadiness.reasons.some((reason) => reason.code === SEPARATE_CODE)).toBe(false);
  });
});
