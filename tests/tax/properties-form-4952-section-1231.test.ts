import { describe, expect, it } from "vitest";
import { form4952FieldsForYear, mapForm4952Fields } from "../../src/export/federal/f4952-fields.js";
import { parseAmountCents } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { investmentCapitalGains } from "../../src/tax/form-4952.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

function parsedOrZero(text: Record<string, string>, field: string): number {
  const raw = text[field];
  if (!raw) return 0;
  const val = parseAmountCents(raw);
  if (val === null) throw new Error(`Unparseable field ${field}: ${raw}`);
  return Number(val);
}

function oracleRound(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const sign = cents < 0 ? -1 : 1;
  const rounded = Math.floor((Math.abs(cents) + 50) / 100) * 100;
  return rounded === 0 ? 0 : sign * rounded;
}

function oracleForm4952(args: {
  taxableInterestCents: number;
  ordinaryDividendsCents: number;
  qualifiedDividendsCents: number;
  investmentShortTermCents: number;
  investmentLongTermCents: number;
  expenseCents: number;
  electionCents: number;
}) {
  const investmentCombinedCents = args.investmentShortTermCents + args.investmentLongTermCents;
  const line4aCents = args.taxableInterestCents + args.ordinaryDividendsCents;
  const line4bCents = args.qualifiedDividendsCents;
  const line4cCents = line4aCents - line4bCents;
  const line4dCents = Math.max(0, investmentCombinedCents);
  const line4eCents =
    args.investmentLongTermCents > 0 && investmentCombinedCents > 0 ? Math.min(args.investmentLongTermCents, investmentCombinedCents) : 0;
  const line4fCents = Math.max(0, line4dCents - line4eCents);
  const maxElectableCents = args.qualifiedDividendsCents + line4eCents;
  const line4gCents = Math.min(maxElectableCents, args.electionCents);
  const line4hCents = line4cCents + line4fCents + line4gCents;
  const grossInvestmentIncomeCents = Math.max(0, line4cCents + line4fCents);
  const netInvestmentIncomeCents = Math.max(0, line4hCents);
  const deductibleCents = Math.min(args.expenseCents, netInvestmentIncomeCents);
  const carryforwardOutCents = args.expenseCents - deductibleCents;
  return {
    line4dCents,
    line4eCents,
    line4fCents,
    line4gCents,
    line4hCents,
    grossInvestmentIncomeCents,
    netInvestmentIncomeCents,
    deductibleCents,
    carryforwardOutCents,
  };
}

function stockLot(id: string, proceedsCents: number, basisCents: number, term: "short" | "long", taxYear: TaxYear) {
  return {
    id,
    source: "1099-b" as const,
    broker: "Broker",
    description: `${term} stock`,
    dateAcquired: term === "long" ? `${taxYear - 2}-01-15` : `${taxYear}-02-01`,
    dateSold: `${taxYear}-08-15`,
    proceedsCents,
    costBasisCents: basisCents,
    term,
    reportedOn1099B: true,
    basisReportedToIrs: true,
  };
}

