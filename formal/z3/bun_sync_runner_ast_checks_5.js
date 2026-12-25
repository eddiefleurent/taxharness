import { uncodedAdjustmentIsWash } from "../../src/tax/core/capital-adjustments.ts";
import { calculateForm8962 } from "../../src/tax/core/form-8962.ts";
import { EIC_YEAR_PARAMS } from "../../src/tax/core/eic-params.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { excludeSpouseW2sAndMiscs, miscOwner, taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { disabilityPensionEarnedIncomeCents, disabilityPensionReview } from "../../src/tax/disability-retirement.ts";
import { calculateFederalIncomeSources } from "../../src/tax/federal-income-sources.ts";
import { calculateFederalOtherTaxes, calculateNetInvestmentIncomeTax } from "../../src/tax/federal-other-taxes.ts";
import { calculateForm461 } from "../../src/tax/form-461.ts";
import { roundColumnTotals } from "../../src/tax/form-8949-allocation.ts";
import { calculateSaversCredit, saversCreditWarnings } from "../../src/tax/individual-credits.ts";
import { nonJointSpouseWarnings } from "../../src/tax/non-joint-spouse-guards.ts";
import { coordinateSchedule8812WorksheetB } from "../../src/tax/schedule-8812-worksheet-b.ts";
import { attachWashSaleChains, calculateScheduleD, scheduleDReturnInput } from "../../src/tax/schedule-d.ts";
import { evaluateTraderMtm } from "../../src/tax/trader-mtm.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertJson(actual, expected, label) {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new RangeError(`${label}: expected ${expectedJson}, got ${actualJson}`);
  }
}

const SCHEDULE_D_DEFAULT_KEYS =
  "allowableCapitalGainLossCents,capitalGainDistributionsCents,capitalLossCarryforwardCents,combinedCapitalGainLossCents,form4797Section1231GainLossCents,k1LongTermGainLossCents,k1ShortTermGainLossCents,longTermAdjustmentsCents,longTermBasisCents,longTermCapitalLossCarryforwardCents,longTermProceedsCents,longTermWashSalesCents,netLongTermGainLossCents,netShortTermGainLossCents,shortTermAdjustmentsCents,shortTermBasisCents,shortTermCapitalLossCarryforwardCents,shortTermProceedsCents,shortTermWashSalesCents";
const SCHEDULE_D_ONE_KEYS =
  "allowableCapitalGainLossCents,capitalGainDistributionsCents,capitalLossCarryforwardCents,capitalLossSpecialLongTermLossCents,capitalLossSpecialShortTermLossCents,combinedCapitalGainLossCents,form4684LongTermGainCents,form4684ShortTermGainCents,form4797Section1231GainLossCents,form6252LongTermGainCents,form6252ShortTermGainCents,form6781LongTermGainLossCents,form6781ShortTermGainLossCents,form8824LongTermGainCents,form8824ShortTermGainCents,giftAnnuityLongTermGainCents,giftAnnuityShortTermGainCents,involuntaryConversionLongTermGainCents,involuntaryConversionShortTermGainCents,k1LongTermGainLossCents,k1ShortTermGainLossCents,longTermAdjustmentsCents,longTermBasisCents,longTermCapitalLossCarryforwardCents,longTermProceedsCents,longTermWashSalesCents,netLongTermGainLossCents,netShortTermGainLossCents,qofInclusionLongTermGainCents,qofInclusionShortTermGainCents,section1244LongTermLossCents,section1244ShortTermLossCents,shortTermAdjustmentsCents,shortTermBasisCents,shortTermCapitalLossCarryforwardCents,shortTermProceedsCents,shortTermWashSalesCents";

