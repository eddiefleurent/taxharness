import { calculateHsaDeduction } from "../../src/tax/core/form-8889.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { scheduleCProfitForOwner } from "../../src/tax/core/self-employment.ts";
import { calculateReturn } from "../../src/tax/engine.ts";
import { calculateNetInvestmentIncomeTax } from "../../src/tax/federal-other-taxes.ts";
import { calculateRetirementWithForm5329 } from "../../src/tax/form-5329.ts";
import { calculateForm6251PartThree } from "../../src/tax/form-6251.ts";
import { limitPassiveRentalLoss } from "../../src/tax/form-8582.ts";
import { evaluateAmtWithExclusionItems } from "../../src/tax/form-8801.ts";
import { calculateQbiDeduction } from "../../src/tax/form-8995a.ts";
import { coordinateSchedule8812WorksheetB } from "../../src/tax/schedule-8812-worksheet-b.ts";
import { calculateScheduleA } from "../../src/tax/schedule-a.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function qbiAndSeChecks() {
  const p25 = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");

  const multiNeg = calculateQbiDeduction(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      qbiTrades: [
        { id: "t1", qbiCents: 100_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "t2", qbiCents: -400_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
    }),
    p25,
    {
      taxableIncomeBeforeQbiCents: 1_000_000,
      netCapitalGainCents: 0,
      scheduleCNetProfitCents: 0,
      deductibleHalfSeTaxCents: 0,
      section199aDividendsCents: 0,
    },
    math,
  );
  assertEq(multiNeg.qbiLossCarryforwardOutCents, 300_000, "qbi multi netNonPositive -adjustedPositiveCents");

  const singleSeDed = calculateQbiDeduction(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
    }),
    p25,
    {
      taxableIncomeBeforeQbiCents: 5_000_000,
      netCapitalGainCents: 0,
      scheduleCNetProfitCents: 2_000_000,
      deductibleHalfSeTaxCents: 0,
      section199aDividendsCents: 0,
      seRetirementDeductionCents: 200_000,
      seHealthInsuranceDeductionCents: 100_000,
    },
    math,
  );
  assertEq(singleSeDed.qbiDeductionCents, 340_000, "qbi single -seRetirement -seHealthInsurance");

  const seSpouseProfit = scheduleCProfitForOwner(
    {
      scheduleCNetProfitCents: 1_000_000,
      scheduleCOwner: "spouse",
      spouseScheduleCNetProfitCents: 0,
      scheduleCExpensesCents: 50_000,
    },
    "spouse",
    true,
  );
  assertEq(seSpouseProfit, 950_000, "se spouse scheduleCProfitForOwner -expensesCents");
}

