import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { d } from "../../../src/tax/core/index.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

const ACTIVE_WFTC_YEARS: readonly TaxYear[] = [2023, 2024, 2025, 2026];
const ELIGIBLE_STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfj"];

const STATUTORY_WFTC_PERCENT: Record<TaxYear, bigint> = { 2022: 0n, 2023: 10n, 2024: 20n, 2025: 20n, 2026: 20n };

function roundHalfUpCents(num: bigint, den: bigint, mode: RoundingMode): number {
  if (mode === "cents") return Number((2n * num + den) / (2n * den));
  const scaledDen = den * 100n;
  return Number((2n * num + scaledDen) / (2n * scaledDen)) * 100;
}

function buildMoWftcDraft(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  wagesCents: number;
  qualifyingChildren: 1 | 2;
  residency?: "part_year" | "nonresident";
  apportionmentRatio?: number;
  investmentInterestCents?: number;
}): TaxReturnInputDraft {
  const deps = Array.from({ length: params.qualifyingChildren }, (_, i) => ({
    age: 4 + i,
    tin: "work_ssn" as const,
    meetsCitizenshipRequirement: true,
    qualifyingChildUnder17: true,
    eicDetails: { qualifyingForEic: true },
  }));
  return {
    taxYear: params.taxYear,
    filingStatus: params.filingStatus,
    roundingMode: params.roundingMode,
    state: "MO",
    w2s: [
      {
        id: "w-primary",
        owner: "primary",
        employer: "Example Employer",
        state: "MO",
        box1WagesCents: params.wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    ...(params.investmentInterestCents
      ? {
          form1099Ints: [
            {
              id: "int-1",
              payer: "Example Bank",
              box1InterestCents: params.investmentInterestCents,
              box3UsTreasuryInterestCents: 0,
              box4FedWithheldCents: 0,
              box8TaxExemptInterestCents: 0,
            },
          ],
        }
      : {}),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      ...(params.filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
      specialSituations: false,
      dependents: deps,
    },
    earnedIncomeCredit: {
      qualifyingChildrenCount: params.qualifyingChildren,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      isQualifyingChildOfAnother: false,
    },
    ...(params.residency
      ? { partYearStates: [{ state: "MO" as const, residency: params.residency, apportionmentRatio: params.apportionmentRatio ?? 0.5 }] }
      : {}),
  };
}

function moRow(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.find((entry) => entry.code === "MO");
  if (!row) throw new Error("Missing MO stateReturns row");
  return row;
}

function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  const row = result.state.lines.find((entry) => entry.line === line);
  if (!row) throw new Error(`Missing MO line ${line}`);
  return row.amountCents;
}

describe("Missouri part-year Working Family Tax Credit post-apportionment (RSMo § 143.177.3(1))", () => {
  it("applies full unprorated MO-WFTC after MO-NRI apportionment on 50% part-year returns (TY2025 & TY2026)", () => {
    for (const taxYear of [2025, 2026] as const) {
      const fullInput = buildMoWftcDraft({
        taxYear,
        filingStatus: "hoh",
        roundingMode: "cents",
        wagesCents: d(45_000),
        qualifyingChildren: 1,
      });
      const full = calculateReturn(fullInput);
      const py = moRow(
        calculateReturn(
          buildMoWftcDraft({
            taxYear,
            filingStatus: "hoh",
            roundingMode: "cents",
            wagesCents: d(45_000),
            qualifyingChildren: 1,
            residency: "part_year",
            apportionmentRatio: 0.5,
          }),
        ),
      );
      const nr = moRow(
        calculateReturn(
          buildMoWftcDraft({
            taxYear,
            filingStatus: "hoh",
            roundingMode: "cents",
            wagesCents: d(45_000),
            qualifyingChildren: 1,
            residency: "nonresident",
            apportionmentRatio: 0.5,
          }),
        ),
      );

      const fullBeforeCredit = lineCents(full, "7");
      const fullWftc = lineCents(full, "8");
      expect(fullWftc).toBeGreaterThan(0);
      expect(fullWftc).toBe(roundHalfUpCents(BigInt(full.federal.earnedIncomeCreditCents) * 20n, 100n, "cents"));

      const expectedApportionedBeforeCredit = roundHalfUpCents(BigInt(fullBeforeCredit), 2n, "cents");
      expect(nr.totalTaxCents).toBe(expectedApportionedBeforeCredit);
      expect(py.totalTaxCents).toBe(Math.max(0, expectedApportionedBeforeCredit - fullWftc));
      expect(nr.totalTaxCents - py.totalTaxCents).toBe(Math.min(expectedApportionedBeforeCredit, fullWftc));
      expect(py.refundableCreditsCents ?? 0).toBe(0);
      expect(nr.refundableCreditsCents ?? 0).toBe(0);
    }
  });

  it("property: part-year MO-WFTC offsets apportioned tax unprorated, nonrefundable, across 2023-2026 and rounding modes", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...ACTIVE_WFTC_YEARS),
        fc.constantFrom(...ELIGIBLE_STATUSES),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 22_000, max: 60_000 }),
        fc.constantFrom(1 as const, 2 as const),
        fc.integer({ min: 1, max: 99 }),
        (taxYear, filingStatus, roundingMode, wageDollars, qualifyingChildren, ratioPct) => {
          const ratio = ratioPct / 100;
          const wagesCents = d(wageDollars);
          const full = calculateReturn(buildMoWftcDraft({ taxYear, filingStatus, roundingMode, wagesCents, qualifyingChildren }));
          const py = moRow(
            calculateReturn(
              buildMoWftcDraft({
                taxYear,
                filingStatus,
                roundingMode,
                wagesCents,
                qualifyingChildren,
                residency: "part_year",
                apportionmentRatio: ratio,
              }),
            ),
          );
          const nr = moRow(
            calculateReturn(
              buildMoWftcDraft({
                taxYear,
                filingStatus,
                roundingMode,
                wagesCents,
                qualifyingChildren,
                residency: "nonresident",
                apportionmentRatio: ratio,
              }),
            ),
          );

          const rawWftc = roundHalfUpCents(
            BigInt(full.federal.earnedIncomeCreditCents) * STATUTORY_WFTC_PERCENT[taxYear],
            100n,
            roundingMode,
          );
          const fullBeforeCredit = lineCents(full, "7");
          const expectedFullWftc = Math.min(fullBeforeCredit, rawWftc);
          expect(lineCents(full, "8")).toBe(expectedFullWftc);
          expect(full.state.totalTaxCents).toBe(fullBeforeCredit - expectedFullWftc);

          const expectedApportionedTax = roundHalfUpCents(BigInt(fullBeforeCredit) * BigInt(ratioPct), 100n, roundingMode);
          expect(nr.totalTaxCents).toBe(expectedApportionedTax);
          expect(py.totalTaxCents).toBe(Math.max(0, expectedApportionedTax - rawWftc));
          expect(py.totalTaxCents).toBeGreaterThanOrEqual(0);
          expect(py.refundableCreditsCents ?? 0).toBe(0);
          expect(nr.refundableCreditsCents ?? 0).toBe(0);
          expect(nr.totalTaxCents - py.totalTaxCents).toBe(Math.min(expectedApportionedTax, rawWftc));
          if (roundingMode === "wholeDollar") {
            expect(py.totalTaxCents % 100).toBe(0);
            expect(nr.totalTaxCents % 100).toBe(0);
          }
        },
      ),
      { numRuns: 120, seed: 20261231 },
    );
  });

  it("property: nonresident MO-WFTC remains $0 and matches an identical nonresident return with zero EITC", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...ACTIVE_WFTC_YEARS),
        fc.constantFrom(...ELIGIBLE_STATUSES),
        fc.integer({ min: 25_000, max: 55_000 }),
        fc.integer({ min: 1, max: 100 }),
        (taxYear, filingStatus, wageDollars, ratioPct) => {
          const ratio = ratioPct / 100;
          const wagesCents = d(wageDollars);
          const nrWithEic = moRow(
            calculateReturn(
              buildMoWftcDraft({
                taxYear,
                filingStatus,
                roundingMode: "cents",
                wagesCents,
                qualifyingChildren: 1,
                residency: "nonresident",
                apportionmentRatio: ratio,
              }),
            ),
          );
          const nrNoEic = moRow(
            calculateReturn({
              ...buildMoWftcDraft({
                taxYear,
                filingStatus,
                roundingMode: "cents",
                wagesCents,
                qualifyingChildren: 1,
                residency: "nonresident",
                apportionmentRatio: ratio,
              }),
              earnedIncomeCredit: {
                qualifyingChildrenCount: 1,
                meetsAgeAndResidencyRules: false,
                allRequiredSsnsValidForEmployment: false,
                isQualifyingChildOfAnother: true,
              },
            }),
          );

          expect(nrWithEic.totalTaxCents).toBe(nrNoEic.totalTaxCents);
          expect(nrWithEic.refundableCreditsCents ?? 0).toBe(0);
          expect(nrWithEic.warnings.some((w) => w.code === "STATE_PART_YEAR_CREDIT_PRORATION")).toBe(false);
        },
      ),
      { numRuns: 60, seed: 20261232 },
    );
  });
});
