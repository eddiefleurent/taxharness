import { FORM_1040_FIELDS, FORM_1116_FIELDS, FORM_2210_FIELDS, FORM_2441_FIELDS, FORM_5329_FIELDS, FORM_6251_FIELDS, FORM_8582_FIELDS, FORM_8606_FIELDS, FORM_8889_FIELDS, SCHEDULE_1_FIELDS, SCHEDULE_2_FIELDS, SCHEDULE_8812_FIELDS, SCHEDULE_B_FIELDS, SCHEDULE_B_PART1_MAX_ROWS, SCHEDULE_B_PART2_MAX_ROWS, scheduleBDividendRowFields, scheduleBInterestRowFields } from "../../../src/export/federal/irs-field-maps.js";
import { form8853Schedule1Line8eCents } from "../../../src/export/schedule-descriptors.js";
import type { TaxReturnInput } from "../../../src/tax/core/schemas.js";
import type { TaxCalculationResult } from "../../../src/tax/engine.js";
import { type CheckboxBag, type FieldBag, assertCents, mustGet, roundCents, statutoryHsaSchedule2Amounts, statutoryRational } from "./shared.js";

export interface ScheduleCheckContext {
  bag: FieldBag;
  input: TaxReturnInput;
  result: TaxCalculationResult;
  label: string;
  checkboxes?: CheckboxBag;
  wholeDollar: boolean;
  exact: (cents: number) => bigint;
  read: (form: string, field: string) => bigint;
  checkAmounts: (form: string, fields: readonly (readonly [string, number])[]) => number;
  bagHas: (bag: FieldBag, form: string) => boolean;
}