const SCHEDULE_D_EXTRA_FIELDS = [
  "form6252ShortTermGainCents",
  "form6252LongTermGainCents",
  "form8824ShortTermGainCents",
  "form8824LongTermGainCents",
  "form6781ShortTermGainLossCents",
  "form6781LongTermGainLossCents",
  "section1244ShortTermLossCents",
  "section1244LongTermLossCents",
  "involuntaryConversionShortTermGainCents",
  "involuntaryConversionLongTermGainCents",
  "capitalLossSpecialShortTermLossCents",
  "capitalLossSpecialLongTermLossCents",
  "form4684ShortTermGainCents",
  "form4684LongTermGainCents",
  "form4684Section1231GainCents",
  "qofInclusionShortTermGainCents",
  "qofInclusionLongTermGainCents",
  "giftAnnuityShortTermGainCents",
  "giftAnnuityLongTermGainCents",
];

function makeLot(id, overrides) {
  return {
    id,
    source: "1099-b",
    broker: "Schwab",
    accountId: "S-1",
    accountType: "Individual",
    description: "ACME Corp",
    symbol: "ACME",
    term: "short",
    covered: true,
    quantity: 10,
    dateAcquired: "2025-01-10",
    dateSold: "2025-02-10",
    proceedsCents: 100_000,
    costBasisCents: 150_000,
    washSaleDisallowedCents: 0,
    ...overrides,
  };
}