function amtHsaPassiveChecks() {
  const p25 = taxParamsFor(2025, "single");
  const p25Mfj = taxParamsFor(2025, "mfj");
  const math = makeLineMath("cents");

  const amtP3 = calculateForm6251PartThree(
    {
      amtTaxableExcessCents: 10_000_000,
      taxableIncomeCents: 10_000_000,
      netCapitalGainCents: 5_000_000,
      unrecapturedSection1250GainCents: 3_000_000,
      rate28GainCents: 4_000_000,
      scheduleDLine10Cents: 5_000_000,
    },
    [
      { upToCents: p25.federal.amt.rate28ThresholdCents, rate: 0.26 },
      { upToCents: Number.POSITIVE_INFINITY, rate: 0.28 },
    ],
    p25.federal.ltcgBrackets,
    p25.federal.ordinaryBrackets,
    "cents",
    math,
  );
  assertEq(amtP3.resultFields.rate28GainCents, 2_000_000, "f6251 part3 -s1250 rate28GainCents");

  const rAmtLine3a = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
      isoBargainElementCents: 39_000_000,
      foreignGeneralIncomeCents: 5_000_000,
      foreignGeneralTaxPaidCents: 3_000_000,
      scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 2_000_000, gamblingLossesCents: 500_000 },
      gamblingWinningsCents: 500_000,
      electItemized: true,
    }),
  );
  assertEq(rAmtLine3a.federal.form6251?.amtForeignTaxCreditCents, 1_132_073, "f6251 -amtLine3aExcl");

  const hsaTwo = calculateHsaDeduction(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box12: [{ code: "W", amountCents: 600_000 }] }],
      hsa: { coverage: "self", directContributionsCents: 0, priorYearExcessHsaCents: 50_000 },
      form1099SAs: [
        { id: "a1", owner: "primary", accountType: "hsa", box1GrossDistributionCents: 100_000, box2EarningsOnExcessCents: 0, box3DistributionCode: "2", distributionCode: "2", timelyExcessContributionWithdrawalCents: 100_000, qualifiedMedicalExpensesCents: 0 },
        { id: "a2", owner: "primary", accountType: "hsa", box1GrossDistributionCents: 100_000, box2EarningsOnExcessCents: 0, box3DistributionCode: "2", distributionCode: "2", timelyExcessContributionWithdrawalCents: 100_000, qualifiedMedicalExpensesCents: 0 },
      ],
    }),
    p25,
    math,
  );
  assertEq(hsaTwo.excessContributionCents, 50_000, "f8889 -employerWithdrawal across two accounts");

  const p8582Def = limitPassiveRentalLoss(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      scheduleEOrdinaryIncomeCents: -2_500_000,
      activeRentalParticipation: true,
    }),
    p25,
    10_000_001,
    0,
    math,
  );
  assertEq(p8582Def.passiveLossAllowedCents, 2_500_000, "f8582 default deductibleHalfSeTaxCents=0");

  const p8582Prior = limitPassiveRentalLoss(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      scheduleEOrdinaryIncomeCents: -100_000,
      activeRentalParticipation: true,
      priorYearActiveRentalParticipation: true,
      priorYearSuspendedPassiveLossCents: 500_000,
    }),
    p25,
    5_000_000,
    0,
    math,
  );
  assertEq(p8582Prior.passiveLossAllowedCents, 600_000, "f8582 -eligiblePriorCents");

  const f8801Def = evaluateAmtWithExclusionItems(
    {
      isoBargainElementCents: 0,
      priorYearAmtCreditCents: 0,
      taxableIncomeBeforeFloorCents: 48_500_002,
      taxableIncomeCents: 48_500_002,
      netCapitalGainCents: 0,
      deductionUsed: "standard",
      deductionCents: 1_500_000,
      saltCappedCents: 0,
      taxAfterForeignCreditCents: 13_000_000,
      appliedForeignTaxCreditCents: 0,
    },
    {},
    p25,
    "cents",
    math,
  );
  assertEq(f8801Def.exclusionTentativeMinimumTaxCents, 11_055_001, "f8801 default oilGasIdcAmtPreferenceCents=0");

  const f5329In = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "mfj",
    form1099Rs: [
      { id: "r1", owner: "primary", payer: "P1", box1GrossDistributionCents: 300_000, box2aTaxableAmountCents: 300_000, box7DistributionCode: "1", iraSepSimple: true, qualifiedDisasterRecoveryDistribution: true },
      { id: "r2", owner: "spouse", payer: "P2", box1GrossDistributionCents: 300_000, box2aTaxableAmountCents: 300_000, box7DistributionCode: "1", iraSepSimple: true, qualifiedDisasterRecoveryDistribution: true },
    ],
  });
  const ret5329 = calculateRetirementWithForm5329(f5329In.form1099Rs, undefined, math, { includesSpouseWages: true, yearParams: p25Mfj.federal.form5329 });
  assertEq(ret5329.primaryTaxableIraDistributionCents, 100_000, "f5329 -primaryDisasterDeferredIraCents");
  assertEq(ret5329.spouseTaxableIraDistributionCents, 100_000, "f5329 -spouseDisasterDeferredIraCents");
}

