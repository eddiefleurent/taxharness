import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { d } from "../../../src/tax/core/index.js";
import { sumSafeCents } from "../../../src/tax/core/money.js";
import { type RoundingMode, TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

function nmFamilyDraft(
  taxYear: TaxYear,
  roundingMode: RoundingMode,
  wagesCents: number,
  childCount: number,
  dependentCareExpensesCents = 0,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "hoh",
    state: "NM",
    roundingMode,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "NM Employer",
        state: "NM",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    dependentCareExpensesCents,
    ...(dependentCareExpensesCents > 0 ? { dependentCareQualifyingPersons: childCount } : {}),
    earnedIncomeCredit: { qualifyingChildrenCount: childCount, allRequiredSsnsValidForEmployment: true },
    federalDependentCredits: {
      primaryTin: "work_ssn",
      dependents: Array.from({ length: childCount }, (_, index) => ({
        age: 4 + index,
        qualifyingChildUnder17: true,
        tin: "work_ssn" as const,
        meetsCitizenshipRequirement: true,
      })),
    },
  };
}

function nmStateRow(draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const row = result.stateReturns?.find((entry) => entry.code === "NM");
  if (!row) throw new Error("Missing NM state return");
  return row;
}

function nmPreCreditLineTax(draft: TaxReturnInputDraft): number {
  const row = calculateReturn(draft).state;
  const credits = sumSafeCents([
    row.lines.find((line) => line.line === "24")?.amountCents ?? 0,
    row.lines.find((line) => line.line === "25")?.amountCents ?? 0,
    row.lines.find((line) => line.line === "26")?.amountCents ?? 0,
  ]);
  return sumSafeCents([row.totalTaxCents, Math.min(credits, Math.max(0, sumSafeCents([credits, -(row.refundableCreditsCents ?? 0)])))]);
}

function roundRatio(cents: number, num: bigint, den: bigint, mode: RoundingMode): number {
  if (den <= 0n || cents <= 0) return 0;
  const raw = BigInt(cents) * num;
  if (mode === "wholeDollar") return Number(((raw + 50n * den) / (100n * den)) * 100n);
  return Number((2n * raw + den) / (2n * den));
}