function scheduleDChecks() {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" });
  const params = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");
  const base = calculateScheduleD(input, params, 0, math);
  assertEq(Object.keys(base).sort().join(","), SCHEDULE_D_DEFAULT_KEYS, "scheduleD default keys");
  assertEq(base.netShortTermGainLossCents, 0, "scheduleD default short term");
  assertEq(base.netLongTermGainLossCents, 0, "scheduleD default long term");
  assertEq(base.form4797Section1231GainLossCents, 0, "scheduleD default section1231");
  assertEq(base.capitalLossCarryforwardCents, 0, "scheduleD default carryforward");
  assertEq(base.shortTermCapitalLossCarryforwardCents, 0, "scheduleD default st carryforward");
  assertEq(base.longTermCapitalLossCarryforwardCents, 0, "scheduleD default lt carryforward");

  const zeroExtra = Object.fromEntries(SCHEDULE_D_EXTRA_FIELDS.map((field) => [field, 0]));
  const zeros = calculateScheduleD(input, params, 0, math, 0, 0, zeroExtra);
  assertEq(Object.keys(zeros).sort().join(","), SCHEDULE_D_DEFAULT_KEYS, "scheduleD zero extra keys");

  const oneExtra = Object.fromEntries(SCHEDULE_D_EXTRA_FIELDS.map((field) => [field, 1]));
  const ones = calculateScheduleD(input, params, 0, math, 0, 0, oneExtra);
  assertEq(Object.keys(ones).sort().join(","), SCHEDULE_D_ONE_KEYS, "scheduleD one extra keys");
  assertEq(ones.netShortTermGainLossCents, 9, "scheduleD one extra short term");
  assertEq(ones.netLongTermGainLossCents, 10, "scheduleD one extra long term");
  assertEq(ones.form4797Section1231GainLossCents, 1, "scheduleD one extra section1231");
  assertEq(ones.combinedCapitalGainLossCents, 19, "scheduleD one extra combined");

  const homeSale = calculateScheduleD(input, params, 0, math, 1, 1, zeroExtra);
  assertEq("homeSaleShortTermGainCents" in homeSale, true, "scheduleD home sale short key");
  assertEq("homeSaleTaxableGainCents" in homeSale, true, "scheduleD home sale long key");
  assertEq(homeSale.homeSaleShortTermGainCents, 1, "scheduleD home sale short value");
  assertEq(homeSale.homeSaleTaxableGainCents, 1, "scheduleD home sale long value");

  const basisPartnership = {
    id: "p",
    entityName: "P",
    beginningBasisCents: 0,
    contributionsCents: 0,
    liabilityIncreaseCents: 0,
    liabilityDecreaseCents: 0,
    incomeCents: 0,
    distributionsCents: 1,
    nondeductibleExpensesCents: 0,
    losses: {},
    interestHeldOverOneYear: false,
  };
  const shortBasisInput = { ...input, partnershipBases: [basisPartnership] };
  const shortBasis = calculateScheduleD(shortBasisInput, params, 0, math, 0, 0, zeroExtra);
  assertEq(shortBasis.passThroughBasisShortTermGainCents, 1, "scheduleD pass through short basis");
  const longBasisInput = { ...input, partnershipBases: [{ ...basisPartnership, interestHeldOverOneYear: true }] };
  const longBasis = calculateScheduleD(longBasisInput, params, 0, math, 0, 0, zeroExtra);
  assertEq(longBasis.passThroughBasisLongTermGainCents, 1, "scheduleD pass through long basis");
  const section1231Input = {
    ...input,
    form4797Section1231GainCents: 1,
    priorNonrecapturedSection1231LossCents: 1,
  };
  const recaptured = calculateScheduleD(section1231Input, params, 0, math, 0, 0, zeroExtra);
  assertEq(recaptured.section1231RecapturedCents, 1, "scheduleD section1231 recaptured");

  const scheduleD = {};
  const chain = {
    lots: [],
    links: [
      {
        securityKey: "s",
        lossLotId: "l",
        replacementId: "r",
        replacementSource: "lot",
        lossSoldDate: "2025-01-01",
        replacementAcquiredDate: "2025-01-02",
        tackedAcquiredDate: "2025-01-01",
        matchedMicroShares: 1,
        disallowedLossCents: 1,
        basisAdjustmentCents: 1,
        permanentDisallowance: false,
      },
    ],
    deferred: [],
    appliedDisallowedCents: 1,
    deferredBasisCarryforwardCents: 0,
    permanentIraDisallowedCents: 0,
    eligibleIds: new Set(),
    rollover: {
      applied: [],
      remaining: [],
      held: [],
      appliedBasisAdjustmentCents: 0,
      remainingDeferredBasisCents: 0,
      heldBasisCents: 0,
    },
  };
  attachWashSaleChains(scheduleD, chain);
  assertEq(Object.keys(scheduleD).sort().join(","), "washSaleChains,washSaleRollover", "attach wash sale keys");
  assertEq(scheduleD.washSaleChains.links.length, 1, "attach wash sale summary links");
  assertEq(Object.keys(scheduleD.washSaleRollover).sort().join(","), "applied,appliedBasisAdjustmentCents,held,heldBasisCents,remaining,remainingDeferredBasisCents", "attach rollover keys");

  const primaryLoss = makeLot("primary-loss", {
    owner: "primary",
    broker: "Schwab",
    accountId: "P-1",
    dateAcquired: "2025-01-05",
    dateSold: "2025-03-01",
    proceedsCents: 80_000,
    costBasisCents: 120_000,
  });
  const spouseReplacement = makeLot("spouse-repl", {
    owner: "spouse",
    broker: "Fidelity",
    accountId: "S-2",
    dateAcquired: "2025-03-10",
    dateSold: "2025-06-01",
    proceedsCents: 140_000,
    costBasisCents: 100_000,
  });
  const spouseLoss = makeLot("spouse-loss", {
    owner: "spouse",
    broker: "Fidelity",
    accountId: "S-2",
    symbol: "BETA",
    description: "BETA Inc",
    dateAcquired: "2025-01-05",
    dateSold: "2025-04-01",
    proceedsCents: 70_000,
    costBasisCents: 100_000,
  });
  const primaryReplacement = makeLot("primary-repl", {
    owner: "primary",
    broker: "Schwab",
    accountId: "P-1",
    symbol: "BETA",
    description: "BETA Inc",
    dateAcquired: "2025-04-10",
    dateSold: "2025-07-01",
    proceedsCents: 110_000,
    costBasisCents: 90_000,
  });
  const spouseInput = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    w2s: [],
    capitalLots: [primaryLoss, spouseReplacement, spouseLoss, primaryReplacement],
    capitalAcquisitions: [],
    roundingMode: "cents",
  });
  const returned = scheduleDReturnInput(spouseInput, false);
  assertEq(returned.rawChain.links.length, 2, "scheduleDReturn raw links");
  assertEq(returned.chain.links.length, 1, "scheduleDReturn chain links");
  assertEq(returned.chain.links[0].lossLotId, "primary-loss", "scheduleDReturn retained loss lot");
}