function scheduleAAndOtherTaxesChecks() {
  const p25 = taxParamsFor(2025, "single");
  const p26 = taxParamsFor(2026, "single");
  const math = makeLineMath("cents");

  const schBase = {
    medicalExpensesCents: 0,
    stateAndLocalTaxesCents: 0,
    mortgageInterestCents: 0,
    mortgageAverageBalanceCents: 0,
    mortgageDebtPreDec2017: false,
    charitableCashCents: 0,
    charitableNonCashCents: 0,
    casualtyLossCents: 0,
    otherItemizedCents: 0,
  };

  const schDef = calculateScheduleA(
    {
      ...schBase,
      stateAndLocalTaxesCents: 500_000,
      mortgageInterestCents: 1_000_000,
      gamblingLossesCents: 100_000,
    },
    10_000_000,
    p25,
    math,
  );
  assertEq(schDef.itemizedDeductionsCents, 1_500_000, "scheduleA defaults investmentInterest=0 gamblingWinnings=0");

  const schCharity = calculateScheduleA(
    {
      ...schBase,
      lifeInsuranceGift: { charityIsOwnerAndBeneficiary: true, fairMarketValueCents: 6_000_000, costBasisCents: 6_000_000 },
      charitableCashCents: 1_000_000,
      charitableNonCashCents: 1_000_000,
    },
    10_000_000,
    p26,
    math,
  );
  assertEq(schCharity.charitableNonCashDeductibleCents, 4_000_000, "scheduleA -nonCash50Cents -nonCash50DeductibleCents");
  assertEq(schCharity.charitableNonCashCarryoverOutCents, 3_000_000, "scheduleA carryover -nonCash50DeductibleCents");

  const schPmi = calculateScheduleA(
    {
      ...schBase,
      mortgageInterestCents: 1_000_000,
      mortgageInsurancePremiumsCents: 100_000,
    },
    10_500_000,
    p26,
    math,
  );
  assertEq(schPmi.mortgageInsurancePremiumsDisallowedCents, 50_000, "scheduleA -mortgageInsurancePremiumsCents");

  const niit = calculateNetInvestmentIncomeTax(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      niitAdditionalModificationsCents: 100_000,
      k1s: [
        {
          id: "k1",
          entityType: "P",
          entityName: "P",
          nonpassiveIncomeCents: 500_000,
          nonpassiveLossCents: 100_000,
          section179Cents: 50_000,
        },
      ],
    }),
    p25,
    math,
    {
      agiCents: 30_000_000,
      taxableInterestCents: 1_000_000,
      ordinaryDividendsCents: 0,
      allowableCapitalGainLossCents: 0,
      scheduleEOrdinaryIncomeCents: 0,
    },
  );
  assertEq(niit.netInvestmentIncomeCents, 550_000, "niit -k1.nonpassiveLoss -k1.section179 -niitAdditionalModifications");

  const fullFtc = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
      isoBargainElementCents: 15_000_000,
      form1099Divs: [
        { id: "d1", payer: "B", box1aOrdinaryDividendsCents: 500_000, box1bQualifiedDividendsCents: 0, box7ForeignTaxPaidCents: 20_000 },
      ],
    }),
  );
  assertEq(fullFtc.federal.foreignTaxCreditCents, 20_000, "otherTaxes -regularForeignCreditCents");
  assertEq(fullFtc.federal.amtCents, 3_168_300, "otherTaxes amtRegularTaxAfterForeignCreditCents");

  const ret5695 = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [{ id: "d1", payer: "B", box1aOrdinaryDividendsCents: 50_000, box1bQualifiedDividendsCents: 0, box7ForeignTaxPaidCents: 20_000 }],
      federalDependentCredits: {
        specialSituations: false,
        primaryTin: "work_ssn",
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      form5695: { heatPumpCostCents: 1_000_000 },
    }),
  );
  assertEq(ret5695.federal.childTaxCreditAndOdcCents, 53_150, "federal-household-credits -form5695PartIICreditCents -regularForeignCreditCents");
  assertEq(ret5695.federal.additionalChildTaxCreditCents, 166_850, "federal-household-credits actc after form5695PartII");

  const wsB = coordinateSchedule8812WorksheetB(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      federalDependentCredits: {
        specialSituations: false,
        primaryTin: "work_ssn",
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      adoptionCredit: { children: [], carryforwards: [] },
    }),
    p25,
    math,
    {
      agiCents: 5_000_000,
      taxAfterForeignCreditCents: 500_000,
      foreignTaxCreditRequiresForm1116: false,
      wagesCents: 5_000_000,
      scheduleCNetProfitCents: 0,
      deductibleHalfSeTaxCents: 0,
    },
    { form8396CurrentYear: undefined, section911MagiCents: 5_000_000, taxAfterForm5695PartIICents: 500_000 },
  );
  assertEq(wsB.adoptionCredit?.taxLimitCents, 280_000, "wsB -dependentCredits.childTaxCreditAndOdcCents");
}

export function runAstMutationChecks8() {
  qbiAndSeChecks();
  amtHsaPassiveChecks();
  scheduleAAndOtherTaxesChecks();
}
