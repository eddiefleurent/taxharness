import { calculateForm2441 } from "../../src/tax/core/form-2441.ts";
import { calculateStudentLoanInterest } from "../../src/tax/core/individual-adjustments.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.ts";
import { schedule8812Exclusions } from "../../src/tax/dependent-credits-special.ts";
import { calculateReturn } from "../../src/tax/engine.ts";
import { calculateForm461 } from "../../src/tax/form-461.ts";
import { calculateForm4952, investmentCapitalGains } from "../../src/tax/form-4952.ts";
import { form2555AgiItems } from "../../src/tax/form-2555.ts";
import { line5WorksheetPreferential } from "../../src/tax/form-8615-worksheet.ts";
import { applyRevProc200514Coordination } from "../../src/tax/form-8824-section121.ts";
import { calculateAdoptionCredit } from "../../src/tax/individual-credits.ts";
import { k1QbiItem, qbiInputWithK1Trades } from "../../src/tax/k1-qbi.ts";
import { k1ScheduleSeCents } from "../../src/tax/k1-self-employment.ts";
import { calculateScheduleD, section1231OrdinaryLossCents } from "../../src/tax/schedule-d.ts";
import { applyWashSaleRollover } from "../../src/tax/wash-sale-rollover.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks9() {
  const p25 = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");

  const wsRoll = applyWashSaleRollover(
    [
      {
        id: "r1",
        symbol: "AAPL",
        description: "AAPL",
        dateAcquired: "2025-01-05",
        dateSold: "2025-02-01",
        quantity: 3,
        costBasisCents: 1000,
        proceedsCents: 1500,
        washSaleDisallowedCents: 0,
        term: "short",
      },
    ],
    [
      {
        lossLotId: "w1",
        acquisitionId: "acq1",
        securityKey: "AAPL",
        replacementAcquiredDate: "2025-01-05",
        tackedAcquiredDate: "2024-12-20",
        basisAdjustmentCents: 100,
        microShares: 1_000_000,
      },
    ],
  );
  assertEq(wsRoll.lots.length, 2, "washSale splitCents 2 pieces");
  assertEq(wsRoll.lots[0]?.costBasisCents, 333, "washSale splitCents piece 0");
  assertEq(wsRoll.lots[1]?.costBasisCents, 667, "washSale splitCents piece 1 -allocated");

  const k1Se = k1ScheduleSeCents(
    { form: "1065", limitedPartner: false, selfEmploymentEarningsCents: 500_000, guaranteedPaymentsCents: 0 },
    100_000,
  );
  assertEq(k1Se.scheduleSeCents, 400_000, "k1-self-employment -allowedSection179Cents");

  const k1Qbi = qbiInputWithK1Trades(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      k1s: [
        {
          id: "k1",
          entityType: "P",
          entityName: "P",
          qbi: { trade: true, qbiCents: 500_000, ptpCents: 0, isSstb: false, materialParticipation: true },
        },
      ],
    }),
    { scheduleCNetProfitCents: 0, scheduleFNetProfitCents: 0, hasScheduleCActivity: false, businessW2WagesCents: 0, businessUbiaCents: 0 },
    {
      activities: [{ sourceKind: "k1", sourceIndex: 0, priorSuspendedLossCents: 100_000, disallowedCarryforwardOutCents: 0 }],
      primaryK1HalfSeTaxCents: 0,
      spouseK1HalfSeTaxCents: 0,
    },
  );
  assertEq(k1Qbi.qbiTrades?.[0]?.qbiCents, 400_000, "k1-qbi -activity.priorSuspendedLossCents");
  const k1Item = k1QbiItem(
    ScheduleK1DetailSchema.parse({ id: "k1", entityName: "P", form: "1065", owner: "primary", qbiIncomeCents: 500_000 }),
    { categories: [], priorAtRiskUsedCents: 100_000 },
  );
  assertEq(k1Item?.qbiCents, 400_000, "k1-qbi k1QbiItem -row.priorAtRiskUsedCents");

  const f2555In = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    foreignEarnedIncome: [
      {
        owner: "primary",
        qualifyingTest: "bona_fide_residence",
        foreignEarnedWagesCents: 5_000_000,
        qualifyingDays: 365,
      },
    ],
  });
  assertEq(form2555AgiItems(f2555In, p25, math).schedule1Line8dCents, -5_000_000, "f2555 -netExclusionCents");

  const nolObbb = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      obbbDeductions: { qualifiedTipsCents: 500_000 },
      nolCarryforward: { post2017CarryforwardCents: 5_000_000 },
    }),
  );
  assertEq(nolObbb.federal.nolCarryforward?.post2017AllowedCents, 2_340_000, "pre-nol -ded.obbbDeductionsCents");

  const f8615Pref = line5WorksheetPreferential(
    {
      line1Cents: 1_000_000,
      line2Cents: 200_000,
      line5Cents: 730_000,
      baseCents: 135_000,
      secondThresholdCents: 270_000,
      directlyConnectedCents: 0,
      qualifiedDividendsCents: 600_000,
      netCapitalGainCents: 600_000,
    },
    math,
  );
  assertEq(f8615Pref.netCapitalGainCents, 292_000, "f8615 -qualifiedDividendsInLine5");

  const adopt = calculateAdoptionCredit(
    {
      carryforwards: [],
      children: [{ id: "a1", qualifiedExpensesCents: 1_000_000, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
    },
    p25,
    27_919_000,
    5_000_000,
    math,
  );
  assertEq(adopt?.children[0]?.phaseoutReductionCents, 500_000, "individual-credits adoption -creditAfterPhaseoutCents");

  const s1231 = section1231OrdinaryLossCents(
    TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", form4797Section1231GainCents: -100 }),
    math,
  );
  assertEq(s1231, -100, "scheduleD section1231OrdinaryLossCents default=0");

  const schD = calculateScheduleD(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      priorShortTermLossCarryforwardCents: 200_000,
      priorLongTermLossCarryforwardCents: 300_000,
    }),
    p25,
    0,
    math,
  );
  assertEq(schD.netShortTermGainLossCents, -200_000, "scheduleD -priorShortTermLossCarryforwardCents");
  assertEq(schD.netLongTermGainLossCents, -300_000, "scheduleD -priorLongTermLossCarryforwardCents");

  const stuLoan = calculateStudentLoanInterest({ interestPaidCents: 250_000 }, p25, 9_250_000, math);
  assertEq(stuLoan?.phaseoutReductionCents, 125_000, "individual-adjustments studentLoan -deductionCents");

  const f2441 = calculateForm2441(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 500_000, box2FedWithheldCents: 0 }],
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    }),
    p25,
    {
      agiCents: 500_000,
      taxAfterForeignCreditCents: 1_000_000,
      seEarnings: { primary: { profitCents: 0, deductibleHalfSeTaxCents: 0 }, spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0 } },
      primaryExcludedForeignEarnedIncomeCents: 400_000,
    },
    math,
  );
  assertEq(f2441.result?.creditCents, 35_000, "f2441 -excludedForeignEarnedIncomeCents");

  const depExcl = schedule8812Exclusions({}, math);
  assertEq(depExcl.line2bCents, 0, "dependent-credits-special default form2555AddBackCents=0");

  const f4952 = calculateForm4952(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      investmentInterestExpenseCents: 500_000,
      scheduleA: {
        investmentInterest: {
          currentYearExpenseCents: 500_000,
          priorYearCarryforwardCents: 0,
          investmentExpensesCents: 100_000,
          electedQualifiedDividendsAndLtcgCents: 0,
        },
      },
    }),
    {
      taxableInterestCents: 300_000,
      ordinaryDividendsCents: 0,
      qualifiedDividendsCents: 0,
      combinedCapitalGainLossCents: 0,
      netLongTermGainLossCents: 0,
    },
    math,
  );
  assertEq(f4952.result?.deductibleCents, 200_000, "f4952 -investmentExpensesCents");
  assertEq(f4952.result?.carryforwardOutCents, 300_000, "f4952 -deductibleCents");

  const invCap = investmentCapitalGains({
    combinedCapitalGainLossCents: 500_000,
    netLongTermGainLossCents: 500_000,
    homeSale: { taxableShortTermGainCents: 0, taxableLongTermGainCents: 200_000 },
  });
  assertEq(invCap.investmentNetLongTermCents, 300_000, "f4952 investmentCapitalGains -homeSaleLongTermCents");

  const f461 = calculateForm461(
    {
      k1s: [
        {
          id: "k1",
          entityType: "P",
          entityName: "P",
          nonpassiveIncomeCents: 100_000,
          nonpassiveLossCents: 200_000,
          section179Cents: 50_000,
        },
      ],
    },
    p25,
    {
      scheduleCNetProfitCents: -40_000_000,
      scheduleFNetProfitCents: 0,
      scheduleEBusinessNetCents: -100_000,
      section475fTraderMtmOrdinaryCents: 0,
      form4797OrdinaryCents: 0,
    },
    math,
  );
  assertEq(f461.result.scheduleERentalAndPassiveCents, 50_000, "f461 -k1.nonpassiveLoss -k1.section179 -scheduleENonpassiveK1Cents");

  const f8824 = applyRevProc200514Coordination({
    realizedGainOrLossCents: 30_000_000,
    netBootReceivedCents: 20_000_000,
    isRealProperty: true,
    requestedRecaptureCents: 10_000_000,
    totalUnrecaptured1250Cents: 5_000_000,
    applicableSection121CapCents: 25_000_000,
    relinquishedBasisCents: 10_000_000,
    bootPaidCents: 0,
    liabilitiesAssumedCents: 0,
    exchangeExpensesCents: 0,
    cashBootReceivedCents: 20_000_000,
    liabilitiesRelievedCents: 0,
  });
  assertEq(f8824.section121ExcludedGainCents, 15_000_000, "f8824 -nonExcludableDepreciationGainCents");
  assertEq(f8824.recognizedGainCents, 5_000_000, "f8824 -section121ExcludedGainCents");
}