function federalOtherTaxesChecks() {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" });
  const params = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");
  const sources = calculateFederalIncomeSources(input, params, math);
  const values = {
    agiCents: 0,
    scheduleEOrdinaryIncomeCents: 0,
    totalIncomeCents: 0,
    form1116Gross: { grossIncomeCents: 0, businessDeductionsCents: 0, netOnlySources: [] },
    deductionCents: 0,
    taxableIncomeBeforeFloorCents: 0,
    obbbDeductions: undefined,
    capitalGainRates: {
      netCapitalGainCents: 0,
      unrecapturedSection1250GainCents: 0,
      rate28GainCents: 0,
      scheduleDLine10Cents: 0,
    },
    incomeTaxCents: 0,
  };
  const base = calculateFederalOtherTaxes(input, params, math, sources, values);
  assertEq(
    Object.keys(base.otherTaxesSection).sort().join(","),
    "additionalMedicareSeTaxCents,additionalMedicareTaxCents,additionalMedicareWageAndRrtaTaxCents,additionalMedicareWithheldCents,foreignTaxCreditCarryforwardOutCents,foreignTaxCreditCents,niitCents,niitMagiCents,otherTaxesCents,uncollectedFicaTaxCents",
    "federalOtherTaxes base other section keys",
  );
  assertEq(base.netInvestmentIncomeCents, 0, "federalOtherTaxes base niit base");
  assertEq(base.amtRegularTaxAfterForeignCreditCents, 0, "federalOtherTaxes preScheduleJ fallback");

  const niitValues = {
    taxableInterestCents: 0,
    ordinaryDividendsCents: 0,
    allowableCapitalGainLossCents: 0,
    scheduleEOrdinaryIncomeCents: 0,
    agiCents: 0,
  };
  const k1Input = {
    ...input,
    k1s: [
      {
        tradingFinancialInstrumentsOrCommodities: false,
        nonpassiveIncomeCents: 100_000,
        nonpassiveLossCents: 0,
        section179Cents: 0,
        nonpassiveSection1231GainCents: 0,
      },
    ],
  };
  const k1Niit = calculateNetInvestmentIncomeTax(k1Input, params, math, niitValues);
  assertEq(k1Niit.nonPassiveK1AdjustmentCents, -100_000, "netInvestment k1 nonpassive adjustment");
  const mtmNiit = calculateNetInvestmentIncomeTax(input, params, math, {
    ...niitValues,
    traderMtm: { netOrdinaryGainLossCents: 5000 },
  });
  assertEq(mtmNiit.otherInvestmentIncomeCents, 5000, "netInvestment trader mtm fallback");
  const mtmSources = { ...sources, traderMtm: { netOrdinaryGainLossCents: 5000 } };
  const mtmOther = calculateFederalOtherTaxes(input, params, math, mtmSources, values);
  assertEq(mtmOther.netInvestmentIncomeCents, 5000, "federalOtherTaxes trader mtm fallback");

  const threshold = params.federal.additionalMedicareThresholdCents;
  const nearThresholdSources = { ...sources, seNetEarningsCents: threshold + 55 };
  const nearThreshold = calculateFederalOtherTaxes(input, params, math, nearThresholdSources, values);
  assertEq(nearThreshold.additionalMedicareTaxCents, 0, "federalOtherTaxes missing forms stays out of extra branch");

  const tipsInput = {
    ...input,
    form4137: {
      owner: "primary",
      employerName: "Tips Co",
      cashTipsReceivedCents: 1,
      tipsReportedToEmployerCents: 0,
      tipsUnder20MonthlyCents: 0,
      allocatedTipsCents: 0,
    },
  };
  const tipsBranch = calculateFederalOtherTaxes(tipsInput, params, math, nearThresholdSources, values);
  assertEq(tipsBranch.additionalMedicareTaxCents, 1, "federalOtherTaxes extra tips branch");
  const overThresholdW2 = {
    id: "w2",
    owner: "primary",
    employer: "Wage Co",
    box1WagesCents: threshold + 1000,
    box2FedWithheldCents: 0,
    box3SsWagesCents: 0,
    box7SocialSecurityTipsCents: 0,
    socialSecurityTaxWithheldCents: 0,
    box5MedicareWagesCents: threshold + 1000,
    box6MedicareWithheldCents: 0,
    state: "NC",
    box16StateWagesCents: 0,
    box17StateWithheldCents: 0,
  };
  const wageBranchInput = { ...tipsInput, w2s: [overThresholdW2] };
  const wageBranch = calculateFederalOtherTaxes(wageBranchInput, params, math, { ...sources, seNetEarningsCents: 5 }, values);
  assertEq(wageBranch.additionalMedicareWageTaxCents, 9, "federalOtherTaxes extra tips wage tax");
  assertEq(wageBranch.additionalMedicareSeTaxCents, 0, "federalOtherTaxes extra tips se tax");
  assertEq(wageBranch.otherTaxesSection.additionalMedicareWageAndRrtaTaxCents, 9, "federalOtherTaxes disclosed wage tax");
  const rrtaW2 = { ...overThresholdW2, rrtaCompensationCents: threshold + 2000 };
  const rrtaBranch = calculateFederalOtherTaxes({ ...input, w2s: [rrtaW2] }, params, math, { ...sources, seNetEarningsCents: 0 }, values);
  assertEq(rrtaBranch.otherTaxesSection.additionalMedicareWageAndRrtaTaxCents, 27, "federalOtherTaxes disclosed wage and rrta tax");
  const wageBranchRounded = calculateFederalOtherTaxes(wageBranchInput, params, math, { ...sources, seNetEarningsCents: 56 }, values);
  assertEq(wageBranchRounded.additionalMedicareSeTaxCents, 1, "federalOtherTaxes extra tips se rounding");
  const belowThresholdW2 = { ...overThresholdW2, box1WagesCents: 1000, box5MedicareWagesCents: 1000 };
  const seBranchInput = { ...tipsInput, w2s: [belowThresholdW2] };
  const seBranch = calculateFederalOtherTaxes(seBranchInput, params, math, { ...nearThresholdSources, seNetEarningsCents: threshold + 5000 }, values);
  assertEq(seBranch.additionalMedicareSeTaxCents > 0, true, "federalOtherTaxes extra tips se branch positive");

  const spouseW2 = {
    id: "sw2",
    owner: "spouse",
    employer: "Spouse Co",
    box1WagesCents: 1000,
    box2FedWithheldCents: 0,
    box3SsWagesCents: 0,
    box7SocialSecurityTipsCents: 0,
    socialSecurityTaxWithheldCents: 0,
    box5MedicareWagesCents: 0,
    box6MedicareWithheldCents: 0,
    box12: [{ code: "A", amountCents: 500 }],
    state: "NC",
    box16StateWagesCents: 0,
    box17StateWithheldCents: 0,
  };
  const spouseW2Input = { ...input, w2s: [spouseW2] };
  const spouseW2Out = calculateFederalOtherTaxes(spouseW2Input, params, math, sources, values);
  assertEq(spouseW2Out.otherTaxesSection.uncollectedFicaTaxCents, 0, "federalOtherTaxes excludes spouse w2 fica");

  const generalInput = { ...input, foreignGeneralIncomeCents: 0, foreignGeneralTaxPaidCents: 0 };
  const generalOut = calculateFederalOtherTaxes(generalInput, params, math, sources, values);
  assertEq(generalOut.form1116General.worldwideTaxableIncomeCents, 0, "federalOtherTaxes senior deduction zero");
}

