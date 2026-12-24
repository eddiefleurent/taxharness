import { type OfficialIrsTemplates, fillOfficialIrsForms } from "../../../src/export/acroform-filler.js";
import { SCHEDULE_F_FIELDS } from "../../../src/export/federal/f1040sf-fields.js";
import { SCHEDULE_H_FIELDS } from "../../../src/export/federal/f1040sh-fields.js";
import { SCHEDULE_J_FIELDS } from "../../../src/export/federal/f1040sj-fields.js";
import { FORM_2106_FIELDS } from "../../../src/export/federal/f2106-fields.js";
import { FORM_3903_FIELDS } from "../../../src/export/federal/f3903-fields.js";
import { FORM_4137_FIELDS } from "../../../src/export/federal/f4137-fields.js";
import { FORM_4684_FIELDS } from "../../../src/export/federal/f4684-fields.js";
import { FORM_4797_FIELDS } from "../../../src/export/federal/f4797-fields.js";
import { FORM_8283_SECTION_A_ROWS, FORM_8283_SECTION_B_ROWS } from "../../../src/export/federal/f8283-fields.js";
import { FORM_8615_FIELDS } from "../../../src/export/federal/f8615-fields.js";
import { FORM_8853_FIELDS } from "../../../src/export/federal/f8853-fields.js";
import { FORM_8915F_FIELDS } from "../../../src/export/federal/f8915f-fields.js";
import { FORM_8919_FIELDS } from "../../../src/export/federal/f8919-fields.js";
import { FORM_8997_FIELDS } from "../../../src/export/federal/f8997-fields.js";
import { FORM_1040_FIELDS, FORM_1116_FIELDS, FORM_2441_FIELDS, FORM_5695_FIELDS, FORM_8863_FIELDS, FORM_8958_FIELDS, FORM_8959_FIELDS, FORM_8960_FIELDS, FORM_8962_FIELDS, SCHEDULE_1A_FIELDS, SCHEDULE_1_FIELDS, SCHEDULE_2_FIELDS, SCHEDULE_3_FIELDS, SCHEDULE_A_FIELDS, form8958OtherItemRowFields } from "../../../src/export/federal/irs-field-maps.js";
import { SUPPORTING_FORM_KEYS, type SupportingIrsFormKey } from "../../../src/export/federal/supporting-forms.js";
import { exportTxf } from "../../../src/export/txf/txf-export.js";
import { parseTxf } from "../../../src/parsers/txf.js";
import { type RoundingMode, type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { type TaxCalculationResult, calculateReturn } from "../../../src/tax/engine.js";
import { checkForm1040Lines, readBreakAmounts } from "./form1040-and-8949-checks.js";
import { checkScheduleBagExtended } from "./schedule-checks-extended.js";
import { SCHEDULE_VECTORS_PART_A, type ScheduleVector } from "./schedule-vectors-a.js";
import { SCHEDULE_VECTORS_PART_B } from "./schedule-vectors-b.js";
import { type CheckboxBag, type FieldBag, MODES, assertCents, extractPrefix, mustGet, parseAmount, roundCents, statutoryHsaSchedule2Amounts } from "./shared.js";
import { checkTransferSheet } from "./transfer-sheet.js";
import { PDFCheckBox, PDFDocument, PDFTextField, ParseSpeeds } from "pdf-lib";

interface ScheduleLink {
  line: string;
  form1040: string;
  form: SupportingIrsFormKey;
  field: string;
}

const SCHEDULE_LINKS: ScheduleLink[] = [
  { line: "8", form1040: FORM_1040_FIELDS.line8OtherIncome, form: "f1040s1", field: SCHEDULE_1_FIELDS.line10AdditionalIncome },
  { line: "10", form1040: FORM_1040_FIELDS.line10Adjustments, form: "f1040s1", field: SCHEDULE_1_FIELDS.line26Adjustments },
  { line: "12e", form1040: FORM_1040_FIELDS.line12eDeduction, form: "f1040sa", field: SCHEDULE_A_FIELDS.line17Total },
  { line: "13b", form1040: FORM_1040_FIELDS.line13bScheduleOneADeductions, form: "f1040s1a", field: SCHEDULE_1A_FIELDS.line38Total },
  { line: "17", form1040: FORM_1040_FIELDS.line17Schedule2Part1, form: "f1040s2", field: SCHEDULE_2_FIELDS.line3PartOneTotal },
  { line: "20", form1040: FORM_1040_FIELDS.line20Schedule3Credits, form: "f1040s3", field: SCHEDULE_3_FIELDS.line8NonrefundableCredits },
  { line: "23", form1040: FORM_1040_FIELDS.line23OtherTaxes, form: "f1040s2", field: SCHEDULE_2_FIELDS.line21TotalOtherTaxes },
  { line: "31", form1040: FORM_1040_FIELDS.line31Schedule3Payments, form: "f1040s3", field: SCHEDULE_3_FIELDS.line15OtherPayments },
];

const SCHEDULE_PART_LINKS: Array<[SupportingIrsFormKey, string, SupportingIrsFormKey, string]> = [
  ["f1116", FORM_1116_FIELDS.line35ForeignTaxCredit, "f1040s3", SCHEDULE_3_FIELDS.line1ForeignTaxCredit],
  ["f8959", FORM_8959_FIELDS.line18TotalTax, "f1040s2", SCHEDULE_2_FIELDS.line11AdditionalMedicareTax],
  ["f8960", FORM_8960_FIELDS.line17Tax, "f1040s2", SCHEDULE_2_FIELDS.line12NetInvestmentIncomeTax],
  ["f2441", FORM_2441_FIELDS.line11Credit, "f1040s3", SCHEDULE_3_FIELDS.line2DependentCareCredit],
  ["f8959", FORM_8959_FIELDS.line24TotalWithholding, "f1040s2", ""],
];

function bagHas(bag: FieldBag, form: string): boolean {
  return Object.keys(bag).some((name) => name.startsWith(`${form}.`));
}

export function checkScheduleBag(
  bag: FieldBag,
  input: TaxReturnInput,
  result: TaxCalculationResult,
  label: string,
  checkboxes?: CheckboxBag,
): number {
  const wholeDollar = result.federal.roundingMode === "wholeDollar";
  const engine = result.federal;
  const scheduleBreaks = readBreakAmounts(engine.individualBreaks);
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);
  const read = (form: string, field: string) => parseAmount(bag[`${form}.${field}`]);
  const checkAmounts = (form: string, fields: readonly (readonly [string, number])[]): number => {
    for (const [field, cents] of fields) {
      const name = `${form}.${field}`;
      if (!bag[name]) throw new Error(`${label}: missing amount in ${name}`);
      assertCents(`${label} ${name}`, read(form, field), exact(cents));
    }
    return fields.length;
  };
  const f1040Text: Record<string, string> = {};
  for (const [name, value] of Object.entries(bag)) {
    if (name.startsWith("f1040.") && value !== "") f1040Text[name.slice("f1040.".length)] = value;
  }
  const f1040Checkboxes: Record<string, boolean | string> | undefined = checkboxes
    ? Object.fromEntries(
        Object.entries(checkboxes)
          .filter(([name]) => name.startsWith("f1040."))
          .map(([name, checked]) => [name.slice("f1040.".length), checked]),
      )
    : undefined;
  checkForm1040Lines(input, result, f1040Text, `${label} f1040`, f1040Checkboxes);
  const engineLines: Record<string, bigint> = {
    "8": exact(engine.scheduleCNetProfitCents) + exact(engine.form4797OrdinaryLossCents) + exact(engine.scheduleEOrdinaryIncomeCents)
      + exact(engine.scheduleF?.line34NetFarmProfitCents ?? 0) + exact(engine.otherIncomeCents),
    "10": exact(engine.adjustmentsCents),
    "12e": exact(engine.deductionCents),
    "13b": exact(engine.obbbDeductionsCents),
    "17": exact(engine.amtCents) + exact(engine.excessAptcRepaymentCents),
    "20": exact(engine.foreignTaxCreditCents) + exact(engine.childAndDependentCareCreditCents) + exact(engine.priorYearAmtCreditUsedCents)
      + exact(engine.educationNonrefundableCreditCents) + exact(scheduleBreaks.saversCreditCents) + exact(scheduleBreaks.adoptionNonrefundableCreditCents)
      + exact(scheduleBreaks.form5695PartICreditCents) + exact(scheduleBreaks.form5695PartIICreditCents)
      + exact(engine.scheduleRCreditCents ?? 0) + exact(scheduleBreaks.mortgageInterestCreditCents),
    "23": exact(engine.seTaxCents) + exact(engine.niitCents) + exact(engine.additionalMedicareTaxCents)
      + exact(engine.earlyDistributionPenaltyCents) + exact(engine.hsa?.additionalTaxesCents ?? 0) + exact(engine.scheduleH?.totalTaxCents ?? 0)
      + exact(engine.form1099Q?.totalAdditionalTaxCents ?? 0) + exact(engine.form4137?.totalTaxCents ?? 0) + exact(engine.form8919?.totalTaxCents ?? 0),
    "31": exact(engine.excessSocialSecurityCreditCents) + exact(engine.netPremiumTaxCreditCents) + exact(engine.irc1341?.schedule3Line13zCreditCents ?? 0),
  };
  let checks = 0;
  for (const link of SCHEDULE_LINKS) {
    const printed = read("f1040", link.form1040);
    assertCents(`${label} engine 1040 line ${link.line}`, printed, mustGet(engineLines[link.line], `engine line ${link.line}`));
    const required = printed !== 0n && !(link.line === "12e" && engine.deductionUsed === "standard");
    if (!bagHas(bag, link.form)) {
      if (required) throw new Error(`${label}: 1040 line ${link.line} ${printed} !== missing ${link.form}`);
      continue;
    }
    assertCents(`${label} ${link.form} -> 1040 line ${link.line}`, read(link.form, link.field), printed);
    checks++;
  }
  for (const [from, fromField, to, toField] of SCHEDULE_PART_LINKS) {
    if (!bagHas(bag, from)) continue;
    if (from === "f1116") {
      assertCents(`${label} f1116 -> ${to}`, read("f1116", fromField), read(to, toField));
      checks++;
      continue;
    }
    const expected = toField === "" ? read("f1040", FORM_1040_FIELDS.line25cOtherWithholding) : read(to, toField);
    assertCents(`${label} ${from} -> ${toField === "" ? "1040 line 25c" : to}`, read(from, fromField), expected);
    checks++;
  }
  if (engine.scheduleH && bagHas(bag, "f1040sh")) {
    const schH = engine.scheduleH;
    const H = SCHEDULE_H_FIELDS;
    checks += checkAmounts("f1040sh", [
      [H.line2SocialSecurityTax, schH.socialSecurityTaxCents],
      [H.line4MedicareTax, schH.medicareTaxCents],
      [H.line7FederalIncomeTaxWithheld, schH.federalIncomeTaxWithheldCents],
      [H.line20FutaWages, schH.futaTaxableWagesCents],
      [H.line24FutaTax, schH.futaTaxCents],
      [H.line26TotalTax, schH.totalTaxCents],
    ]);
    if (bagHas(bag, "f1040s2")) {
      assertCents(`${label} f1040sh L26 -> Schedule 2 L9`, read("f1040sh", H.line26TotalTax), read("f1040s2", SCHEDULE_2_FIELDS.line9HouseholdEmploymentTaxes));
      checks++;
    }
  }
  if (engine.form8615?.applies && bagHas(bag, "f8615")) {
    const form8615 = engine.form8615;
    const F61 = FORM_8615_FIELDS;
    checks += checkAmounts("f8615", [
      [F61.line1UnearnedIncome, form8615.line1UnearnedIncomeCents],
      [F61.line5SmallerOf3Or4, form8615.line5NetUnearnedIncomeCents],
      [F61.line6ParentTaxableIncome, form8615.line6ParentTaxableIncomeCents],
      [F61.line8Add5_6_7, form8615.line8ParentPlusChildrenTaxableIncomeCents],
      [F61.line9TaxOnLine8, form8615.line9TaxOnLine8Cents],
      [F61.line10ParentTax, form8615.line10ParentTaxOnLine6Cents],
      [F61.line11Subtract10From9, form8615.line11TentativeParentTaxCents],
      [F61.line13Multiply11By12b, form8615.line13AllocableParentalTaxCents],
      [F61.line18FinalTax, form8615.line18FinalTaxCents],
    ]);
    assertCents(`${label} f8615 L18 -> 1040 L16`, read("f8615", F61.line18FinalTax), read("f1040", FORM_1040_FIELDS.line16Tax));
    checks++;
    if (f1040Checkboxes && f1040Checkboxes[FORM_1040_FIELDS.line16Form8615] !== true) {
      throw new Error(`${label}: Form 1040 line 16 Form 8615 checkbox is not checked`);
    }
  }
  if (engine.scheduleF && bagHas(bag, "f1040sf")) {
    assertCents(`${label} f1040sf L34 -> Schedule 1 L6`, read("f1040sf", SCHEDULE_F_FIELDS.line34NetFarmProfit), read("f1040s1", SCHEDULE_1_FIELDS.line6FarmIncome));
    checks++;
  }
  if (engine.scheduleJ?.applied && bagHas(bag, "f1040sj")) {
    assertCents(`${label} f1040sj L23 -> 1040 L16`, read("f1040sj", SCHEDULE_J_FIELDS.line23ScheduleJTax), read("f1040", FORM_1040_FIELDS.line16Tax));
    checks++;
    if (f1040Checkboxes && f1040Checkboxes[FORM_1040_FIELDS.line16Form8615] !== true) {
      throw new Error(`${label}: Form 1040 line 16 Box 3 checkbox is not checked for Schedule J`);
    }
    const line16Label = f1040Text[FORM_1040_FIELDS.line16OtherFormNumber] ?? "";
    if (!line16Label.includes("Schedule J")) {
      throw new Error(`${label}: Form 1040 line 16 Box 3 form number "${line16Label}" missing Schedule J`);
    }
  }
  if (engine.form2106?.eligible && engine.form2106.line10TotalCents > 0 && bagHas(bag, "f2106")) {
    const F21 = FORM_2106_FIELDS;
    checks += checkAmounts("f2106", [[F21.line10TotalExpenses, engine.form2106.line10TotalCents]]);
    if (engine.form2106.schedule1Line12Cents > 0 && bagHas(bag, "f1040s1")) {
      assertCents(`${label} f2106 L10 -> Schedule 1 L12`, read("f2106", F21.line10TotalExpenses), read("f1040s1", SCHEDULE_1_FIELDS.line12Form2106));
      checks++;
    }
  }
  if (engine.form3903?.eligible && engine.form3903.line5DeductionCents > 0 && bagHas(bag, "f3903")) {
    const F39 = FORM_3903_FIELDS;
    checks += checkAmounts("f3903", [
      [F39.line3TotalExpenses, engine.form3903.line3TotalExpensesCents],
      [F39.line5Deduction, engine.form3903.line5DeductionCents],
    ]);
    if (bagHas(bag, "f1040s1")) {
      assertCents(`${label} f3903 L5 -> Schedule 1 L14`, read("f3903", F39.line5Deduction), read("f1040s1", SCHEDULE_1_FIELDS.line14MovingExpenses));
      checks++;
    }
  }
  if (engine.section501c18dCents > 0 && bagHas(bag, "f1040s1")) {
    checks += checkAmounts("f1040s1", [[SCHEDULE_1_FIELDS.line24fSection501c18d, engine.section501c18dCents]]);
  }
  if (engine.legalFeeAdjustments && bagHas(bag, "f1040s1")) {
    if (engine.legalFeeAdjustments.schedule1Line24hCents > 0) {
      checks += checkAmounts("f1040s1", [[SCHEDULE_1_FIELDS.line24hDiscriminationLegalFees, engine.legalFeeAdjustments.schedule1Line24hCents]]);
    }
    if (engine.legalFeeAdjustments.schedule1Line24iCents > 0) {
      checks += checkAmounts("f1040s1", [[SCHEDULE_1_FIELDS.line24iWhistleblowerLegalFees, engine.legalFeeAdjustments.schedule1Line24iCents]]);
    }
  }
  if (engine.form4684 && bagHas(bag, "f4684")) {
    const F46 = FORM_4684_FIELDS;
    if (engine.form4684.scheduleALine15CasualtyLossCents > 0) {
      checks += checkAmounts("f4684", [[F46.line18ScheduleALine15, engine.form4684.scheduleALine15CasualtyLossCents]]);
      if (bagHas(bag, "f1040sa")) {
        assertCents(`${label} f4684 L18 -> Schedule A L15`, read("f4684", F46.line18ScheduleALine15), read("f1040sa", SCHEDULE_A_FIELDS.line15CasualtyAndTheft));
        checks++;
      }
    }
    if (engine.form4684.sectionBLine38bLongTermScheduleALine16Cents > 0) {
      checks += checkAmounts("f4684", [[F46.line38bLongTermScheduleALine16, engine.form4684.sectionBLine38bLongTermScheduleALine16Cents]]);
    }
    const f4684BusinessCents = engine.form4684.sectionBLine31NetShortTermCents + engine.form4684.sectionBLine38aNetLongTermBusinessCents;
    if (f4684BusinessCents !== 0 && bagHas(bag, "f4797")) {
      const f4684PrintedBusiness = read("f4684", F46.line31NetShortTermBusiness) + read("f4684", F46.line38aLongTermBusiness);
      assertCents(`${label} f4684 Sec B -> f4797 L14`, f4684PrintedBusiness, read("f4797", FORM_4797_FIELDS.line14));
      checks++;
    }
  }
  if (bagHas(bag, "f4797")) {
    const F47 = FORM_4797_FIELDS;
    checks += checkAmounts("f4797", [
      [F47.line17, engine.form4797OrdinaryLossCents],
      [F47.line18b, engine.form4797OrdinaryLossCents],
    ]);
    if (bagHas(bag, "f1040s1")) {
      assertCents(`${label} f4797 L18b -> Schedule 1 L4`, read("f4797", F47.line18b), read("f1040s1", SCHEDULE_1_FIELDS.line4OtherGainsLosses));
      checks++;
    }
  }
  if (engine.opportunityZones && bagHas(bag, "f8997")) {
    const oz = engine.opportunityZones;
    const F97 = FORM_8997_FIELDS;
    const ozPairs: Array<[string, number]> = [
      [F97.part1TotalShortTerm, oz.totalBeginningShortTermCents],
      [F97.part1TotalLongTerm, oz.totalBeginningLongTermCents],
      [F97.part2TotalShortTerm, oz.totalDeferredShortTermCents],
      [F97.part2TotalLongTerm, oz.totalDeferredLongTermCents],
      [F97.part3TotalShortTerm, oz.totalInclusionShortTermCents],
      [F97.part3TotalLongTerm, oz.totalInclusionLongTermCents],
      [F97.part4TotalShortTerm, oz.totalEndingShortTermCents],
      [F97.part4TotalLongTerm, oz.totalEndingLongTermCents],
    ];
    for (const [field, expectedCents] of ozPairs) {
      assertCents(`${label} f8997.${field}`, read("f8997", field), exact(expectedCents));
      checks++;
    }
  }
  if (bagHas(bag, "f8283") && engine.scheduleA) {
    const fmvA = FORM_8283_SECTION_A_ROWS.reduce((sum, row) => sum + read("f8283", row.fmv), 0n);
    const fmvB = FORM_8283_SECTION_B_ROWS.reduce((sum, row) => sum + read("f8283", row.appraisedFmv), 0n);
    if (fmvA + fmvB <= 50_000n) throw new Error(`${label} f8283 total FMV ${fmvA + fmvB} <= 50000`);
    checks++;
  }
  if (bagHas(bag, "f8853") && engine.individualBreaks?.acceleratedDeathBenefits) {
    const adb = engine.individualBreaks.acceleratedDeathBenefits;
    const F88 = FORM_8853_FIELDS;
    assertCents(`${label} f8853 L19`, read("f8853", F88.line19AcceleratedDeathBenefits), exact(adb.grossBenefitsReceivedCents));
    assertCents(`${label} f8853 L20`, read("f8853", F88.line20TotalLtcAndAdb), exact(adb.grossBenefitsReceivedCents));
    assertCents(`${label} f8853 L26`, read("f8853", F88.line26TaxablePayments), exact(adb.taxableExcessCents));
    checks += 3;
  }
  if (bagHas(bag, "f8915f") && engine.form5329) {
    const F89 = FORM_8915F_FIELDS;
    const copiesTotal = (field: string) => read("f8915f", field) + read("f8915f_spouse", field);
    assertCents(`${label} f8915f L6`, copiesTotal(F89.line6TotalQualified), exact(engine.form5329.totalDisasterDistributionCents));
    const deferred = (copiesTotal(F89.line10PlanTaxable) - copiesTotal(F89.line11PlanCurrentYear))
      + (copiesTotal(F89.line21IraTaxable) - copiesTotal(F89.line22IraCurrentYear));
    assertCents(`${label} f8915f deferred`, deferred, exact(engine.form5329.totalDisasterDeferredIncomeCents));
    checks += 2;
  }
  if (engine.form4137 && bagHas(bag, "f4137")) {
    const T = FORM_4137_FIELDS;
    const copiesTotal = (field: string) => read("f4137", field) + read("f4137_spouse", field);
    assertCents(`${label} f4137 L13 -> Schedule 2 L5`, copiesTotal(T.line13TotalTax), read("f1040s2", SCHEDULE_2_FIELDS.line5Form4137Tax));
    assertCents(`${label} f4137 L4 -> 1040 L1c`, copiesTotal(T.line4TotalTips), read("f1040", FORM_1040_FIELDS.line1cTipIncome));
    assertCents(`${label} f4137 L6 -> 8959 L2`, copiesTotal(T.line6MedicareTaxableTips), bagHas(bag, "f8959") ? read("f8959", FORM_8959_FIELDS.line2Form4137Tips) : exact(engine.form4137.medicareTaxableTipsCents));
    checks += 3;
  }
  if (engine.form8919 && bagHas(bag, "f8919")) {
    const W = FORM_8919_FIELDS;
    const copiesTotal = (field: string) => read("f8919", field) + read("f8919_spouse", field);
    assertCents(`${label} f8919 L13 -> Schedule 2 L6`, copiesTotal(W.line13TotalTax), read("f1040s2", SCHEDULE_2_FIELDS.line6Form8919Tax));
    assertCents(`${label} f8919 L6 -> 1040 L1g`, copiesTotal(W.line6TotalWages), read("f1040", FORM_1040_FIELDS.line1gForm8919Wages));
    assertCents(`${label} f8919 L6 -> 8959 L3`, copiesTotal(W.line6TotalWages), bagHas(bag, "f8959") ? read("f8959", FORM_8959_FIELDS.line3Form8919Wages) : exact(engine.form8919.totalWagesCents));
    checks += 3;
  }
  if (bagHas(bag, "f1040s2")) {
    const S2 = SCHEDULE_2_FIELDS;
    const hsa2 = statutoryHsaSchedule2Amounts(input, engine, label);
    if (engine.amtCents > 0 || engine.excessAptcRepaymentCents > 0) {
      assertCents(`${label} f1040s2 Part I`, read("f1040s2", S2.line1aExcessAptc) + read("f1040s2", S2.line2Amt), read("f1040s2", S2.line3PartOneTotal));
      checks++;
    }
    const line4 = read("f1040s2", S2.line4SelfEmploymentTax);
    const line5 = read("f1040s2", S2.line5Form4137Tax);
    const line6 = read("f1040s2", S2.line6Form8919Tax);
    const line7 = read("f1040s2", S2.line7SsMedicareSubtotal);
    const line8 = read("f1040s2", S2.line8AdditionalRetirementTax);
    const line11 = read("f1040s2", S2.line11AdditionalMedicareTax);
    const line12 = read("f1040s2", S2.line12NetInvestmentIncomeTax);
    const line13 = read("f1040s2", S2.line13UncollectedFicaTax);
    const line9 = read("f1040s2", S2.line9HouseholdEmploymentTaxes);
    const line17c = read("f1040s2", S2.line17cHsaDistributionTax);
    const line17d = read("f1040s2", S2.line17dHsaEligibilityTax);
    const line17z = read("f1040s2", S2.line17zOtherTaxes);
    const line18 = read("f1040s2", S2.line18TotalAdditionalTaxes);
    const line21 = read("f1040s2", S2.line21TotalOtherTaxes);
    assertCents(`${label} f1040s2 line 8`, line8, exact(engine.earlyDistributionPenaltyCents) + roundCents(hsa2.excessContributionExciseCents, wholeDollar));
    assertCents(`${label} f1040s2 line 13`, line13, exact(engine.uncollectedFicaTaxCents));
    assertCents(`${label} f1040s2 line 17c`, line17c, roundCents(hsa2.distributionTaxCents, wholeDollar));
    assertCents(`${label} f1040s2 line 17d`, line17d, roundCents(hsa2.eligibilityTaxCents, wholeDollar));
    assertCents(`${label} f1040s2 line 18`, line18, line17c + line17d);
    assertCents(`${label} f1040s2 line 7`, line7, line5 + line6);
    assertCents(`${label} f1040s2 Part II sum`, line4 + line7 + line8 + line9 + line11 + line12 + line13 + line17z + line18, line21);
    checks += 6;
  }
  if (bagHas(bag, "f1040s3")) {
    const S3 = SCHEDULE_3_FIELDS;
    const s3 = (field: string) => read("f1040s3", field);
    assertCents(
      `${label} f1040s3 Part I`,
      s3(S3.line1ForeignTaxCredit) + s3(S3.line2DependentCareCredit) + s3(S3.line3EducationCredit) + s3(S3.line4RetirementSavingsCredit)
        + s3(S3.line5aResidentialCleanEnergyCredit) + s3(S3.line5bEnergyEfficientHomeImprovementCredit) + s3(S3.line7OtherNonrefundableCredits),
      s3(S3.line8NonrefundableCredits),
    );
    assertCents(
      `${label} f1040s3 line 7`,
      s3(S3.line6bPriorYearMinimumTaxCredit) + s3(S3.line6cAdoptionCredit) + s3(S3.line6dScheduleRCredit) + s3(S3.line6gMortgageInterestCredit),
      s3(S3.line7OtherNonrefundableCredits),
    );
    assertCents(`${label} f1040s3 line 5a`, s3(S3.line5aResidentialCleanEnergyCredit), exact(scheduleBreaks.form5695PartICreditCents));
    assertCents(`${label} f1040s3 line 5b`, s3(S3.line5bEnergyEfficientHomeImprovementCredit), exact(scheduleBreaks.form5695PartIICreditCents));
    assertCents(`${label} f1040s3 line 6c`, s3(S3.line6cAdoptionCredit), exact(scheduleBreaks.adoptionNonrefundableCreditCents));
    assertCents(`${label} f1040s3 line 13b`, s3(S3.line13bSection1341Credit), exact(engine.irc1341?.schedule3Line13zCreditCents ?? 0));
    assertCents(`${label} f1040s3 line 14`, s3(S3.line14TotalOtherPayments), s3(S3.line13bSection1341Credit));
    assertCents(
      `${label} f1040s3 Part II`,
      s3(S3.line9NetPremiumTaxCredit) + s3(S3.line11ExcessSocialSecurity) + s3(S3.line14TotalOtherPayments),
      s3(S3.line15OtherPayments),
    );
    assertCents(`${label} f1040s3 line 9`, s3(S3.line9NetPremiumTaxCredit), exact(engine.netPremiumTaxCreditCents));
    checks += 9;
  }
  if (engine.individualBreaks?.form5695 && bagHas(bag, "f5695")) {
    const f56 = engine.individualBreaks.form5695;
    const F56 = FORM_5695_FIELDS;
    assertCents(`${label} f5695 line 15`, read("f5695", F56.line15ResidentialCleanEnergyCredit), exact(f56.partICreditCents));
    assertCents(`${label} f5695 line 16`, read("f5695", F56.line16CarryforwardToNextYear), exact(f56.carryforwardToNextYearCents));
    assertCents(`${label} f5695 line 32`, read("f5695", F56.line32EnergyEfficientHomeImprovementCredit), exact(f56.partIICreditCents));
    if (bagHas(bag, "f1040s3")) {
      assertCents(`${label} f5695 L15 -> Schedule 3 L5a`, read("f5695", F56.line15ResidentialCleanEnergyCredit), read("f1040s3", SCHEDULE_3_FIELDS.line5aResidentialCleanEnergyCredit));
      assertCents(`${label} f5695 L32 -> Schedule 3 L5b`, read("f5695", F56.line32EnergyEfficientHomeImprovementCredit), read("f1040s3", SCHEDULE_3_FIELDS.line5bEnergyEfficientHomeImprovementCredit));
      checks += 2;
    }
    checks += 3;
  }
  if (engine.form8958 && bagHas(bag, "f8958")) {
    let otherIdx = 0;
    for (const row of engine.form8958.lines) {
      const fields = row.key === "otherItems" ? form8958OtherItemRowFields(otherIdx++) : FORM_8958_FIELDS[row.key];
      const total = read("f8958", fields.total);
      const taxpayer = read("f8958", fields.taxpayer);
      const spouse = read("f8958", fields.spouse);
      assertCents(`${label} f8958 ${row.key} total`, total, exact(row.totalCents));
      assertCents(`${label} f8958 ${row.key} taxpayer`, taxpayer, exact(row.taxpayerCents));
      assertCents(`${label} f8958 ${row.key} spouse`, spouse, exact(row.spouseCents));
      if (!wholeDollar) assertCents(`${label} f8958 ${row.key} balance`, taxpayer + spouse, total);
      checks += 3;
    }
  }
  if (engine.form8863 && bagHas(bag, "f8863")) {
    const f = engine.form8863;
    const E = FORM_8863_FIELDS;
    checks += checkAmounts("f8863", [
      [E.line1, f.tentativeAotcCents], [E.line2, f.phaseoutEndCents], [E.line3, f.magiCents],
      [E.line7, f.phasedOutAotcCents], [E.line8, f.refundableAotcCents], [E.line9, f.nonrefundableAotcTentativeCents],
      [E.line18, f.phasedOutLlcCents], [E.line19, f.nonrefundableCreditCents],
      ...(f.tentativeLlcCents > 0 ? [[E.line11, f.llcQualifiedExpensesCents], [E.line12, f.tentativeLlcCents]] as const : []),
    ]);
    assertCents(`${label} 8863 L8 -> 1040 L29`, read("f8863", E.line8), read("f1040", FORM_1040_FIELDS.line29EducationCredit));
    assertCents(`${label} 8863 L19 -> Schedule 3 L3`, read("f8863", E.line19), read("f1040s3", SCHEDULE_3_FIELDS.line3EducationCredit));
    checks += 2;
  }
  if (engine.form8962 && bagHas(bag, "f8962")) {
    const f = engine.form8962;
    const P = FORM_8962_FIELDS;
    const dep = exact(input.form8962?.dependentModifiedAgiCents ?? 0);
    checks += checkAmounts("f8962", [
      [P.line2a, Number(exact(f.householdIncomeCents) - dep)], [P.line2b, Number(dep)],
      [P.line3, f.householdIncomeCents], [P.line4, f.fplCents], [P.line8a, f.annualContributionCents],
      [P.line8b, f.monthlyContributionCents], [P.line24, f.totalPtcCents], [P.line25, f.totalAptcCents],
      ...(f.excessAptcCents > 0
        ? [[P.line27, f.excessAptcCents], [P.line29, f.excessAptcRepaymentCents]] as const
        : [[P.line26, f.netPremiumTaxCreditCents]] as const),
    ]);
    for (const [field, expected] of [
      [P.line1, String(f.familySize)], [P.line5, String(f.fplPercent)],
      [P.line7, f.applicableFigureBps === null ? "" : (f.applicableFigureBps / 10_000).toFixed(4)],
    ] as const) {
      if ((bag[`f8962.${field}`] ?? "") !== expected) throw new Error(`${label}: f8962 ${field} does not equal ${expected}`);
      checks++;
    }
    if (f.excessAptcCents > 0 && f.repaymentCapCents !== null) {
      checks += checkAmounts("f8962", [[P.line28, f.repaymentCapCents]]);
    } else if (bag[`f8962.${P.line28}`]) {
      throw new Error(`${label}: f8962 L28 must be blank without a repayment cap`);
    }
    assertCents(`${label} 8962 L26 -> Schedule 3 L9`, read("f8962", P.line26), read("f1040s3", SCHEDULE_3_FIELDS.line9NetPremiumTaxCredit));
    assertCents(`${label} 8962 L29 -> Schedule 2 L1a`, read("f8962", P.line29), read("f1040s2", SCHEDULE_2_FIELDS.line1aExcessAptc));
    checks += 2;
    const months = input.form8962?.months?.length ?? 0;
    for (const [column, value] of [[0, f.totalEnrollmentPremiumsCents], [1, f.totalSlcspCents], [4, f.totalPtcCents], [5, f.totalAptcCents]] as const) {
      let sum = 0n;
      for (let row = 0; row < (months || 1); row++) {
        const field = `topmostSubform[0].Page1[0].Part2Table${months ? 2 : 1}[0].BodyRow${row + 1}[0].f1_${(months ? 19 + row * 6 : 13) + column}[0]`;
        const name = `f8962.${field}`;
        if (!bag[name]) throw new Error(`${label}: missing amount in ${name}`);
        sum += read("f8962", field);
      }
      assertCents(`${label} 8962 Part II column ${column + 1}`, sum, exact(value));
      checks++;
    }
  }

  checks += checkScheduleBagExtended({ bag, input, result, label, checkboxes, wholeDollar, exact, read, checkAmounts, bagHas });
  return checks;
}

