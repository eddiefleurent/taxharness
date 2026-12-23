import { describe, expect, it } from "vitest";
import {
  type FederalDependent,
  type FederalDependentCreditsInput,
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  TAX_YEARS,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  OFFICIAL_CASH_BASIC_2025,
  schedule8812 as oracle2025Schedule8812,
  SYNTHETIC_FAMILY_CASES,
} from "../helpers/family-return-oracle-2025.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);

const STATUTORY_8812_BY_YEAR: Record<
  TaxYear,
  { ctcCents: number; odcCents: number; maxActcPerChildCents: number; filerWorkSsnRequired: boolean }
> = {
  2022: { ctcCents: d(2_000), odcCents: d(500), maxActcPerChildCents: d(1_500), filerWorkSsnRequired: false },
  2023: { ctcCents: d(2_000), odcCents: d(500), maxActcPerChildCents: d(1_600), filerWorkSsnRequired: false },
  2024: { ctcCents: d(2_000), odcCents: d(500), maxActcPerChildCents: d(1_700), filerWorkSsnRequired: false },
  2025: { ctcCents: d(2_200), odcCents: d(500), maxActcPerChildCents: d(1_700), filerWorkSsnRequired: true },
  2026: { ctcCents: d(2_200), odcCents: d(500), maxActcPerChildCents: d(1_700), filerWorkSsnRequired: true },
};

const qualifyingChild: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };

const otherDependent: FederalDependent = { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" };

const makeCreditsInput = (
  children: number,
  others: number,
  overrides: Partial<FederalDependentCreditsInput> = {},
): FederalDependentCreditsInput => ({
  dependents: [...Array<FederalDependent>(children).fill(qualifyingChild), ...Array<FederalDependent>(others).fill(otherDependent)],
  primaryTin: "work_ssn",
  spouseTin: "work_ssn",
  specialSituations: false,
  ...overrides,
});

function round15Percent(cents: number, roundingMode: RoundingMode): number {
  const num = BigInt(cents) * 15n;
  if (roundingMode === "wholeDollar") {
    return Number((num + 5_000n) / 10_000n) * 100;
  }
  return Number((num + 50n) / 100n);
}

function independentSchedule8812Oracle(args: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  agiCents: number;
  taxLimitLine13Cents: number;
  earnedIncomeCents: number;
  children: number;
  others: number;
  halfSeCents?: number;
}) {
  const { taxYear, filingStatus, roundingMode, agiCents, taxLimitLine13Cents, earnedIncomeCents, children, others } = args;
  const law = STATUTORY_8812_BY_YEAR[taxYear];
  const line5 = children * law.ctcCents;
  const line7 = others * law.odcCents;
  const line8 = line5 + line7;
  const line9 = filingStatus === "mfj" ? d(400_000) : d(200_000);
  const excess = Math.max(0, agiCents - line9);
  const steps = Math.ceil(excess / d(1_000));
  const line10 = steps * d(1_000);
  const line11 = steps * d(50);
  const line12 = Math.max(0, line8 - line11);
  const line14 = Math.min(line12, taxLimitLine13Cents);
  const line16a = line12 - line14;
  const line16b = children * law.maxActcPerChildCents;
  const line17 = Math.min(line16a, line16b);
  const line19 = Math.max(0, earnedIncomeCents - d(2_500));
  const line20 = round15Percent(line19, roundingMode);
  const usesPartIIB = children >= 3 && line16a > 0 && line16b > 0 && line20 < line17;
  const line21 = usesPartIIB ? 0 : undefined;
  const line22 = usesPartIIB ? (args.halfSeCents ?? 0) : undefined;
  const line23 = usesPartIIB ? line21! + line22! : undefined;
  const line24 = usesPartIIB ? 0 : undefined;
  const line25 = usesPartIIB ? Math.max(0, line23! - line24!) : undefined;
  const line26 = usesPartIIB ? Math.max(line20, line25!) : undefined;
  const line27 = line16a === 0 || line16b === 0 ? 0 : usesPartIIB ? Math.min(line17, line26!) : Math.min(line17, line20);
  return {
    line5,
    line7,
    line8,
    line9,
    line10,
    line11,
    line12,
    line13: taxLimitLine13Cents,
    line14,
    line16a,
    line16b,
    line17,
    line18a: earnedIncomeCents,
    line19,
    line20,
    line21,
    line22,
    line23,
    line24,
    line25,
    line26,
    line27,
    usesPartIIB,
  };
}

