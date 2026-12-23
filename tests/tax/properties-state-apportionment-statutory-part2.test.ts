import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { FILING_STATUSES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { hasWageReciprocity, isReverseCreditPair } from "../../src/tax/states/other-state-credit-warnings.js";
import {
  bigApply,
  bigOhTax,
  EXPECTED_FORMS,
  GREAT_LAKES_SOUTHWEST_STATES,
  wage,
} from "../helpers/properties-state-apportionment-statutory-helpers.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("Great Lakes and Southwest statutory part-year and nonresident apportionment (PA, OH, MI, AZ, IN, MN)", () => {
  it("enforces bounded OSTC conservation and transfer-sheet reconciliation across PA, OH, MI, AZ, IN, and MN state pairs", () => {
    runProperty({
      name: "OSTC bounds and transfer sheet across PA, OH, MI, AZ, IN, MN",
      runs: 80,
      baseSeed: 0x74_0200,
      generate: (rng) => {
        const [resState, nrState] = rng.shuffle(GREAT_LAKES_SOUTHWEST_STATES);
        return {
          resState: resState!,
          nrState: nrState!,
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          mode: rng.pick(ROUNDING_MODES),
          resResidency: rng.pick(["full_year", "part_year"] as const),
          resBp: rng.int(6_000, 9_500),
          nrBp: rng.int(1_500, 8_500),
          wagesCents: rng.cents(50_000, 300_000),
        };
      },
      check: ({ resState, nrState, taxYear, filingStatus, mode, resResidency, resBp, nrBp, wagesCents }) => {
        const resEntry =
          resResidency === "full_year"
            ? { state: resState, residency: "full_year" as const }
            : { state: resState, residency: "part_year" as const, apportionmentRatio: resBp / 10_000 };
        const result = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode: mode,
          state: resState,
          w2s: [
            wage("a", resState, Math.floor(wagesCents / 2), 200_000),
            wage("b", nrState, wagesCents - Math.floor(wagesCents / 2), 150_000),
          ],
          partYearStates: [resEntry, { state: nrState, residency: "nonresident", apportionmentRatio: nrBp / 10_000 }],
        });
        const rows = result.stateReturns!;
        const resRow = rows.find((r) => r.code === resState)!;
        const nrRow = rows.find((r) => r.code === nrState)!;
        if (isReverseCreditPair(resState, nrState)) {
          expect(resRow.otherStateTaxCreditCents).toBe(0);
          expect(nrRow.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
          expect(nrRow.otherStateTaxCreditCents).toBeLessThanOrEqual(nrRow.apportionedTaxBeforeCreditsCents);
          expect(nrRow.otherStateTaxCreditCents).toBeLessThanOrEqual(resRow.apportionedTaxBeforeCreditsCents);
        } else if (hasWageReciprocity(resState, nrState)) {
          expect(resRow.otherStateTaxCreditCents).toBe(0);
          expect(nrRow.otherStateTaxCreditCents).toBe(0);
        } else {
          expect(nrRow.otherStateTaxCreditCents).toBe(0);
          expect(resRow.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
          expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(resRow.apportionedTaxBeforeCreditsCents);
          expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(nrRow.apportionedTaxBeforeCreditsCents);
        }
        expect(resRow.totalTaxCents).toBe(resRow.apportionedTaxBeforeCreditsCents - resRow.otherStateTaxCreditCents);
        expect(nrRow.totalTaxCents).toBe(nrRow.apportionedTaxBeforeCreditsCents - nrRow.otherStateTaxCreditCents);
        expect(result.invariants).toEqual([]);
        const sheet = buildFilingTransferSheet(result);
        expect(sheet.some((line) => line.form === EXPECTED_FORMS[nrState].nonresident)).toBe(true);
      },
    });
  });

  it("verifies concrete statutory regressions for PA, AZ, MI, IN, MN, and OH", () => {
    const paExcess = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      w2s: [wage("a", "PA", 5_000_000)],
      partYearStates: [{ state: "PA", residency: "nonresident", stateSourceIncomeCents: 10_000_000 }],
    }).stateReturns![0]!;
    expect(paExcess.apportionmentRatio).toBe(1);
    expect(paExcess.taxableIncomeCents).toBe(10_000_000);
    expect(paExcess.totalTaxCents).toBe(307_000);

    for (const partner of ["NJ", "OH", "VA", "MD", "WV", "IN"] as const) {
      const paired = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: partner,
        w2s: [wage("b", "PA", 5_000_000)],
        partYearStates: [{ state: "PA", residency: "nonresident", stateSourceIncomeCents: 5_000_000 }],
      });
      const paRow = paired.stateReturns!.find((r) => r.code === "PA")!;
      expect(paRow.warnings.some((w) => w.code === "PA_RECIPROCITY_REVIEW")).toBe(true);
      expect(paRow.totalTaxCents).toBe(153_500);
    }
    const nonRecip = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CO",
      w2s: [wage("a", "CO", 5_000_000), wage("b", "PA", 5_000_000)],
      partYearStates: [
        { state: "CO", residency: "full_year" },
        { state: "PA", residency: "nonresident", stateSourceIncomeCents: 5_000_000 },
      ],
    });
    expect(nonRecip.stateReturns!.find((r) => r.code === "PA")!.warnings.some((w) => w.code === "PA_RECIPROCITY_REVIEW")).toBe(false);

    const az140Py2025 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "AZ",
      roundingMode: "cents",
      w2s: [wage("a", "AZ", 10_000_000)],
      partYearStates: [{ state: "AZ", residency: "part_year", stateSourceIncomeCents: 5_000_000 }],
    }).stateReturns![0]!;
    expect(az140Py2025.formName).toBe("Form 140PY");
    expect(az140Py2025.taxableIncomeCents).toBe(3_425_000);
    expect(az140Py2025.totalTaxCents).toBe(85_625);
    expect(az140Py2025.lines.find((l) => l.line === "55")!.amountCents).toBe(3_425_000);
    expect(az140Py2025.lines.find((l) => l.line === "56")!.amountCents).toBe(85_625);

    const az140NrThird = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "AZ",
      w2s: [wage("a", "AZ", 3_000_000)],
      partYearStates: [{ state: "AZ", residency: "nonresident", stateSourceIncomeCents: 1_000_000 }],
    }).stateReturns![0]!;
    expect(az140NrThird.formName).toBe("Form 140NR");
    expect(az140NrThird.apportionmentRatio).toBe(0.333);

    const az140NrNegAgi = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "AZ",
      w2s: [wage("a", "AZ", 5_000_000)],
      adjustmentsToIncomeCents: 6_000_000,
      partYearStates: [{ state: "AZ", residency: "nonresident", stateSourceIncomeCents: 5_000_000 }],
    }).stateReturns![0]!;
    expect(az140NrNegAgi.apportionmentRatio).toBe(1);
    expect(az140NrNegAgi.taxableIncomeCents).toBe(3_425_000);
    expect(az140NrNegAgi.totalTaxCents).toBe(85_625);

    const miExcess = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MI",
      w2s: [wage("a", "MI", 5_000_000)],
      partYearStates: [{ state: "MI", residency: "nonresident", stateSourceIncomeCents: 10_000_000 }],
    }).stateReturns![0]!;
    expect(miExcess.apportionmentRatio).toBe(1);
    expect(miExcess.taxableIncomeCents).toBe(9_420_000);
    expect(miExcess.totalTaxCents).toBe(400_350);

    const inExcess = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "IN",
      w2s: [wage("a", "IN", 5_000_000)],
      partYearStates: [{ state: "IN", residency: "nonresident", stateSourceIncomeCents: 10_000_000 }],
    }).stateReturns![0]!;
    expect(inExcess.apportionmentRatio).toBe(1);
    expect(inExcess.taxableIncomeCents).toBe(9_900_000);
    expect(inExcess.totalTaxCents).toBe(297_000);

    const inThird = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "IN",
      w2s: [wage("a", "IN", 3_000_000)],
      partYearStates: [{ state: "IN", residency: "nonresident", stateSourceIncomeCents: 1_000_000 }],
    }).stateReturns![0]!;
    expect(inThird.apportionmentRatio).toBe(0.333);

    const miNegWorld = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MI",
      w2s: [wage("a", "MI", 5_000_000)],
      adjustmentsToIncomeCents: 6_000_000,
      partYearStates: [{ state: "MI", residency: "nonresident", stateSourceIncomeCents: 3_000_000 }],
    }).stateReturns![0]!;
    expect(miNegWorld.apportionmentRatio).toBe(1);
    expect(miNegWorld.taxableIncomeCents).toBe(2_420_000);

    const mnBelowMin = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      w2s: [wage("a", "MN", 1_000_000), wage("b", "TX", 19_000_000)],
      partYearStates: [{ state: "MN", residency: "nonresident", stateSourceIncomeCents: 1_000_000 }],
    }).stateReturns![0]!;
    expect(mnBelowMin.totalTaxCents).toBe(0);

    const mnOutOfStateNii = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      w2s: [wage("a", "MN", 5_000_000)],
      form1099Ints: [{ id: "i", payer: "B", box1InterestCents: 120_000_000, box3UsTreasuryInterestCents: 0 }],
      partYearStates: [{ state: "MN", residency: "nonresident", stateSourceIncomeCents: 5_000_000 }],
    }).stateReturns![0]!;
    expect(mnOutOfStateNii.lines.find((l) => l.line === "M1NI 12")!.amountCents).toBe(0);
    expect(mnOutOfStateNii.warnings.some((w) => w.code === "MN_NIIT_APPORTIONMENT_REVIEW")).toBe(true);

    const mnFiveDec = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      w2s: [wage("a", "MN", 3_000_000), wage("b", "TX", 6_000_000)],
      partYearStates: [{ state: "MN", residency: "nonresident", stateSourceIncomeCents: 3_000_000 }],
    }).stateReturns![0]!;
    expect(mnFiveDec.apportionmentRatio).toBe(0.33333);
    expect(mnFiveDec.lines.some((l) => l.line === "M1NR 32")).toBe(true);

    const ohTrunc = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OH",
      w2s: [wage("a", "OH", 3_333_310), wage("b", "MI", 6_666_690)],
      partYearStates: [{ state: "OH", residency: "nonresident", stateSourceIncomeCents: 3_333_310 }],
    }).stateReturns![0]!;
    const nrc20 = ohTrunc.lines.find((l) => l.line === "NRC 20")!;
    expect(nrc20.label.includes("0.6666")).toBe(true);
    const expectedOhTax = bigOhTax(10_000_000 - 190_000, 2025, "cents");
    const expectedNrc = bigApply(expectedOhTax, 6_666n, 10_000n, "cents");
    expect(nrc20.amountCents).toBe(expectedNrc);
    expect(ohTrunc.totalTaxCents).toBe(expectedOhTax - expectedNrc);

    const ohExcess = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OH",
      w2s: [wage("a", "OH", 5_000_000)],
      partYearStates: [{ state: "OH", residency: "nonresident", stateSourceIncomeCents: 10_000_000 }],
    }).stateReturns![0]!;
    expect(ohExcess.lines.find((l) => l.line === "NRC 14")!.amountCents).toBe(10_000_000);
    expect(ohExcess.lines.find((l) => l.line === "NRC 20")!.amountCents).toBe(0);
  });
});