export function checkTxfFourWay(input: TaxReturnInput, result: TaxCalculationResult, label: string): number {
  if (input.form1099Ints.length === 0 && input.form1099Divs.length === 0 && input.capitalLots.length === 0) {
    return 0;
  }
  const txf = exportTxf(input);
  const parsed = parseTxf(txf, { exportVerification: true });
  if (parsed.warnings.length > 0) throw new Error(`${label} TXF warnings: ${parsed.warnings.join("; ")}`);
  const sumDiv = (list: readonly { box7ForeignTaxPaidCents: number }[]) =>
    list.reduce((s, d) => s + BigInt(d.box7ForeignTaxPaidCents), 0n);
  const sumInt = (list: readonly { box1InterestCents: number; box3UsTreasuryInterestCents: number }[]) =>
    list.reduce((s, f) => s + BigInt(f.box1InterestCents) + BigInt(f.box3UsTreasuryInterestCents), 0n);
  const wholeDollar = result.federal.roundingMode === "wholeDollar";
  assertCents(`${label} TXF foreign tax paid`, sumDiv(parsed.form1099Divs), sumDiv(input.form1099Divs));
  assertCents(`${label} TXF taxable interest`, roundCents(sumInt(parsed.form1099Ints), wholeDollar), BigInt(result.federal.taxableInterestCents));

  const exportableInts = input.form1099Ints.filter(
    (f) =>
      f.box1InterestCents !== 0 ||
      (f.box2EarlyWithdrawalPenaltyCents ?? 0) !== 0 ||
      f.box3UsTreasuryInterestCents !== 0 ||
      f.box4FedWithheldCents !== 0 ||
      f.box8TaxExemptInterestCents !== 0,
  );
  if (parsed.form1099Ints.length !== exportableInts.length) {
    throw new Error(`${label} TXF 1099-INT count mismatch: parsed ${parsed.form1099Ints.length} !== expected ${exportableInts.length}`);
  }
  const exportableDivs = input.form1099Divs.filter(
    (d) =>
      d.box1aOrdinaryDividendsCents !== 0 ||
      d.box1bQualifiedDividendsCents !== 0 ||
      d.box2aCapitalGainDistCents !== 0 ||
      d.box4FedWithheldCents !== 0 ||
      d.box7ForeignTaxPaidCents !== 0,
  );
  if (parsed.form1099Divs.length !== exportableDivs.length) {
    throw new Error(`${label} TXF 1099-DIV count mismatch: parsed ${parsed.form1099Divs.length} !== expected ${exportableDivs.length}`);
  }
  if (parsed.capitalLots.length !== input.capitalLots.length) {
    throw new Error(`${label} TXF capital lot count mismatch: parsed ${parsed.capitalLots.length} !== expected ${input.capitalLots.length}`);
  }

  let intIdx = 0;
  const mergedInts = input.form1099Ints.map((orig) => {
    const exported =
      orig.box1InterestCents !== 0 ||
      (orig.box2EarlyWithdrawalPenaltyCents ?? 0) !== 0 ||
      orig.box3UsTreasuryInterestCents !== 0 ||
      orig.box4FedWithheldCents !== 0 ||
      orig.box8TaxExemptInterestCents !== 0;
    if (!exported) return orig;
    const rt = parsed.form1099Ints[intIdx++];
    if (!rt) throw new Error(`${label} TXF dropped 1099-INT at index ${intIdx - 1}`);
    return {
      ...orig,
      box1InterestCents: rt.box1InterestCents,
      box2EarlyWithdrawalPenaltyCents: rt.box2EarlyWithdrawalPenaltyCents,
      box3UsTreasuryInterestCents: rt.box3UsTreasuryInterestCents,
      box4FedWithheldCents: rt.box4FedWithheldCents,
      box8TaxExemptInterestCents: rt.box8TaxExemptInterestCents,
    };
  });
  let divIdx = 0;
  const mergedDivs = input.form1099Divs.map((orig) => {
    const exported =
      orig.box1aOrdinaryDividendsCents !== 0 ||
      orig.box1bQualifiedDividendsCents !== 0 ||
      orig.box2aCapitalGainDistCents !== 0 ||
      orig.box4FedWithheldCents !== 0 ||
      orig.box7ForeignTaxPaidCents !== 0;
    if (!exported) return orig;
    const rt = parsed.form1099Divs[divIdx++];
    if (!rt) throw new Error(`${label} TXF dropped 1099-DIV at index ${divIdx - 1}`);
    return {
      ...orig,
      box1aOrdinaryDividendsCents: rt.box1aOrdinaryDividendsCents,
      box1bQualifiedDividendsCents: rt.box1bQualifiedDividendsCents,
      box2aCapitalGainDistCents: rt.box2aCapitalGainDistCents,
      box4FedWithheldCents: rt.box4FedWithheldCents,
      box7ForeignTaxPaidCents: rt.box7ForeignTaxPaidCents,
    };
  });
  const rtInput: TaxReturnInput = {
    ...input,
    form1099Ints: mergedInts,
    form1099Divs: mergedDivs,
    capitalLots: parsed.capitalLots,
  };
  const rtResult = calculateReturn(rtInput);
  assertCents(`${label} TXF->engine taxable interest`, BigInt(rtResult.federal.taxableInterestCents), BigInt(result.federal.taxableInterestCents));
  assertCents(`${label} TXF->engine total tax`, BigInt(rtResult.federal.totalTaxCents), BigInt(result.federal.totalTaxCents));
  assertCents(`${label} TXF->engine FTC`, BigInt(rtResult.federal.foreignTaxCreditCents), BigInt(result.federal.foreignTaxCreditCents));
  assertCents(
    `${label} TXF->engine Schedule D`,
    BigInt(rtResult.federal.scheduleD.allowableCapitalGainLossCents),
    BigInt(result.federal.scheduleD.allowableCapitalGainLossCents),
  );
  return 9;
}

