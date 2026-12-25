import {
  computeScheduleBracketTax,
  federalTaxTableMidpointCents,
  ordinaryIncomeTax,
  taxTableMidpointCents,
} from "../../src/tax/brackets.ts";
import { calculateEarnedIncomeCredit, EarnedIncomeCreditInputSchema } from "../../src/tax/core/eic.ts";
import { calculateHsaDeduction } from "../../src/tax/core/form-8889.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { Section1244InputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateForm5329 } from "../../src/tax/form-5329.ts";
import { computeForm8582MagiCents, limitPassiveRentalLoss } from "../../src/tax/form-8582.ts";
import { prorateCents } from "../../src/tax/form-8615-worksheet.ts";
import { evaluateAmtWithExclusionItems, isoDispositionWarnings } from "../../src/tax/form-8801.ts";
import { calculateQbiDeduction } from "../../src/tax/form-8995a.ts";
import { foreignAssetReporting } from "../../src/tax/foreign-assets.ts";
import { qbiInputWithK1Trades } from "../../src/tax/k1-qbi.ts";
import { nonItemizerCharitableDeductionCents, scheduleOneADeductionsCents } from "../../src/tax/obbb-deductions.ts";
import { allocateCentsByBigIntWeights } from "../../src/tax/qbi-shared-deductions.ts";
import { calculateScheduleA, limitNiitAllocableDeductions } from "../../src/tax/schedule-a.ts";
import { expandScheduleK1s } from "../../src/tax/schedule-k1-routing.ts";
import { calculateSection1244 } from "../../src/tax/section-1244.ts";
import { runAstMutationChecks2 } from "./bun_sync_runner_ast_checks_2.js";
import { runAstMutationChecks3 } from "./bun_sync_runner_ast_checks_3.js";
import { runAstMutationChecks4 } from "./bun_sync_runner_ast_checks_4.js";
import { runAstMutationChecks5 } from "./bun_sync_runner_ast_checks_5.js";
import { runAstMutationChecks6 } from "./bun_sync_runner_ast_checks_6.js";
import { foreignTaxCreditChecks } from "./bun_sync_runner_ast_checks_7.js";
import { electiveDeferralsChecks } from "./bun_sync_runner_ast_checks_7a.js";
import { specialAdjustmentsChecks } from "./bun_sync_runner_ast_checks_7b.js";
import { iraDeductionChecks } from "./bun_sync_runner_ast_checks_7c.js";
import { form4562Checks } from "./bun_sync_runner_ast_checks_7d.js";
import { runAstMutationChecks8 } from "./bun_sync_runner_ast_checks_8.js";
import { runAstMutationChecks9 } from "./bun_sync_runner_ast_checks_9.js";
import { runAstMutationChecks10 } from "./bun_sync_runner_ast_checks_10.js";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks(input) {
  const extra = input.extraForms ?? {};
  const ws = input.worksheets ?? {};

  if ((input.qdcg ?? []).length > 0 || (input.scheduleDWorksheet ?? []).length > 0) {
    assertEq(taxTableMidpointCents(400), 0, "taxTableMidpointCents(4)");
    assertEq(taxTableMidpointCents(499), 0, "taxTableMidpointCents(<5)");
    assertEq(taxTableMidpointCents(500), 1_000, "taxTableMidpointCents(5)");
    assertEq(taxTableMidpointCents(1_500), 2_000, "taxTableMidpointCents(15)");
    assertEq(taxTableMidpointCents(2_499), 2_000, "taxTableMidpointCents(24.99)");
    assertEq(taxTableMidpointCents(2_500), 3_750, "taxTableMidpointCents(25)");
    assertEq(taxTableMidpointCents(5_000), 6_250, "taxTableMidpointCents(50)");
    assertEq(taxTableMidpointCents(299_999), 298_750, "taxTableMidpointCents(2999.99)");
    assertEq(taxTableMidpointCents(300_000), 302_500, "taxTableMidpointCents(3000)");
    assertEq(taxTableMidpointCents(305_000), 307_500, "taxTableMidpointCents(3050)");
    assertEq(federalTaxTableMidpointCents(500_000, "wholeDollar"), 502_500, "federalTaxTableMidpointCents(wd,<100k)");
    assertEq(federalTaxTableMidpointCents(500_000, "cents"), undefined, "federalTaxTableMidpointCents(cents)");
    assertEq(federalTaxTableMidpointCents(10_000_000, "wholeDollar"), undefined, "federalTaxTableMidpointCents(>=100k)");
    const p25 = taxParamsFor(2025, "single");
    assertEq(computeScheduleBracketTax(500_000, p25.federal.ordinaryBrackets, "wholeDollar"), 50_000, "computeScheduleBracketTax(wd)");
    assertEq(computeScheduleBracketTax(1_234_567, p25.federal.ordinaryBrackets, "cents"), 124_298, "computeScheduleBracketTax(cents)");
    assertEq(computeScheduleBracketTax(1_234_567, p25.federal.ordinaryBrackets, "wholeDollar"), 124_300, "computeScheduleBracketTax(wd2)");
    const fullRateBrackets = [
      { upToCents: 100, rate: 0.1 },
      { upToCents: Number.POSITIVE_INFINITY, rate: 1 },
    ];
    assertEq(computeScheduleBracketTax(1, [{ upToCents: Number.POSITIVE_INFINITY, rate: 1 }], "cents"), 1, "forEachBracketSlice 1c");
    assertEq(computeScheduleBracketTax(101, fullRateBrackets, "cents"), 11, "forEachBracketSlice remaining 1c");
    assertEq(
      ordinaryIncomeTax(
        10_000_499,
        [
          { upToCents: 10_000_499, rate: 0.5 },
          { upToCents: Number.POSITIVE_INFINITY, rate: 1 },
        ],
        "wholeDollar",
      ),
      5_000_200,
      "ordinaryIncomeTax wholeDollar offset 0",
    );
    assertEq(ordinaryIncomeTax(2_000_000, p25.federal.ordinaryBrackets, "cents"), 216_150, "ordinaryIncomeTax(20k,cents)");
  }

  if ((extra.qbiMulti ?? []).length > 0) {
    const tie3a = allocateCentsByBigIntWeights(1, [1, 1, 1], 1, ["c", "b", "a"]);
    assertEq(tie3a[0], 0, "allocate tie c,b,a [0]");
    assertEq(tie3a[1], 0, "allocate tie c,b,a [1]");
    assertEq(tie3a[2], 1, "allocate tie c,b,a [2]");
    const tie3b = allocateCentsByBigIntWeights(2, [1, 1, 1], 1, ["b", "a", "a"]);
    assertEq(tie3b[0], 0, "allocate tie b,a,a [0]");
    assertEq(tie3b[1], 1, "allocate tie b,a,a [1]");
    assertEq(tie3b[2], 1, "allocate tie b,a,a [2]");
    const tie3c = allocateCentsByBigIntWeights(1, [1, 1, 1], 1, ["a", "a", "b"]);
    assertEq(tie3c[0], 1, "allocate tie a,a,b [0]");
    assertEq(tie3c[1], 0, "allocate tie a,a,b [1]");
    const tie4 = allocateCentsByBigIntWeights(1, [1, 1, 1, 1], 1, ["b", "a", "a", "c"]);
    assertEq(tie4[1], 1, "allocate tie b,a,a,c [1]");
    assertEq(tie4[2], 0, "allocate tie b,a,a,c [2]");
    const p25 = taxParamsFor(2025, "single");
    const math = makeLineMath("cents");
    const qbiAgg = calculateQbiDeduction(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        qbiTrades: [
          { id: "t1", qbiCents: 1_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
          { id: "t2", qbiCents: 1_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        ],
        qbiAggregations: [
          { name: "NamedAgg", tradeIds: ["t1", "t1"] },
          { tradeIds: ["t1", "t2", "missing"] },
          { tradeIds: ["t1", "t2"] },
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
    assertEq(qbiAgg.warnings[0]?.message.includes("NamedAgg"), true, "aggregationAssignment name fallback");
    assertEq(qbiAgg.warnings[1]?.message.includes("aggregation-2"), true, "aggregationAssignment index+1 fallback");
    assertEq(qbiAgg.warnings.length, 2, "aggregationAssignment 2 ignored + 1 valid");
  }

  if ((extra.eic ?? []).length > 0) {
    const p23 = taxParamsFor(2023, "single");
    const wd = makeLineMath("wholeDollar");
    const r23 = calculateEarnedIncomeCredit(
      EarnedIncomeCreditInputSchema.parse({ qualifyingChildrenCount: 0 }),
      p23,
      { earnedIncomeCents: 995_000, agiCents: 995_000, combatPayCents: 0, investmentIncomeCents: 0 },
      wd,
    );
    assertEq(r23.result.creditCents, 58_600, "EIC 2023 tier0 wholeDollar 9950");
    const p22 = taxParamsFor(2022, "single");
    const r22 = calculateEarnedIncomeCredit(
      EarnedIncomeCreditInputSchema.parse({ qualifyingChildrenCount: 1 }),
      p22,
      { earnedIncomeCents: 2_260_000, agiCents: 2_260_000, combatPayCents: 0, investmentIncomeCents: 0 },
      wd,
    );
    assertEq(r22.result.creditCents, 333_400, "EIC 2022 tier1 wholeDollar midpoint 22600");
  }

  if ((ws.hsa ?? []).length > 0) {
    const p25 = taxParamsFor(2025, "single");
    const hsaDeath = calculateHsaDeduction(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        hsa: { coverage: "self" },
        form1099SAs: [
          {
            id: "sa-death",
            owner: "primary",
            accountType: "hsa",
            box1GrossDistributionCents: 10_000,
            box2EarningsOnExcessCents: 0,
            box3DistributionCode: "4",
            distributionCode: "4",
            box4FmvOnDateOfDeathCents: 50_000,
            qualifiedMedicalExpensesCents: 0,
          },
        ],
      }),
      p25,
      makeLineMath("cents"),
    );
    assertEq(hsaDeath.taxableIncomeCents, 50_000, "HSA code 4 death FMV");
  }

  if ((extra.form8615Worksheet ?? []).length > 0) {
    assertEq(prorateCents(100, 1, 3), 33, "prorateCents(100,1,3)");
    assertEq(prorateCents(100, 2, 3), 67, "prorateCents(100,2,3)");
  }

  if ((extra.section1244 ?? []).length > 0) {
    const s1244 = calculateSection1244(
      Section1244InputSchema.parse({
        losses: [
          { description: "Z-Long", term: "long", proceedsCents: 0, costBasisCents: 4_000_000 },
          { description: "A-Short", term: "short", proceedsCents: 0, costBasisCents: 4_000_000 },
        ],
      }),
      taxParamsFor(2025, "single"),
      makeLineMath("cents"),
    );
    assertEq(s1244?.result.entries[0]?.ordinaryLossCents, 4_000_000, "section1244 ordinary Z-Long (long)");
    assertEq(s1244?.result.entries[1]?.ordinaryLossCents, 1_000_000, "section1244 ordinary A-Short (short)");
    const s1244Rev = calculateSection1244(
      Section1244InputSchema.parse({
        losses: [
          { description: "A-Short", term: "short", proceedsCents: 0, costBasisCents: 4_000_000 },
          { description: "Z-Long", term: "long", proceedsCents: 0, costBasisCents: 4_000_000 },
        ],
      }),
      taxParamsFor(2025, "single"),
      makeLineMath("cents"),
    );
    assertEq(s1244Rev?.result.entries[0]?.ordinaryLossCents, 1_000_000, "section1244 reverse order A-Short gets remainder");
    assertEq(s1244Rev?.result.entries[1]?.ordinaryLossCents, 4_000_000, "section1244 reverse order Z-Long gets priority");
  }

  if ((ws.form8582 ?? []).length > 0 || (extra.form8582Activities ?? []).length > 0) {
    const math = makeLineMath("cents");
    const negMagi = computeForm8582MagiCents({
      taxYear: 2025,
      incomeBeforeScheduleECents: 0,
      portfolioRoyaltiesCents: 0,
      magiScheduleECents: 0,
      adjustmentsCents: 50_000,
      deductibleHalfSeTaxCents: 0,
      input: {},
      math,
    });
    assertEq(negMagi, 0, "computeForm8582MagiCents negative floor");
    const p25 = taxParamsFor(2025, "single");
    const rentalRes = limitPassiveRentalLoss(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        scheduleEProperties: [{ id: "p1", name: "P1", propertyType: "1", rentsReceivedCents: 0, expensesCents: 100_000, activeParticipation: true }],
      }),
      p25,
      0,
      50_000,
      math,
    );
    assertEq(rentalRes.eicScheduleEInvestmentIncomeCents, 0, "limitPassiveRentalLoss floorZeroCents neg");
    const posRes = limitPassiveRentalLoss(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        scheduleEOrdinaryIncomeCents: 200_000,
      }),
      p25,
      0,
      0,
      math,
    );
    assertEq(posRes.eicScheduleEInvestmentIncomeCents, 200_000, "limitPassiveRentalLoss floorZeroCents pos");
  }

  if ((extra.form8801 ?? []).length > 0) {
    const p25 = taxParamsFor(2025, "single");
    const math = makeLineMath("cents");
    const noAmt = evaluateAmtWithExclusionItems(
      {
        isoBargainElementCents: 0,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 1_000_000,
        taxableIncomeCents: 1_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: p25.federal.standardDeductionCents,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 100_000,
        appliedForeignTaxCreditCents: 0,
      },
      {},
      p25,
      "cents",
      math,
    );
    assertEq(noAmt.tentativeAmt, undefined, "evaluateAmtWithExclusionItems no tentativeAmt");
    assertEq(noAmt.exclusionTentativeMinimumTaxCents, 0, "evaluateAmtWithExclusionItems no exclusionTmt");
    const withIso = evaluateAmtWithExclusionItems(
      {
        isoBargainElementCents: 20_000_000,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 10_000_000,
        taxableIncomeCents: 10_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: p25.federal.standardDeductionCents,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 2_000_000,
        appliedForeignTaxCreditCents: 0,
      },
      {},
      p25,
      "cents",
      math,
    );
    assertEq((withIso.tentativeAmt?.tentativeMinimumTaxCents ?? 0) > withIso.exclusionTentativeMinimumTaxCents, true, "evaluateAmtWithExclusionItems iso exclusion < full TMT");
    const noIsoWarns = isoDispositionWarnings({ taxYear: 2025 });
    assertEq(noIsoWarns.length, 0, "isoDispositionWarnings undefined equityCompFacts");
  }

  if ((extra.obbb ?? []).length > 0) {
    assertEq(nonItemizerCharitableDeductionCents({}), 0, "nonItemizerCharitableDeductionCents empty");
    assertEq(nonItemizerCharitableDeductionCents({ obbbDeductions: { nonItemizerCharitableDeductionCents: 50_000 } }), 50_000, "nonItemizerCharitableDeductionCents value");
    assertEq(scheduleOneADeductionsCents({ obbbDeductionsCents: 12_300 }), 12_300, "scheduleOneADeductionsCents fallback");
    assertEq(
      scheduleOneADeductionsCents({
        obbbDeductionsCents: 100_000,
        obbbDeductions: {
          tipsDeductionCents: 10_000,
          overtimeDeductionCents: 20_000,
          seniorDeductionCents: 30_000,
          autoLoanInterestDeductionCents: 5_000,
        },
      }),
      65_000,
      "scheduleOneADeductionsCents sum",
    );
  }

  if ((extra.foreignAssets ?? []).length > 0) {
    const p25 = taxParamsFor(2025, "single");
    const fa = foreignAssetReporting(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        foreignAssets: {
          assets: [
            {
              id: "fa-1",
              owner: "primary",
              kind: "financial_account",
              interest: "financial_interest",
              maxValueCents: 35_000_000,
              yearEndValueCents: 25_000_000,
            },
          ],
        },
      }),
      p25,
      true,
    );
    assertEq(fa?.form8938.livesAbroad, true, "foreignAssetReporting livesAbroad fallback from qualifiesAbroad");
  }

  if ((extra.scheduleK1 ?? []).length > 0) {
    const expanded = expandScheduleK1s(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        scheduleK1s: [
          {
            id: "k1-1",
            entityName: "Acme LP",
            form: "1065",
            owner: "primary",
            ordinaryBusinessCents: -100_000,
          },
        ],
        partnershipBases: [{ id: "b1", entityName: "Acme LP", k1Id: "k1-1", beginningBasisCents: 50_000 }],
      }),
    );
    const leg = expanded.input.k1s?.[0];
    assertEq(leg?.foreignPartnership, false, "legacyK1 foreignPartnership");
    assertEq(leg?.basisComputationRequired, false, "legacyK1 basisComputationRequired");
    assertEq(leg?.someNotAtRisk, false, "legacyK1 someNotAtRisk");
    assertEq(expanded.input.partnershipBases?.[0]?.losses?.ordinaryBusiness?.carryoverCents, 0, "mergedLosses carryoverCents 0");
  }

  if ((extra.k1Qbi ?? []).length > 0) {
    const qbiIn = qbiInputWithK1Trades(
      {
        k1s: [
          {
            entityName: "Acme LP",
            entityType: "P",
            owner: "primary",
            foreignPartnership: false,
            basisComputationRequired: false,
            someNotAtRisk: false,
            passiveIncomeCents: 0,
            passiveLossCents: 0,
            nonpassiveIncomeCents: 0,
            nonpassiveLossCents: 0,
            section179Cents: 0,
            qbiW2WagesCents: 0,
            qbiUbiaCents: 0,
            priorSuspendedLossCents: 0,
            disposedInFull: false,
            qbi: { trade: true, qbiCents: 100_000, ptpCents: 0, isSstb: false, materialParticipation: true },
          },
        ],
        qbiW2WagesCents: 0,
        qbiUbiaCents: 0,
        qbiIsSstb: false,
        qbiMaterialParticipation: false,
      },
      {
        scheduleCNetProfitCents: 0,
        scheduleFNetProfitCents: 0,
        hasScheduleCActivity: false,
        businessW2WagesCents: 0,
        businessUbiaCents: 0,
      },
      { activities: [], primaryK1HalfSeTaxCents: 0, spouseK1HalfSeTaxCents: 0 },
    );
    assertEq(qbiIn.qbiTrades?.[0]?.name, "K-1 1", "k1QbiTrades fallback name");
  }

  if ((ws.scheduleA ?? []).length > 0) {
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
    const boatCase = (boatOrRv) =>
      calculateScheduleA(
        {
          ...schBase,
          secondHomeBoatOrRv: { interestCents: 500_000, averageBalanceCents: 10_000_000, ...boatOrRv },
        },
        10_000_000,
        p25,
        math,
      ).mortgageInterestCents;
    assertEq(
      boatCase({ hasSleepingSpace: true, hasCookingFacilities: true, hasToiletFacilities: true, rentedDuringYear: false, rentalDays: 0, personalUseDays: 0 }),
      500_000,
      "boatOrRv not rented",
    );
    assertEq(
      boatCase({ hasSleepingSpace: false, hasCookingFacilities: true, hasToiletFacilities: true, rentedDuringYear: false, rentalDays: 0, personalUseDays: 0 }),
      0,
      "boatOrRv missing sleeping",
    );
    assertEq(
      boatCase({ hasSleepingSpace: true, hasCookingFacilities: true, hasToiletFacilities: true, rentedDuringYear: false, rentalDays: 1, personalUseDays: 0 }),
      0,
      "boatOrRv 1 rental day",
    );
    assertEq(
      boatCase({ hasSleepingSpace: true, hasCookingFacilities: true, hasToiletFacilities: true, rentedDuringYear: true, rentalDays: 10, personalUseDays: 14 }),
      0,
      "boatOrRv 14 personal days boundary",
    );
    assertEq(
      boatCase({ hasSleepingSpace: true, hasCookingFacilities: true, hasToiletFacilities: true, rentedDuringYear: false, rentalDays: 150, personalUseDays: 15 }),
      0,
      "boatOrRv 10% rental days exact tie",
    );
    assertEq(
      boatCase({ hasSleepingSpace: true, hasCookingFacilities: true, hasToiletFacilities: true, rentedDuringYear: false, rentalDays: 149, personalUseDays: 15 }),
      500_000,
      "boatOrRv >14 and >10% qualifies",
    );
    const niit25 = limitNiitAllocableDeductions(100_000, 200_000, 150_000, p25, math);
    assertEq(niit25.investmentInterestCents, 100_000, "limitNiitAllocableDeductions 2025 inv");
    assertEq(niit25.niitAllocableStateTaxCents, 200_000, "limitNiitAllocableDeductions 2025 state");
    const niit26Cap = limitNiitAllocableDeductions(100_000, 200_000, 150_000, p26, math);
    assertEq(niit26Cap.investmentInterestCents, 50_000, "limitNiitAllocableDeductions 2026 inv");
    assertEq(niit26Cap.niitAllocableStateTaxCents, 100_000, "limitNiitAllocableDeductions 2026 state");
    const niit26One = limitNiitAllocableDeductions(1, 0, 0, p26, math);
    assertEq(niit26One.investmentInterestCents, 0, "limitNiitAllocableDeductions 2026 allocable=1 allowed=0");
    const niit26Zero = limitNiitAllocableDeductions(0, -100, 0, p26, math);
    assertEq(niit26Zero.investmentInterestCents, 0, "limitNiitAllocableDeductions 2026 zero inv");
    assertEq(niit26Zero.niitAllocableStateTaxCents, 0, "limitNiitAllocableDeductions 2026 zero state");
    const niit26Under = limitNiitAllocableDeductions(100_000, 100_000, 300_000, p26, math);
    assertEq(niit26Under.investmentInterestCents, 100_000, "limitNiitAllocableDeductions 2026 uncapped");
    const niit26NegItem = limitNiitAllocableDeductions(100_000, 100_000, -50_000, p26, math);
    assertEq(niit26NegItem.investmentInterestCents, 0, "limitNiitAllocableDeductions 2026 neg itemized");
    const schSales = calculateScheduleA(
      { ...schBase, stateAndLocalTaxesCents: 100_000, stateAndLocalGeneralSalesTaxCents: 200_000, niitAllocableStateTaxCents: 50_000 },
      5_000_000,
      p25,
      math,
    );
    assertEq(schSales.niitAllocableStateTaxCents, 0, "scheduleA sales election niitAllocableStateTaxCents");
    const schProp = calculateScheduleA(
      { ...schBase, stateAndLocalTaxesCents: 100_000, realEstateTaxesCents: undefined, personalPropertyTaxesCents: undefined },
      5_000_000,
      p25,
      math,
    );
    assertEq(schProp.saltCappedCents, 100_000, "scheduleA undefined realEstate/personalProperty");
  }
  runAstMutationChecks2(input);
  runAstMutationChecks3(input);
  runAstMutationChecks4(input);
  runAstMutationChecks5(input);
  runAstMutationChecks6();
  foreignTaxCreditChecks();
  electiveDeferralsChecks();
  specialAdjustmentsChecks();
  iraDeductionChecks();
  form4562Checks();
  runAstMutationChecks8();
  runAstMutationChecks9();
  runAstMutationChecks10();
}