function simpleModuleChecks() {
  const params = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");
  assertEq(taxParamsFor(2025, "mfj", true).allowsSpouseHsaCoverage, false, "mfj surviving spouse hsa coverage");
  assertEq(miscOwner({ subjectToSeTax: true }, { scheduleCOwner: "spouse" }), "spouse", "miscOwner schedule C fallback");
  assertEq(miscOwner({ subjectToSeTax: false }, { scheduleCOwner: "spouse" }), "primary", "miscOwner primary fallback");

  const spouseRow = { owner: "spouse" };
  const primaryRow = { owner: "primary" };
  const rawInput = {
    w2s: [primaryRow, spouseRow],
    form1099Miscs: [primaryRow, spouseRow],
    form1099Ints: [primaryRow, spouseRow],
    form1099Divs: [primaryRow, spouseRow],
    form1099Gs: [primaryRow, spouseRow],
    form1099Ks: [primaryRow, spouseRow],
    form1099Qs: [primaryRow, spouseRow],
    formW2Gs: [primaryRow, spouseRow],
    form1098Es: [primaryRow, spouseRow],
    scheduleCOwner: "primary",
    capitalLots: [primaryRow, spouseRow],
    k1s: [primaryRow, spouseRow],
    studentLoanInterest: { interestPaidCents: 500, owner: "spouse" },
  };
  const excluded = excludeSpouseW2sAndMiscs(rawInput);
  for (const key of ["form1099Miscs", "form1099Gs", "form1099Ks", "form1099Qs", "formW2Gs", "form1098Es", "k1s"]) {
    assertEq(excluded[key].length, 1, `excludeSpouse ${key} length`);
    assertEq(excluded[key][0].owner, "primary", `excludeSpouse ${key} owner`);
  }
  assertEq(excluded.studentLoanInterest.spouseInterestPaidCents, 0, "excludeSpouse spouse interest zero");
  assertEq(excluded.studentLoanInterest.interestPaidCents, 0, "excludeSpouse spouse owner interest zero");
  const primaryLoan = excludeSpouseW2sAndMiscs({
    ...rawInput,
    studentLoanInterest: { interestPaidCents: 500, owner: "primary" },
  });
  assertEq(primaryLoan.studentLoanInterest.interestPaidCents, 500, "excludeSpouse primary owner interest kept");
  assertEq(primaryLoan.studentLoanInterest.spouseInterestPaidCents, 0, "excludeSpouse primary spouse interest zero");

  assertEq(
    uncodedAdjustmentIsWash({ adjustmentCents: 0, adjustmentCode: undefined, washSaleDisallowedCents: 0 }),
    false,
    "uncodedAdjustmentIsWash zero codes",
  );
  assertEq(
    uncodedAdjustmentIsWash({ adjustmentCents: 1, adjustmentCode: undefined, washSaleDisallowedCents: 1 }),
    true,
    "uncodedAdjustmentIsWash one cents",
  );

  const form461 = calculateForm461(
    { k1s: [] },
    params,
    {
      scheduleCNetProfitCents: 0,
      scheduleFNetProfitCents: 0,
      scheduleEBusinessNetCents: 0,
      section475fTraderMtmOrdinaryCents: 0,
      form4797OrdinaryCents: 0,
    },
    math,
  );
  assertEq(form461.result.worksheet.line5Cents, 0, "form461 line5 scheduleE fallback");

  const disabilityInput = {
    form1099Rs: [
      {
        id: "d",
        payer: "P",
        owner: undefined,
        disabilityBeforeMinimumRetirementAge: true,
        box1GrossDistributionCents: 1000,
        box2aTaxableAmountCents: 1000,
        box7DistributionCode: "3",
        iraSepSimple: false,
        isRothConversion: false,
      },
    ],
  };
  const earned = disabilityPensionEarnedIncomeCents(disabilityInput, { includesSpouseWages: false }, math, "primary");
  assertEq(earned, 1000, "disability earned default owner primary");
  const disabilityReviewRow = {
    id: "r",
    payer: "P",
    owner: "spouse",
    disabilityBeforeMinimumRetirementAge: undefined,
    box1GrossDistributionCents: 1000,
    box2aTaxableAmountCents: 1000,
    box7DistributionCode: "3",
    iraSepSimple: false,
    isRothConversion: false,
  };
  assertEq(disabilityPensionReview({ form1099Rs: [disabilityReviewRow] }).code, "DISABILITY_PENSION_REVIEW", "disability review implicit mfj");
  assertEq(disabilityPensionReview({ taxYear: 2025, form1099Rs: [disabilityReviewRow] }).code, "DISABILITY_PENSION_REVIEW", "disability review implicit mfj with year");
  assertEq(disabilityPensionReview({ taxYear: 2025, filingStatus: "single", form1099Rs: [disabilityReviewRow] }), undefined, "disability review single excludes spouse");

  const saversInput = {
    primary: {
      contributionsCents: 1000,
      distributionsCents: 0,
      ineligible: false,
      ableDesignatedBeneficiary: true,
      ableContributionsCents: 1000,
      ableToWorkEarnedIncomeCents: 0,
      ableEmployerPlanParticipant: false,
    },
  };
  const savers = calculateSaversCredit(saversInput, params, 20_000, 10_000, math);
  assertEq(savers.primaryAbleCapCents > 0, true, "savers able default jurisdiction cap");
  assertEq(saversCreditWarnings(undefined).length, 0, "savers warnings undefined");
  const baseSavers = {
    agiCents: 0,
    ratePercent: 0,
    primaryContributionBaseCents: 0,
    spouseContributionBaseCents: 0,
    contributionBaseCents: 0,
    tentativeCreditCents: 0,
    taxLimitCents: 0,
    creditCents: 0,
  };
  assertEq(saversCreditWarnings(baseSavers).length, 0, "savers warnings zero excess");
  assertEq(saversCreditWarnings({ ...baseSavers, primaryAbleExcessCents: 1 }).length, 1, "savers warnings one excess");

  const f8962Input = {
    familySize: 1,
    region: "contiguous",
    dependentModifiedAgiCents: 0,
    mfsDomesticAbuseOrAbandonmentException: false,
    sharedPolicyAllocation: false,
    alternativeMarriageCalculation: false,
  };
  const f8962 = calculateForm8962(f8962Input, params, 0, 0, math);
  assertEq(f8962.result.totalAptcCents, 0, "form8962 missing annual aptc");
  const f8962Wd = calculateForm8962(f8962Input, params, 0, 0, makeLineMath("wholeDollar"));
  assertEq(f8962Wd.result.totalAptcCents, 0, "form8962 missing annual aptc wholeDollar");

  const rounded = roundColumnTotals({ proceedsCents: 149, basisCents: 250, adjustmentCents: 49, gainLossCents: -150 }, "wholeDollar");
  assertEq(rounded.proceedsCents, 100, "roundColumnTotals whole proceeds");
  assertEq(rounded.basisCents, 300, "roundColumnTotals whole basis");
  assertEq(rounded.adjustmentCents, 0, "roundColumnTotals whole adjustment");
  const unrounded = roundColumnTotals({ proceedsCents: 149, basisCents: 250, adjustmentCents: 49, gainLossCents: -150 }, "cents");
  assertEq(unrounded.proceedsCents, 149, "roundColumnTotals cents proceeds");
  assertEq(unrounded.basisCents, 250, "roundColumnTotals cents basis");
  assertEq(unrounded.adjustmentCents, 49, "roundColumnTotals cents adjustment");

  const nonJointBase = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" });
  const warningInput1 = {
    ...nonJointBase,
    form1099Ints: [{ id: "i0", payer: "A", owner: "primary", box1InterestCents: 1 }, { id: "i1", payer: "B", owner: "spouse", box1InterestCents: 1 }],
    scheduleCBusinesses: undefined,
  };
  const warning1 = nonJointSpouseWarnings(warningInput1, 0);
  assertEq(warning1[0].target.index, 1, "nonJoint warnings first spouse index");
  assertEq(warning1[0].target.group, "form1099Ints", "nonJoint warnings first spouse group");
  const warningInput2 = {
    ...nonJointBase,
    form1099Ints: [{ id: "i0", payer: "A", owner: "spouse", box1InterestCents: 1 }, { id: "i1", payer: "B", owner: "spouse", box1InterestCents: 1 }],
  };
  const warning2 = nonJointSpouseWarnings(warningInput2, 0);
  assertEq(warning2[0].target.index, 0, "nonJoint warnings repeated spouse keeps first");
  const warningInput3 = {
    ...nonJointBase,
    spouseScheduleCNetProfitCents: 1,
    scheduleCBusinesses: undefined,
  };
  const warning3 = nonJointSpouseWarnings(warningInput3, 0);
  assertEq(warning3[0].message.includes("Schedule C (1)"), true, "nonJoint warnings missing schedule C businesses");

  const wsInput = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    federalDependentCredits: { dependents: [] },
  });
  const wsResult = coordinateSchedule8812WorksheetB(wsInput, params, math, {
    agiCents: 0,
    taxAfterForeignCreditCents: 0,
    foreignTaxCreditRequiresForm1116: false,
    wagesCents: 0,
    scheduleCNetProfitCents: 0,
    deductibleHalfSeTaxCents: 0,
  }, { form8396CurrentYear: undefined, section911MagiCents: 0, taxAfterForm5695PartIICents: 0 });
  assertEq("creditLimitWorksheetBCents" in wsResult.coordinatedDependentCreditInputs, false, "schedule8812 absent form5695 keeps inputs");
}

