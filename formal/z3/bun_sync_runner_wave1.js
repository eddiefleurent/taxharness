// Focused boundary-assertion guards for Wave 1 Z3 replay slices.
// Each block runs only when its corresponding replay slice is non-empty.
import { calculateAdditionalMedicare } from "../../src/tax/additional-medicare.ts";
import {
  basisChangeCents,
  calculateEsppDisqualifyingAdjustment,
  effectiveWashSaleCents,
  esppBasisAdjustmentCents,
  form8949AdjustmentCode,
} from "../../src/tax/core/capital-adjustments.ts";
import { calculateForm2441, computeForm2441RatePercent } from "../../src/tax/core/form-2441.ts";
import { calculateForm8962, Form8962InputSchema } from "../../src/tax/core/form-8962.ts";
import { calculateEducatorExpenses, calculateStudentLoanInterest } from "../../src/tax/core/individual-adjustments.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  allocateProportionally,
  allocateProportionallyExact,
  roundRationalHalfUpToCents,
  roundRationalToWholeDollarsCents,
  roundToWholeDollarsCents,
  sumSafeCents,
} from "../../src/tax/core/money.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { schedule8812Exclusions, schedule8812UncollectedFicaAndRrtaCents } from "../../src/tax/dependent-credits-special.ts";
import { disabilityPensionEarnedIncomeCents, disabilityPensionReview } from "../../src/tax/disability-retirement.ts";
import { calculateNetInvestmentIncomeTax } from "../../src/tax/federal-other-taxes.ts";
import { basketVintages } from "../../src/tax/form-1116-vintages.ts";
import { calculateForm4952, investmentCapitalGains } from "../../src/tax/form-4952.ts";
import { calculateForm8396CurrentYear, finalizeForm8396Credit } from "../../src/tax/form-8396.ts";
import { mergeForm8863 } from "../../src/tax/form-8863-merge.ts";
import { allocateForm8949Lots, partitionForm8949 } from "../../src/tax/form-8949-allocation.ts";
import { form8949Box } from "../../src/tax/form-8949-boxes.ts";
import { calculateAdoptionCredit, calculateSaversCredit } from "../../src/tax/individual-credits.ts";
import { applyCapitalLossCarryforward } from "../../src/tax/schedule-d.ts";
import { calculateScheduleR } from "../../src/tax/schedule-r.ts";

function expectEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runWave1Checks(input) {
  const math = makeLineMath("cents");
  const p2025s = taxParamsFor(2025, "single");
  const p2025mfj = taxParamsFor(2025, "mfj");
  const p2025mfs = taxParamsFor(2025, "mfs");
  const p2025qss = taxParamsFor(2025, "mfj", true);
  const p2026s = taxParamsFor(2026, "single");
  const p2026mfj = taxParamsFor(2026, "mfj");

  if ((input.extraForms?.form8959?.length ?? 0) > 0) {
    const oneCentWh = calculateAdditionalMedicare(
      [{ id: "w1", employer: "S", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0, box6MedicareWithheldCents: 1 }],
      0,
      p2025s,
      math,
    );
    expectEq(oneCentWh.additionalMedicareWithheldCents, 1, "form8959 1-cent withheld");
  }

  if ((input.carry?.length ?? 0) > 0) {
    const row = {
      combinedCapitalGainLossCents: -400_000,
      allowableCapitalGainLossCents: -300_000,
      netShortTermGainLossCents: -500_000,
      netLongTermGainLossCents: 100_000,
      capitalLossCarryforwardCents: 0,
      shortTermCapitalLossCarryforwardCents: 0,
      longTermCapitalLossCarryforwardCents: 0,
    };
    applyCapitalLossCarryforward(row, 1_000_000);
    expectEq(row.shortTermCapitalLossCarryforwardCents, 100_000, "schedule-d stCarry with ltGain");
  }

  if ((input.extraForms?.form8949?.length ?? 0) > 0) {
    const esppOne = calculateEsppDisqualifyingAdjustment(101, 100);
    expectEq(esppOne.adjustmentCents, -1, "espp 1-cent adj");
    expectEq(esppOne.adjustmentCode, "B", "espp 1-cent code");
    const baseLot = {
      id: "l1",
      description: "S",
      term: "short",
      proceedsCents: 100,
      costBasisCents: 200,
      washSaleDisallowedCents: 0,
      esppOrdinaryIncomeCents: 0,
    };
    expectEq(basisChangeCents({ ...baseLot, esppOrdinaryIncomeCents: undefined }), 0, "basisChangeCents undef espp/washBasis");
    expectEq(esppBasisAdjustmentCents({ ...baseLot, esppOrdinaryIncomeCents: 1 }), -1, "esppBasisAdjustmentCents 1-cent");
    expectEq(esppBasisAdjustmentCents(baseLot), 0, "esppBasisAdjustmentCents zero");
    expectEq(
      effectiveWashSaleCents({ ...baseLot, adjustmentCode: "W", adjustmentCents: 0 }),
      0,
      "effectiveWashSaleCents explicit W zero",
    );
    expectEq(
      effectiveWashSaleCents({ ...baseLot, washSaleDisallowedCents: 1 }),
      1,
      "effectiveWashSaleCents 1-cent raw",
    );
    expectEq(
      effectiveWashSaleCents({ ...baseLot, proceedsCents: 199, costBasisCents: 200, washSaleDisallowedCents: 10 }),
      1,
      "effectiveWashSaleCents 1-cent economicLoss",
    );
    expectEq(
      form8949AdjustmentCode({ ...baseLot, washSaleDisallowedCents: 1 }),
      "W",
      "form8949AdjustmentCode 1-cent wash",
    );
  }

  if ((input.extraForms?.form8960?.length ?? 0) > 0) {
    const baseInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleEProperties: [{ id: "p0", description: "P", netIncomeOrLossCents: 10_000, selfRentalRecharacterization: true }],
      passiveActivities: [{ id: "pa0", name: "PA", currentIncomeOrLossCents: 500, section162RentalBusiness: true }],
      k1s: [
        { id: "k0", entityName: "K", entityType: "P", nonpassiveSection1231GainCents: 500_000 },
        { id: "k1", entityName: "K1", entityType: "P" },
      ],
      form4797Section1231GainCents: 100_000,
      form1099Miscs: [
        { id: "m1", payer: "P", owner: "spouse", box8SubstitutePaymentsCents: 20_000, subjectToSeTax: false },
        { id: "m2", payer: "P", owner: "primary", box8SubstitutePaymentsCents: 10_000, subjectToSeTax: false },
      ],
    });
    const r1 = calculateNetInvestmentIncomeTax(baseInput, p2025s, math, {
      agiCents: 20_000_000,
      taxableInterestCents: 50_000,
      ordinaryDividendsCents: 0,
      allowableCapitalGainLossCents: 500_000,
      scheduleEOrdinaryIncomeCents: 10_000,
      form8582: {
        activities: [
          { sourceKind: "schedule_e_property", sourceIndex: undefined, treatedAsNonPassive: true, netScheduleECents: 1 },
          { sourceKind: "schedule_e_property", sourceIndex: 0, treatedAsNonPassive: true, netScheduleECents: 1 },
          { sourceKind: "k1", sourceIndex: 0, treatedAsNonPassive: true, netScheduleECents: 500 },
          { sourceKind: "oil_gas_working_interest", sourceIndex: 0, treatedAsNonPassive: true, netScheduleECents: 500 },
          { sourceKind: "passive_activity", sourceIndex: 0, treatedAsNonPassive: false, netScheduleECents: 500 },
        ],
      },
    });
    expectEq(r1.rentalAdjustmentCents, -1, "niit self-rental 1-cent & k1/oil_gas/undef sourceIndex");
    expectEq(r1.propertyGainAdjustmentCents, -100_000, "niit excludedPropertyGain min");
    expectEq(r1.otherInvestmentIncomeCents, 10_000, "niit single excludes spouse 1099-MISC");
    expectEq(r1.investmentInterestCents, 0, "niit undef investmentInterest");
    expectEq(r1.niitAllocableStateTaxCents, 0, "niit undef allocableStateTax");
    expectEq(r1.excessMagiCents, 0, "niit excessMagi at threshold");

    const r2 = calculateNetInvestmentIncomeTax(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        k1s: [{ id: "k0", entityName: "K", entityType: "P", nonpassiveSection1231GainCents: 1 }],
        form4797Section1231GainCents: 1,
      }),
      p2025s,
      math,
      {
        agiCents: 20_000_000,
        taxableInterestCents: 0,
        ordinaryDividendsCents: 0,
        allowableCapitalGainLossCents: 1,
        scheduleEOrdinaryIncomeCents: 0,
      },
    );
    expectEq(r2.propertyGainAdjustmentCents, -1, "niit 1-cent propertyGainAdjustment");
    const r3 = calculateNetInvestmentIncomeTax(
      TaxReturnInputSchema.parse({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        k1s: [{ id: "k0", entityName: "K", entityType: "P" }],
        form4797Section1231GainCents: 100,
      }),
      p2026s,
      math,
      {
        agiCents: 20_000_000,
        taxableInterestCents: 0,
        ordinaryDividendsCents: 0,
        allowableCapitalGainLossCents: 0,
        scheduleEOrdinaryIncomeCents: 0,
        investmentInterestCents: 1_000,
        itemizedAfterSection68Cents: 0,
      },
    );
    expectEq(r3.propertyGainAdjustmentCents, 0, "niit zero propertyGainAdjustment");
    expectEq(r3.netInvestmentIncomeCents, 0, "niit zero netInvestmentIncomeCents");
    expectEq(r3.investmentInterestCents, 0, "niit itemizedAfterSection68 limits investmentInterest");
    const r4 = calculateNetInvestmentIncomeTax(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        k1s: [{ id: "k0", entityName: "K", entityType: "P" }],
        form4797Section1231GainCents: 100,
      }),
      p2025s,
      math,
      {
        agiCents: 20_000_000,
        taxableInterestCents: 0,
        ordinaryDividendsCents: 0,
        allowableCapitalGainLossCents: 100,
        scheduleEOrdinaryIncomeCents: 0,
      },
    );
    expectEq(r4.propertyGainAdjustmentCents, 0, "niit undef nonpassiveSection1231GainCents");
    const r5 = calculateNetInvestmentIncomeTax(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        k1s: [{ id: "k0", entityName: "K", entityType: "P", nonpassiveSection1231GainCents: 100 }],
        form4797Section1231GainCents: 100,
      }),
      p2025s,
      math,
      {
        agiCents: 20_000_000,
        taxableInterestCents: 0,
        ordinaryDividendsCents: 0,
        allowableCapitalGainLossCents: 0,
        scheduleEOrdinaryIncomeCents: 0,
      },
    );
    expectEq(r5.propertyGainAdjustmentCents, 0, "niit zero allowableCapGain caps excludedPropertyGain");
  }

  if ((input.extraForms?.form8880?.length ?? 0) > 0) {
    const baseContributor = { contributionsCents: 0, distributionsCents: 0, ineligible: false };
    const ableEligible = calculateSaversCredit(
      {
        primary: {
          ...baseContributor,
          contributionsCents: 100_000,
          distributionsCents: 50_000,
          ableContributionsCents: 200_000,
          ableDesignatedBeneficiary: true,
          ableEmployerPlanParticipant: false,
          ableToWorkEarnedIncomeCents: 500_000,
        },
        spouse: {
          ...baseContributor,
          ableContributionsCents: 1,
          ableDesignatedBeneficiary: true,
          ableEmployerPlanParticipant: true,
          ableToWorkEarnedIncomeCents: 500_000,
        },
      },
      p2025mfj,
      2_000_000,
      500_000,
      math,
    );
    expectEq(ableEligible.primaryAbleEligibleCents, 200_000, "savers primary ABLE eligible");
    expectEq(ableEligible.primaryAbleCapCents, 1_900_000 + 500_000, "savers primary ABLE cap with ableToWork");
    expectEq(ableEligible.primaryContributionBaseCents, 200_000, "savers primary ABLE contribution base capped at 2000");
    expectEq(ableEligible.spouseAbleEligibleCents, 1, "savers spouse ABLE 1-cent eligible");
    expectEq(ableEligible.spouseAbleCapCents, 1_900_000, "savers spouse ABLE employerPlanParticipant=true");
    expectEq(ableEligible.spouseContributionBaseCents, 1, "savers spouse ABLE 1-cent base");

    const ableExcess = calculateSaversCredit(
      {
        primary: {
          ...baseContributor,
          ableContributionsCents: 5_000_000,
          ableDesignatedBeneficiary: true,
          ableEmployerPlanParticipant: false,
          ableToWorkEarnedIncomeCents: 5_000_000,
        },
        spouse: { ...baseContributor, ableContributionsCents: 1, ableDesignatedBeneficiary: false },
      },
      p2025mfj,
      2_000_000,
      500_000,
      math,
    );
    expectEq(ableExcess.primaryAbleCapCents, 1_900_000 + 1_506_000, "savers ABLE to Work capped at poverty line");
    expectEq(ableExcess.primaryAbleEligibleCents, 1_900_000 + 1_506_000, "savers ABLE eligible capped at capCents");
    expectEq(ableExcess.primaryAbleExcessCents, 5_000_000 - (1_900_000 + 1_506_000), "savers ABLE excess");
    expectEq(ableExcess.spouseAbleEligibleCents, 0, "savers non-beneficiary ABLE eligible=0");
    expectEq(ableExcess.spouseAbleExcessCents, 1, "savers non-beneficiary ABLE 1-cent excess");

    const ableNonBenefPrimary = calculateSaversCredit(
      {
        primary: { ...baseContributor, ableContributionsCents: 1, ableDesignatedBeneficiary: false },
        spouse: { ...baseContributor, ineligible: true, ableContributionsCents: 100_000, ableDesignatedBeneficiary: true },
      },
      p2025mfj,
      2_000_000,
      -100,
      math,
    );
    expectEq(ableNonBenefPrimary.primaryAbleExcessCents, 1, "savers primary non-beneficiary 1-cent excess");
    expectEq(ableNonBenefPrimary.primaryAbleCapCents, 0, "savers primary non-beneficiary cap=0");
    expectEq(ableNonBenefPrimary.spouseAbleEligibleCents, undefined, "savers ineligible spouse no ABLE");
    expectEq(ableNonBenefPrimary.taxLimitCents, 0, "savers negative taxLimit clamped to 0");

    const ableZeroAndSingle = calculateSaversCredit(
      {
        primary: { ...baseContributor, distributionsCents: 500_000, ableContributionsCents: 1, ableDesignatedBeneficiary: true, ableEmployerPlanParticipant: false },
        spouse: { ...baseContributor, ableContributionsCents: 100, ableDesignatedBeneficiary: true },
      },
      p2025s,
      2_000_000,
      100_000,
      math,
    );
    expectEq(ableZeroAndSingle.primaryContributionBaseCents, 0, "savers ABLE net clamped at 0");
    expectEq(ableZeroAndSingle.primaryAbleEligibleCents, 1, "savers primary ABLE 1-cent eligible");
    expectEq(ableZeroAndSingle.primaryAbleCapCents, 1_900_000, "savers primary ABLE undef ableToWorkEarnedIncomeCents");
    expectEq(ableZeroAndSingle.spouseAbleEligibleCents, undefined, "savers single ignores spouse ABLE");

    const ableZeroEntered = calculateSaversCredit(
      { primary: { ...baseContributor, ableContributionsCents: 0, ableDesignatedBeneficiary: true } },
      p2025s,
      2_000_000,
      100_000,
      math,
    );
    expectEq(ableZeroEntered.primaryAbleEligibleCents, undefined, "savers ABLE entered=0");
    const ableNoPrimary = calculateSaversCredit({}, p2025s, 2_000_000, 100_000, math);
    expectEq(ableNoPrimary.primaryAbleEligibleCents, undefined, "savers no primary");
  }

  if ((input.extraForms?.form8839?.length ?? 0) > 0) {
    const adopt1 = calculateAdoptionCredit(
      {
        carryforwards: [
          { originYear: 2024, amountCents: 1, fromPriorJointReturn: true },
          { originYear: 2020, amountCents: 500, fromPriorJointReturn: true },
          { originYear: 2021, amountCents: 500, fromPriorJointReturn: true },
          { originYear: 2025, amountCents: 0, fromPriorJointReturn: true },
        ],
        children: [
          { id: "c1", qualifiedExpensesCents: 1, priorYearExpensesCents: 0, specialNeedsFinalized: false },
          { id: "c2", qualifiedExpensesCents: 10_000, priorYearExpensesCents: 2_000_000, specialNeedsFinalized: false },
        ],
      },
      p2025s,
      5_000_000,
      -50,
      math,
    );
    expectEq(adopt1.taxLimitCents, 0, "adoption negative taxLimit clamped to 0");
    expectEq(adopt1.invalidCarryforwards.length, 0, "adoption zero-amount bucket filtered out");
    expectEq(adopt1.children[1].tentativeCreditCents, 0, "adoption priorYearExpenses >= maxCredit clamped to 0");
    expectEq(adopt1.carryforwardsOut.map((b) => b.originYear).join(","), "2021,2024", "adoption 5-year carryable boundary");
    expectEq(adopt1.lapsedCarryforwardCents, 500, "adoption 2020 lapses in 2025");

    const adoptMfsExp = calculateAdoptionCredit(
      {
        carryforwards: [],
        children: [{ id: "c1", qualifiedExpensesCents: 1, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
      },
      p2025mfs,
      5_000_000,
      100_000,
      math,
    );
    expectEq(adoptMfsExp.disallowedReason, "married_filing_separately", "adoption MFS 1-cent expense disallowed");

    const adoptMfsZero = calculateAdoptionCredit(
      {
        carryforwards: [],
        children: [{ id: "c1", qualifiedExpensesCents: 0, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
      },
      p2025mfs,
      5_000_000,
      100_000,
      math,
    );
    expectEq(adoptMfsZero.disallowedReason, undefined, "adoption MFS zero expense no disallowedReason");

    const adoptMfsSpecial = calculateAdoptionCredit(
      {
        carryforwards: [],
        children: [{ id: "c1", qualifiedExpensesCents: 0, priorYearExpensesCents: 0, specialNeedsFinalized: true }],
      },
      p2025mfs,
      5_000_000,
      100_000,
      math,
    );
    expectEq(adoptMfsSpecial.disallowedReason, "married_filing_separately", "adoption MFS specialNeeds disallowed");

    const adoptCurRem = calculateAdoptionCredit(
      {
        carryforwards: [],
        children: [{ id: "c1", qualifiedExpensesCents: 500_001, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
      },
      p2025s,
      5_000_000,
      0,
      math,
    );
    expectEq(adoptCurRem.carryforwardOutCents, 1, "adoption 1-cent currentRemaining carried out");
  }

  if ((input.extraForms?.form8962?.length ?? 0) > 0) {
    // 1. MFS warning with cap vs uncapped (2026)
    const mfs2025 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 500_000 },
      }),
      p2025mfs,
      3_000_000,
      0,
      math,
    );
    expectEq(mfs2025.warnings.length, 1, "form8962 MFS 2025 warning count");
    expectEq(mfs2025.warnings[0].message.includes("Table 5 repayment limitation"), true, "form8962 MFS 2025 capped msg");
    const mfs2026 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 500_000 },
      }),
      taxParamsFor(2026, "mfs"),
      3_000_000,
      0,
      math,
    );
    expectEq(mfs2026.warnings[0].message.includes("no Table 5 repayment cap"), true, "form8962 MFS 2026 uncapped msg");

    // 2. Eligibility boundaries: fplPercent === 100, fplPercent === 99 with aptc=0 vs aptc=1, negative income, slcsp=1, annual assistanceCents
    const fpl100 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 1, aptcCents: 0 },
      }),
      p2025s,
      1_506_000,
      0,
      math,
    );
    expectEq(fpl100.result.eligible, true, "form8962 fpl=100 eligible");
    expectEq(fpl100.result.totalPtcCents, 1, "form8962 slcsp=1 ptc=1");
    expectEq(fpl100.result.months[0].assistanceCents, 1, "form8962 annual assistanceCents");

    const fpl99NoAptc = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 0 },
      }),
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(fpl99NoAptc.result.eligible, false, "form8962 fpl=99 aptc=0 ineligible");

    const fpl99OneAptc = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 10_000, slcspCents: 10_000, aptcCents: 1 }],
      }),
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(fpl99OneAptc.result.eligible, true, "form8962 fpl=99 1-month aptc=1 eligible");
    const fpl99HighIncome = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 10_000, slcspCents: 10_000, aptcCents: 10_000 },
      }),
      p2025s,
      20_000_000,
      0,
      math,
    );
    expectEq(fpl99HighIncome.result.months[0].assistanceCents, 0, "form8962 annual assistance clamped at 0");

    const negIncome = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 100_000 },
      }),
      p2025s,
      -500_000,
      0,
      math,
    );
    expectEq(negIncome.result.annualContributionCents, 0, "form8962 negative income annualContribution=0");

    // 3. No annual & no months (exercises initial zero totals & annual?.aptcCents ?? 0)
    const emptyForm = calculateForm8962(
      Form8962InputSchema.parse({ familySize: 1, region: "contiguous" }),
      p2025s,
      3_000_000,
      0,
      math,
    );
    expectEq(emptyForm.result.totalEnrollmentPremiumsCents, 0, "form8962 empty enrollment");
    expectEq(emptyForm.result.totalSlcspCents, 0, "form8962 empty slcsp");
    expectEq(emptyForm.result.totalPtcCents, 0, "form8962 empty ptc");
    expectEq(emptyForm.result.totalAptcCents, 0, "form8962 empty aptc");

    // 4. Part IV sharedPolicyAllocations + duplicate month warning
    const part4 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        months: [
          { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 50_000 },
          { enrollmentPremiumsCents: 200_000, slcspCents: 200_000, aptcCents: 50_000 },
        ],
        sharedPolicyAllocations: [
          { month: 1, taxpayerAllocationBps: 5_000 },
          { month: 1, taxpayerAllocationBps: 5_000 },
        ],
      }),
      p2025s,
      2_000_000,
      0,
      math,
    );
    expectEq(part4.warnings.some((w) => w.code === "FORM_8962_SHARED_ALLOCATION_DUPLICATE_MONTH"), true, "form8962 dup alloc warn");
    expectEq(part4.result.totalEnrollmentPremiumsCents, 250_000, "form8962 part4 50% month 1 only");
    expectEq(part4.result.sharedPolicyAllocationApplied, true, "form8962 part4 flag");

    // 5. Part V alternativeMarriageYear (MFJ vs QSS vs Single, pre-marriage vs post-marriage, contributionForIncome boundaries)
    const part5Input = Form8962InputSchema.parse({
      familySize: 2,
      region: "contiguous",
      months: [
        { enrollmentPremiumsCents: 60_000, slcspCents: 120_000, aptcCents: 55_000 },
        { enrollmentPremiumsCents: 60_000, slcspCents: 120_000, aptcCents: 55_000 },
      ],
      alternativeMarriageYear: {
        marriageMonth: 2,
        taxpayerPreMarriageMagiCents: 3_000_000,
        taxpayerPreMarriageFamilySize: 2,
        spousePreMarriageMagiCents: 2_000_000,
        spousePreMarriageFamilySize: 1,
      },
    });
    const part5Mfj = calculateForm8962(part5Input, p2025mfj, 12_000_000, 0, math);
    expectEq(part5Mfj.result.alternativeMarriageYearUsed, true, "form8962 part5 MFJ used");
    expectEq(part5Mfj.result.months[0].assistanceCents, 35_000, "form8962 part5 m0 effectivePtc===enroll uses standardAssistance");
    expectEq(part5Mfj.result.months[0].contributionCents, part5Mfj.result.monthlyContributionCents, "form8962 part5 m0 standard contribution");
    expectEq(part5Mfj.result.totalPtcCents, part5Mfj.result.alternativeMarriageYearPtcCents, "form8962 part5 totalPtc");
    const part5Qss = calculateForm8962(part5Input, p2025qss, 12_000_000, 0, math);
    expectEq(part5Qss.result.alternativeMarriageYearUsed, undefined, "form8962 part5 QSS ineligible");
    const part5Single = calculateForm8962(part5Input, p2025s, 12_000_000, 0, math);
    expectEq(part5Single.result.alternativeMarriageYearUsed, undefined, "form8962 part5 Single ineligible");

    const part5LowPtc = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [
          { enrollmentPremiumsCents: 100_000, slcspCents: 120_000, aptcCents: 90_000 },
          { enrollmentPremiumsCents: 100_000, slcspCents: 120_000, aptcCents: 90_000 },
        ],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 10_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      20_000_000,
      0,
      math,
    );
    expectEq(part5LowPtc.result.alternativeMarriageYearUsed, true, "form8962 part5 lowPtc used");
    expectEq(part5LowPtc.result.alternativeMarriageYearPtcCents, 50_000, "form8962 part5 half-enroll exact");
    expectEq(part5LowPtc.result.months[0].assistanceCents, 50_000, "form8962 part5 m0 assistance=effectivePtc");
    expectEq(part5LowPtc.result.months[0].contributionCents, 70_000, "form8962 part5 m0 contribution=slcsp-assistance");
    expectEq(part5LowPtc.result.months[1].assistanceCents, 0, "form8962 part5 m1 standardAssistance=0");

    // Part V where alternativeMarriageYearPtcCents > totalAptcCents (exercises Math.min(altPtc, totalAptc))
    const part5Capped = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 50_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 1_506_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      12_000_000,
      0,
      math,
    );
    expectEq(part5Capped.result.totalPtcCents, 50_000, "form8962 part5 capped at totalAptc");

    // Part V contributionForIncome edge cases: 2026 > 400% FPL (bps === null), 99% FPL, 100% FPL, negative income, exact 400% FPL
    const part5Edges = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 200_000, slcspCents: 200_000, aptcCents: 90_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 6_260_001,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 3_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2026mfj,
      15_000_000,
      0,
      math,
    );
    expectEq(part5Edges.result.alternativeMarriageYearUsed, true, "form8962 part5 2026 cliff taxpayer + eligible spouse");
    expectEq(part5Edges.result.alternativeMarriageYearPtcCents, 84_575, "form8962 part5 2026 cliff exact ptc");

    // Empty months array with annual present (kills months.length > 0 -> >= 0), and 99% FPL with no annual/months (kills annual?.aptcCents ?? 0 -> 1)
    const emptyMonthsWithAnnual = calculateForm8962(
      {
        ...Form8962InputSchema.parse({
          familySize: 1,
          region: "contiguous",
          annual: { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 10_000 },
        }),
        months: [],
      },
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(emptyMonthsWithAnnual.result.eligible, true, "form8962 empty months falls back to annual aptc");
    expectEq(emptyMonthsWithAnnual.result.totalPtcCents, 100_000, "form8962 empty months falls back to annual ptc");

    const fpl99NoData = calculateForm8962(
      Form8962InputSchema.parse({ familySize: 1, region: "contiguous" }),
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(fpl99NoData.result.eligible, false, "form8962 99% fpl no annual/months ineligible");

    const nonPartVLowSlcsp = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 10_000, aptcCents: 0 }],
      }),
      p2025s,
      20_000_000,
      0,
      math,
    );
    expectEq(nonPartVLowSlcsp.result.months[0].assistanceCents, 0, "form8962 non-PartV standardAssistance=0");
    expectEq(nonPartVLowSlcsp.result.months[0].contributionCents, nonPartVLowSlcsp.result.monthlyContributionCents, "form8962 non-PartV contribution");

    const part5EqEnrollLowSlcsp = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 10_000, slcspCents: 50_000, aptcCents: 9_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 1_506_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      20_000_000,
      0,
      math,
    );
    expectEq(part5EqEnrollLowSlcsp.result.alternativeMarriageYearUsed, true, "form8962 part5 eqEnroll used");
    expectEq(part5EqEnrollLowSlcsp.result.months[0].contributionCents, part5EqEnrollLowSlcsp.result.monthlyContributionCents, "form8962 part5 eqEnroll keeps monthlyContribution");

    const part5ZeroContrib = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 50_000, aptcCents: 40_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 1_506_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      20_000_000,
      0,
      math,
    );
    expectEq(part5ZeroContrib.result.months[0].contributionCents, 0, "form8962 part5 slcsp===assistance gives 0 contribution");

    const part5Sub100Input = Form8962InputSchema.parse({
      familySize: 2,
      region: "contiguous",
      months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 90_000 }],
      alternativeMarriageYear: {
        marriageMonth: 2,
        taxpayerPreMarriageMagiCents: 0,
        taxpayerPreMarriageFamilySize: 1,
        spousePreMarriageMagiCents: 1_564_999,
        spousePreMarriageFamilySize: 1,
      },
    });
    const part5Sub100 = calculateForm8962(
      { ...part5Sub100Input, alternativeMarriageYear: { ...part5Sub100Input.alternativeMarriageYear, taxpayerPreMarriageMagiCents: -100 } },
      p2026mfj,
      15_000_000,
      0,
      math,
    );
    expectEq(part5Sub100.result.alternativeMarriageYearPtcCents, 0, "form8962 part5 <100% FPL both ineligible");

    const part5Exact400 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 200_000, slcspCents: 200_000, aptcCents: 90_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 6_260_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 6_260_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2026mfj,
      15_000_000,
      0,
      math,
    );
    expectEq(part5Exact400.result.alternativeMarriageYearPtcCents > 0, true, "form8962 part5 exact 400% FPL eligible in 2026");

    // Part V where totalPtcCents === totalAptcCents (alternativeMarriageYearUsed must remain false)
    const part5NoExcess = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 15_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 2_000_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 2_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      12_000_000,
      0,
      math,
    );
    expectEq(part5NoExcess.result.alternativeMarriageYearUsed, false, "form8962 part5 totalPtc===totalAptc");

    // Part V where alternativeMarriageYearPtcCents === totalPtcCents (not strictly greater)
    const part5NotBetter = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 90_000 }],
        alternativeMarriageYear: {
          marriageMonth: 1,
          taxpayerPreMarriageMagiCents: 2_000_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 2_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      12_000_000,
      0,
      math,
    );
    expectEq(part5NotBetter.result.alternativeMarriageYearUsed, false, "form8962 part5 not better when marriageMonth=1");
  }

  // Batch B: core/params.ts (QSS overrides)
  if ((input.worksheets?.dependent?.length ?? 0) > 0) {
    expectEq(p2025qss.federal.dependentCreditsPhaseoutThresholdCents, 20_000_000, "params QSS dependentCreditsPhaseoutThreshold");
    expectEq(p2025qss.federal.directForeignTaxCreditCapCents, 30_000, "params QSS directForeignTaxCreditCap");

    // Batch B: dependent-credits-special.ts
    const exNone = schedule8812Exclusions({ dependents: [] }, math, 0);
    expectEq(exNone.hasStructuredInputs, false, "sch8812Excl none");
    expectEq(schedule8812Exclusions({ dependents: [], puertoRicoExcludedIncomeCents: 0 }, math, 0).hasStructuredInputs, true, "sch8812Excl PR");
    expectEq(schedule8812Exclusions({ dependents: [], form2555ExclusionCents: 0 }, math, 0).hasStructuredInputs, true, "sch8812Excl 2555");
    expectEq(schedule8812Exclusions({ dependents: [], form4563ExclusionCents: 0 }, math, 0).hasStructuredInputs, true, "sch8812Excl 4563");
    const exAddBack = schedule8812Exclusions({ dependents: [], form2555ExclusionCents: 100 }, math, 1);
    expectEq(exAddBack.line2bCents, 100, "sch8812Excl max(100, 1)");
    expectEq(schedule8812Exclusions({ dependents: [] }, math, 1).hasStructuredInputs, true, "sch8812Excl addBack=1");
    expectEq(schedule8812UncollectedFicaAndRrtaCents([], math).rrtaTier1TaxCents, 0, "sch8812Uncollected empty");
  }

  // Batch B: core/money.ts
  if ((input.tapers?.length ?? 0) > 0) {
    expectEq(sumSafeCents([]), 0, "money sumSafeCents empty");
    expectEq(roundRationalHalfUpToCents(-3n, 2n), -2, "money roundHalfUp negative");
    expectEq(roundRationalHalfUpToCents(1n, 10n), 0, "money roundHalfUp +0");
    expectEq(roundRationalHalfUpToCents(-1n, 10n), 0, "money roundHalfUp -0");
    expectEq(roundRationalToWholeDollarsCents(-150n, 1n), -200, "money roundWholeDollars negative");
    expectEq(roundRationalToWholeDollarsCents(10n, 1n), 0, "money roundWholeDollars +0");
    expectEq(roundRationalToWholeDollarsCents(-10n, 1n), 0, "money roundWholeDollars -0");
    expectEq(roundToWholeDollarsCents(50), 100, "money roundToWholeDollarsCents 50");
    expectEq(Object.is(roundRationalHalfUpToCents(-1n, 10n), 0), true, "money safeCentsFromBigInt 0n negative is +0");
    expectEq(JSON.stringify(allocateProportionally(0, [10, 20], roundRationalHalfUpToCents)), "[0,0]", "money allocProp total=0");
    expectEq(JSON.stringify(allocateProportionally(1, [0, 0], roundRationalHalfUpToCents)), "[0,0]", "money allocProp weight=0");
    expectEq(JSON.stringify(allocateProportionally(1, [1, 0], roundRationalHalfUpToCents)), "[1,0]", "money allocProp 1 into [1,0]");
    expectEq(JSON.stringify(allocateProportionally(100, [1, 1], roundRationalHalfUpToCents)), "[1,1]", "money allocProp capped by weight");
    expectEq(JSON.stringify(allocateProportionally(2, [2, 2], roundRationalHalfUpToCents)), "[1,1]", "money allocProp 2 into [2,2] kills cumWeight=1");
    expectEq(JSON.stringify(allocateProportionally(5, [10, 0, 10], roundRationalHalfUpToCents)), "[3,0,2]", "money allocProp zero middle weight");
    expectEq(JSON.stringify(allocateProportionallyExact(10, [5, 5], roundRationalHalfUpToCents)), "[5,5]", "money allocPropExact rem=0");
    expectEq(JSON.stringify(allocateProportionallyExact(10, [1, 1], roundRationalToWholeDollarsCents)), "[0,10]", "money allocPropExact rem!=0 last index");
    expectEq(JSON.stringify(allocateProportionallyExact(10, [1, 0], roundRationalToWholeDollarsCents)), "[10,0]", "money allocPropExact rem!=0 skips trailing 0 weight");
    expectEq(JSON.stringify(allocateProportionallyExact(1, [1, 0], roundRationalToWholeDollarsCents)), "[1,0]", "money allocPropExact 1-cent weight at index 0");
  }

  // Batch B: core/individual-adjustments.ts, form-8396.ts, schedule-r.ts
  if ((input.extraForms?.creditWaterfall?.length ?? 0) > 0) {
    // individual-adjustments.ts
    const edSingle = calculateEducatorExpenses(
      { primaryEligibleEducator: true, primaryExpensesCents: 100_000, spouseEligibleEducator: true, spouseExpensesCents: 100_000 },
      p2025s,
      math,
    );
    expectEq(edSingle.primaryDeductionCents, 30_000, "educator single capped");
    expectEq(edSingle.spouseDeductionCents, 0, "educator single ignores spouse");
    const edInelig = calculateEducatorExpenses(
      { primaryEligibleEducator: false, primaryExpensesCents: 10_000, spouseEligibleEducator: true, spouseExpensesCents: 10_000 },
      p2025mfj,
      math,
    );
    expectEq(edInelig.primaryDeductionCents, 0, "educator primary ineligible");
    expectEq(edInelig.spouseDeductionCents, 10_000, "educator mfj spouse");
    const sliMfs = calculateStudentLoanInterest({ interestPaidCents: 100_000, disqualified: false }, p2025mfs, 5_000_000, math);
    expectEq(sliMfs.disallowedReason, "married_filing_separately", "sli mfs");
    expectEq(sliMfs.phaseoutStartCents, 0, "sli mfs start=0");
    expectEq(sliMfs.phaseoutEndCents, 0, "sli mfs end=0");
    expectEq(sliMfs.phaseoutReductionCents, 0, "sli mfs red=0");
    expectEq(sliMfs.deductionCents, 0, "sli mfs ded=0");
    const sliDisq = calculateStudentLoanInterest({ interestPaidCents: 100_000, disqualified: true }, p2025s, 5_000_000, math);
    expectEq(sliDisq.disallowedReason, "disqualified", "sli disqualified");
    expectEq(sliDisq.phaseoutReductionCents, 0, "sli disq red=0");
    expectEq(sliDisq.deductionCents, 0, "sli disq ded=0");
    const sliFull = calculateStudentLoanInterest({ interestPaidCents: 500_000, disqualified: false }, p2025s, 20_000_000, math);
    expectEq(sliFull.deductionCents, 0, "sli phased out to 0");
    expectEq(sliFull.phaseoutReductionCents, 250_000, "sli capped at 2500");

    // form-8396.ts
    const f8396Zero = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 0, certificateCreditRatePercent: 20, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396Zero.rawCurrentYearCreditCents, 0, "f8396 zero interest");
    expectEq(f8396Zero.highRateCapApplied, false, "f8396 rate=20 not high-rate");
    const f8396Rate0 = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 100_000, certificateCreditRatePercent: 0, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396Rate0.rawCurrentYearCreditCents, 0, "f8396 zero rate");
    const f8396High = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 2_000_000, certificateCreditRatePercent: 21, ownershipSharePercent: 50, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396High.highRateCapApplied, true, "f8396 rate=21 high-rate");
    expectEq(f8396High.highRateCapCents, 100_000, "f8396 50% ownership share cap");
    expectEq(f8396High.currentYearCreditCents, 100_000, "f8396 capped at highRateCap");
    const f8396One = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396One.rawCurrentYearCreditCents, 1, "f8396 1-cent raw");
    expectEq(calculateForm8396CurrentYear({ mortgageInterestPaidCents: 1, certificateCreditRatePercent: 50, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math).rawCurrentYearCreditCents, 1, "f8396 1-cent interest");
    expectEq(calculateForm8396CurrentYear({ mortgageInterestPaidCents: 1000, certificateCreditRatePercent: 1, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math).rawCurrentYearCreditCents, 10, "f8396 1% rate");
    expectEq(finalizeForm8396Credit(undefined, f8396One, 100, math), undefined, "f8396 finalize undef input");
    expectEq(finalizeForm8396Credit({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, undefined, 100, math), undefined, "f8396 finalize undef currentYear");
    const f8396LadderInput = { mortgageInterestPaidCents: 1_000_000, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 50_000, carryforwardFromTwoYearsAgoCents: 40_000, carryforwardFromOneYearAgoCents: 30_000 };
    const f8396Cur = calculateForm8396CurrentYear(f8396LadderInput, p2025s, math);
    const f8396Fin = finalizeForm8396Credit(f8396LadderInput, f8396Cur, 120_000, math);
    expectEq(f8396Fin.result.expiredCarryforwardCents, 30_000, "f8396 ladder expired");
    expectEq(f8396Fin.result.carryforwardOutCents, 70_000, "f8396 ladder carryOut");
    expectEq(f8396Fin.warnings.length, 2, "f8396 ladder 2 warnings");
    const f8396TwoYr = finalizeForm8396Credit({ mortgageInterestPaidCents: 0, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 200, carryforwardFromOneYearAgoCents: 0 }, f8396Rate0, 100, math);
    expectEq(f8396TwoYr.result.carryforwardOutFromTwoYearsAgoCents, 100, "f8396 usedFromTwoYearsAgo min");
    const f8396OneCarry = finalizeForm8396Credit({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 1, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, f8396One, 0, math);
    expectEq(f8396OneCarry.warnings.length, 2, "f8396 1-cent carry and expired warnings");
    const f8396AllUsed = finalizeForm8396Credit({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, f8396One, 10, math);
    expectEq(f8396AllUsed.warnings.length, 0, "f8396 no warnings when fully used");

    // schedule-r.ts
    const schRBoth = calculateScheduleR(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", primaryAge: 65, spouseAge: 65, scheduleR: { primaryDisabled: false, spouseDisabled: false } }),
      p2025mfj,
      math,
      { agiCents: 500_000, nontaxableSocialSecurityCents: 0, taxLimitCents: 500_000 },
    );
    expectEq(schRBoth.statutoryInitialCents, 750_000, "schR both 65 statutory");
    expectEq(schRBoth.initialAmountCents, 750_000, "schR both 65 initial");
    expectEq(schRBoth.reductionCents, 0, "schR agi below limit");
    const schRDisabled = calculateScheduleR(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        primaryAge: 40,
        scheduleR: { primaryDisabled: true, nontaxablePensionAndDisabilityCents: 0 },
        form1099Rs: [{ id: "d1", payer: "P", owner: "primary", box1GrossDistributionCents: 100_000, box2aTaxableAmountCents: 100_000, disabilityBeforeMinimumRetirementAge: true }],
      }),
      p2025s,
      math,
      { agiCents: 5_000_000, nontaxableSocialSecurityCents: 0, taxLimitCents: -100 },
    );
    expectEq(schRDisabled.initialAmountCents, 100_000, "schR disabled cap");
    expectEq(schRDisabled.creditBaseCents, 0, "schR creditBase clamped at 0");
    expectEq(schRDisabled.creditCents, 0, "schR creditCents clamped at 0");
    expectEq(schRDisabled.taxLimitCents, 0, "schR negative taxLimit clamped at 0");
    const schRNoAge = calculateScheduleR(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", scheduleR: { primaryDisabled: false } }),
      p2025s,
      math,
      { agiCents: 0, nontaxableSocialSecurityCents: 0, taxLimitCents: 100_000 },
    );
    const schRZeroLimit = calculateScheduleR(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", primaryAge: 65, spouseAge: 65, scheduleR: { primaryDisabled: false, spouseDisabled: false } }),
      p2025mfj,
      math,
      { agiCents: 500_000, nontaxableSocialSecurityCents: 0, taxLimitCents: 0 },
    );
    expectEq(schRZeroLimit.creditCents, 0, "schR zero taxLimit clamps credit to 0");
    expectEq(schRNoAge, undefined, "schR undef age not qualifying");
  }

  // Batch B: form-4952.ts
  if ((input.extraForms?.form8960?.length ?? 0) > 0) {
    const empty4952 = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents" }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 0, qualifiedDividendsCents: 0, combinedCapitalGainLossCents: 0, netLongTermGainLossCents: 0 },
      math,
    );
    expectEq(empty4952.hasInput, false, "f4952 empty");
    expectEq(empty4952.electedPreferentialCents, 0, "f4952 empty elecPref");
    expectEq(empty4952.electedCapitalGainCents, 0, "f4952 empty elecCapGain");
    expectEq(empty4952.deductibleCents, 0, "f4952 empty ded");

    const topOnly = calculateForm4952(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        investmentInterestExpenseCents: 1,
        priorYearInvestmentInterestCarryforwardCents: 0,
        electQualifiedDividendsAndLtcgCents: 0,
      }),
      { taxableInterestCents: 100, ordinaryDividendsCents: 100, qualifiedDividendsCents: 50, combinedCapitalGainLossCents: 200, netLongTermGainLossCents: 100 },
      math,
    );
    expectEq(topOnly.hasInput, true, "f4952 topExpense=1");
    expectEq(topOnly.deductibleCents, 1, "f4952 topExpense=1 ded");
    expectEq(topOnly.result.grossInvestmentIncomeCents, 250, "f4952 nonPref cap gain = 100");
    expectEq(topOnly.result.priorYearCarryforwardCents, 0, "f4952 priorCarry=0");
    expectEq(topOnly.result.investmentExpensesCents, 0, "f4952 invExp=0");
    expectEq(topOnly.electedPreferentialCents, 0, "f4952 no schInterest election=0");

    const topCarryOnly = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", priorYearInvestmentInterestCarryforwardCents: 1 }),
      { taxableInterestCents: -100, ordinaryDividendsCents: 0, qualifiedDividendsCents: 0, combinedCapitalGainLossCents: -50, netLongTermGainLossCents: 100 },
      math,
    );
    expectEq(topCarryOnly.hasInput, true, "f4952 topCarry=1");
    expectEq(topCarryOnly.result.grossInvestmentIncomeCents, 0, "f4952 gross clamped at 0");
    expectEq(topCarryOnly.result.netInvestmentIncomeCents, 0, "f4952 nii clamped at 0");

    const ltNegCombined = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", electQualifiedDividendsAndLtcgCents: 100 }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 0, qualifiedDividendsCents: 0, combinedCapitalGainLossCents: -50, netLongTermGainLossCents: 100 },
      math,
    );
    expectEq(ltNegCombined.electedCapitalGainCents, 0, "f4952 lt>0 combined<0 electedCapGain=0");

    const topElecOnly = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", electQualifiedDividendsAndLtcgCents: 1 }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 10, qualifiedDividendsCents: 10, combinedCapitalGainLossCents: 1, netLongTermGainLossCents: 1 },
      math,
    );
    expectEq(topElecOnly.hasInput, true, "f4952 topElection=1");
    expectEq(topElecOnly.electedCapitalGainCents, 1, "f4952 electedCapGain=1");

    const capGainMin = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", electQualifiedDividendsAndLtcgCents: 500 }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 100, qualifiedDividendsCents: 100, combinedCapitalGainLossCents: 50, netLongTermGainLossCents: 200 },
      math,
    );
    expectEq(capGainMin.electedCapitalGainCents, 50, "f4952 min(lt, combined) & min(elec, eligCapGain)");

    const invCapHome = investmentCapitalGains({
      taxableInterestCents: 0,
      ordinaryDividendsCents: 0,
      qualifiedDividendsCents: 0,
      combinedCapitalGainLossCents: 1_000,
      netLongTermGainLossCents: 800,
      scheduleD: {},
      involuntaryConversion: { propertyType: "other", recognizedGainCents: 100, recognizedLongTermGainCents: 100 },
    });
    expectEq(invCapHome.investmentCombinedCents, 1_000, "f4952 scheduleD undef homeSale & non-residence invConv");
    const invCapNoSchD = investmentCapitalGains({
      taxableInterestCents: 0,
      ordinaryDividendsCents: 0,
      qualifiedDividendsCents: 0,
      combinedCapitalGainLossCents: 1_000,
      netLongTermGainLossCents: 800,
      involuntaryConversion: { propertyType: "principal_residence", recognizedGainCents: 200, recognizedLongTermGainCents: 150 },
    });
    expectEq(invCapNoSchD.investmentCombinedCents, 800, "f4952 residence invConv subtracted");
    expectEq(invCapNoSchD.investmentNetLongTermCents, 650, "f4952 residence lt subtracted");
  }

  // Batch B: core/form-2441.ts
  if ((input.extraForms?.form2441?.length ?? 0) > 0) {
    const cfg2025 = p2025s.federal.form2441.single;
    expectEq(computeForm2441RatePercent(1_500_000, cfg2025), 35, "f2441 rate at exact 15k");
    expectEq(computeForm2441RatePercent(1_500_001, cfg2025), 34, "f2441 rate at 15k+1cent");
    expectEq(computeForm2441RatePercent(1_700_000, cfg2025), 34, "f2441 rate at exact step boundary 17k");
    const seZero = { seEarnings: { primary: { profitCents: 0, deductibleHalfSeTaxCents: 0 }, spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0 } }, agiCents: 2_000_000, taxAfterForeignCreditCents: 500_000 };

    // Fallback qualifying persons: age < 13 (12 vs 13), birthYear, disabled, eicDetails.disabled, unconfirmed age, spouseIncapableOfSelfCare
    const fb1 = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          { id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 },
          { id: "s", employer: "E", owner: "spouse", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 },
        ],
        dependentCareExpensesCents: 500_000,
        spouseIncapableOfSelfCare: true,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 12 },
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 13 },
            { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn", isDisabled: true, age: 20 },
            { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn", eicDetails: { disabled: true }, age: 25 },
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", eicDetails: { birthYear: 2015 } },
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          ],
        },
      }),
      p2025mfj,
      seZero,
      math,
    );
    expectEq(fb1.result.qualifyingPersons, 5, "f2441 fallback count (age12 + disabled + eicDisabled + birthYear2015 + spouse)");
    expectEq(fb1.warnings.some((w) => w.code === "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED"), true, "f2441 unconfirmed age warn");

    // Fallback single ignores spouseIncapableOfSelfCare; no qualifying persons warning; 0 expenses + 1-cent employer benefits
    const fbSingle = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 100_000, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 1 }],
        dependentCareExpensesCents: 0,
        spouseIncapableOfSelfCare: true,
      }),
      p2025s,
      seZero,
      math,
    );
    expectEq(fbSingle.result.qualifyingPersons, 0, "f2441 single ignores spouseIncapableOfSelfCare");
    expectEq(fbSingle.warnings.some((w) => w.code === "FORM_2441_NO_QUALIFYING_PERSONS"), true, "f2441 no qual persons warn");
    expectEq(fbSingle.warnings.some((w) => w.code === "FORM_2441_TAXABLE_EMPLOYER_BENEFITS"), true, "f2441 1-cent taxable benefits warn");

    // 1-cent expenses, MFS ineligible warning vs 0 expenses MFS no warning, negative taxAfterForeignCreditCents, negative SE clamped
    const f2441Mfs = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        roundingMode: "cents",
        dependentCareExpensesCents: 1,
        dependentCareQualifyingPersons: 1,
      }),
      p2025mfs,
      { ...seZero, seEarnings: { primary: { profitCents: 0, deductibleHalfSeTaxCents: 100 }, spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0 } }, taxAfterForeignCreditCents: -50 },
      math,
    );
    expectEq(f2441Mfs.warnings.some((w) => w.code === "FORM_2441_MFS_INELIGIBLE"), true, "f2441 MFS 1-cent warn");
    expectEq(f2441Mfs.result.primaryEarnedIncomeCents, 0, "f2441 negative ownerActual clamped at 0");
    expectEq(f2441Mfs.result.creditCents, 0, "f2441 negative taxAfterForeignCredit clamped at 0");

    const f2441MfsZeroExp = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        roundingMode: "cents",
        dependentCareExpensesCents: 0,
        employerDependentCareBenefitsCents: 100,
        dependentCareQualifyingPersons: 1,
      }),
      p2025mfs,
      seZero,
      math,
    );
    expectEq(f2441MfsZeroExp.warnings.some((w) => w.code === "FORM_2441_MFS_INELIGIBLE"), false, "f2441 MFS 0-exp no warn");

    // Overlap deemed months: spouseWithoutOverlap tie-break & overlap=0 (6+6=12) & qualifyingPersons=1 deemedOne
    const f2441Overlap = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          { id: "p", employer: "E", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0 },
          { id: "s", employer: "E", owner: "spouse", box1WagesCents: 500_000, box2FedWithheldCents: 0 },
        ],
        dependentCareExpensesCents: 500_000,
        dependentCareQualifyingPersons: 1,
        dependentCarePrimaryStudentOrDisabledMonths: 8,
        dependentCareSpouseStudentOrDisabledMonths: 5,
      }),
      p2025mfj,
      seZero,
      math,
    );
    expectEq(f2441Overlap.result.earnedIncomeLimitCents, 200_000, "f2441 overlap keeps spouse actual=500k and primary deemed=200k");
    expectEq(f2441Overlap.warnings.some((w) => w.code === "FORM_2441_OVERLAPPING_DEEMED_MONTHS"), true, "f2441 overlap=1 warn");

    const f2441NoOverlap = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        dependentCareExpensesCents: 100_000,
        dependentCareQualifyingPersons: 1,
        dependentCarePrimaryStudentOrDisabledMonths: 6,
        dependentCareSpouseStudentOrDisabledMonths: 6,
      }),
      p2025mfj,
      seZero,
      math,
    );
    expectEq(f2441NoOverlap.warnings.some((w) => w.code === "FORM_2441_OVERLAPPING_DEEMED_MONTHS"), false, "f2441 overlap=0 no warn");

    // Excluded employer benefits reduces eligibleExpenses (kills qualifyingExpensesCents - excluded -> +)
    const f2441ExclSub = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 100_000 }],
        dependentCareExpensesCents: 200_000,
        dependentCareQualifyingPersons: 1,
      }),
      p2025s,
      seZero,
      math,
    );
    expectEq(f2441ExclSub.result.eligibleExpensesCents, 100_000, "f2441 eligibleExpenses subtracts excluded benefits");
    expectEq(f2441ExclSub.warnings.some((w) => w.code === "FORM_2441_TAXABLE_EMPLOYER_BENEFITS"), false, "f2441 0 taxable benefits no warn");

    // 0 qualifying persons (no explicit count, no dependents) with employer benefits + student months + 0 tax limit
    const f2441ZeroQp = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 100_000 }],
        dependentCareExpensesCents: 100_000,
        dependentCarePrimaryStudentOrDisabledMonths: 3,
      }),
      p2025s,
      { ...seZero, taxAfterForeignCreditCents: 0 },
      math,
    );
    expectEq(f2441ZeroQp.result.qualifyingPersons, 0, "f2441 fallback 0 qualifying persons");
    expectEq(f2441ZeroQp.result.primaryEarnedIncomeCents, 0, "f2441 0 qp deemedMonthly=0");
    const f2441ZeroQpWages = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 100_000 }],
        dependentCareExpensesCents: 100_000,
      }),
      p2025s,
      seZero,
      math,
    );
    expectEq(f2441ZeroQpWages.result.excludedEmployerBenefitsCents, 0, "f2441 0 qp with wages excludes 0 benefits");
    // Unconfirmed dependent age (age === undefined vs defined >= 13)
    const f2441ConfAge = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        dependentCareExpensesCents: 100_000,
        federalDependentCredits: { dependents: [{ name: "Older", age: 14, isDisabled: false }] },
      }),
      p2025s,
      { ...seZero, taxAfterForeignCreditCents: 0 },
      math,
    );
    expectEq(f2441ConfAge.warnings.some((w) => w.code === "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED"), false, "f2441 age=14 confirmed no warn");
    const f2441ZeroTax = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        dependentCareExpensesCents: 100_000,
        dependentCareQualifyingPersons: 1,
      }),
      p2025s,
      { ...seZero, taxAfterForeignCreditCents: 0 },
      math,
    );
    expectEq(f2441ZeroTax.result.creditCents, 0, "f2441 zero tax limit -> 0 credit");
  }

  // Batch B: form-8863-merge.ts
  if ((input.extraForms?.form8863Merge?.length ?? 0) > 0) {
    const mkS = (id, exp) => ({ id, creditType: "aotc", qualifiedExpensesCents: exp });
    const base20 = { students: Array.from({ length: 20 }, (_, i) => mkS(`s-${i}`, (i + 1) * 100)) };
    let overflowMsg = "";
    const same20 = mergeForm8863(base20, { students: [mkS("s-new", 99_999)] }, (m) => { overflowMsg = m; });
    expectEq(same20, base20, "f8863Merge base.length===20 returns base");
    expectEq(overflowMsg.length > 0, true, "f8863Merge overflow callback invoked at 21");
    let noOverflow = false;
    const base19 = { students: Array.from({ length: 19 }, (_, i) => mkS(`s-${i}`, (i + 1) * 100)) };
    const exact20 = mergeForm8863(base19, { students: [mkS("s-19", 99_999)] }, () => { noOverflow = true; });
    expectEq(noOverflow, false, "f8863Merge exact 20 no overflow");
    expectEq(exact20.students.length, 20, "f8863Merge exact 20 length");
    const dupId = mergeForm8863(
      { students: [mkS("1098t-2", 100), mkS("s-0", 200)] },
      { students: [mkS("s-0", 300), mkS("s-ok", 400)] },
    );
    expectEq(dupId.students[2].id, "1098t-3", "f8863Merge nextId increments by 1 on collision");
    expectEq(dupId.students[3].id, "s-ok", "f8863Merge keeps non-colliding id");
  }

  // Batch B: disability-retirement.ts
  if ((input.extraForms?.disabilityRetirement?.length ?? 0) > 0) {
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "single",
        form1099Rs: [{ id: "r1", payer: "P", owner: "spouse", box1GrossDistributionCents: 100, box7DistributionCode: "3" }],
      }),
      undefined,
      "disabilityReview single ignores spouse",
    );
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        form1099Rs: [{ id: "r1", payer: "P", owner: "spouse", box1GrossDistributionCents: 100, box7DistributionCode: "3" }],
      }),
      undefined,
      "disabilityReview QSS ignores spouse",
    );
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "single",
        form1099Rs: [{ id: "r1", payer: "P", owner: "primary", box1GrossDistributionCents: 0, box7DistributionCode: "3" }],
      }),
      undefined,
      "disabilityReview 0 gross no warning",
    );
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "single",
        form1099Rs: [{ id: "r1", payer: "P", owner: "primary", box1GrossDistributionCents: 1, box7DistributionCode: "3" }],
      })?.code,
      "DISABILITY_PENSION_REVIEW",
      "disabilityReview 1-cent gross warns",
    );
    expectEq(
      disabilityPensionEarnedIncomeCents(
        { form1099Rs: [{ id: "r1", payer: "P", owner: "primary", box1GrossDistributionCents: 100, box2aTaxableAmountCents: 100, box7DistributionCode: "3", disabilityBeforeMinimumRetirementAge: true }] },
        p2025s,
        math,
      ),
      100,
      "disabilityEarnedIncome primary",
    );
  }

  // Batch B: form-8949-allocation.ts & form-8949-boxes.ts
  if ((input.extraForms?.form8949Allocation?.length ?? 0) > 0) {
    const mkLot = (i, overrides = {}) => ({
      id: `l-${i}`,
      source: "1099-b",
      broker: "B",
      description: "D",
      term: "short",
      covered: true,
      reportedOn1099B: true,
      proceedsCents: 100,
      costBasisCents: 50,
      washSaleDisallowedCents: 0,
      ...overrides,
    });
    // All 12 boxes A-L
    const boxCases = [
      [{ source: "1099-b", reportedOn1099B: true, covered: true, term: "short" }, "A"],
      [{ source: "1099-b", reportedOn1099B: true, covered: false, term: "short" }, "B"],
      [{ source: "1099-b", reportedOn1099B: false, covered: false, term: "short" }, "C"],
      [{ source: "1099-b", reportedOn1099B: true, covered: true, term: "long" }, "D"],
      [{ source: "1099-b", reportedOn1099B: true, covered: false, term: "long" }, "E"],
      [{ source: "1099-b", reportedOn1099B: false, covered: false, term: "long" }, "F"],
      [{ source: "crypto", reportedOn1099B: true, covered: true, term: "short" }, "G"],
      [{ source: "crypto", reportedOn1099B: true, covered: false, term: "short" }, "H"],
      [{ source: "crypto", reportedOn1099B: false, covered: false, term: "short" }, "I"],
      [{ source: "crypto", reportedOn1099B: true, covered: true, term: "long" }, "J"],
      [{ source: "crypto", reportedOn1099B: true, covered: false, term: "long" }, "K"],
      [{ source: "crypto", reportedOn1099B: false, covered: false, term: "long" }, "L"],
    ];
    for (const [ov, expectedBox] of boxCases) {
      expectEq(form8949Box(mkLot(0, ov)), expectedBox, `form8949Box ${expectedBox}`);
    }
    expectEq(allocateForm8949Lots([mkLot(0)], "cents").length, 1, "alloc8949 single lot");
    const p11 = partitionForm8949(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", capitalLots: Array.from({ length: 11 }, (_, i) => mkLot(i)) }),
      "cents",
    );
    expectEq(p11.overflow.length, 0, "partition8949 11 rows no overflow");
    expectEq(p11.short.length, 1, "partition8949 11 rows 1 page");
    expectEq(p11.short[0].entries.length, 11, "partition8949 11 rows all on page 1");
    const p12 = partitionForm8949(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", capitalLots: Array.from({ length: 12 }, (_, i) => mkLot(i)) }),
      "cents",
    );
    expectEq(p12.overflow.length, 1, "partition8949 12 rows overflows");
    expectEq(p12.short.length, 2, "partition8949 12 rows 2 pages");
    expectEq(p12.short[0].entries.length, 11, "partition8949 page 1 has 11");
    expectEq(p12.short[1].entries.length, 1, "partition8949 page 2 has 1");
  }

  // Batch B: form-1116-vintages.ts
  if ((input.extraForms?.form1116Baskets?.length ?? 0) > 0) {
    const vInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      foreignTaxCreditVintages: [
        { basket: "passive", taxYear: 2014, amountCents: 100 },
        { basket: "passive", taxYear: 2020, amountCents: 300 },
        { basket: "passive", taxYear: 2015, amountCents: 200 },
        { basket: "passive", taxYear: 2020, amountCents: 100 },
        { basket: "passive", taxYear: 2024, amountCents: 0 },
        { basket: "general", taxYear: 2023, amountCents: 500 },
      ],
    });
    expectEq(basketVintages(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", foreignTaxCreditVintages: [] }), "passive", 1), undefined, "vintages empty + scalar=1");
    expectEq(basketVintages(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", foreignTaxCreditVintages: [] }), "passive", 0)?.priorCents, 0, "vintages empty + scalar=0");
    const ledger = basketVintages(vInput, "passive", 0);
    expectEq(ledger.priorCents, 600, "vintages active prior (2015=200 + 2020=400)");
    expectEq(ledger.expiredCents, 100, "vintages expired (2014=100)");
    const res1 = { allowedCreditCents: 350, foreignTaxPaidCents: 100 };
    const w1 = [];
    ledger.settle(res1, w1);
    expectEq(res1.vintages.appliedCarryforwardCents, 250, "vintages applied=250");
    expectEq(res1.vintages.currentExcessCents, 0, "vintages currentExcess=0");
    expectEq(res1.vintages.remainingVintages.length, 1, "vintages 2015 exhausted, 2020 remaining (and 0-cent 2024 excluded)");
    expectEq(res1.vintages.remainingVintages[0].taxYear, 2020, "vintages FIFO consumes 2015 before 2020");
    expectEq(res1.vintages.remainingVintages[0].amountCents, 350, "vintages 2020 remaining=350");
    expectEq(w1.length, 1, "vintages expired warning");

    const vInput2 = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      foreignTaxCreditVintages: [
        { basket: "passive", taxYear: 2014, amountCents: 0 },
        { basket: "passive", taxYear: 2024, amountCents: 1 },
      ],
    });
    const ledger2 = basketVintages(vInput2, "passive", 0);
    expectEq(ledger2.priorCents, 1, "vintages 1-cent active");
    const res2 = { allowedCreditCents: 50, foreignTaxPaidCents: 100 };
    const w2 = [];
    ledger2.settle(res2, w2);
    expectEq(res2.vintages.expiredVintages.length, 0, "vintages 0-cent expired excluded");
    expectEq(res2.vintages.appliedCarryforwardCents, 0, "vintages excess applied=0");
    expectEq(res2.vintages.currentExcessCents, 50, "vintages excess=50");
    expectEq(res2.vintages.remainingVintages.length, 2, "vintages keeps prior + appends current");
    expectEq(w2.length, 0, "vintages no expired warning");
  }
}
