import { expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES, calculateStateReturn } from "../../src/tax/states/index.js";

const federal = {
  agiCents: 8500000,
  taxableIncomeCents: 0,
  totalFederalTaxCents: 0,
  federalIncomeTaxCents: 0,
  federalIncomeTaxAfterCreditsCents: 0,
  federalNetInvestmentIncomeTaxCents: 0,
  deductionCents: 0,
  qbiDeductionCents: 0,
  wagesCents: 8500000,
  taxableInterestCents: 0,
  ordinaryDividendsCents: 0,
  usTreasuryInterestCents: 0,
  usTreasuryDividendCents: 0,
  netLongTermGainLossCents: 0,
  netShortTermGainLossCents: 0,
  combinedCapitalGainLossCents: 0,
  earnedIncomeCreditCents: 0,
  childAndDependentCareCreditCents: 0,
  childTaxCreditAndOdcCents: 0,
  additionalChildTaxCreditCents: 0,
};
const math = makeLineMath("cents");

const statuses = [
  { filingStatus: "single" },
  { filingStatus: "mfs" },
  { filingStatus: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
] as const;

it.each([...new Set([...CALCULATED_STATES, "NH" as const, "WA" as const])])(
  "%s ignores spouse documents on every non-joint return",
  (state) => {
    const spouse = { owner: "spouse" as const, state, payer: "Example" };
    const wages = {
      id: "w",
      owner: "primary" as const,
      employer: "Example",
      state,
      box1WagesCents: 8500000,
      box2FedWithheldCents: 0,
      box17StateWithheldCents: 123400,
    };
    for (const status of statuses) {
      const base = { taxYear: 2024 as const, state, ...status, primaryAge: 68, w2s: [wages] };
      const augmented: TaxReturnInputDraft = {
        ...base,
        w2s: [wages, { ...wages, id: "sw", owner: "spouse", box1WagesCents: 4321000, box19LocalWithheldCents: 32100 }],
        capitalLots: [
          {
            id: "b",
            source: "1099-b",
            broker: "Broker",
            description: "Asset",
            owner: "spouse",
            term: "long",
            proceedsCents: 50000000,
            costBasisCents: 100000,
          },
        ],
        form1099Necs: [{ ...spouse, id: "n", box1NonemployeeCompensationCents: 310000, stateWithheldCents: 16000 }],
        form1099Miscs: [{ ...spouse, id: "m", box3OtherIncomeCents: 320000, stateWithheldCents: 17000 }],
        form1099Ks: [{ ...spouse, id: "k", box1aGrossAmountCents: 330000, box8StateWithholdingCents: 18000 }],
        form1099Ints: [{ ...spouse, id: "i", box1InterestCents: 410000, box17StateWithholdingCents: 11000 }],
        form1099Divs: [{ ...spouse, id: "d", box1aOrdinaryDividendsCents: 420000, box16StateWithholdingCents: 12000 }],
        form1099Rs: [
          {
            ...spouse,
            id: "r",
            box1GrossDistributionCents: 1500000,
            box2aTaxableAmountCents: 1500000,
            box7DistributionCode: "1",
            stateWithheldCents: 13000,
          },
        ],
        form1099Gs: [{ ...spouse, id: "g", box1UnemploymentCents: 440000, box11StateWithholdingCents: 14000 }],
        formW2Gs: [{ ...spouse, id: "wg", box1GrossWinningsCents: 450000, box15StateWithholdingCents: 15000 }],
      };
      expect(calculateStateReturn(TaxReturnInputSchema.parse(augmented), federal, math)).toEqual(
        calculateStateReturn(TaxReturnInputSchema.parse(base), federal, math),
      );
      expect(calculateReturn(augmented).state, JSON.stringify(status)).toEqual(calculateReturn(base).state);
    }
  },
);
