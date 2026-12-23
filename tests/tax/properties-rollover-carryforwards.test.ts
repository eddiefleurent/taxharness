import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { rolloverPreview } from "../../src/workspace/rollover-preview.js";

const SOURCE_YEARS = [2022, 2023, 2024, 2025] as const;
const FEIE_MAX_DOLLARS = { 2022: 112_000, 2023: 120_000, 2024: 126_500, 2025: 130_000 } as const;
const year = fc.constantFrom(...SOURCE_YEARS);
const balance = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 5_000_000 }));
const hundreds = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 50_000 })).map((n) => n * 100);
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

function roll(input: Record<string, unknown>) {
  const parsed = TaxReturnInputSchema.parse({ state: "none", ...input });
  const result = calculateReturn(parsed);
  const seed = rollForward(result, parsed);
  const nextInput = TaxReturnInputSchema.parse(seed);
  const next = calculateReturn(nextInput);
  expect(nextInput.taxYear).toBe(parsed.taxYear + 1);
  expect(next.invariants).toEqual([]);
  const rows = (kind: string) => seed.carryoverLedger.entries.filter((row) => row.kind === kind);
  const total = (kind: string) => sum(rows(kind).map((row) => row.amountCents));
  return { result, seed, next, rows, total };
}

const positive = (cents: number) => (cents > 0 ? cents : undefined);