describe("New Mexico part-year refundable credits are not prorated by Schedule PIT-B", () => {
  it("keeps part-year NM refundable credit benefit invariant to the PIT-B income ratio across 2022-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 18_000, max: 45_000 }),
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 10, max: 90 }),
        fc.integer({ min: 10, max: 90 }),
        fc.boolean(),
        (taxYear, roundingMode, wagesDollars, childCount, ratioPctA, ratioPctB, includeDayCare) => {
          const base = nmFamilyDraft(taxYear, roundingMode, d(wagesDollars), childCount, includeDayCare ? d(2_000) : 0);
          const full = calculateReturn(base).state;
          const fullPreCreditTax = nmPreCreditLineTax(base);
          const fullBenefit = sumSafeCents([
            full.refundableCreditsCents ?? 0,
            Math.max(0, sumSafeCents([fullPreCreditTax, -full.totalTaxCents])),
          ]);

          const rowA = nmStateRow({
            ...base,
            partYearStates: [{ state: "NM", residency: "part_year", residentDays: 200, apportionmentRatio: ratioPctA / 100 }],
          });
          const rowB = nmStateRow({
            ...base,
            partYearStates: [{ state: "NM", residency: "part_year", residentDays: 200, apportionmentRatio: ratioPctB / 100 }],
          });
          const benefitA = sumSafeCents([rowA.refundableCreditsCents ?? 0, rowA.absorbedRefundableCreditsCents ?? 0]);
          const benefitB = sumSafeCents([rowB.refundableCreditsCents ?? 0, rowB.absorbedRefundableCreditsCents ?? 0]);

          expect(benefitA).toBe(benefitB);
          if (!includeDayCare) {
            expect(benefitA).toBe(fullBenefit);
          }
          expect(rowA.warnings.map((w) => w.code)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
          expect(rowB.warnings.map((w) => w.code)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
          expect(rowA.totalTaxCents + (rowA.absorbedRefundableCreditsCents ?? 0)).toBe(
            roundRatio(fullPreCreditTax, BigInt(ratioPctA), 100n, roundingMode),
          );
          expect(rowA.totalTaxCents === 0 || (rowA.refundableCreditsCents ?? 0) === 0).toBe(true);
        },
      ),
      { numRuns: 100, seed: 20250401 },
    );
  });

  it("keeps part-year NM refundable credits invariant under stateSourceIncomeCents and enforces the 183-day LICTR rule", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.integer({ min: 15_000, max: 35_000 }),
        fc.integer({ min: 1, max: 2 }),
        fc.integer({ min: 15, max: 85 }),
        (taxYear, wagesDollars, childCount, sharePct) => {
          const wagesCents = d(wagesDollars);
          const base = nmFamilyDraft(taxYear, "cents", wagesCents, childCount);
          const sourceCents = Math.round((wagesCents * sharePct) / 100);
          const longStay = nmStateRow({
            ...base,
            partYearStates: [{ state: "NM", residency: "part_year", residentDays: 183, stateSourceIncomeCents: sourceCents }],
          });
          const shortStay = nmStateRow({
            ...base,
            partYearStates: [{ state: "NM", residency: "part_year", residentDays: 182, stateSourceIncomeCents: sourceCents }],
          });
          const shortStayOtherRatio = nmStateRow({
            ...base,
            partYearStates: [{ state: "NM", residency: "part_year", residentDays: 182, apportionmentRatio: 0.9 }],
          });
          const full = calculateReturn(base).state;
          const fullLictr = full.lines.find((line) => line.line === "24")?.amountCents ?? 0;
          const fullWftc = full.lines.find((line) => line.line === "25")?.amountCents ?? 0;
          const fullCtc = full.lines.find((line) => line.line === "26")?.amountCents ?? 0;
          const longBenefit = sumSafeCents([longStay.refundableCreditsCents ?? 0, longStay.absorbedRefundableCreditsCents ?? 0]);
          const shortBenefit = sumSafeCents([shortStay.refundableCreditsCents ?? 0, shortStay.absorbedRefundableCreditsCents ?? 0]);
          const shortOtherBenefit = sumSafeCents([
            shortStayOtherRatio.refundableCreditsCents ?? 0,
            shortStayOtherRatio.absorbedRefundableCreditsCents ?? 0,
          ]);

          expect(longBenefit).toBe(sumSafeCents([fullLictr, fullWftc, fullCtc]));
          expect(shortBenefit).toBe(sumSafeCents([fullWftc, fullCtc]));
          expect(shortOtherBenefit).toBe(shortBenefit);
        },
      ),
      { numRuns: 60, seed: 20250402 },
    );
  });

  it("keeps nonresident NM refundable credits at zero while prorating NM income tax on Schedule PIT-B", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 18_000, max: 90_000 }),
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 10, max: 90 }),
        (taxYear, roundingMode, wagesDollars, childCount, ratioPct) => {
          const base = nmFamilyDraft(taxYear, roundingMode, d(wagesDollars), childCount, d(2_000));
          const noCreditBase: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "single",
            state: "NM",
            roundingMode,
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "NM Employer",
                state: "NM",
                box1WagesCents: d(wagesDollars + 60_000),
                box2FedWithheldCents: 0,
                box17StateWithheldCents: 0,
              },
            ],
          };
          const nonresidentWithFamily = nmStateRow({
            ...base,
            partYearStates: [{ state: "NM", residency: "nonresident", apportionmentRatio: ratioPct / 100 }],
          });
          const fullNoCredit = calculateReturn(noCreditBase).state;
          const partYearNoCredit = nmStateRow({
            ...noCreditBase,
            partYearStates: [{ state: "NM", residency: "part_year", residentDays: 200, apportionmentRatio: ratioPct / 100 }],
          });

          expect(nonresidentWithFamily.refundableCreditsCents ?? 0).toBe(0);
          expect(nonresidentWithFamily.absorbedRefundableCreditsCents ?? 0).toBe(0);
          expect(nonresidentWithFamily.warnings.map((w) => w.code)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
          expect(partYearNoCredit.totalTaxCents).toBe(roundRatio(fullNoCredit.totalTaxCents, BigInt(ratioPct), 100n, roundingMode));
          expect(partYearNoCredit.lines.find((line) => line.line === "Tax")?.amountCents).toBe(partYearNoCredit.totalTaxCents);
        },
      ),
      { numRuns: 80, seed: 20250403 },
    );
  });

  it("reproduces the unprorated 2025 part-year refund magnitude without understating by the PIT-B ratio", () => {
    const base = nmFamilyDraft(2025, "cents", d(25_000), 2);
    const full = calculateReturn(base).state;
    const partYear = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", residentDays: 200, apportionmentRatio: 0.5 }],
    });
    const fullCredits = sumSafeCents([
      full.lines.find((line) => line.line === "24")?.amountCents ?? 0,
      full.lines.find((line) => line.line === "25")?.amountCents ?? 0,
      full.lines.find((line) => line.line === "26")?.amountCents ?? 0,
    ]);
    expect(fullCredits).toBe(d(3_107.13));
    expect(partYear.refundableCreditsCents).toBe(fullCredits);
    expect(partYear.refundCents).toBe(fullCredits);
  });

  it("keeps part-year worksheet Tax equal to Full * Ratio and itemizes refundable credits before NetTax", () => {
    const base = nmFamilyDraft(2025, "cents", d(40_000), 2, d(1_000));
    const partYear = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", residentDays: 200, apportionmentRatio: 0.8 }],
    });
    const fullLine = partYear.lines.find((line) => line.line === "Full")?.amountCents ?? -1;
    const taxLine = partYear.lines.find((line) => line.line === "Tax")?.amountCents ?? -1;
    const netTaxLine = partYear.lines.find((line) => line.line === "NetTax")?.amountCents ?? -1;
    const itemizedCredits = sumSafeCents([
      partYear.lines.find((line) => line.line === "24")?.amountCents ?? 0,
      partYear.lines.find((line) => line.line === "25")?.amountCents ?? 0,
      partYear.lines.find((line) => line.line === "26")?.amountCents ?? 0,
      partYear.lines.find((line) => line.line === "CDCC")?.amountCents ?? 0,
    ]);
    const expectedApportionedTax = roundRatio(fullLine, 80n, 100n, "cents");

    expect(fullLine).toBeGreaterThan(0);
    expect(itemizedCredits).toBeGreaterThan(0);
    expect(taxLine).toBe(expectedApportionedTax);
    expect(itemizedCredits).toBe(sumSafeCents([partYear.absorbedRefundableCreditsCents ?? 0, partYear.refundableCreditsCents ?? 0]));
    expect(netTaxLine).toBe(partYear.totalTaxCents);
    expect(netTaxLine).toBe(Math.max(0, sumSafeCents([taxLine, -itemizedCredits])));
  });

  it("warns when a part-year NM filer claims LICTR without stay duration and respects move dates", () => {
    const base = nmFamilyDraft(2025, "cents", d(25_000), 2);
    const ratioOnly = nmStateRow({ ...base, partYearStates: [{ state: "NM", residency: "part_year", apportionmentRatio: 0.4 }] });
    const withDays = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", residentDays: 183, apportionmentRatio: 0.4 }],
    });
    const withMonths = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.4 }],
    });
    const withLongDates = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", startDate: "2025-01-01", endDate: "2025-07-02", apportionmentRatio: 0.5 }],
    });
    const withShortDates = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-29", apportionmentRatio: 0.5 }],
    });

    expect(ratioOnly.lines.find((line) => line.line === "24")?.amountCents ?? 0).toBeGreaterThan(0);
    expect(ratioOnly.warnings.map((w) => w.code)).toContain("NM_LICTR_RESIDENCY_DURATION_REVIEW");
    expect(withDays.warnings.map((w) => w.code)).not.toContain("NM_LICTR_RESIDENCY_DURATION_REVIEW");
    expect(withMonths.warnings.map((w) => w.code)).not.toContain("NM_LICTR_RESIDENCY_DURATION_REVIEW");
    expect(withLongDates.lines.find((line) => line.line === "24")?.amountCents ?? 0).toBeGreaterThan(0);
    expect(withLongDates.warnings.map((w) => w.code)).not.toContain("NM_LICTR_RESIDENCY_DURATION_REVIEW");
    expect(withShortDates.lines.find((line) => line.line === "24")?.amountCents ?? 0).toBe(0);
    expect(withShortDates.warnings.map((w) => w.code)).not.toContain("NM_LICTR_RESIDENCY_DURATION_REVIEW");
  });

  it("grants the full 2025 LICTR for six full calendar months from move dates even below 183 days", () => {
    const base = nmFamilyDraft(2025, "cents", d(25_000), 2);
    const withMonths = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.4 }],
    });
    const sixCalendarMonths = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.4 }],
    });
    const lessThanSixCalendarMonths = nmStateRow({
      ...base,
      partYearStates: [{ state: "NM", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-29", apportionmentRatio: 0.4 }],
    });
    const withMonthsLictr = withMonths.lines.find((line) => line.line === "24")?.amountCents ?? 0;
    const sixCalendarMonthsLictr = sixCalendarMonths.lines.find((line) => line.line === "24")?.amountCents ?? 0;
    const lessThanSixCalendarMonthsLictr = lessThanSixCalendarMonths.lines.find((line) => line.line === "24")?.amountCents ?? 0;

    expect(withMonthsLictr).toBeGreaterThan(0);
    expect(sixCalendarMonthsLictr).toBe(withMonthsLictr);
    expect(sixCalendarMonths.warnings.map((w) => w.code)).not.toContain("NM_LICTR_RESIDENCY_DURATION_REVIEW");
    expect(lessThanSixCalendarMonthsLictr).toBe(0);
    expect(lessThanSixCalendarMonths.warnings.map((w) => w.code)).not.toContain("NM_LICTR_RESIDENCY_DURATION_REVIEW");
  });
});