export function checkScheduleBagExtended(ctx: ScheduleCheckContext): number {
  const { bag, input, result, label, checkboxes, wholeDollar, exact, read, checkAmounts, bagHas } = ctx;
  const engine = result.federal;
  let checks = 0;
  if (bagHas(bag, "f1040sei")) {
    const tier = engine.earnedIncomeCredit?.tier ?? 0;
    if (tier === 0 || engine.earnedIncomeCreditCents <= 0) throw new Error(`${label}: Schedule EIC requires an earned credit with qualifying children`);
    const children = (input.federalDependentCredits?.dependents ?? []).flatMap(({ eicDetails }) =>
      eicDetails?.qualifyingForEic ? [eicDetails] : []);
    const root = "f1040sei.topmostSubform[0].Page1[0].";
    const field = (n: number) => `f1_${String(n).padStart(2, "0")}[0]`;
    for (let i = 0; i < 3; i++) {
      const child = i < tier ? children[i] : undefined;
      const yearGroup = i < 2 ? `Year${i + 1}_ReadOrder[0].` : "";
      const year = Array.from({ length: 4 }, (_, digit) => bag[root + yearGroup + field(9 + i * 4 + digit)] ?? "").join("");
      const name = child?.firstName && child.lastName ? `${child.firstName} ${child.lastName}` : "";
      const monthsGroup = i < 2 ? `Line6_Child${i + 1}_ReadOrder[0].` : "";
      const values = [
        bag[root + field(3 + i)] ?? "", bag[root + field(6 + i)] ?? "", year,
        bag[root + field(21 + i)] ?? "", bag[root + monthsGroup + field(24 + i)] ?? "",
      ];
      const expected = [name, child?.ssn ?? "", String(child?.birthYear ?? ""), child?.relationship ?? "", String(child?.monthsInUs ?? "")];
      if (values.some((value, index) => value !== expected[index])) throw new Error(`${label}: Schedule EIC child slot ${i + 1} does not match the qualifying dependent`);
      checks += expected.length;
    }
  }
  for (const [form, f86] of [["f8606", engine.form8606], ["f8606_spouse", engine.spouseForm8606]] as const) {
    if (!bagHas(bag, form) || !f86) continue;
    const F86 = FORM_8606_FIELDS;
    checks += checkAmounts(form, [
      [F86.line1Contributions, f86.nondeductibleBasisCents], [F86.line2PriorBasis, f86.priorBasisCents],
      [F86.line3TotalBasis, f86.totalBasisCents], [F86.line14RemainingBasis, f86.remainingBasisCarryforwardCents],
    ]);
    if (f86.traditionalIraDistributionsCents > 0 || f86.rothConversionCents > 0) {
      checks += checkAmounts(form, [
        [F86.line6YearEndValue, f86.yearEndTraditionalIraValueCents],
        [F86.line7Distributions, f86.traditionalIraDistributionsCents], [F86.line8Conversions, f86.rothConversionCents],
        [F86.line9Total, f86.totalIraValueCents], [F86.line11NontaxableConversion, f86.nontaxableConversionCents],
        [F86.line12NontaxableDistribution, f86.nontaxableDistributionCents],
      ]);
    }
    const l1 = read(form, F86.line1Contributions);
    const l2 = read(form, F86.line2PriorBasis);
    const l3 = read(form, F86.line3TotalBasis);
    assertCents(`${label} ${form} line 3`, l1 + l2, l3);
    assertCents(`${label} ${form} line 14`, read(form, F86.line14RemainingBasis), exact(f86.remainingBasisCarryforwardCents));
    checks += 2;
    if (f86.traditionalIraDistributionsCents > 0 || f86.rothConversionCents > 0) {
      const l9 = read(form, F86.line9Total);
      assertCents(`${label} ${form} line 9`, read(form, F86.line6YearEndValue) + read(form, F86.line7Distributions) + read(form, F86.line8Conversions), l9);
      const l13 = read(form, F86.line13Nontaxable);
      assertCents(`${label} ${form} line 13`, read(form, F86.line11NontaxableConversion) + read(form, F86.line12NontaxableDistribution), l13);
      assertCents(`${label} ${form} basis conservation`, l3 - l13, read(form, F86.line14RemainingBasis));
      checks += 3;
    }
    if (f86.traditionalIraDistributionsCents > 0) {
      assertCents(`${label} ${form} line 15c`, read(form, F86.line15cTaxableDistribution), exact(f86.taxableTraditionalIraDistributionsCents));
      checks++;
    }
    if (f86.rothConversionCents > 0) {
      const l18 = read(form, F86.line18TaxableConversion);
      assertCents(`${label} ${form} line 18`, read(form, F86.line16Conversion) - read(form, F86.line17ConversionBasis), l18);
      assertCents(`${label} ${form} engine line 18`, l18, exact(f86.taxableConversionCents));
      checks += 2;
    }
  }
  if (bagHas(bag, "f1040sb")) {
    const SB = SCHEDULE_B_FIELDS;
    let part1RowSum = 0n;
    for (let idx = 0; idx < SCHEDULE_B_PART1_MAX_ROWS; idx++) {
      part1RowSum += read("f1040sb", scheduleBInterestRowFields(idx).amount);
    }
    assertCents(`${label} f1040sb Part I rows -> line 2`, part1RowSum, read("f1040sb", SB.part1Line2TotalInterest));
    let part2RowSum = 0n;
    for (let idx = 0; idx < SCHEDULE_B_PART2_MAX_ROWS; idx++) {
      part2RowSum += read("f1040sb", scheduleBDividendRowFields(idx).amount);
    }
    assertCents(`${label} f1040sb Part II rows -> line 6`, part2RowSum, read("f1040sb", SB.part2Line6TotalDividends));
    assertCents(`${label} f1040sb line 2 -> 1040 line 2b`, read("f1040sb", SB.part1Line2TotalInterest), read("f1040", FORM_1040_FIELDS.line2bTaxableInterest));
    assertCents(`${label} f1040sb line 4 -> 1040 line 2b`, read("f1040sb", SB.part1Line4TaxableInterest), read("f1040", FORM_1040_FIELDS.line2bTaxableInterest));
    assertCents(`${label} f1040sb line 6 -> 1040 line 3b`, read("f1040sb", SB.part2Line6TotalDividends), read("f1040", FORM_1040_FIELDS.line3bOrdinaryDividends));
    checks += 5;
  }
  if (bagHas(bag, "f1040s8")) {
    const S8 = SCHEDULE_8812_FIELDS;
    assertCents(`${label} f1040s8 line 1 -> 1040 line 11a`, read("f1040s8", S8[1]), read("f1040", FORM_1040_FIELDS.line11aAgi));
    assertCents(`${label} f1040s8 line 14 -> 1040 line 19`, read("f1040s8", S8[14]), read("f1040", FORM_1040_FIELDS.line19ChildTaxCredit));
    assertCents(`${label} f1040s8 line 27 -> 1040 line 28`, read("f1040s8", S8[27]), read("f1040", FORM_1040_FIELDS.line28AdditionalChildTaxCredit));
    checks += 3;
  }
  if (bagHas(bag, "f2441") && engine.form2441 && engine.form2441.employerDependentCareBenefitsCents > 0) {
    const F24 = FORM_2441_FIELDS;
    const ben = read("f2441", F24.line12Benefits);
    const excl = read("f2441", F24.line25Excluded);
    const taxable = read("f2441", F24.line26Taxable);
    assertCents(`${label} f2441 Part III conservation`, excl + taxable, ben);
    assertCents(`${label} f2441 line 26 -> 1040 line 1e`, taxable, read("f1040", FORM_1040_FIELDS.line1eDependentCareBenefits));
    assertCents(`${label} f2441 line 28`, read("f2441", F24.line28), excl);
    const l27 = read("f2441", F24.line27DollarLimit);
    const expected29 = l27 > excl ? l27 - excl : 0n;
    assertCents(`${label} f2441 line 29`, read("f2441", F24.line29), expected29);
    checks += 4;
  }
  if (bagHas(bag, "f6251") && engine.form6251) {
    const F62 = FORM_6251_FIELDS;
    const f62 = engine.form6251;
    assertCents(`${label} f6251 line 2g`, read("f6251", F62.line2gPrivateActivityBondInterest), exact(f62.privateActivityBondInterestCents));
    assertCents(
      `${label} f6251 line 4 AMTI sum`,
      read("f6251", F62.line1b)
        + read("f6251", F62.line2aTaxesOrStandardDeduction)
        + read("f6251", F62.line2gPrivateActivityBondInterest)
        + read("f6251", F62.line2iIncentiveStockOptions)
        + exact(f62.mfsHighIncomeAdjustmentCents),
      read("f6251", F62.line4Amti),
    );
    assertCents(`${label} f6251 line 4 -> engine AMTI`, read("f6251", F62.line4Amti), exact(f62.amtiCents));
    assertCents(`${label} f6251 line 8 AMT FTC`, read("f6251", F62.line8AmtForeignTaxCredit), exact(f62.amtForeignTaxCreditCents));
    checks += 4;
  }
  if (bagHas(bag, "f1040s1")) {
    const S1 = SCHEDULE_1_FIELDS;
    const expectedForm8853 = exact(form8853Schedule1Line8eCents(engine));
    const expectedHsaDist = engine.hsa
      ? exact(engine.hsa.primary.taxableDistributionCents) + exact(engine.hsa.spouse?.taxableDistributionCents ?? 0) + exact(engine.hsa.part3TotalIncomeCents)
      : 0n;
    const l8e = read("f1040s1", S1.line8eForm8853);
    const l8f = read("f1040s1", S1.line8fForm8889);
    const l8z = read("f1040s1", S1.line8zOtherIncome);
    assertCents(`${label} f1040s1 line 8e`, l8e, expectedForm8853);
    assertCents(`${label} f1040s1 line 8f`, l8f, expectedHsaDist);
    assertCents(`${label} f1040s1 line 9`, l8e + l8f + l8z, read("f1040s1", S1.line9TotalOtherIncome));
    checks += 3;
  }
  if (bagHas(bag, "f8889") && engine.hsa) {
    const F88 = FORM_8889_FIELDS;
    const copies = ["f8889", ...(bagHas(bag, "f8889_spouse") ? ["f8889_spouse"] : [])];
    let totalDed = 0n;
    let totalDistTaxable = 0n;
    let totalDistTax = 0n;
    let totalRecaptureIncome = 0n;
    let totalRecaptureTax = 0n;
    for (const prefix of copies) {
      const l3 = read(prefix, F88.line3AnnualLimit);
      const l4 = read(prefix, F88.line4ArcherMsa);
      assertCents(`${label} ${prefix} line 5`, l3 - l4, read(prefix, F88.line5AdjustedLimit));
      const l6 = read(prefix, F88.line6DividedLimit);
      const l7 = read(prefix, F88.line7CatchUp);
      const l8 = read(prefix, F88.line8TotalLimit);
      assertCents(`${label} ${prefix} line 8`, l6 + l7, l8);
      const l11 = read(prefix, F88.line11TotalEmployerAndFunding);
      assertCents(`${label} ${prefix} line 11`, read(prefix, F88.line9EmployerContributions) + read(prefix, F88.line10QualifiedFunding), l11);
      const expected12 = l8 > l11 ? l8 - l11 : 0n;
      assertCents(`${label} ${prefix} line 12`, read(prefix, F88.line12NetLimit), expected12);
      const l14a = read(prefix, F88.line14aDistributions);
      const l14b = read(prefix, F88.line14bExcludedDistributions);
      const l14c = read(prefix, F88.line14cNetDistributions);
      assertCents(`${label} ${prefix} line 14c`, l14a - l14b, l14c);
      const l15 = read(prefix, F88.line15QualifiedMedical);
      const expected16 = l14c > l15 ? l14c - l15 : 0n;
      assertCents(`${label} ${prefix} line 16`, read(prefix, F88.line16TaxableDistributions), expected16);
      totalDed += read(prefix, F88.line13Deduction);
      totalDistTaxable += read(prefix, F88.line16TaxableDistributions);
      totalDistTax += read(prefix, F88.line17bAdditionalTax);
      const l20 = read(prefix, F88.line20TotalIncome);
      assertCents(`${label} ${prefix} line 20`, read(prefix, F88.line18LastMonthIncome) + read(prefix, F88.line19FundingIncome), l20);
      totalRecaptureIncome += l20;
      totalRecaptureTax += read(prefix, F88.line21AdditionalTax);
      checks += 7;
    }
    assertCents(`${label} f8889 -> engine deduction`, totalDed, exact(engine.hsa.deductionCents));
    if (bagHas(bag, "f1040s1")) {
      assertCents(`${label} f8889 -> f1040s1 line 13`, totalDed, read("f1040s1", SCHEDULE_1_FIELDS.line13HsaDeduction));
      assertCents(`${label} f8889 -> f1040s1 line 8f`, totalDistTaxable + totalRecaptureIncome, read("f1040s1", SCHEDULE_1_FIELDS.line8fForm8889));
      checks += 2;
    }
    if (bagHas(bag, "f1040s2")) {
      assertCents(`${label} f8889 -> f1040s2 line 17c`, totalDistTax, read("f1040s2", SCHEDULE_2_FIELDS.line17cHsaDistributionTax));
      assertCents(`${label} f8889 -> f1040s2 line 17d`, totalRecaptureTax, read("f1040s2", SCHEDULE_2_FIELDS.line17dHsaEligibilityTax));
      checks += 2;
    }
    checks++;
  }
  if (bagHas(bag, "f2210") && engine.form2210) {
    const F22 = FORM_2210_FIELDS;
    const f22 = engine.form2210;
    const l1 = read("f2210", F22.line1TaxAfterCredits);
    const l2 = read("f2210", F22.line2OtherTaxes);
    const l3 = read("f2210", F22.line3OtherPayments);
    const l4 = read("f2210", F22.line4CurrentYearTax);
    const l5 = read("f2210", F22.line5NinetyPercent);
    const l6 = read("f2210", F22.line6Withholding);
    const l7 = read("f2210", F22.line7TaxAfterWithholding);
    const l8 = read("f2210", F22.line8PriorYearThreshold);
    const l9 = read("f2210", F22.line9RequiredAnnualPayment);
    assertCents(`${label} f2210 line 1 -> 1040 line 22`, l1, read("f1040", FORM_1040_FIELDS.line22TaxAfterCredits));
    assertCents(`${label} f2210 line 2 -> 1040 line 23`, l2, read("f1040", FORM_1040_FIELDS.line23OtherTaxes));
    const refundableCredits = read("f1040", FORM_1040_FIELDS.line27aEarnedIncomeCredit) + read("f1040", FORM_1040_FIELDS.line28AdditionalChildTaxCredit)
      + read("f1040", FORM_1040_FIELDS.line29EducationCredit) + read("f1040", FORM_1040_FIELDS.line30RefundableAdoptionCredit)
      + exact(engine.netPremiumTaxCreditCents);
    assertCents(`${label} f2210 line 3 -> 1040 lines 27a-30 + Sch 3 line 9`, l3, refundableCredits);
    assertCents(`${label} f2210 line 4`, l1 + l2 > l3 ? l1 + l2 - l3 : 0n, l4);
    assertCents(`${label} f2210 engine line 4`, l4, exact(f22.currentYearTaxCents));
    assertCents(`${label} f2210 line 5`, statutoryRational(l4, 9n, 10n, wholeDollar), l5);
    assertCents(`${label} f2210 line 6 -> 1040 withholding`, l6, read("f1040", FORM_1040_FIELDS.line25dTotalWithholding) + read("f1040", FORM_1040_FIELDS.line31Schedule3Payments) - exact(engine.netPremiumTaxCreditCents));
    assertCents(`${label} f2210 line 7`, l4 > l6 ? l4 - l6 : 0n, l7);
    assertCents(`${label} f2210 line 8`, l8, exact(f22.priorYearThresholdCents));
    assertCents(`${label} f2210 line 9`, l5 < l8 ? l5 : l8, l9);
    assertCents(`${label} f2210 engine line 9`, l9, exact(f22.requiredAnnualPaymentCents));
    checks += 11;
    if (f22.installments) {
      for (let i = 0; i < 4; i++) {
        const inst = mustGet(f22.installments[i], "installment");
        const l10 = read("f2210", mustGet(F22.partThree.line10Required[i], "line 10"));
        const l11 = read("f2210", mustGet(F22.partThree.line11Paid[i], "line 11"));
        const l16 = read("f2210", mustGet(F22.partThree.line16CarryoverShortfall[i], "line 16"));
        const l17 = read("f2210", mustGet(F22.partThree.line17Underpayment[i], "line 17"));
        assertCents(`${label} f2210 col ${i} line 10`, l10, exact(inst.requiredCents));
        assertCents(`${label} f2210 col ${i} line 11`, l11, exact(inst.paidCents));
        assertCents(`${label} f2210 col ${i} underpayment`, l16 + l17, exact(inst.underpaymentCents));
        const line27 = mustGet(F22.scheduleAi.line27Installment[i], "line 27");
        if (input.form2210?.annualizedTaxCents && bag[`f2210.${line27}`] !== undefined) {
          assertCents(`${label} f2210 AI line 27 col ${i}`, read("f2210", line27), l10);
        }
        checks += 3;
      }
    }
    const estimatedPenaltyCents = f22.estimatedPenaltyCents ?? 0;
    if (estimatedPenaltyCents > 0) {
      assertCents(`${label} f2210 line 19`, read("f2210", F22.line19Penalty), exact(estimatedPenaltyCents));
      checks++;
    }
    if (checkboxes) {
      const expectedBoxE = !f22.deMinimisExempt && f22.boxETriggered;
      if (checkboxes[`f2210.${F22.boxE}`] !== expectedBoxE) {
        throw new Error(`${label} f2210 Box E checkbox ${checkboxes[`f2210.${F22.boxE}`]} !== ${expectedBoxE}`);
      }
      checks++;
    }
  }
  if (bagHas(bag, "f5329")) {
    const F53 = FORM_5329_FIELDS;
    const hsa2 = statutoryHsaSchedule2Amounts(input, engine, label);
    const copies = ["f5329", ...(bagHas(bag, "f5329_spouse") ? ["f5329_spouse"] : [])];
    let totalPart1Tax = 0n;
    let totalPart7Tax = 0n;
    for (const prefix of copies) {
      const l1 = read(prefix, F53.line1EarlyDistributions);
      const l2 = read(prefix, F53.line2ExcludedAmount);
      const l3 = read(prefix, F53.line3SubjectToTax);
      const l4 = read(prefix, F53.line4AdditionalTax);
      assertCents(`${label} ${prefix} line 3`, l1 - l2, l3);
      const l42 = read(prefix, F53.line42PriorYearExcess);
      const l43 = read(prefix, F53.line43UnusedLimit);
      const l44 = read(prefix, F53.line44HsaDistributions);
      const l45 = read(prefix, F53.line45TotalReductions);
      const l46 = read(prefix, F53.line46RemainingPriorExcess);
      const l47 = read(prefix, F53.line47CurrentYearExcess);
      const l48 = read(prefix, F53.line48TotalExcess);
      const l49 = read(prefix, F53.line49AdditionalTax);
      if (l42 > 0n) {
        assertCents(`${label} ${prefix} line 45`, l43 + l44, l45);
        assertCents(`${label} ${prefix} line 46`, l42 > l45 ? l42 - l45 : 0n, l46);
      }
      assertCents(`${label} ${prefix} line 48`, l46 + l47, l48);
      totalPart1Tax += l4;
      totalPart7Tax += l49;
      checks += 4;
    }
    assertCents(`${label} f5329 Part I -> engine early penalty`, totalPart1Tax, exact(engine.earlyDistributionPenaltyCents));
    assertCents(`${label} f5329 Part VII -> engine HSA excise`, totalPart7Tax, roundCents(hsa2.excessContributionExciseCents, wholeDollar));
    if (bagHas(bag, "f1040s2")) {
      assertCents(`${label} f5329 -> f1040s2 line 8`, totalPart1Tax + totalPart7Tax, read("f1040s2", SCHEDULE_2_FIELDS.line8AdditionalRetirementTax));
      checks++;
    }
    checks += 2;
  }
  const f1116Active = (basket: typeof engine.form1116) =>
    !!basket &&
    (basket.foreignTaxPaidCents > 0 || basket.priorCarryforwardCents > 0 || basket.carryforwardOutCents > 0);
  const f1116Passive = f1116Active(engine.form1116) ? engine.form1116 : undefined;
  const f1116General = f1116Active(engine.form1116General) ? engine.form1116General : undefined;
  const f1116Baskets = [
    ...(f1116Passive ? [{ prefix: "f1116", category: "passive" as const, form: f1116Passive }] : []),
    ...(f1116General
      ? [{ prefix: bagHas(bag, "f1116_general") ? "f1116_general" : "f1116", category: "general" as const, form: f1116General }]
      : []),
  ];
  if (f1116Baskets.length > 0 && bagHas(bag, "f1116")) {
    const F11 = FORM_1116_FIELDS;
    const partFourFields = [
      F11.line25Section951aCredit,
      F11.line26ForeignBranchCredit,
      F11.line27PassiveCredit,
      F11.line28GeneralCredit,
      F11.line32TotalCredits,
      F11.line33SmallerCredit,
      F11.line34BoycottReduction,
      F11.line35ForeignTaxCredit,
    ];
    let totalLine24 = 0n;
    for (const [index, basket] of f1116Baskets.entries()) {
      const prefix = basket.prefix;
      const f11 = basket.form;
      const l1a = read(prefix, F11.line1aTotal);
      assertCents(`${label} ${prefix} line 1a col A`, read(prefix, F11.line1aColA), l1a);
      assertCents(`${label} ${prefix} line 3c`, read(prefix, F11.line3aColA) + read(prefix, F11.line3bColA), read(prefix, F11.line3cColA));
      const l2 = read(prefix, F11.line2ColA);
      const l4a = read(prefix, F11.line4aColA);
      const l4b = read(prefix, F11.line4bColA);
      assertCents(`${label} ${prefix} engine line 4a`, l4a, exact(f11.line4aInterestCents));
      assertCents(`${label} ${prefix} engine line 4b`, l4b, exact(f11.line4bInterestCents));
      const l6 = read(prefix, F11.line6Total);
      assertCents(`${label} ${prefix} line 6`, l2 + read(prefix, F11.line3gColA) + l4a + l4b, l6);
      assertCents(
        `${label} ${prefix} engine line 6`,
        l6,
        exact(f11.relatedExpensesCents) + exact(f11.allocatedDeductionCents) + exact(f11.line4aInterestCents) + exact(f11.line4bInterestCents),
      );
      const l7 = read(prefix, F11.line7NetForeignIncome);
      assertCents(`${label} ${prefix} line 7`, l1a - l6, l7);
      assertCents(`${label} ${prefix} line 15`, read(prefix, F11.line15ForeignIncome), l7);
      const l17 = read(prefix, F11.line17NetForeignIncome);
      assertCents(`${label} ${prefix} line 17`, l17, l7 + read(prefix, F11.line16Adjustments));
      assertCents(`${label} ${prefix} engine line 17`, l17 > 0n ? l17 : 0n, exact(f11.netForeignPassiveIncomeCents));
      if (l17 > 0n) {
        const expected18 = exact(f11.qdcgAdjustmentApplied ? f11.adjustedWorldwideTaxableIncomeCents : f11.worldwideTaxableIncomeCents);
        assertCents(`${label} ${prefix} line 18`, read(prefix, F11.line18WorldwideTaxableIncome), expected18);
      }
      const l8 = read(prefix, F11.line8TotalForeignTaxes);
      assertCents(`${label} ${prefix} line 8`, l8, exact(f11.foreignTaxPaidCents));
      const l10 = read(prefix, F11.line10Carryover);
      assertCents(`${label} ${prefix} line 10`, l10, exact(f11.priorCarryforwardCents));
      const l11 = read(prefix, F11.line11TotalTaxes);
      assertCents(`${label} ${prefix} line 11`, l11, l8 + l10);
      const l14 = read(prefix, F11.line14AvailableTaxes);
      assertCents(`${label} ${prefix} line 14`, l14, l11);
      const l20 = read(prefix, F11.line20UsTax);
      assertCents(`${label} ${prefix} line 20 -> 1040 line 16`, l20, read("f1040", FORM_1040_FIELDS.line16Tax));
      const l23 = read(prefix, F11.line23TotalLimitation);
      assertCents(`${label} ${prefix} line 21->23`, read(prefix, F11.line21Limitation), l23);
      assertCents(`${label} ${prefix} engine line 23`, l23, exact(f11.limitationCents));
      const l24 = read(prefix, F11.line24PassiveCredit);
      assertCents(`${label} ${prefix} line 24`, l14 < l23 ? l14 : l23, l24);
      assertCents(`${label} ${prefix} engine line 24`, l24, exact(f11.allowedCreditCents));
      totalLine24 += l24;
      const partFourCategoryField = basket.category === "passive" ? F11.line27PassiveCredit : F11.line28GeneralCredit;
      assertCents(`${label} f1116 Part IV ${basket.category}`, read("f1116", partFourCategoryField), l24);
      if (index > 0) {
        for (const field of partFourFields) {
          const val = bag[`${prefix}.${field}`];
          if (val !== undefined && val.trim() !== "") {
            throw new Error(`${label} ${prefix} secondary copy populated Part IV field ${field}`);
          }
        }
      }
      if (checkboxes) {
        const categoryField = basket.category === "passive" ? F11.categoryPassive : F11.categoryGeneral;
        if (checkboxes[`${prefix}.${categoryField}`] !== true || checkboxes[`${prefix}.${F11.partTwoPaid}`] !== true) {
          throw new Error(`${label} ${prefix} checkboxes not set for ${basket.category}/paid`);
        }
      }
      checks += 19;
    }
    assertCents(`${label} f1116 line 32`, read("f1116", F11.line32TotalCredits), totalLine24);
    assertCents(`${label} f1116 line 35 -> engine FTC`, read("f1116", F11.line35ForeignTaxCredit), exact(engine.foreignTaxCreditCents));
    checks += 2;
  }
  if (bagHas(bag, "f8582")) {
    const F85 = FORM_8582_FIELDS;
    const l1a = read("f8582", F85.line1aActiveIncome);
    const l1b = read("f8582", F85.line1bActiveLoss);
    const l1c = read("f8582", F85.line1cActivePriorLoss);
    const l1d = read("f8582", F85.line1dActiveNet);
    const l2a = read("f8582", F85.line2aOtherIncome);
    const l2b = read("f8582", F85.line2bOtherLoss);
    const l2c = read("f8582", F85.line2cOtherPriorLoss);
    const l2d = read("f8582", F85.line2dOtherNet);
    const l3 = read("f8582", F85.line3CombinedNet);
    assertCents(`${label} f8582 line 1d`, l1a - l1b - l1c, l1d);
    assertCents(`${label} f8582 line 2d`, l2a - l2b - l2c, l2d);
    assertCents(`${label} f8582 line 3`, l1d + l2d, l3);
    const totalLosses = l1b + l1c + l2b + l2c;
    if (l3 < 0n) {
      const l9 = read("f8582", F85.line9SpecialAllowance);
      const l10 = read("f8582", F85.line10TotalIncome);
      const l11 = read("f8582", F85.line11TotalLossesAllowed);
      assertCents(`${label} f8582 line 10`, l1a + l2a, l10);
      assertCents(`${label} f8582 line 11`, l9 + l10, l11);
      assertCents(`${label} f8582 disallowed`, totalLosses - l11, exact(engine.passiveLossDisallowedCents));
      if (engine.form8582) {
        assertCents(`${label} f8582 engine special allowance`, l9, exact(engine.form8582.specialAllowanceCents));
      }
      checks += 4;
    } else {
      assertCents(`${label} f8582 zero disallowed`, 0n, exact(engine.passiveLossDisallowedCents));
      checks++;
    }
    checks += 3;
  }
  return checks;
}
