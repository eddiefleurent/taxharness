import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateDependentCredits } from "../../src/tax/dependent-credits.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  OFFICIAL_CASH_BASIC_2025,
  SYNTHETIC_FAMILY_CASES,
  type SyntheticFamilyCase,
  schedule8812,
  syntheticCaseById,
} from "../helpers/family-return-oracle-2025.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const wagesCents = (draft: TaxReturnInputDraft): number => sumSafeCents((draft.w2s ?? []).map((row) => row.box1WagesCents));

const federalWithholdingCents = (draft: TaxReturnInputDraft): number =>
  sumSafeCents((draft.w2s ?? []).map((row) => row.box2FedWithheldCents));

const interestCents = (draft: TaxReturnInputDraft): number => sumSafeCents((draft.form1099Ints ?? []).map((row) => row.box1InterestCents));

function linesFor(item: SyntheticFamilyCase, agiCents: number, incomeTaxCents: number) {
  return schedule8812({
    filingStatus: item.draft.filingStatus ?? "mfj",
    agiCents,
    qualifyingChildrenUnder17: item.qualifyingChildrenUnder17,
    otherDependents: item.otherDependents,
    taxBeforeCreditsCents: incomeTaxCents,
    schedule3CreditsBeforeCtcCents: item.schedule3CreditsBeforeCtcCents,
    earnedIncomeCents: item.earnedIncomeCents,
  });
}

