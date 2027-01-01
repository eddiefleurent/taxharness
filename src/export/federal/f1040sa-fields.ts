import { sumSafeCents } from "../../tax/core/money.js";
import { ScheduleAInputSchema, type TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  federalStandardDeductionForReturn,
  hasEnteredScheduleAEntries,
  makeLineMath,
  seHealthMedicalExpenseReductionCents,
  taxParamsFor,
} from "../../tax/index.js";
import { buildTwoColumnContinuation, formatIrsDollarString, lineRound } from "../field-format.js";
import { divergence, minus, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `form1[0].Page1[0].f1_${n}[0]`;

export const SCHEDULE_A_FIELDS = {
  line1Medical: p1(3),
  line2Agi: "form1[0].Page1[0].Line2_ReadOrder[0].f1_4[0]",
  line3MedicalFloor: p1(5),
  line4MedicalDeduction: p1(6),
  line5aSalesTaxCheckbox: "form1[0].Page1[0].c1_1[0]",
  line5aIncomeOrSalesTaxes: p1(7),
  line5bRealEstateTaxes: p1(8),
  line5cPersonalPropertyTaxes: p1(9),
  line5dStateAndLocalTaxes: p1(10),
  line5eSaltDeduction: p1(11),
  line6OtherTaxesDescription: p1(12),
  line6OtherTaxes: p1(13),
  line7Taxes: p1(14),
  line8aMortgageInterest: p1(15),
  line8dMortgageInsurance: p1(19),
  line8eMortgageInterest: p1(20),
  line9Interest: p1(21),
  line10Interest: p1(22),
  line11CharityCash: p1(23),
  line12CharityNonCash: p1(24),
  line14Charity: p1(26),
  line15CasualtyAndTheft: p1(27),
  line16OtherDescription: p1(28),
  line16Other: p1(29),
  line17Total: p1(30),
  line18Election: "form1[0].Page1[0].Line18_ReadOrder[0].c1_3[0]",
} as const;

export function scheduleATriggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form4684 = result.federal.form4684;
  const hasStructured4684 = Boolean(form4684 && (form4684.sectionAEvents.length > 0 || form4684.sectionBEvents.length > 0));
  const qualifiedDisaster = hasStructured4684 ? (form4684?.netQualifiedDisasterLossCents ?? 0) : (input.qualifiedDisasterLossCents ?? 0);
  if (qualifiedDisaster > 0) return true;
  if (result.federal.deductionUsed !== "itemized") return false;
  const spouseForcedZero =
    result.federal.deductionCents === 0 &&
    input.spouseItemizes === true &&
    !input.electItemized &&
    input.itemizedDeductionsCents <= 0 &&
    !hasEnteredScheduleAEntries(input.scheduleA) &&
    taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).federal.spouseItemizingForcesItemized;
  return !spouseForcedZero;
}