describe("next-year roll-forward keeps every computed carryforward", () => {
  it("conserves investment interest that exceeds net investment income", () => {
    fc.assert(
      fc.property(year, balance, balance, balance, (taxYear, prior, expense, interest) => {
        const expected = Math.max(0, prior + expense - interest);
        const { seed, next, total } = roll({
          taxYear,
          priorYearInvestmentInterestCarryforwardCents: prior,
          investmentInterestExpenseCents: expense,
          form1099Ints: interest ? [{ id: "bank", payer: "Bank", box1InterestCents: interest }] : [],
        });
        expect(total("investmentInterest")).toBe(expected);
        expect(seed.priorYearInvestmentInterestCarryforwardCents).toBe(positive(expected));
        expect(next.federal.form4952?.priorYearCarryforwardCents ?? 0).toBe(expected);
      }),
      { numRuns: 25 },
    );
  });

  it("ages each mortgage credit vintage by one year and drops the expiring one", () => {
    fc.assert(
      fc.property(year, balance, balance, balance, hundreds, (taxYear, three, two, one, interestPaid) => {
        const current = interestPaid / 5;
        const { seed, next, total } = roll({
          taxYear,
          form8396: {
            mortgageInterestPaidCents: interestPaid,
            certificateCreditRatePercent: 20,
            carryforwardFromThreeYearsAgoCents: three,
            carryforwardFromTwoYearsAgoCents: two,
            carryforwardFromOneYearAgoCents: one,
          },
        });
        expect(total("mortgageCredit")).toBe(two + one + current);
        expect(next.federal.individualBreaks?.form8396?.carryforwardInCents ?? 0).toBe(two + one + current);
        if (two + one + current === 0) expect(seed.form8396).toBeUndefined();
        else
          expect(seed.form8396).toMatchObject({
            carryforwardFromThreeYearsAgoCents: two,
            carryforwardFromTwoYearsAgoCents: one,
            carryforwardFromOneYearAgoCents: current,
          });
      }),
      { numRuns: 25 },
    );
  });

  it("keeps adoption credit vintages only within the five-year window", () => {
    fc.assert(
      fc.property(year, fc.array(fc.tuple(fc.integer({ min: 1, max: 5 }), balance), { maxLength: 10 }), (taxYear, buckets) => {
        const carryforwards = buckets.map(([age, amountCents]) => ({ originYear: taxYear - age, amountCents }));
        const expected = sum(buckets.filter(([age]) => age <= 4).map(([, cents]) => cents));
        const { seed, next, rows, total } = roll({ taxYear, adoptionCredit: { carryforwards } });
        expect(total("adoptionCredit")).toBe(expected);
        expect(rows("adoptionCredit").every((row) => taxYear + 1 - (row.originYear ?? 0) <= 5)).toBe(true);
        expect(next.federal.individualBreaks?.adoptionCredit?.carryforwardInCents ?? 0).toBe(expected);
        if (expected === 0) expect(seed.adoptionCredit).toBeUndefined();
      }),
      { numRuns: 25 },
    );
  });

  it("carries both home office tiers when business income is zero and warns", () => {
    fc.assert(
      fc.property(year, balance, balance, balance, balance, (taxYear, priorOperating, priorDepreciation, utilities, depreciation) => {
        const operating = priorOperating + utilities;
        const worn = priorDepreciation + depreciation;
        const { result, seed, next, total } = roll({
          taxYear,
          homeOffice: {
            method: "regular",
            priorYearOperatingCarryoverCents: priorOperating,
            priorYearDepreciationCarryoverCents: priorDepreciation,
            directUtilitiesCents: utilities,
            depreciationAllowableCents: depreciation,
          },
        });
        expect([total("homeOfficeOperating"), total("homeOfficeDepreciation")]).toEqual([operating, worn]);
        expect(seed.homeOffice?.priorYearOperatingCarryoverCents).toBe(positive(operating));
        expect(seed.homeOffice?.priorYearDepreciationCarryoverCents).toBe(positive(worn));
        expect(next.federal.individualBreaks?.form8829?.totalCarryoverOutCents ?? 0).toBe(operating + worn);
        expect(result.warnings.some((w) => w.code === "FORM_8829_CARRYOVER")).toBe(operating + worn > 0);
      }),
      { numRuns: 25 },
    );
  });

  it("passes unused home office carryovers through a simplified-method year", () => {
    fc.assert(
      fc.property(year, balance, balance, (taxYear, operating, depreciation) => {
        const { seed, total } = roll({
          taxYear,
          homeOffice: {
            method: "simplified",
            squareFeet: 200,
            priorYearOperatingCarryoverCents: operating,
            priorYearDepreciationCarryoverCents: depreciation,
          },
        });
        expect(total("homeOfficeOperating") + total("homeOfficeDepreciation")).toBe(operating + depreciation);
        expect(seed.homeOffice?.priorYearOperatingCarryoverCents).toBe(positive(operating));
        expect(seed.homeOffice?.priorYearDepreciationCarryoverCents).toBe(positive(depreciation));
      }),
      { numRuns: 25 },
    );
  });

  it("conserves unused residential clean energy credit, including into 2026", () => {
    fc.assert(
      fc.property(year, balance, hundreds, (taxYear, prior, solar) => {
        const expected = prior + (solar * 30) / 100;
        const { seed, next, total } = roll({ taxYear, form5695: { priorYearCarryforwardCents: prior, solarElectricCostCents: solar } });
        expect(total("cleanEnergyCredit")).toBe(expected);
        expect(seed.form5695?.priorYearCarryforwardCents).toBe(positive(expected));
        expect(next.federal.individualBreaks?.form5695?.carryforwardToNextYearCents ?? 0).toBe(expected);
      }),
      { numRuns: 25 },
    );
  });

  it("seeds next year's Form 2555 with the housing deduction over the limit", () => {
    fc.assert(
      fc.property(year, fc.boolean(), (taxYear, hasHousing) => {
        const expected = hasHousing ? FEIE_MAX_DOLLARS[taxYear] * 14 : 0;
        const days = taxYear === 2024 ? 366 : 365;
        const { seed, total } = roll({
          taxYear,
          foreignEarnedIncome: [
            {
              qualifyingTest: "physical_presence",
              qualifyingDays: days,
              physicalPresenceFullDays: days,
              foreignSelfEmploymentIncomeCents: 5_000_000,
              housingExpensesCents: hasHousing ? 100_000_000 : 0,
            },
          ],
        });
        expect(total("form2555HousingDeduction")).toBe(expected);
        expect(seed.foreignEarnedIncome?.[0]?.priorHousingDeductionCarryforwardCents).toBe(positive(expected));
      }),
      { numRuns: 10 },
    );
  });

  it("conserves percentage depletion above the 65% limit per property, including a zero limit", () => {
    const cents = fc.integer({ min: 0, max: 500 }).map((n) => n * 10_000);
    const property = fc.record({ gross: cents, prior: balance });
    fc.assert(
      fc.property(year, fc.array(property, { minLength: 1, maxLength: 3 }), cents, (taxYear, wells, taxable) => {
        const available = wells.map((w) => (w.gross * 15) / 100 + w.prior);
        const expected = Math.max(0, sum(available) - (taxable * 65) / 100);
        const { seed, next, total } = roll({
          taxYear,
          oilGasBreaks: {
            taxableIncomeBeforeDepletionOverrideCents: taxable,
            properties: wells.map((w, i) => ({
              id: `well-${i}`,
              propertyName: `Well ${i}`,
              grossIncomeCents: w.gross,
              priorDepletionCarryforwardCents: w.prior,
            })),
          },
        });
        expect(total("depletion")).toBe(expected);
        const opening = sum((seed.oilGasBreaks?.properties ?? []).map((p) => p.priorDepletionCarryforwardCents ?? 0));
        expect(opening).toBe(expected);
        expect(next.federal.oilGasBreaks?.depletionCarryforwardOutCents ?? 0).toBe(expected);
        if (expected === 0) expect(seed.oilGasBreaks).toBeUndefined();
      }),
      { numRuns: 40 },
    );
  });

  it("lists every carryforward once in the hub rollover preview", () => {
    fc.assert(
      fc.property(year, fc.integer({ min: 1, max: 1_000_000 }), (taxYear, cents) => {
        const preview = rolloverPreview({
          taxYear,
          state: "none",
          priorYearInvestmentInterestCarryforwardCents: cents,
          form5695: { priorYearCarryforwardCents: cents },
          form8396: { carryforwardFromOneYearAgoCents: cents },
          adoptionCredit: { carryforwards: [{ originYear: taxYear - 1, amountCents: cents }] },
          homeOffice: { priorYearOperatingCarryoverCents: cents, priorYearDepreciationCarryoverCents: cents },
          oilGasBreaks: { properties: [{ propertyName: "Well", priorDepletionCarryforwardCents: cents }] },
          foreignEarnedIncome: [
            {
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: 365,
              foreignSelfEmploymentIncomeCents: 5_000_000,
              housingExpensesCents: 100_000_000,
            },
          ],
        });
        if (!preview.ok) throw new Error(preview.error);
        const rows = preview.value.rows.map((row) => [row.kind, row.amountCents]);
        const byKind = new Map(preview.value.rows.map((row) => [row.kind, row.amountCents]));
        expect(rows.length).toBe(byKind.size);
        for (const kind of [
          "investmentInterest",
          "cleanEnergyCredit",
          "mortgageCredit",
          "adoptionCredit",
          "homeOfficeOperating",
          "homeOfficeDepreciation",
          "depletion",
        ])
          expect(byKind.get(kind)).toBe(cents);
        expect(byKind.get("form2555HousingDeduction")).toBeGreaterThan(0);
      }),
      { numRuns: 10 },
    );
  });
});