describe("2025 family-return oracle", () => {
  it("reconciles the public answer key to its source documents and the IRS tables", () => {
    const official = OFFICIAL_CASH_BASIC_2025;
    const totalIncome = official.wagesCents + official.taxableInterestCents + official.unemploymentCents + official.juryDutyCents;
    const adjustments = official.educatorExpenseCents + official.studentLoanInterestCents;

    expect(totalIncome).toBe(d(30_108));
    expect(adjustments).toBe(d(580));
    expect(totalIncome - adjustments).toBe(official.agiCents);
    expect(official.agiCents - official.standardDeductionCents).toBe(official.taxableIncomeCents);
    expect(official.socialSecurityWagesCents * 62).toBe(official.socialSecurityTaxWithheldCents * 1_000);
    expect(official.medicareWagesCents * 145).toBe(official.medicareTaxWithheldCents * 10_000);
    expect(Math.min(official.electiveDeferralCents / 2, official.taxCents)).toBe(official.saversCreditCents);
    expect(Math.min(official.eicFromEarnedIncomeCents, official.eicFromAgiCents)).toBe(official.eicCents);
    expect(official.w2FederalWithholdingCents + official.form1099FederalWithholdingCents + official.eicCents + official.actcCents).toBe(
      official.refundCents,
    );
  });

  it("reproduces the public Schedule 8812 from the 2025 worksheet rules", () => {
    const official = OFFICIAL_CASH_BASIC_2025;
    const lines = schedule8812({
      filingStatus: official.filingStatus,
      agiCents: official.agiCents,
      qualifyingChildrenUnder17: official.qualifyingChildrenUnder17,
      otherDependents: official.otherDependents,
      taxBeforeCreditsCents: official.taxCents,
      schedule3CreditsBeforeCtcCents: official.saversCreditCents,
      earnedIncomeCents: official.wagesCents,
    });

    expect(lines).toMatchObject({
      line5Cents: d(2_200),
      line8Cents: d(2_200),
      line10Cents: 0,
      line12Cents: d(2_200),
      line13Cents: 0,
      line14Cents: official.nonrefundableCtcCents,
      line16aCents: d(2_200),
      line16bCents: d(1_700),
      line17Cents: d(1_700),
      line19Cents: d(19_500),
      line20Cents: d(2_925),
      line27Cents: official.actcCents,
      taxAfterCreditsCents: 0,
    });
  });

  it("matches the official CASH Schedule 8812 at the credit calculator boundary", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "hoh",
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    const result = calculateDependentCredits(input, taxParamsFor(2025, "hoh"), makeLineMath("wholeDollar"), {
      agiCents: d(29_528),
      taxAfterForeignCreditCents: d(593) - d(593),
      foreignTaxCreditRequiresForm1116: false,
      wagesCents: d(22_000),
      scheduleCNetProfitCents: 0,
      deductibleHalfSeTaxCents: 0,
    });
    expect(result.childTaxCreditAndOdcCents).toBe(0);
    expect(result.additionalChildTaxCreditCents).toBe(d(1_700));
    expect(result.schedule8812?.lines).toMatchObject({ 1: d(29_528), 13: 0, 14: 0, 19: d(19_500), 20: d(2_925), 27: d(1_700) });
  });

  it("keeps the engine off the public return because unemployment, jury duty, EIC, and the saver's credit are outside its inputs", () => {
    expect(OFFICIAL_CASH_BASIC_2025.provenance).toBe("official-answer-key");
    expect(OFFICIAL_CASH_BASIC_2025.unemploymentCents).toBeGreaterThan(0);
    expect(OFFICIAL_CASH_BASIC_2025.eicCents).toBeGreaterThan(0);
    expect(SYNTHETIC_FAMILY_CASES.every((item) => item.provenance === "independent-worksheet")).toBe(true);
  });

  it("matches independent credit, final tax, and refund calculations", () => {
    const expectations: Record<string, { ctcCents: number; actcCents: number; taxAfterCents: number; federalRefundCents: number }> = {
      "browser-mfj-two-children-refund": { ctcCents: d(4_400), actcCents: 0, taxAfterCents: d(946), federalRefundCents: d(5_054) },
      "age-one-child-under-17-and-one-age-17": { ctcCents: d(2_700), actcCents: 0, taxAfterCents: d(2_646), federalRefundCents: d(3_354) },
      "age-17-other-dependent-only": { ctcCents: d(500), actcCents: 0, taxAfterCents: d(2_325), federalRefundCents: d(675) },
      "actc-refund": { ctcCents: d(638), actcCents: d(1_562), taxAfterCents: 0, federalRefundCents: d(2_062) },
      "balance-due-after-ctc": { ctcCents: d(4_400), actcCents: 0, taxAfterCents: d(946), federalRefundCents: d(-546) },
      "phaseout-partial": { ctcCents: d(2_150), actcCents: 0, taxAfterCents: d(31_384), federalRefundCents: d(612) },
      "phaseout-to-zero": { ctcCents: 0, actcCents: 0, taxAfterCents: d(45_844), federalRefundCents: d(-6_240) },
      "in-scope-slice-of-public-household": { ctcCents: 0, actcCents: d(1_700), taxAfterCents: 0, federalRefundCents: d(3_700) },
    };

    for (const item of SYNTHETIC_FAMILY_CASES) {
      const dependents = Array.from({ length: item.qualifyingChildrenUnder17 + item.otherDependents }, (_, index) => ({
        qualifyingChildUnder17: index < item.qualifyingChildrenUnder17,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      }));
      const result = calculateReturn({
        ...item.draft,
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents },
      });
      const expected = expectations[item.id];
      if (!expected) throw new Error(`Missing expectation for ${item.id}`);
      const agiCents = wagesCents(item.draft) + interestCents(item.draft);
      const lines = linesFor(item, agiCents, result.federal.incomeTaxCents);
      const withholding = federalWithholdingCents(item.draft);
      const oracleRefund = withholding + lines.line27Cents - lines.taxAfterCreditsCents - result.federal.additionalMedicareTaxCents;

      expect(result.invariants, item.id).toEqual([]);
      expect(result.federal.agiCents, item.id).toBe(agiCents);
      expect(result.federal.incomeTaxCents, item.id).toBe(item.irsIncomeTaxCents);
      expect(lines.line14Cents, item.id).toBe(expected.ctcCents);
      expect(lines.line27Cents, item.id).toBe(expected.actcCents);
      expect(lines.taxAfterCreditsCents, item.id).toBe(expected.taxAfterCents);
      expect(oracleRefund, item.id).toBe(expected.federalRefundCents);
      expect(result.federal.childTaxCreditAndOdcCents, item.id).toBe(expected.ctcCents);
      expect(result.federal.additionalChildTaxCreditCents, item.id).toBe(expected.actcCents);
      expect(result.federal.totalTaxCents, item.id).toBe(expected.taxAfterCents + result.federal.additionalMedicareTaxCents);
      expect(result.federal.refundOrOwedCents, item.id).toBe(expected.federalRefundCents);
    }
  });

  it("records the North Carolina results the current engine already calculates for the browser cases", () => {
    const ncLine = (res: ReturnType<typeof calculateReturn>, line: string) => res.state.lines.find((row) => row.line === line)?.amountCents;
    const ncBalance = (res: ReturnType<typeof calculateReturn>) => res.state.refundCents - res.state.amountOwedCents;
    const browser = calculateReturn(syntheticCaseById("browser-mfj-two-children-refund").draft);
    expect(ncLine(browser, "10b")).toBe(d(4_000));
    expect(ncLine(browser, "11")).toBe(d(25_500));
    expect(browser.state.taxableIncomeCents).toBe(d(50_500));
    expect(browser.state.totalTaxCents).toBe(d(2_146));
    expect(browser.state.withholdingCents).toBe(d(2_200));
    expect(ncBalance(browser)).toBe(d(54));

    const mixedAge = calculateReturn(syntheticCaseById("age-one-child-under-17-and-one-age-17").draft);
    expect(ncLine(mixedAge, "10b")).toBe(d(2_000));
    expect(mixedAge.state.totalTaxCents).toBe(d(2_231));
    expect(ncBalance(mixedAge)).toBe(d(-31));

    const age17 = calculateReturn(syntheticCaseById("age-17-other-dependent-only").draft);
    expect(ncLine(age17, "10b")).toBe(0);
    expect(age17.state.totalTaxCents).toBe(d(1_312));
    expect(ncBalance(age17)).toBe(d(188));

    const actc = calculateReturn(syntheticCaseById("actc-refund").draft);
    expect(ncLine(actc, "10b")).toBe(d(3_000));
    expect(actc.state.totalTaxCents).toBe(d(335));
    expect(ncBalance(actc)).toBe(d(65));

    const slice = calculateReturn(syntheticCaseById("in-scope-slice-of-public-household").draft);
    expect(slice.federal.taxableIncomeCents).toBe(0);
    expect(slice.state.totalTaxCents).toBe(0);
    expect(ncBalance(slice)).toBe(0);
  });

  it("uses Additional Medicare Tax only on the phase-out wages above the head-of-household threshold", () => {
    const partial = calculateReturn(syntheticCaseById("phaseout-partial").draft);
    expect(partial.federal.additionalMedicareTaxCents).toBe(d(4));
    expect(partial.federal.niitCents).toBe(0);
    expect(partial.federal.incomeTaxCents - partial.federal.childTaxCreditAndOdcCents + partial.federal.additionalMedicareTaxCents).toBe(
      partial.federal.totalTaxCents,
    );

    const eliminated = calculateReturn(syntheticCaseById("phaseout-to-zero").draft);
    expect(eliminated.federal.additionalMedicareTaxCents).toBe(d(396));
    expect(eliminated.federal.niitCents).toBe(0);
  });
});
