import { existsSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapMnM1FieldsPyNr } from "../../../src/export/states/pynr-mn-ut-field-maps.js";
import { MN_M1_FIELDS, mapMnM1Fields } from "../../../src/export/states/wi-mn-field-maps.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../../src/mcp/core/tax-break-discovery.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { mnRentersAdditionsCents, mnRentersHouseholdIncomeCents } from "../../../src/tax/states/mn-renters-tables.js";
import { fillStateOnly } from "../../helpers/state-only-fill.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const hasMnM1Asset = existsSync(resolve(FORMS_DIR, "states/mn_m1.pdf"));

type RentersYear = 2024 | 2025 | 2026;

const PUBLISHED_MAX_CREDIT_DOLLARS: Record<RentersYear, number> = { 2024: 2_640, 2025: 2_720, 2026: 2_780 };
const PUBLISHED_CUTOFF_DOLLARS: Record<RentersYear, number> = { 2024: 75_390, 2025: 77_570, 2026: 79_330 };

function mnDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "MN",
    roundingMode: "wholeDollar",
    primaryAge: 29,
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "North Star Co",
              state: "MN",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: Math.round(wagesCents * 0.12),
              box16StateWagesCents: wagesCents,
              box17StateWithheldCents: Math.round(wagesCents * 0.05),
            },
          ]
        : [],
    ...extra,
  };
}

function lineCents(lines: readonly { line: string; amountCents: number }[], key: string): number {
  return lines.find((row) => row.line === key)?.amountCents ?? 0;
}

function discoverBreaks(draft: TaxReturnInputDraft): Map<string, EligibleTaxBreak> {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  return new Map(discoverEligibleTaxBreaks(input, result).map((item) => [item.id, item]));
}