export function mapScheduleAFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  const F = SCHEDULE_A_FIELDS;
  const form4684 = federal.form4684;
  const hasStructured4684 = Boolean(form4684 && (form4684.sectionAEvents.length > 0 || form4684.sectionBEvents.length > 0));
  const disaster = hasStructured4684
    ? lineRound(form4684?.netQualifiedDisasterLossCents ?? 0, mode)
    : lineRound(input.qualifiedDisasterLossCents ?? 0, mode);
  const line15CasualtyCents = lineRound(form4684?.scheduleALine15CasualtyLossCents ?? 0, mode);
  const sectionBTheftCents = lineRound(form4684?.sectionBScheduleALine16LossCents ?? 0, mode);
  const money = (cents: number) => `$${formatIrsDollarString(cents, mode)}`;
  if (disaster && federal.deductionUsed === "standard") {
    const standardCents = sumSafeCents([federal.deductionCents, -disaster]);
    out.note(
      F.line16OtherDescription,
      `Standard deduction ${money(lineRound(standardCents, mode))} plus net qualified disaster loss ${money(disaster)}`,
    );
    out.amount(F.line16Other, federal.deductionCents);
    return out.done();
  }
  if (
    !disaster &&
    federal.deductionCents === 0 &&
    federal.deductionUsed === "itemized" &&
    input.spouseItemizes === true &&
    !input.electItemized &&
    input.itemizedDeductionsCents <= 0 &&
    !hasEnteredScheduleAEntries(input.scheduleA) &&
    taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).federal.spouseItemizingForcesItemized
  )
    return out.done();
  const engine = federal.scheduleA;
  const detail = input.scheduleA ?? (engine ? ScheduleAInputSchema.parse({}) : undefined);
  if (!detail || !engine) {
    out.diverge(
      divergence("SCHEDULE_A_DETAIL_MISSING", "Schedule A", "only a total itemized deduction was entered, so its lines cannot be filled."),
    );
    return out.done();
  }
  const seHealth = federal.individualBreaks?.seHealthInsurance;
  const seHealthReductionCents = seHealthMedicalExpenseReductionCents(seHealth);
  const baseMedicalCents = Math.max(0, sumSafeCents([lineRound(detail.medicalExpensesCents, mode), -seHealthReductionCents]));
  const medicalCents = sumSafeCents([baseMedicalCents, engine.medicalAdditions.totalAdditionalMedicalCents]);
  if (medicalCents > 0) {
    const floorCents = makeLineMath(mode).applyRationalRate(positive(federal.agiCents), 3n, 40n);
    out.amount(F.line1Medical, medicalCents);
    out.amount(F.line2Agi, federal.agiCents);
    out.amount(F.line3MedicalFloor, floorCents);
    out.amount(F.line4MedicalDeduction, engine.medicalDeductibleCents);
    if (positive(minus(medicalCents, floorCents)) !== engine.medicalDeductibleCents) {
      out.diverge(divergence("SCHEDULE_A_MEDICAL_MISMATCH", "Schedule A", "line 4 does not equal line 1 minus line 3."));
    }
  }
  const line5aCents = engine.saltLine5aCents;
  const realEstateCents = lineRound(detail.realEstateTaxesCents ?? 0, mode);
  const personalCents = lineRound(detail.personalPropertyTaxesCents ?? 0, mode);
  const saltCents = sumSafeCents([line5aCents, realEstateCents, personalCents]);
  if (saltCents > 0) {
    if (engine.saltElection === "sales") {
      out.check(F.line5aSalesTaxCheckbox, true);
    }
    out.nonZero(F.line5aIncomeOrSalesTaxes, line5aCents);
    out.nonZero(F.line5bRealEstateTaxes, realEstateCents);
    out.nonZero(F.line5cPersonalPropertyTaxes, personalCents);
    out.amount(F.line5dStateAndLocalTaxes, saltCents);
    out.amount(F.line5eSaltDeduction, engine.saltCappedCents);
  }
  const otherTaxesCents = engine.otherTaxesCents;
  if (otherTaxesCents > 0) {
    out.note(F.line6OtherTaxesDescription, `Other taxes ${money(otherTaxesCents)}`);
    out.amount(F.line6OtherTaxes, otherTaxesCents);
  }
  const line7TaxesCents = sumSafeCents([engine.saltCappedCents, otherTaxesCents]);
  if (engine.saltCappedCents > 0 || otherTaxesCents > 0) {
    out.amount(F.line7Taxes, line7TaxesCents);
  }
  const homeMortgageTotalCents = sumSafeCents([engine.mortgageInterestCents, engine.mortgageInsurancePremiumsCents]);
  if (engine.mortgageInterestCents > 0) {
    out.amount(F.line8aMortgageInterest, engine.mortgageInterestCents);
  }
  if (engine.mortgageInsurancePremiumsCents > 0) {
    out.amount(F.line8dMortgageInsurance, engine.mortgageInsurancePremiumsCents);
  }
  if (homeMortgageTotalCents > 0) {
    out.amount(F.line8eMortgageInterest, homeMortgageTotalCents);
  }
  out.nonZero(F.line9Interest, engine.investmentInterestCents);
  out.nonZero(F.line10Interest, sumSafeCents([homeMortgageTotalCents, engine.investmentInterestCents]));
  const nonCashAndConservationCents = sumSafeCents([engine.charitableNonCashDeductibleCents, engine.charitableConservationDeductibleCents]);
  const charityCents = sumSafeCents([engine.charitableCashDeductibleCents, nonCashAndConservationCents]);
  if (charityCents > 0) {
    out.nonZero(F.line11CharityCash, engine.charitableCashDeductibleCents);
    out.nonZero(F.line12CharityNonCash, nonCashAndConservationCents);
    out.amount(F.line14Charity, charityCents);
  }
  out.nonZero(F.line15CasualtyAndTheft, line15CasualtyCents);
  const gamblingLossesCents = engine.gamblingLossesCents ?? 0;
  const irweCents = engine.impairmentRelatedWorkExpensesCents ?? 0;
  const irc1341Cents = engine.irc1341DeductionCents ?? 0;
  const excessEducatorCents = engine.excessEducatorExpensesCents ?? 0;
  const other = sumSafeCents([
    disaster,
    sectionBTheftCents,
    gamblingLossesCents,
    irweCents,
    irc1341Cents,
    excessEducatorCents,
    engine.otherItemizedCents,
  ]);
  if (other > 0) {
    const parts = [
      gamblingLossesCents > 0 ? `Gambling losses ${money(gamblingLossesCents)}` : "",
      disaster > 0 ? `Net qualified disaster loss ${money(disaster)}` : "",
      irweCents > 0 ? `Form 2106 impairment-related work expenses ${money(irweCents)}` : "",
      irc1341Cents > 0 ? `IRC 1341 claim of right repayment ${money(irc1341Cents)}` : "",
      excessEducatorCents > 0 ? `Excess educator expenses ${money(excessEducatorCents)}` : "",
      sectionBTheftCents > 0 ? `Form 4684 Section B theft loss ${money(sectionBTheftCents)}` : "",
      engine.otherItemizedCents > 0 ? `Other itemized deductions ${money(lineRound(engine.otherItemizedCents, mode))}` : "",
    ].filter(Boolean);
    out.note(F.line16OtherDescription, parts.length > 0 ? parts.join("; ") : "Other itemized deductions");
    out.amount(F.line16Other, other);
  }
  out.amount(F.line17Total, federal.deductionCents);
  if (
    input.electItemized &&
    !(
      input.spouseItemizes === true &&
      taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).federal.spouseItemizingForcesItemized
    ) &&
    federal.deductionCents <
      federalStandardDeductionForReturn({
        ...input,
        deductibleHalfSeTaxCents: federal.deductibleHalfSeTaxCents,
        w2WagesCents: federal.wagesCents,
      })
  )
    out.check(F.line18Election, true);
  const linesCents = sumSafeCents([
    engine.medicalDeductibleCents,
    engine.saltCappedCents,
    otherTaxesCents,
    engine.mortgageInterestCents,
    engine.mortgageInsurancePremiumsCents,
    engine.investmentInterestCents,
    charityCents,
    line15CasualtyCents,
    other,
  ]);
  const expectedTotalCents = sumSafeCents([linesCents, -engine.section68ReductionCents]);
  if (expectedTotalCents !== federal.deductionCents) {
    out.diverge(divergence("SCHEDULE_A_TOTAL_MISMATCH", "Schedule A", "its lines do not add up to Form 1040, line 12e."));
  }
  if (engine.section68ReductionCents > 0) {
    out.addContinuation(
      buildTwoColumnContinuation({
        formTitle: "Schedule A (Form 1040)",
        taxYear: federal.taxYear,
        partLabel: "Line 17 - Section 68 Itemized Deduction Limitation",
        subtitle: "IRC section 68 (2/37) high-income itemized deduction limitation reconciliation",
        roundingMode: mode,
        labelHeader: "Item",
        items: [
          {
            label: "Total itemized deductions before Section 68 limitation (Lines 4-16)",
            amountCents: engine.itemizedBeforeSection68Cents,
          },
          { label: "Section 68 (2/37) itemized deduction reduction", amountCents: -engine.section68ReductionCents },
        ],
        totalLabel: "Total itemized deductions (Schedule A, Line 17 / Form 1040, Line 12e)",
        totalCents: federal.deductionCents,
        parentField: F.line17Total,
      }),
    );
    out.step({
      code: "SCHEDULE_A_SECTION_68_LIMITATION",
      message: `Review the attached Schedule A Section 68 continuation statement (${money(engine.itemizedBeforeSection68Cents)} pre-cap less ${money(engine.section68ReductionCents)} Section 68 reduction = ${money(federal.deductionCents)} on Line 17) before filing.`,
    });
  }
  return out.done();
}