async function readScheduleBag(
  draft: TaxReturnInputDraft,
  templates: OfficialIrsTemplates,
): Promise<{
  bag: FieldBag;
  checkboxes: CheckboxBag;
  input: TaxReturnInput;
  result: TaxCalculationResult;
  attached: SupportingIrsFormKey[];
}> {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const filled = await fillOfficialIrsForms(input, result, templates);
  const missing = filled.warnings.filter((warning) => warning.includes("missing AcroForm"));
  if (missing.length > 0) throw new Error(`schedule read-back: ${missing.join("; ")}`);
  const bag: FieldBag = {};
  const checkboxes: CheckboxBag = {};
  for (const field of (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm().getFields()) {
    if (field instanceof PDFTextField && !field.isRichFormatted()) bag[field.getName()] = field.getText() ?? "";
    else if (field instanceof PDFCheckBox) checkboxes[field.getName()] = field.isChecked();
  }
  return { bag, checkboxes, input, result, attached: filled.attachedForms };
}

const SCHEDULE_VECTORS: ScheduleVector[] = [...SCHEDULE_VECTORS_PART_A, ...SCHEDULE_VECTORS_PART_B];

export function scheduleTasks(): Array<{ vector: ScheduleVector; mode: RoundingMode }> {
  return SCHEDULE_VECTORS.flatMap((vector) => MODES.map((mode) => ({ vector, mode })));
}

export async function proveScheduleVector(vector: ScheduleVector, mode: RoundingMode, templates: OfficialIrsTemplates): Promise<{ checks: number; transferChecks: number }> {
  const label = `${vector.label}:${mode}`;
  const { bag, checkboxes, input, result, attached } = await readScheduleBag({ ...vector.draft, roundingMode: mode }, templates);
  const expected = SUPPORTING_FORM_KEYS.filter((key) => vector.attach.includes(key));
  if (attached.join(",") !== expected.join(",")) throw new Error(`${label}: attached ${attached.join(",")} !== ${expected.join(",")}`);
  if (vector.pin && !vector.pin(result)) throw new Error(`${label}: witness no longer reaches its intended credit state`);
  const checks = checkScheduleBag(bag, input, result, label, checkboxes) + checkTxfFourWay(input, result, label);
  const transferChecks = checkTransferSheet(result, extractPrefix(bag, "f1040."), extractPrefix(bag, "f1040sd."), `${label}:pdf`, {
    schedule1Text: extractPrefix(bag, "f1040s1."),
    schedule2Text: extractPrefix(bag, "f1040s2."),
  });
  return { checks, transferChecks };
}