describe("Property: Minnesota Renter's Credit (Schedule M1RENT -> Schedule M1REF -> Form M1 Line 22)", () => {
  it("matches statutory and published M1RENT anchors for 2024, 2025, and 2026 and returns $0 pre-2024", () => {
    const prompt2025Whole = calculateReturn(
      mnDraft(2025, "single", d(52_426), { roundingMode: "wholeDollar", mnRentPaidCents: d(16_200) }),
    );
    expect(lineCents(prompt2025Whole.state.lines, "M1RENT")).toBe(d(1_109));
    expect(lineCents(prompt2025Whole.state.lines, "22")).toBe(d(1_109));
    expect(lineCents(prompt2025Whole.state.lines, "9")).toBe(prompt2025Whole.state.taxableIncomeCents);
    expect(lineCents(prompt2025Whole.state.lines, "10")).toBeGreaterThan(0);

    const prompt2025Cents = calculateReturn(mnDraft(2025, "single", d(52_426), { roundingMode: "cents", mnRentPaidCents: d(16_200) }));
    expect(lineCents(prompt2025Cents.state.lines, "M1RENT")).toBe(110_856);
    expect(lineCents(prompt2025Cents.state.lines, "22")).toBe(110_856);

    const m1Inst2026TableRowA = calculateReturn(
      mnDraft(2026, "single", d(39_670), { roundingMode: "wholeDollar", mnRentPaidCents: 1_345_588 }),
    );
    expect(lineCents(m1Inst2026TableRowA.state.lines, "M1RENT")).toBe(d(1_074));

    const m1Inst2026TableRowB = calculateReturn(
      mnDraft(2026, "single", d(48_730), { roundingMode: "wholeDollar", mnRentPaidCents: 1_330_882 }),
    );
    expect(lineCents(m1Inst2026TableRowB.state.lines, "M1RENT")).toBe(d(837));

    for (const [taxYear, maxCredit, topBracketCutoff, topBracketCap] of [
      [2024, 2_640, 75_390, 260],
      [2025, 2_720, 77_570, 270],
      [2026, 2_780, 79_330, 270],
    ] as const) {
      const lowestBracketMax = calculateReturn(mnDraft(taxYear, "single", d(5_000), { mnRentPaidCents: d(30_000) }));
      expect(lineCents(lowestBracketMax.state.lines, "M1RENT")).toBe(d(maxCredit));

      const justBelowCutoff = calculateReturn(mnDraft(taxYear, "single", d(topBracketCutoff - 1), { mnRentPaidCents: d(20_000) }));
      expect(lineCents(justBelowCutoff.state.lines, "M1RENT")).toBe(d(topBracketCap));

      const atCutoff = calculateReturn(mnDraft(taxYear, "single", d(topBracketCutoff), { mnRentPaidCents: d(20_000) }));
      expect(lineCents(atCutoff.state.lines, "M1RENT")).toBe(0);
    }

    for (const preYear of [2022, 2023] as const) {
      const pre = calculateReturn(mnDraft(preYear, "single", d(40_000), { mnRentPaidCents: d(16_200) }));
      expect(lineCents(pre.state.lines, "M1RENT")).toBe(0);
    }
  });

  it("applies Schedule M1RENT Line 6 senior/blind subtraction once and Line 7 dependent subtraction up to 5 dependents", () => {
    const oneSenior = calculateReturn(mnDraft(2025, "mfj", d(80_000), { primaryAge: 66, spouseAge: 40, mnRentPaidCents: d(20_000) }));
    const bothSeniorsAndBlind = calculateReturn(
      mnDraft(2025, "mfj", d(80_000), { primaryAge: 70, spouseAge: 68, primaryBlind: true, spouseBlind: true, mnRentPaidCents: d(20_000) }),
    );
    expect(lineCents(oneSenior.state.lines, "M1RENT")).toBe(d(680));
    expect(lineCents(bothSeniorsAndBlind.state.lines, "M1RENT")).toBe(d(680));

    const youngAboveCutoff = calculateReturn(
      mnDraft(2025, "mfj", d(80_000), { primaryAge: 35, spouseAge: 34, mnRentPaidCents: d(20_000) }),
    );
    expect(lineCents(youngAboveCutoff.state.lines, "M1RENT")).toBe(0);

    const makeDeps = (count: number) => ({
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        dependents: Array.from({ length: count }, (_, i) => ({ id: `d${i}`, age: 8, qualifyingChildUnder17: true })),
      },
    });
    const fiveDeps = calculateReturn(mnDraft(2026, "hoh", d(100_000), { ...makeDeps(5), mnRentPaidCents: d(24_000) }));
    const sixDeps = calculateReturn(mnDraft(2026, "hoh", d(100_000), { ...makeDeps(6), mnRentPaidCents: d(24_000) }));
    expect(lineCents(fiveDeps.state.lines, "M1RENT")).toBeGreaterThan(0);
    expect(lineCents(sixDeps.state.lines, "M1RENT")).toBe(lineCents(fiveDeps.state.lines, "M1RENT"));
  });

  it("enforces behavioral invariants, monotonicity, cutoff phaseout, and accounting closure across randomized returns", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<RentersYear>(2024, 2025, 2026),
        fc.constantFrom<FilingStatus>("single", "mfj", "hoh", "mfs"),
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 0, max: 115_000 }),
        fc.integer({ min: 0, max: 30_000 }),
        fc.integer({ min: 0, max: 6_000 }),
        fc.integer({ min: 0, max: 6_000 }),
        fc.integer({ min: 0, max: 6 }),
        fc.boolean(),
        fc.boolean(),
        async (
          taxYear,
          filingStatus,
          roundingMode,
          wagesDollars,
          rentDollars,
          extraRentDollars,
          extraWagesDollars,
          depCount,
          isSenior,
          isClaimable,
        ) => {
          const deps =
            depCount > 0 && !isClaimable
              ? {
                  federalDependentCredits: {
                    primaryTin: "work_ssn" as const,
                    dependents: Array.from({ length: depCount }, (_, i) => ({ id: `c${i}`, age: 10, qualifyingChildUnder17: true })),
                  },
                }
              : {};
          const extra: Partial<TaxReturnInputDraft> = {
            roundingMode,
            primaryAge: isSenior ? 67 : 32,
            ...(filingStatus === "mfj" ? { spouseAge: 31 } : {}),
            primaryClaimable: isClaimable,
            ...deps,
          };
          const base = calculateReturn(mnDraft(taxYear, filingStatus, d(wagesDollars), extra));
          const rented = calculateReturn(mnDraft(taxYear, filingStatus, d(wagesDollars), { ...extra, mnRentPaidCents: d(rentDollars) }));
          const higherRent = calculateReturn(
            mnDraft(taxYear, filingStatus, d(wagesDollars), { ...extra, mnRentPaidCents: d(rentDollars + extraRentDollars) }),
          );
          const higherAgi = calculateReturn(
            mnDraft(taxYear, filingStatus, d(wagesDollars + extraWagesDollars), { ...extra, mnRentPaidCents: d(rentDollars) }),
          );
          const seniorBoost = calculateReturn(
            mnDraft(taxYear, filingStatus, d(wagesDollars), { ...extra, primaryAge: 67, mnRentPaidCents: d(rentDollars) }),
          );

          const actualCredit = lineCents(rented.state.lines, "M1RENT");
          expect(actualCredit).toBeGreaterThanOrEqual(0);
          expect(actualCredit).toBeLessThanOrEqual(d(PUBLISHED_MAX_CREDIT_DOLLARS[taxYear]));
          if (isClaimable || rentDollars === 0) {
            expect(actualCredit).toBe(0);
          }
          if (!isSenior && depCount === 0 && rented.federal.agiCents >= d(PUBLISHED_CUTOFF_DOLLARS[taxYear])) {
            expect(actualCredit).toBe(0);
          }
          expect(lineCents(higherRent.state.lines, "M1RENT")).toBeGreaterThanOrEqual(actualCredit);
          expect(lineCents(higherAgi.state.lines, "M1RENT")).toBeLessThanOrEqual(actualCredit);
          expect(lineCents(seniorBoost.state.lines, "M1RENT")).toBeGreaterThanOrEqual(actualCredit);

          const netDelta = rented.state.refundCents - rented.state.amountOwedCents - (base.state.refundCents - base.state.amountOwedCents);
          expect(netDelta).toBe(actualCredit);
          expect(rented.state.refundCents - rented.state.amountOwedCents).toBe(
            rented.state.withholdingCents + (rented.state.refundableCreditsCents ?? 0) - rented.state.totalTaxCents,
          );
          expect(lineCents(rented.state.lines, "9")).toBe(rented.state.taxableIncomeCents);
          expect(rented.invariants).toEqual([]);
        },
      ),
      { numRuns: 80 },
    );
  });

  it("applies M1RENT to part-year MN residents using MN-period AGI and denies it to full-year nonresidents", () => {
    const partYearInput = mnDraft(2025, "single", d(100_000), {
      mnRentPaidCents: d(16_200),
      partYearStates: [{ state: "MN", residency: "part_year", stateSourceIncomeCents: d(52_426) }],
    });
    const partYearResult = calculateReturn(partYearInput);
    const pyRow = partYearResult.stateReturns!.find((row) => row.code === "MN")!;
    expect(lineCents(pyRow.lines, "M1RENT")).toBe(d(1_109));
    expect(lineCents(pyRow.lines, "22")).toBe(d(1_109));
    const pyMapped = mapMnM1FieldsPyNr(partYearInput, pyRow, partYearResult, partYearInput.partYearStates?.[0]).text;
    expect(pyMapped[MN_M1_FIELDS.refundableCredits]).toBe("1109");

    const nonresidentResult = calculateReturn(
      mnDraft(2025, "single", d(52_426), {
        mnRentPaidCents: d(16_200),
        partYearStates: [{ state: "MN", residency: "nonresident", stateSourceIncomeCents: d(30_000) }],
      }),
    );
    const nrRow = nonresidentResult.stateReturns!.find((row) => row.code === "MN")!;
    expect(lineCents(nrRow.lines, "M1RENT")).toBe(0);
  });

  it("maps official Form M1 lines 9, 10, and 22 accurately on PDF exports and reconciles payments", async () => {
    const draft = mnDraft(2025, "single", d(52_426), { mnRentPaidCents: d(16_200) });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const mapped = mapMnM1Fields(input, result.state, result).text;
    expect(Number(mapped[MN_M1_FIELDS.taxableIncome])).toBe(result.state.taxableIncomeCents / 100);
    expect(Number(mapped[MN_M1_FIELDS.tax])).toBe(lineCents(result.state.lines, "10") / 100);
    expect(mapped[MN_M1_FIELDS.refundableCredits]).toBe("1109");
    expect(
      Number(mapped[MN_M1_FIELDS.withholding]) +
        Number(mapped[MN_M1_FIELDS.estimatedPayments]) +
        Number(mapped[MN_M1_FIELDS.refundableCredits]),
    ).toBe(Number(mapped[MN_M1_FIELDS.totalPayments]));
    expect(Number(mapped[MN_M1_FIELDS.totalPayments]) - Number(mapped[MN_M1_FIELDS.totalTax])).toBe(
      Number(mapped[MN_M1_FIELDS.refund]) - Number(mapped[MN_M1_FIELDS.amountOwed]),
    );

    if (hasMnM1Asset) {
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
      const readback = filled.text("mn_m1");
      expect(readback[MN_M1_FIELDS.taxableIncome]).toBe(mapped[MN_M1_FIELDS.taxableIncome]);
      expect(readback[MN_M1_FIELDS.tax]).toBe(mapped[MN_M1_FIELDS.tax]);
      expect(readback[MN_M1_FIELDS.refundableCredits]).toBe("1109");
    }
  });

  it("surfaces mn_renters_credit in check_gaps for eligible MN residents and suppresses when ineligible or claimed", () => {
    const eligible = discoverBreaks(mnDraft(2025, "single", d(52_426)));
    expect(eligible.get("mn_renters_credit")).toMatchObject({
      scope: "MN",
      inputField: "mnRentPaidCents",
      maxPotentialBenefitCents: d(2_240),
    });

    const lowIncome2025 = discoverBreaks(mnDraft(2025, "single", d(5_000)));
    expect(lowIncome2025.get("mn_renters_credit")?.maxPotentialBenefitCents).toBe(d(2_720));

    expect(discoverBreaks(mnDraft(2025, "single", d(52_426), { mnRentPaidCents: d(16_200) })).has("mn_renters_credit")).toBe(false);
    expect(discoverBreaks(mnDraft(2025, "single", d(77_570))).has("mn_renters_credit")).toBe(false);
    expect(discoverBreaks(mnDraft(2025, "single", d(52_426), { primaryClaimable: true })).has("mn_renters_credit")).toBe(false);
    expect(discoverBreaks(mnDraft(2023, "single", d(40_000))).has("mn_renters_credit")).toBe(false);

    const nonresident = discoverBreaks(
      mnDraft(2025, "single", d(40_000), { partYearStates: [{ state: "MN", residency: "nonresident", apportionmentRatio: 0.5 }] }),
    );
    expect(nonresident.has("mn_renters_credit")).toBe(false);

    const partYearEligible = discoverBreaks(
      mnDraft(2025, "single", d(95_000), { partYearStates: [{ state: "MN", residency: "part_year", stateSourceIncomeCents: d(50_000) }] }),
    );
    expect(partYearEligible.get("mn_renters_credit")?.maxPotentialBenefitCents).toBe(d(2_240));

    const partYearApportioned = discoverBreaks(
      mnDraft(2025, "single", d(100_000), { partYearStates: [{ state: "MN", residency: "part_year", apportionmentRatio: 0.2 }] }),
    );
    expect(partYearApportioned.get("mn_renters_credit")?.maxPotentialBenefitCents).toBe(d(2_440));
  });

  it("adds pretax W-2 Box 12 deferrals (D/E/F/G/H/S) across 2024-2026 while excluding Roth codes (AA/BB/EE) and non-joint spouse W-2s", () => {
    for (const [taxYear, cutoffDollars] of [
      [2024, 75_390],
      [2025, 77_570],
      [2026, 79_330],
    ] as const) {
      const baseWages = cutoffDollars - 20_000;
      const base = calculateReturn(mnDraft(taxYear, "single", d(baseWages), { mnRentPaidCents: d(18_000) }));
      expect(lineCents(base.state.lines, "M1RENT")).toBeGreaterThan(0);

      for (const code of ["D", "E", "F", "G", "S"] as const) {
        const withDeferral = calculateReturn(
          mnDraft(taxYear, "single", d(baseWages), {
            mnRentPaidCents: d(18_000),
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "North Star Co",
                state: "MN",
                box1WagesCents: d(baseWages),
                box2FedWithheldCents: d(6_000),
                box16StateWagesCents: d(baseWages),
                box17StateWithheldCents: d(2_500),
                box12: [{ code, amountCents: d(20_000) }],
              },
            ],
          }),
        );
        expect(lineCents(withDeferral.state.lines, "M1RENT")).toBe(0);
        expect(withDeferral.invariants).toEqual([]);
      }

      const withCodeH = calculateReturn(
        mnDraft(taxYear, "single", d(baseWages), {
          mnRentPaidCents: d(18_000),
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "North Star Co",
              state: "MN",
              box1WagesCents: d(baseWages),
              box2FedWithheldCents: d(6_000),
              box16StateWagesCents: d(baseWages),
              box17StateWithheldCents: d(2_500),
              box12: [{ code: "H", amountCents: d(7_000) }],
            },
          ],
        }),
      );
      expect(withCodeH.federal.agiCents).toBe(d(baseWages - 7_000));
      expect(lineCents(withCodeH.state.lines, "M1RENT")).toBe(lineCents(base.state.lines, "M1RENT"));
      expect(withCodeH.invariants).toEqual([]);

      for (const rothCode of ["AA", "BB", "EE"] as const) {
        const withRoth = calculateReturn(
          mnDraft(taxYear, "single", d(baseWages), {
            mnRentPaidCents: d(18_000),
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "North Star Co",
                state: "MN",
                box1WagesCents: d(baseWages),
                box2FedWithheldCents: d(6_000),
                box16StateWagesCents: d(baseWages),
                box17StateWithheldCents: d(2_500),
                box12: [{ code: rothCode, amountCents: d(20_000) }],
              },
            ],
          }),
        );
        expect(lineCents(withRoth.state.lines, "M1RENT")).toBe(lineCents(base.state.lines, "M1RENT"));
      }
    }

    const repro2025NoDeferral = calculateReturn(mnDraft(2025, "single", d(56_750), { mnRentPaidCents: d(18_000) }));
    expect(lineCents(repro2025NoDeferral.state.lines, "M1RENT")).toBe(d(1_155));

    const repro2025With401k = calculateReturn(
      mnDraft(2025, "single", d(56_750), {
        mnRentPaidCents: d(18_000),
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "North Star Co",
            state: "MN",
            box1WagesCents: d(56_750),
            box2FedWithheldCents: d(6_000),
            box16StateWagesCents: d(56_750),
            box17StateWithheldCents: d(2_500),
            box12: [{ code: "D", amountCents: d(21_000) }],
          },
        ],
      }),
    );
    expect(lineCents(repro2025With401k.state.lines, "M1RENT")).toBe(0);

    const spouseOnlyDeferralW2 = [
      {
        id: "w1",
        owner: "primary" as const,
        employer: "Primary Co",
        state: "MN",
        box1WagesCents: d(56_750),
        box2FedWithheldCents: d(6_000),
        box16StateWagesCents: d(56_750),
        box17StateWithheldCents: d(2_500),
      },
      {
        id: "w2",
        owner: "spouse" as const,
        employer: "Spouse Co",
        state: "MN",
        box1WagesCents: 0,
        box2FedWithheldCents: 0,
        box16StateWagesCents: 0,
        box17StateWithheldCents: 0,
        box12: [{ code: "D", amountCents: d(21_000) }],
      },
    ];
    for (const status of ["single", "hoh", "mfs"] as const) {
      const nonJoint = calculateReturn(mnDraft(2025, status, d(56_750), { mnRentPaidCents: d(18_000), w2s: spouseOnlyDeferralW2 }));
      expect(lineCents(nonJoint.state.lines, "M1RENT")).toBe(d(1_155));
    }
    const joint = calculateReturn(
      mnDraft(2025, "mfj", d(56_750), { spouseAge: 30, mnRentPaidCents: d(18_000), w2s: spouseOnlyDeferralW2 }),
    );
    expect(lineCents(joint.state.lines, "M1RENT")).toBe(0);
  });

  it("adds tax-exempt interest, IRA and SEP deductions, and nontaxable Social Security benefits to M1RENT household income", () => {
    const withTaxExemptInt = calculateReturn(
      mnDraft(2025, "single", d(56_750), {
        mnRentPaidCents: d(18_000),
        form1099Ints: [{ id: "int1", payer: "MN Muni Bond", box1InterestCents: 0, box8TaxExemptInterestCents: d(21_000), state: "MN" }],
      }),
    );
    expect(lineCents(withTaxExemptInt.state.lines, "M1RENT")).toBe(0);

    const withExemptDiv = calculateReturn(
      mnDraft(2025, "single", d(56_750), {
        mnRentPaidCents: d(18_000),
        form1099Divs: [
          {
            id: "div1",
            payer: "MN Muni Fund",
            box1aOrdinaryDividendsCents: 0,
            box1bQualifiedDividendsCents: 0,
            box2aCapitalGainDistCents: 0,
            exemptInterestDividendsCents: d(21_000),
          },
        ],
      }),
    );
    expect(lineCents(withExemptDiv.state.lines, "M1RENT")).toBe(0);

    const iraNoContrib = calculateReturn(mnDraft(2025, "single", d(52_426), { mnRentPaidCents: d(16_200) }));
    const iraWithContrib = calculateReturn(
      mnDraft(2025, "single", d(52_426), {
        mnRentPaidCents: d(16_200),
        iraDeduction: { primary: { traditionalContributionCents: d(7_000), coveredByWorkplacePlan: false } },
      }),
    );
    expect(iraWithContrib.federal.agiCents).toBe(d(45_426));
    expect(lineCents(iraWithContrib.state.lines, "M1RENT")).toBe(lineCents(iraNoContrib.state.lines, "M1RENT"));

    const sepReturn = calculateReturn(
      mnDraft(2025, "single", d(40_000), {
        mnRentPaidCents: d(18_000),
        scheduleCNetProfitCents: d(45_000),
        seRetirement: { planType: "sep_ira", owner: "primary", employerContributionCents: d(8_000) },
      }),
    );
    expect(sepReturn.federal.agiCents).toBeLessThan(d(77_570));
    expect(lineCents(sepReturn.state.lines, "M1RENT")).toBe(0);

    const ssRetiree2025 = calculateReturn(
      mnDraft(2025, "single", d(20_000), {
        primaryAge: 67,
        mnRentPaidCents: d(18_000),
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(30_000) }],
      }),
    );
    const ssGross = ssRetiree2025.federal.socialSecurityGrossCents ?? 0;
    const ssTaxable = ssRetiree2025.federal.socialSecurityTaxableCents ?? 0;
    expect(ssGross).toBe(d(30_000));
    expect(ssGross - ssTaxable).toBeGreaterThan(0);
    const expectedSeniorHouseholdIncome = d(20_000) + d(30_000) - d(5_200);
    const equivalentNoSsSenior = calculateReturn(mnDraft(2025, "single", d(50_000), { primaryAge: 67, mnRentPaidCents: d(18_000) }));
    expect(expectedSeniorHouseholdIncome).toBe(d(44_800));
    expect(lineCents(ssRetiree2025.state.lines, "M1RENT")).toBe(lineCents(equivalentNoSsSenior.state.lines, "M1RENT"));
    expect(lineCents(ssRetiree2025.state.lines, "M1RENT")).toBe(d(1_515));

    const singleWithSpouseSsa = calculateReturn(
      mnDraft(2025, "single", d(56_750), {
        mnRentPaidCents: d(18_000),
        ssa1099s: [{ recipient: "spouse", box5NetBenefitsCents: d(25_000) }],
      }),
    );
    expect(lineCents(singleWithSpouseSsa.state.lines, "M1RENT")).toBe(d(1_155));
  });

  it("prorates part-year M1RENT additions, emits an advisory warning, and suppresses check_gaps when additions exceed the cutoff", () => {
    const partYearNoAdditions = calculateReturn(
      mnDraft(2025, "single", d(100_000), {
        mnRentPaidCents: d(16_200),
        partYearStates: [{ state: "MN", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const pyNoAddRow = partYearNoAdditions.stateReturns!.find((row) => row.code === "MN")!;
    expect(lineCents(pyNoAddRow.lines, "M1RENT")).toBe(d(1_140));
    expect(pyNoAddRow.warnings.some((w) => w.code === "MN_RENTERS_PART_YEAR_ADDITIONS_REVIEW")).toBe(false);

    const partYearWithAdditions = calculateReturn(
      mnDraft(2025, "single", d(100_000), {
        mnRentPaidCents: d(16_200),
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "North Star Co",
            state: "MN",
            box1WagesCents: d(100_000),
            box2FedWithheldCents: d(12_000),
            box16StateWagesCents: d(100_000),
            box17StateWithheldCents: d(5_000),
            box12: [{ code: "D", amountCents: d(20_000) }],
          },
        ],
        partYearStates: [{ state: "MN", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const pyWithAddRow = partYearWithAdditions.stateReturns!.find((row) => row.code === "MN")!;
    expect(lineCents(pyWithAddRow.lines, "M1RENT")).toBe(d(932));
    expect(pyWithAddRow.warnings.some((w) => w.code === "MN_RENTERS_PART_YEAR_ADDITIONS_REVIEW")).toBe(true);
    expect(partYearWithAdditions.invariants).toEqual([]);

    const discoveryWith401kAboveCutoff = discoverBreaks(
      mnDraft(2025, "single", d(60_000), {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "North Star Co",
            state: "MN",
            box1WagesCents: d(60_000),
            box2FedWithheldCents: d(7_200),
            box16StateWagesCents: d(60_000),
            box17StateWithheldCents: d(3_000),
            box12: [{ code: "D", amountCents: d(18_000) }],
          },
        ],
      }),
    );
    expect(discoveryWith401kAboveCutoff.has("mn_renters_credit")).toBe(false);

    const discoveryWithMuniAboveCutoff = discoverBreaks(
      mnDraft(2026, "single", d(65_000), {
        form1099Ints: [{ id: "int1", payer: "MN Muni Bond", box1InterestCents: 0, box8TaxExemptInterestCents: d(15_000), state: "MN" }],
      }),
    );
    expect(discoveryWithMuniAboveCutoff.has("mn_renters_credit")).toBe(false);

    const discoveryWithSsAboveCutoff = discoverBreaks(
      mnDraft(2024, "single", d(55_000), { ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(25_000) }] }),
    );
    expect(discoveryWithSsAboveCutoff.has("mn_renters_credit")).toBe(false);

    const discoveryWithIraStillEligible = discoverBreaks(
      mnDraft(2025, "single", d(75_000), {
        iraDeduction: { primary: { traditionalContributionCents: d(7_000), coveredByWorkplacePlan: false } },
      }),
    );
    expect(discoveryWithIraStillEligible.get("mn_renters_credit")?.maxPotentialBenefitCents).toBe(d(680));
  });

  it("excludes excess Box 12 elective deferrals already added back to federal AGI from M1RENT household income", () => {
    const base = mnDraft(2025, "single", d(45_000), { primaryAge: 45, mnRentPaidCents: d(20_000) });
    const excessDraft: TaxReturnInputDraft = { ...base, w2s: [{ ...base.w2s![0]!, box12: [{ code: "D", amountCents: d(30_000) }] }] };
    const parsed = TaxReturnInputSchema.parse(excessDraft);
    const excessResult = calculateReturn(parsed);
    const equivalentAt75k = calculateReturn(mnDraft(2025, "single", d(75_000), { primaryAge: 45, mnRentPaidCents: d(20_000) }));
    const additions = mnRentersAdditionsCents(parsed, excessResult.federal);
    expect(excessResult.federal.agiCents).toBe(d(51_500));
    expect(additions).toBe(d(23_500));
    expect(mnRentersHouseholdIncomeCents(parsed, excessResult.federal.agiCents, undefined, additions)).toBe(d(75_000));
    expect(lineCents(excessResult.state.lines, "M1RENT")).toBe(d(680));
    expect(lineCents(excessResult.state.lines, "M1RENT")).toBe(lineCents(equivalentAt75k.state.lines, "M1RENT"));
    expect(discoverBreaks({ ...excessDraft, mnRentPaidCents: 0 }).get("mn_renters_credit")?.maxPotentialBenefitCents).toBe(d(680));
  });
});