describe("Schedule 8812 independent credit and balance oracle vectors (2022-2026)", () => {
  it("verifies 2022-2026 CTC/ODC/ACTC statutory progression, phaseout cliffs, and OBBBA work-SSN rule", () => {
    for (const taxYear of TAX_YEARS) {
      const law = STATUTORY_8812_BY_YEAR[taxYear];

      const lowIncomeInput: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "hoh",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(18_000), box2FedWithheldCents: d(500) }],
        federalDependentCredits: makeCreditsInput(1, 0),
      };
      const lowResult = calculateReturn(lowIncomeInput);
      expect(lowResult.invariants).toEqual([]);
      expect(lowResult.federal.dependentCredits.finding).toBeUndefined();
      expect(lowResult.federal.childTaxCreditAndOdcCents).toBe(0);
      expect(lowResult.federal.additionalChildTaxCreditCents).toBe(law.maxActcPerChildCents);
      expect(lowResult.federal.dependentCredits.schedule8812?.lines[5]).toBe(law.ctcCents);
      expect(lowResult.federal.dependentCredits.schedule8812?.lines["16b"]).toBe(law.maxActcPerChildCents);
      expect(lowResult.federal.refundOrOwedCents).toBe(d(500) + law.maxActcPerChildCents);

      const mixedInput: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "none",
        w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(24_000), box2FedWithheldCents: d(1_000) }],
        federalDependentCredits: makeCreditsInput(1, 2),
      };
      const mixedResult = calculateReturn(mixedInput);
      expect(mixedResult.invariants).toEqual([]);
      expect(mixedResult.federal.childTaxCreditAndOdcCents).toBe(0);
      expect(mixedResult.federal.additionalChildTaxCreditCents).toBe(law.maxActcPerChildCents);
      expect(mixedResult.federal.dependentCredits.schedule8812?.lines[8]).toBe(law.ctcCents + 2 * law.odcCents);
      expect(mixedResult.federal.refundOrOwedCents).toBe(d(1_000) + law.maxActcPerChildCents);

      for (const filingStatus of FILING_STATUSES) {
        const threshold = filingStatus === "mfj" ? d(400_000) : d(200_000);
        const phaseCases = [
          { delta: 0, reduction: 0 },
          { delta: 100, reduction: d(50) },
          { delta: d(1_000), reduction: d(50) },
          { delta: d(1_001), reduction: d(100) },
          { delta: d(60_000), reduction: d(3_000) },
        ];
        for (const { delta, reduction } of phaseCases) {
          const res = calculateReturn({
            taxYear,
            filingStatus,
            roundingMode: "cents",
            state: "none",
            w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: threshold + delta, box2FedWithheldCents: 0 }],
            federalDependentCredits: makeCreditsInput(1, 1),
          });
          const expectedCredit = Math.max(0, law.ctcCents + law.odcCents - reduction);
          expect(res.invariants).toEqual([]);
          expect(res.federal.dependentCredits.schedule8812?.lines[9]).toBe(threshold);
          expect(res.federal.dependentCredits.schedule8812?.lines[11]).toBe(reduction);
          expect(res.federal.childTaxCreditAndOdcCents).toBe(expectedCredit);
          expect(res.federal.additionalChildTaxCreditCents).toBe(0);
        }
      }

      const itinRes = calculateReturn({
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        state: "none",
        w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(65_000), box2FedWithheldCents: 0 }],
        federalDependentCredits: makeCreditsInput(1, 0, { primaryTin: "other_timely_tin" }),
      });
      expect(itinRes.invariants).toEqual([]);
      expect(itinRes.federal.childTaxCreditAndOdcCents).toBe(law.filerWorkSsnRequired ? law.odcCents : law.ctcCents);
    }
  });

  it("reconciles all 2025 synthetic family oracle cases and CASH Basic in-scope slice end-to-end with credits enabled", () => {
    for (const tc of SYNTHETIC_FAMILY_CASES) {
      const inputWithCredits: TaxReturnInputDraft = {
        ...tc.draft,
        federalDependentCredits: makeCreditsInput(tc.qualifyingChildrenUnder17, tc.otherDependents),
      };
      const result = calculateReturn(inputWithCredits);
      const baseline = calculateReturn({ ...tc.draft, federalDependentCredits: makeCreditsInput(0, 0) });
      const oracle = oracle2025Schedule8812({
        filingStatus: baseline.filingStatus,
        agiCents: baseline.federal.agiCents,
        qualifyingChildrenUnder17: tc.qualifyingChildrenUnder17,
        otherDependents: tc.otherDependents,
        taxBeforeCreditsCents: baseline.federal.incomeTaxCents,
        schedule3CreditsBeforeCtcCents: tc.schedule3CreditsBeforeCtcCents,
        earnedIncomeCents: tc.earnedIncomeCents,
      });

      expect(result.invariants).toEqual([]);
      expect(result.federal.dependentCredits.finding).toBeUndefined();
      expect(result.federal.incomeTaxCents).toBe(tc.irsIncomeTaxCents);
      expect(result.federal.childTaxCreditAndOdcCents).toBe(oracle.line14Cents);
      expect(result.federal.additionalChildTaxCreditCents).toBe(oracle.line27Cents);
      expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - oracle.line14Cents);
      expect(result.federal.totalPaymentsCents).toBe(baseline.federal.totalPaymentsCents + oracle.line27Cents);
      expect(result.federal.refundOrOwedCents).toBe(baseline.federal.refundOrOwedCents + oracle.line14Cents + oracle.line27Cents);

      const lines = result.federal.dependentCredits.schedule8812?.lines;
      expect(lines?.[5]).toBe(oracle.line5Cents);
      expect(lines?.[7]).toBe(oracle.line7Cents);
      expect(lines?.[8]).toBe(oracle.line8Cents);
      expect(lines?.[10]).toBe(oracle.line10Cents);
      expect(lines?.[11]).toBe(oracle.line11Cents);
      if (oracle.line12Cents > 0) {
        expect(lines?.[12]).toBe(oracle.line12Cents);
        expect(lines?.[13]).toBe(oracle.line13Cents);
        expect(lines?.[14]).toBe(oracle.line14Cents);
      }
      if (oracle.line16aCents > 0 && oracle.line16bCents > 0) {
        expect(lines?.["16a"]).toBe(oracle.line16aCents);
        expect(lines?.["16b"]).toBe(oracle.line16bCents);
        expect(lines?.[17]).toBe(oracle.line17Cents);
        expect(lines?.[20]).toBe(oracle.line20Cents);
        expect(lines?.[27]).toBe(oracle.line27Cents);
      }
    }

    const cash = OFFICIAL_CASH_BASIC_2025;
    const cashOracle = oracle2025Schedule8812({
      filingStatus: cash.filingStatus,
      agiCents: cash.agiCents,
      qualifyingChildrenUnder17: cash.qualifyingChildrenUnder17,
      otherDependents: cash.otherDependents,
      taxBeforeCreditsCents: cash.taxCents,
      schedule3CreditsBeforeCtcCents: cash.saversCreditCents,
      earnedIncomeCents: cash.wagesCents,
    });
    expect(cashOracle.line14Cents).toBe(cash.nonrefundableCtcCents);
    expect(cashOracle.line27Cents).toBe(cash.actcCents);

    const cashEngine = calculateReturn({
      taxYear: 2025,
      filingStatus: cash.filingStatus,
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        {
          id: "cash-w2",
          employer: "Synthetic CASH employer",
          owner: "primary",
          box1WagesCents: cash.wagesCents,
          box2FedWithheldCents: cash.w2FederalWithholdingCents,
        },
      ],
      form1099Ints: [{ id: "cash-int", payer: "Synthetic bank", box1InterestCents: cash.taxableInterestCents }],
      form1099Miscs: [
        {
          id: "cash-misc",
          payer: "Synthetic payer",
          box3OtherIncomeCents: cash.unemploymentCents + cash.juryDutyCents,
          box4FedWithheldCents: cash.form1099FederalWithholdingCents,
        },
      ],
      educatorExpenses: { primaryExpensesCents: cash.educatorExpenseCents },
      studentLoanInterest: { interestPaidCents: cash.studentLoanInterestCents },
      saversCredit: { primary: { contributionsCents: cash.electiveDeferralCents } },
      federalDependentCredits: makeCreditsInput(cash.qualifyingChildrenUnder17, cash.otherDependents),
    });
    expect(cashEngine.invariants).toEqual([]);
    expect(cashEngine.federal.agiCents).toBe(cash.agiCents);
    expect(cashEngine.federal.deductionCents).toBe(cash.standardDeductionCents);
    expect(cashEngine.federal.taxableIncomeCents).toBe(cash.taxableIncomeCents);
    expect(cashEngine.federal.incomeTaxCents).toBe(cash.taxCents);
    expect(cashEngine.federal.individualBreaks?.saversCredit?.creditCents).toBe(cash.saversCreditCents);
    expect(cashEngine.federal.childTaxCreditAndOdcCents).toBe(cash.nonrefundableCtcCents);
    expect(cashEngine.federal.additionalChildTaxCreditCents).toBe(cash.actcCents);
    expect(cashEngine.federal.totalTaxCents).toBe(0);
    expect(cashEngine.federal.totalPaymentsCents).toBe(
      cash.w2FederalWithholdingCents + cash.form1099FederalWithholdingCents + cash.actcCents,
    );
    expect(cashEngine.federal.refundOrOwedCents).toBe(
      cash.w2FederalWithholdingCents + cash.form1099FederalWithholdingCents + cash.actcCents,
    );
  });

  it("stacks Foreign Tax Credit, Form 2441, and Saver's Credit before Schedule 8812 Line 13 across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const input: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "hoh",
        roundingMode: "cents",
        state: "none",
        w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(38_000), box2FedWithheldCents: d(1_200) }],
        form1099Divs: [{ id: "div", payer: "Synthetic broker", box1aOrdinaryDividendsCents: d(500), box7ForeignTaxPaidCents: d(150) }],
        dependentCareQualifyingPersons: 1,
        dependentCareExpensesCents: d(3_000),
        saversCredit: { primary: { contributionsCents: d(1_000) } },
        federalDependentCredits: makeCreditsInput(2, 0),
      };
      const result = calculateReturn(input);
      const baseline = calculateReturn({ ...input, federalDependentCredits: makeCreditsInput(0, 0) });
      const priorCredits =
        baseline.federal.foreignTaxCreditCents +
        (baseline.federal.form2441?.creditCents ?? 0) +
        (baseline.federal.individualBreaks?.saversCredit?.creditCents ?? 0);
      const expectedLine13 = Math.max(0, baseline.federal.incomeTaxCents - priorCredits);
      const oracle = independentSchedule8812Oracle({
        taxYear,
        filingStatus: "hoh",
        roundingMode: "cents",
        agiCents: baseline.federal.agiCents,
        taxLimitLine13Cents: expectedLine13,
        earnedIncomeCents: baseline.federal.wagesCents,
        children: 2,
        others: 0,
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.dependentCredits.schedule8812?.lines[13]).toBe(expectedLine13);
      expect(result.federal.childTaxCreditAndOdcCents).toBe(oracle.line14);
      expect(result.federal.additionalChildTaxCreditCents).toBe(oracle.line27);
      expect(result.federal.refundOrOwedCents).toBe(baseline.federal.refundOrOwedCents + oracle.line14 + oracle.line27);
    }
  });

  it("matches the independent 2022-2026 Schedule 8812 oracle line-by-line and reconciles full return balances", () => {
    runProperty({
      name: "2022-2026 Schedule 8812 full line and balance reconciliation",
      runs: 400,
      baseSeed: 0x8812_2001,
      generate: (rng) => {
        const wagesCents = rng.pick([0, d(2_500), d(15_000), d(35_000), d(200_000), d(400_000), rng.int(0, d(450_000))]);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(ROUNDING_MODES),
          wagesCents,
          scheduleCNetProfitCents: rng.pick([0, rng.int(-d(8_000), d(30_000))]),
          interestCents: rng.pick([0, rng.int(0, d(20_000))]),
          withheldCents: rng.int(0, Math.min(wagesCents, d(30_000))),
          estimatedCents: rng.pick([0, rng.int(0, d(5_000))]),
          children: rng.int(0, 3),
          others: rng.int(0, 2),
        };
      },
      check: (tc) => {
        const baseDraft: TaxReturnInputDraft = {
          taxYear: tc.taxYear,
          filingStatus: tc.filingStatus,
          roundingMode: tc.roundingMode,
          state: "none",
          w2s: [
            { id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: tc.wagesCents, box2FedWithheldCents: tc.withheldCents },
          ],
          scheduleCNetProfitCents: tc.scheduleCNetProfitCents,
          form1099Ints: tc.interestCents > 0 ? [{ id: "int", payer: "Synthetic bank", box1InterestCents: tc.interestCents }] : [],
          fedEstimatedPaymentsCents: tc.estimatedCents,
        };
        const baseline = calculateReturn({ ...baseDraft, federalDependentCredits: makeCreditsInput(0, 0) });
        const actual = calculateReturn({ ...baseDraft, federalDependentCredits: makeCreditsInput(tc.children, tc.others) });
        const earnedIncome = Math.max(
          0,
          baseline.federal.wagesCents + baseline.federal.scheduleCNetProfitCents - baseline.federal.deductibleHalfSeTaxCents,
        );
        const taxLimitLine13 = baseline.federal.incomeTaxCents - baseline.federal.foreignTaxCreditCents + baseline.federal.amtCents;
        const oracle = independentSchedule8812Oracle({
          taxYear: tc.taxYear,
          filingStatus: tc.filingStatus,
          roundingMode: tc.roundingMode,
          agiCents: baseline.federal.agiCents,
          taxLimitLine13Cents: taxLimitLine13,
          earnedIncomeCents: earnedIncome,
          children: tc.children,
          others: tc.others,
          halfSeCents: baseline.federal.deductibleHalfSeTaxCents,
        });

        expect(actual.invariants).toEqual([]);
        if (tc.children === 0 && tc.others === 0) {
          expect(actual.federal.dependentCredits.schedule8812).toBeUndefined();
          expect(actual.federal.refundOrOwedCents).toBe(baseline.federal.refundOrOwedCents);
          return;
        }
        expect(actual.federal.dependentCredits.finding).toBeUndefined();
        expect(actual.federal.childTaxCreditAndOdcCents).toBe(oracle.line14);
        expect(actual.federal.additionalChildTaxCreditCents).toBe(oracle.line27);
        expect(actual.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - oracle.line14);
        expect(actual.federal.totalPaymentsCents).toBe(baseline.federal.totalPaymentsCents + oracle.line27);
        expect(actual.federal.refundOrOwedCents).toBe(baseline.federal.refundOrOwedCents + oracle.line14 + oracle.line27);

        const lines = actual.federal.dependentCredits.schedule8812!.lines;
        expect(lines[1]).toBe(baseline.federal.agiCents);
        expect(lines[3]).toBe(baseline.federal.agiCents);
        expect(lines[4]).toBe(tc.children);
        expect(lines[5]).toBe(oracle.line5);
        expect(lines[6]).toBe(tc.others);
        expect(lines[7]).toBe(oracle.line7);
        expect(lines[8]).toBe(oracle.line8);
        expect(lines[9]).toBe(oracle.line9);
        expect(lines[10]).toBe(oracle.line10);
        expect(lines[11]).toBe(oracle.line11);
        if (oracle.line12 > 0) {
          expect(lines[12]).toBe(oracle.line12);
          expect(lines[13]).toBe(oracle.line13);
          expect(lines[14]).toBe(oracle.line14);
        }
        if (oracle.line16a > 0 && oracle.line16b > 0) {
          expect(lines["16a"]).toBe(oracle.line16a);
          expect(lines["16b"]).toBe(oracle.line16b);
          expect(lines[17]).toBe(oracle.line17);
          expect(lines["18a"]).toBe(oracle.line18a);
          expect(lines[20]).toBe(oracle.line20);
          if (oracle.usesPartIIB) {
            expect(lines[21]).toBe(oracle.line21);
            expect(lines[22]).toBe(oracle.line22);
            expect(lines[23]).toBe(oracle.line23);
            expect(lines[24]).toBe(oracle.line24);
            expect(lines[25]).toBe(oracle.line25);
            expect(lines[26]).toBe(oracle.line26);
          } else {
            expect(lines[21]).toBeUndefined();
          }
          expect(lines[27]).toBe(oracle.line27);
        }
      },
    });
  });

  it("preserves MAGI phaseout, earned-income ACTC, and dependent-count monotonicity across 2022-2026", () => {
    runProperty({
      name: "Schedule 8812 monotonicity laws",
      runs: 200,
      baseSeed: 0x8812_2002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        excessInterestCents: d(rng.int(0, 60_000)),
        extraInterestCents: d(rng.int(1, 20_000)),
        lowWagesCents: d(rng.int(2_000, 14_000)),
        extraWagesCents: d(rng.int(100, 10_000)),
      }),
      check: ({ taxYear, filingStatus, roundingMode, excessInterestCents, extraInterestCents, lowWagesCents, extraWagesCents }) => {
        const threshold = filingStatus === "mfj" ? d(400_000) : d(200_000);
        const totalCredit = (r: ReturnType<typeof calculateReturn>) =>
          r.federal.childTaxCreditAndOdcCents + r.federal.additionalChildTaxCreditCents;

        const atLowerMagi = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: threshold, box2FedWithheldCents: 0 }],
          form1099Ints: excessInterestCents > 0 ? [{ id: "i1", payer: "Synthetic", box1InterestCents: excessInterestCents }] : [],
          federalDependentCredits: makeCreditsInput(2, 1),
        });
        const atHigherMagi = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: threshold, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Synthetic", box1InterestCents: excessInterestCents + extraInterestCents }],
          federalDependentCredits: makeCreditsInput(2, 1),
        });
        expect(totalCredit(atHigherMagi)).toBeLessThanOrEqual(totalCredit(atLowerMagi));

        const lowEarned = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: lowWagesCents, box2FedWithheldCents: 0 }],
          federalDependentCredits: makeCreditsInput(1, 0),
        });
        const higherEarned = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [
            { id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: lowWagesCents + extraWagesCents, box2FedWithheldCents: 0 },
          ],
          federalDependentCredits: makeCreditsInput(1, 0),
        });
        expect(totalCredit(higherEarned)).toBeGreaterThanOrEqual(totalCredit(lowEarned));

        const oneChild = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(45_000), box2FedWithheldCents: 0 }],
          federalDependentCredits: makeCreditsInput(1, 0),
        });
        const twoChildren = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(45_000), box2FedWithheldCents: 0 }],
          federalDependentCredits: makeCreditsInput(2, 0),
        });
        expect(twoChildren.federal.childTaxCreditAndOdcCents + twoChildren.federal.additionalChildTaxCreditCents).toBeGreaterThanOrEqual(
          oneChild.federal.childTaxCreditAndOdcCents + oneChild.federal.additionalChildTaxCreditCents,
        );
      },
    });
  });

  it("computes Part II-B ACTC alongside Part I nonrefundable CTC (2025 single, $20,000, 3 children)", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(20_000), box2FedWithheldCents: d(500) }],
      federalDependentCredits: makeCreditsInput(3, 0),
    });
    expect(result.invariants).toEqual([]);
    expect(result.federal.dependentCredits.finding).toBeUndefined();
    expect(result.federal.childTaxCreditAndOdcCents).toBe(d(428));
    expect(result.federal.additionalChildTaxCreditCents).toBe(d(2_625));
    expect(result.federal.dependentCredits.schedule8812?.lines[14]).toBe(d(428));
    expect(result.federal.dependentCredits.schedule8812?.lines["16a"]).toBe(d(6_172));
    expect(result.federal.dependentCredits.schedule8812?.lines["16b"]).toBe(d(5_100));
    expect(result.federal.dependentCredits.schedule8812?.lines[17]).toBe(d(5_100));
    expect(result.federal.dependentCredits.schedule8812?.lines["18a"]).toBe(d(20_000));
    expect(result.federal.dependentCredits.schedule8812?.lines[19]).toBe(d(17_500));
    expect(result.federal.dependentCredits.schedule8812?.lines[20]).toBe(d(2_625));
    expect(result.federal.dependentCredits.schedule8812?.lines[21]).toBe(0);
    expect(result.federal.dependentCredits.schedule8812?.lines[22]).toBe(0);
    expect(result.federal.dependentCredits.schedule8812?.lines[23]).toBe(0);
    expect(result.federal.dependentCredits.schedule8812?.lines[24]).toBe(0);
    expect(result.federal.dependentCredits.schedule8812?.lines[25]).toBe(0);
    expect(result.federal.dependentCredits.schedule8812?.lines[26]).toBe(d(2_625));
    expect(result.federal.dependentCredits.schedule8812?.lines[27]).toBe(d(2_625));
    expect(result.federal.totalTaxCents).toBe(0);
    expect(result.federal.refundOrOwedCents).toBe(d(3_125));
  });
});