function addedTargetChecks() {
  assertJson(EIC_YEAR_PARAMS[2025].earnedIncomeAmountCents, [849_000, 1_273_000, 1_788_000, 1_788_000], "eic params earned");
  assertJson(EIC_YEAR_PARAMS[2025].maxCreditCents, [64_900, 432_800, 715_200, 804_600], "eic params max credit");
  const math = makeLineMath("cents");
  const plainLot = { id: "p", description: "Plain", isMarkToMarket: false, proceedsCents: 100, costBasisCents: 50 };
  const mtmLot = (over = {}) => ({
    id: "m",
    description: "MTM",
    dateAcquired: "2025-01-01",
    dateSold: "2025-01-02",
    isMarkToMarket: true,
    proceedsCents: 500,
    costBasisCents: 200,
    ...over,
  });
  const plain = evaluateTraderMtm([plainLot], undefined, math);
  assertEq(plain.result, undefined, "traderMtm plain result undefined");
  assertEq(plain.nonMtmLots.length, 1, "traderMtm plain non mtm length");
  const elected = evaluateTraderMtm([mtmLot()], undefined, math);
  assertEq(elected.result.hasSection475Election, true, "traderMtm one mtm election flag");
  assertEq(elected.result.entries.length, 1, "traderMtm one mtm entries");
  assertEq(elected.result.netOrdinaryGainLossCents, 300, "traderMtm one mtm gain");
  const explicitElection = evaluateTraderMtm([plainLot], { hasSection475Election: true }, math);
  assertEq(explicitElection.result.hasSection475Election, true, "traderMtm explicit election");
  assertEq(explicitElection.result.entries.length, 0, "traderMtm explicit election no entries");
  assertEq(explicitElection.nonMtmLots.length, 1, "traderMtm explicit election non mtm lots");
  const noDates = evaluateTraderMtm([mtmLot({ dateAcquired: undefined, dateSold: undefined })], undefined, math);
  assertEq("dateAcquired" in noDates.result.entries[0], false, "traderMtm missing acquired date key");
  assertEq("dateSold" in noDates.result.entries[0], false, "traderMtm missing sold date key");
  const adjustments = evaluateTraderMtm([plainLot], {
    hasSection475Election: true,
    electionDate: undefined,
    adjustments: [{ description: "Adj", proceedsCents: 300, costBasisCents: 100 }],
  }, math);
  assertEq("electionDate" in adjustments.result, false, "traderMtm missing election date key");
  assertEq("id" in adjustments.result.entries[0], false, "traderMtm missing adjustment id key");
  assertEq("dateAcquired" in adjustments.result.entries[0], false, "traderMtm missing adjustment acquired key");
  assertEq("dateSold" in adjustments.result.entries[0], false, "traderMtm missing adjustment sold key");
  assertEq(adjustments.result.entries[0].ordinaryGainLossCents, 200, "traderMtm adjustment gain");
}

export function runAstMutationChecks5() {
  scheduleDChecks();
  federalOtherTaxesChecks();
  simpleModuleChecks();
  addedTargetChecks();
}
