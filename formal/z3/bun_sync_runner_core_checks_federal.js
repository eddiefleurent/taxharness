import { calculateAdditionalMedicare } from "../../src/tax/additional-medicare.ts";
import {
  basisChangeCents,
  calculateEsppDisqualifyingAdjustment,
  effectiveWashSaleCents,
  esppBasisAdjustmentCents,
  form8949AdjustmentCode,
} from "../../src/tax/core/capital-adjustments.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateNetInvestmentIncomeTax } from "../../src/tax/federal-other-taxes.ts";
import { calculateAdoptionCredit, calculateSaversCredit } from "../../src/tax/individual-credits.ts";
import { applyCapitalLossCarryforward } from "../../src/tax/schedule-d.ts";
import { expectEq } from "./bun_sync_runner_core_checks_helpers.js";

export function runCoreFederalChecks(input, { math, p2025s, p2025mfj, p2025mfs, p2026s }) {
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

    const adoptMfsApart = calculateAdoptionCredit(
      {
        carryforwards: [{ originYear: 2023, amountCents: 100, fromPriorJointReturn: false }],
        children: [{ id: "c1", qualifiedExpensesCents: 500_001, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
        mfsLivedApartException: true,
      },
      p2025mfs,
      5_000_000,
      100,
      math,
    );
    expectEq(adoptMfsApart.disallowedReason, undefined, "adoption MFS living-apart exception allowed");
    expectEq(adoptMfsApart.refundableCreditCents, 500_000, "adoption MFS living-apart refundable credit");
    expectEq(adoptMfsApart.nonrefundableCreditCents, 100, "adoption MFS living-apart uses non-joint carryforward");
    expectEq(adoptMfsApart.carryforwardOutCents, 1, "adoption MFS living-apart carries out remaining nonrefundable");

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
}