describe("Form 4952 Section 1231 business gain exclusion", () => {
  it("property: Form 4797 Section 1231 business gains never enter Form 4952 engine or PDF lines across TY2025 and TY2026", () => {
    runProperty({
      name: "Form 4952 excludes Form 4797 Section 1231 gains",
      runs: 60,
      baseSeed: 20264952,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        section1231Dollars: rng.int(1_000, 120_000),
        stockShortGainDollars: rng.pick([-40_000, -10_000, 0, 5_000, 25_000]),
        stockLongGainDollars: rng.pick([-30_000, 0, 15_000, 45_000]),
        interestDollars: rng.pick([0, 2_000, 8_000]),
        qualifiedDivDollars: rng.pick([0, 3_000, 10_000]),
        expenseDollars: rng.int(5_000, 100_000),
        electionDollars: rng.int(0, 100_000),
      }),
      check: ({
        taxYear,
        roundingMode,
        section1231Dollars,
        stockShortGainDollars,
        stockLongGainDollars,
        interestDollars,
        qualifiedDivDollars,
        expenseDollars,
        electionDollars,
      }) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const lots = [];
        if (stockShortGainDollars !== 0) {
          const basis = 50_000_00;
          lots.push(stockLot("st1", basis + stockShortGainDollars * 100, basis, "short", taxYear));
        }
        if (stockLongGainDollars !== 0) {
          const basis = 50_000_00;
          lots.push(stockLot("lt1", basis + stockLongGainDollars * 100, basis, "long", taxYear));
        }
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 200_000_00, box2FedWithheldCents: 30_000_00 }],
          form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Bank", box1InterestCents: interestDollars * 100 }] : [],
          form1099Divs:
            qualifiedDivDollars > 0
              ? [
                  {
                    id: "d1",
                    payer: "Fund",
                    box1aOrdinaryDividendsCents: qualifiedDivDollars * 100,
                    box1bQualifiedDividendsCents: qualifiedDivDollars * 100,
                  },
                ]
              : [],
          capitalLots: lots,
          form4797Section1231GainCents: section1231Dollars * 100,
          scheduleA: {
            stateAndLocalTaxesCents: 10_000_00,
            mortgageInterestCents: 15_000_00,
            investmentInterest: {
              expensesCents: expenseDollars * 100,
              carryforwardCents: 0,
              electionCents: electionDollars * 100,
              investmentExpensesCents: 0,
            },
          },
        });
        const result = calculateReturn(input);
        const f4952 = result.federal.form4952;
        if (!f4952) throw new Error("Expected form4952 result");
        expect(result.invariants).toEqual([]);

        const expected = oracleForm4952({
          taxableInterestCents: oracleRound(interestDollars * 100, wholeDollar),
          ordinaryDividendsCents: oracleRound(qualifiedDivDollars * 100, wholeDollar),
          qualifiedDividendsCents: oracleRound(qualifiedDivDollars * 100, wholeDollar),
          investmentShortTermCents: oracleRound(stockShortGainDollars * 100, wholeDollar),
          investmentLongTermCents: oracleRound(stockLongGainDollars * 100, wholeDollar),
          expenseCents: oracleRound(expenseDollars * 100, wholeDollar),
          electionCents: oracleRound(electionDollars * 100, wholeDollar),
        });

        expect(f4952?.grossInvestmentIncomeCents).toBe(expected.grossInvestmentIncomeCents);
        expect(f4952?.electedQualifiedDividendsAndLtcgCents).toBe(expected.line4gCents);
        expect(f4952?.netInvestmentIncomeCents).toBe(expected.netInvestmentIncomeCents);
        expect(f4952?.deductibleCents).toBe(expected.deductibleCents);
        expect(f4952?.carryforwardOutCents).toBe(expected.carryforwardOutCents);

        const pdf = mapForm4952Fields(input, result);
        const F = form4952FieldsForYear(taxYear);
        expect(pdf.divergence).toBeUndefined();
        expect(parsedOrZero(pdf.text, F.line4dNetGainFromDisposition)).toBe(expected.line4dCents);
        expect(parsedOrZero(pdf.text, F.line4eNetCapitalGainFromDisposition)).toBe(expected.line4eCents);
        expect(parsedOrZero(pdf.text, F.line4fNonPreferentialCapGain)).toBe(expected.line4fCents);
        expect(parsedOrZero(pdf.text, F.line4gElectedQualifiedDivAndLtcg)).toBe(expected.line4gCents);
        expect(parsedOrZero(pdf.text, F.line4hInvestmentIncome)).toBe(expected.line4hCents);
        expect(parsedOrZero(pdf.text, F.line6NetInvestmentIncome)).toBe(expected.netInvestmentIncomeCents);
        expect(parsedOrZero(pdf.text, F.line7DisallowedCarryforward)).toBe(expected.carryforwardOutCents);
        expect(parsedOrZero(pdf.text, F.line8InvestmentInterestDeduction)).toBe(expected.deductibleCents);
      },
    });
  });

  it("repro: $50,000 Section 1231 gain alone allows $0 investment interest deduction in TY2025 and TY2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const base = {
        taxYear,
        filingStatus: "single" as const,
        w2s: [{ id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: 250_000_00, box2FedWithheldCents: 40_000_00 }],
        form4797Section1231GainCents: 50_000_00,
        scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 20_000_00 },
      };
      const withInterest = TaxReturnInputSchema.parse({
        ...base,
        investmentInterestExpenseCents: 50_000_00,
        electQualifiedDividendsAndLtcgCents: 50_000_00,
      });
      const withoutInterest = TaxReturnInputSchema.parse(base);

      const resWith = calculateReturn(withInterest);
      const resWithout = calculateReturn(withoutInterest);

      expect(resWith.invariants).toEqual([]);
      expect(resWith.federal.form4952?.grossInvestmentIncomeCents).toBe(0);
      expect(resWith.federal.form4952?.electedQualifiedDividendsAndLtcgCents).toBe(0);
      expect(resWith.federal.form4952?.netInvestmentIncomeCents).toBe(0);
      expect(resWith.federal.form4952?.deductibleCents).toBe(0);
      expect(resWith.federal.form4952?.carryforwardOutCents).toBe(50_000_00);
      expect(resWith.federal.totalTaxCents).toBe(resWithout.federal.totalTaxCents);

      const pdf = mapForm4952Fields(withInterest, resWith);
      const F = form4952FieldsForYear(taxYear);
      expect(pdf.divergence).toBeUndefined();
      expect(parsedOrZero(pdf.text, F.line4dNetGainFromDisposition)).toBe(0);
      expect(parsedOrZero(pdf.text, F.line4eNetCapitalGainFromDisposition)).toBe(0);
      expect(parsedOrZero(pdf.text, F.line8InvestmentInterestDeduction)).toBe(0);
      expect(parsedOrZero(pdf.text, F.line7DisallowedCarryforward)).toBe(50_000_00);
    }
  });

  it("property: Form 6252 installment gains are excluded when propertyType is section1231 and included when capital", () => {
    runProperty({
      name: "Form 4952 excludes section1231 Form 6252 installment gains",
      runs: 40,
      baseSeed: 20266252,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        term: rng.pick(["short", "long"] as const),
        propertyType: rng.pick(["section1231", "capital"] as const),
        gainDollars: rng.int(5_000, 60_000),
        expenseDollars: rng.int(10_000, 80_000),
      }),
      check: ({ taxYear, term, propertyType, gainDollars, expenseDollars }) => {
        const basisCents = 40_000_00;
        const sellingPriceCents = basisCents + gainDollars * 100;
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 180_000_00, box2FedWithheldCents: 25_000_00 }],
          form6252: {
            sellingPriceCents,
            adjustedBasisCents: basisCents,
            paymentsReceivedCurrentYearCents: sellingPriceCents,
            isYearOfSale: true,
            term,
            propertyType,
          },
          scheduleA: {
            stateAndLocalTaxesCents: 10_000_00,
            mortgageInterestCents: 15_000_00,
            investmentInterest: {
              expensesCents: expenseDollars * 100,
              carryforwardCents: 0,
              electionCents: gainDollars * 100,
              investmentExpensesCents: 0,
            },
          },
        });
        const result = calculateReturn(input);
        const recognizedCents = gainDollars * 100;
        const includedCents = propertyType === "section1231" ? 0 : recognizedCents;
        const expected = oracleForm4952({
          taxableInterestCents: 0,
          ordinaryDividendsCents: 0,
          qualifiedDividendsCents: 0,
          investmentShortTermCents: term === "short" ? includedCents : 0,
          investmentLongTermCents: term === "long" ? includedCents : 0,
          expenseCents: expenseDollars * 100,
          electionCents: gainDollars * 100,
        });
        expect(result.invariants).toEqual([]);
        expect(result.federal.form4952?.netInvestmentIncomeCents).toBe(expected.netInvestmentIncomeCents);
        expect(result.federal.form4952?.deductibleCents).toBe(expected.deductibleCents);

        const pdf = mapForm4952Fields(input, result);
        const F = form4952FieldsForYear(taxYear);
        expect(pdf.divergence).toBeUndefined();
        expect(parsedOrZero(pdf.text, F.line4dNetGainFromDisposition)).toBe(expected.line4dCents);
        expect(parsedOrZero(pdf.text, F.line4eNetCapitalGainFromDisposition)).toBe(expected.line4eCents);
        expect(parsedOrZero(pdf.text, F.line8InvestmentInterestDeduction)).toBe(expected.deductibleCents);
      },
    });
  });

  it("property: Form 8824 exchange gains are excluded when propertyType is section1231 and included when capital", () => {
    runProperty({
      name: "Form 4952 excludes section1231 Form 8824 exchange gains",
      runs: 40,
      baseSeed: 20268824,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        term: rng.pick(["short", "long"] as const),
        propertyType: rng.pick(["section1231", "capital"] as const),
        bootDollars: rng.int(5_000, 50_000),
        expenseDollars: rng.int(10_000, 80_000),
      }),
      check: ({ taxYear, term, propertyType, bootDollars, expenseDollars }) => {
        const bootCents = bootDollars * 100;
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 180_000_00, box2FedWithheldCents: 25_000_00 }],
          form8824: {
            relinquishedBasisCents: 100_000_00,
            likeKindFmvReceivedCents: 200_000_00,
            cashBootReceivedCents: bootCents,
            propertyType,
            term,
            isRealProperty: true,
          },
          scheduleA: {
            stateAndLocalTaxesCents: 10_000_00,
            mortgageInterestCents: 15_000_00,
            investmentInterest: {
              expensesCents: expenseDollars * 100,
              carryforwardCents: 0,
              electionCents: bootCents,
              investmentExpensesCents: 0,
            },
          },
        });
        const result = calculateReturn(input);
        const includedCents = propertyType === "section1231" ? 0 : bootCents;
        const expected = oracleForm4952({
          taxableInterestCents: 0,
          ordinaryDividendsCents: 0,
          qualifiedDividendsCents: 0,
          investmentShortTermCents: term === "short" ? includedCents : 0,
          investmentLongTermCents: term === "long" ? includedCents : 0,
          expenseCents: expenseDollars * 100,
          electionCents: bootCents,
        });
        expect(result.invariants).toEqual([]);
        expect(result.federal.form4952?.netInvestmentIncomeCents).toBe(expected.netInvestmentIncomeCents);
        expect(result.federal.form4952?.deductibleCents).toBe(expected.deductibleCents);

        const pdf = mapForm4952Fields(input, result);
        const F = form4952FieldsForYear(taxYear);
        expect(pdf.divergence).toBeUndefined();
        expect(parsedOrZero(pdf.text, F.line4dNetGainFromDisposition)).toBe(expected.line4dCents);
        expect(parsedOrZero(pdf.text, F.line4eNetCapitalGainFromDisposition)).toBe(expected.line4eCents);
        expect(parsedOrZero(pdf.text, F.line8InvestmentInterestDeduction)).toBe(expected.deductibleCents);
      },
    });
  });

  it("repro: $50,000 Form 8824 exchange gain with blank propertyType stays on Form 4952 Lines 4d and 4e in TY2025 and TY2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const input = TaxReturnInputSchema.parse({
        taxYear,
        filingStatus: "single",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 250_000_00, box2FedWithheldCents: 40_000_00 }],
        form8824: {
          relinquishedBasisCents: 100_000_00,
          likeKindFmvReceivedCents: 200_000_00,
          cashBootReceivedCents: 50_000_00,
          term: "long",
          isRealProperty: true,
        },
        scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 20_000_00 },
        investmentInterestExpenseCents: 50_000_00,
        electQualifiedDividendsAndLtcgCents: 50_000_00,
      });

      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.form8824?.propertyType).toBeUndefined();
      expect(result.federal.form4952?.grossInvestmentIncomeCents).toBe(0);
      expect(result.federal.form4952?.electedQualifiedDividendsAndLtcgCents).toBe(50_000_00);
      expect(result.federal.form4952?.netInvestmentIncomeCents).toBe(50_000_00);
      expect(result.federal.form4952?.deductibleCents).toBe(50_000_00);
      expect(result.federal.form4952?.carryforwardOutCents).toBe(0);
      expect(result.warnings.some((w) => w.code === "FORM_8824_PROPERTY_TYPE_UNSPECIFIED")).toBe(true);

      const pdf = mapForm4952Fields(input, result);
      const F = form4952FieldsForYear(taxYear);
      expect(pdf.divergence).toBeUndefined();
      expect(parsedOrZero(pdf.text, F.line4dNetGainFromDisposition)).toBe(50_000_00);
      expect(parsedOrZero(pdf.text, F.line4eNetCapitalGainFromDisposition)).toBe(50_000_00);
      expect(parsedOrZero(pdf.text, F.line4gElectedQualifiedDivAndLtcg)).toBe(50_000_00);
      expect(parsedOrZero(pdf.text, F.line4hInvestmentIncome)).toBe(50_000_00);
      expect(parsedOrZero(pdf.text, F.line6NetInvestmentIncome)).toBe(50_000_00);
      expect(parsedOrZero(pdf.text, F.line7DisallowedCarryforward)).toBe(0);
      expect(parsedOrZero(pdf.text, F.line8InvestmentInterestDeduction)).toBe(50_000_00);
    }
  });

  it("property: Form 8824 blank propertyType includes gain with a review warning while section1231 excludes it", () => {
    runProperty({
      name: "Form 4952 handles omitted, capital, and section1231 Form 8824 propertyType",
      runs: 60,
      baseSeed: 20268825,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        term: rng.pick(["short", "long"] as const),
        propertyType: rng.pick([undefined, "capital", "section1231"] as const),
        bootDollars: rng.int(0, 60_000),
        expenseDollars: rng.int(10_000, 80_000),
        electionDollars: rng.int(0, 60_000),
      }),
      check: ({ taxYear, roundingMode, term, propertyType, bootDollars, expenseDollars, electionDollars }) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const bootCents = bootDollars * 100;
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 180_000_00, box2FedWithheldCents: 25_000_00 }],
          form8824: {
            relinquishedBasisCents: 100_000_00,
            likeKindFmvReceivedCents: 200_000_00,
            cashBootReceivedCents: bootCents,
            ...(propertyType !== undefined && { propertyType }),
            term,
            isRealProperty: true,
          },
          scheduleA: {
            stateAndLocalTaxesCents: 10_000_00,
            mortgageInterestCents: 15_000_00,
            investmentInterest: {
              expensesCents: expenseDollars * 100,
              carryforwardCents: 0,
              electionCents: electionDollars * 100,
              investmentExpensesCents: 0,
            },
          },
        });
        const result = calculateReturn(input);
        const includedCents = propertyType === "section1231" ? 0 : oracleRound(bootCents, wholeDollar);
        const expected = oracleForm4952({
          taxableInterestCents: 0,
          ordinaryDividendsCents: 0,
          qualifiedDividendsCents: 0,
          investmentShortTermCents: term === "short" ? includedCents : 0,
          investmentLongTermCents: term === "long" ? includedCents : 0,
          expenseCents: oracleRound(expenseDollars * 100, wholeDollar),
          electionCents: oracleRound(electionDollars * 100, wholeDollar),
        });
        expect(result.invariants).toEqual([]);
        expect(result.federal.form8824?.propertyType).toBe(propertyType);
        expect(result.federal.form4952?.electedQualifiedDividendsAndLtcgCents).toBe(expected.line4gCents);
        expect(result.federal.form4952?.netInvestmentIncomeCents).toBe(expected.netInvestmentIncomeCents);
        expect(result.federal.form4952?.deductibleCents).toBe(expected.deductibleCents);
        expect(result.federal.form4952?.carryforwardOutCents).toBe(expected.carryforwardOutCents);
        expect(result.warnings.some((w) => w.code === "FORM_8824_PROPERTY_TYPE_UNSPECIFIED")).toBe(
          propertyType === undefined && oracleRound(bootCents, wholeDollar) > 0,
        );

        const pdf = mapForm4952Fields(input, result);
        const F = form4952FieldsForYear(taxYear);
        expect(pdf.divergence).toBeUndefined();
        expect(parsedOrZero(pdf.text, F.line4dNetGainFromDisposition)).toBe(expected.line4dCents);
        expect(parsedOrZero(pdf.text, F.line4eNetCapitalGainFromDisposition)).toBe(expected.line4eCents);
        expect(parsedOrZero(pdf.text, F.line4fNonPreferentialCapGain)).toBe(expected.line4fCents);
        expect(parsedOrZero(pdf.text, F.line4gElectedQualifiedDivAndLtcg)).toBe(expected.line4gCents);
        expect(parsedOrZero(pdf.text, F.line4hInvestmentIncome)).toBe(expected.line4hCents);
        expect(parsedOrZero(pdf.text, F.line6NetInvestmentIncome)).toBe(expected.netInvestmentIncomeCents);
        expect(parsedOrZero(pdf.text, F.line7DisallowedCarryforward)).toBe(expected.carryforwardOutCents);
        expect(parsedOrZero(pdf.text, F.line8InvestmentInterestDeduction)).toBe(expected.deductibleCents);
      },
    });
  });

  it("property: non-positive form4797Section1231GainLossCents never inflates investmentCapitalGains", () => {
    runProperty({
      name: "non-positive Section 1231 gain clamped to zero",
      runs: 30,
      baseSeed: 20261231,
      generate: (rng) => ({
        combinedCents: rng.int(-50_000_00, 100_000_00),
        longTermCents: rng.int(-50_000_00, 100_000_00),
        nonPositive1231Cents: rng.int(-100_000_00, 0),
      }),
      check: ({ combinedCents, longTermCents, nonPositive1231Cents }) => {
        const res = investmentCapitalGains({
          taxableInterestCents: 0,
          ordinaryDividendsCents: 0,
          qualifiedDividendsCents: 0,
          combinedCapitalGainLossCents: combinedCents,
          netLongTermGainLossCents: longTermCents,
          scheduleD: { form4797Section1231GainLossCents: nonPositive1231Cents },
        });
        expect(res.investmentCombinedCents).toBe(combinedCents);
        expect(res.investmentNetLongTermCents).toBe(longTermCents);
      },
    });
  });
});
