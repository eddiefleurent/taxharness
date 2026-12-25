import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  buildBasketQdcgInputs,
  calculateForm1116PassiveCredit,
  categoryIncome,
  computePassiveBasket,
  foreignTaxCreditAllowance,
  foreignTaxCreditAllowanceForParams,
  generalCategoryIncome,
  line18TaxableIncomeCents,
  line3eWorldwideGrossIncomeCents,
  totalForeignPassiveIncomeCents,
  totalForeignQdcgCents,
} from "../../src/tax/foreign-tax-credit.ts";
function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
export function foreignTaxCreditChecks() {
  const math = makeLineMath("cents");
  const wdMath = makeLineMath("wholeDollar");
  const p25s = taxParamsFor(2025, "single");
  const p25mfj = taxParamsFor(2025, "mfj");
  assertEq(foreignTaxCreditAllowance(30_000, "single").exceedsCap, false, "ftc allow at cap");
  assertEq(foreignTaxCreditAllowance(30_001, "single").exceedsCap, true, "ftc allow above cap");
  assertEq(foreignTaxCreditAllowance(30_001, "single").allowedCents, 30_000, "ftc allow capped");
  assertEq(foreignTaxCreditAllowance(60_000, "mfj").exceedsCap, false, "ftc allow mfj at cap");
  assertEq(foreignTaxCreditAllowanceForParams(30_000, p25s).exceedsCap, false, "ftc params at cap");
  assertEq(foreignTaxCreditAllowanceForParams(30_001, p25s).exceedsCap, true, "ftc params above cap");
  assertEq(foreignTaxCreditAllowanceForParams(30_001, p25s).allowedCents, 30_000, "ftc params capped");
  const baseIn = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" });
  assertEq(totalForeignPassiveIncomeCents(baseIn), undefined, "ftc passive none");
  assertEq(totalForeignPassiveIncomeCents({ ...baseIn, foreignPassiveIncomeCents: 100_000 }), 100_000, "ftc passive explicit");
  assertEq(
    totalForeignPassiveIncomeCents({
      ...baseIn,
      form1099Ints: [{ id: "i1", payer: "B", owner: "primary", box1InterestCents: 10_000, box6ForeignTaxPaidCents: 1 }],
      form1099Divs: [{ id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 1, foreignPassiveIncomeCents: 50_000 }],
    }),
    undefined,
    "ftc passive int box6=1 incomplete",
  );
  assertEq(
    totalForeignPassiveIncomeCents({
      ...baseIn,
      form1099Ints: [
        { id: "i0", payer: "B", owner: "primary", box1InterestCents: 10_000 },
        { id: "i1", payer: "B", owner: "primary", box1InterestCents: 10_000, box6ForeignTaxPaidCents: 0 },
      ],
      form1099Divs: [
        { id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 1, foreignPassiveIncomeCents: 50_000 },
        { id: "d2", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 0 },
      ],
    }),
    50_000,
    "ftc passive int box6=0/undef ok, div box7=0 no passive ok",
  );
  assertEq(
    totalForeignPassiveIncomeCents({
      ...baseIn,
      form1099Divs: [
        { id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 1 },
        { id: "d2", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 0, foreignPassiveIncomeCents: 50_000 },
      ],
    }),
    undefined,
    "ftc passive single box7=1 missing passive fails even with non-tax-slip passive",
  );
  assertEq(
    totalForeignPassiveIncomeCents({
      ...baseIn,
      form1099Ints: [{ id: "i1", payer: "B", owner: "spouse", box1InterestCents: 10_000, box6ForeignTaxPaidCents: 100 }],
      form1099Divs: [{ id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 500, foreignPassiveIncomeCents: 50_000 }],
    }),
    50_000,
    "ftc passive spouse int ignored on single",
  );
  assertEq(
    totalForeignPassiveIncomeCents({
      ...baseIn,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      form1099Ints: [{ id: "i1", payer: "B", owner: "spouse", box1InterestCents: 10_000, box6ForeignTaxPaidCents: 100 }],
      form1099Divs: [
        { id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 500, foreignPassiveIncomeCents: 50_000 },
        { id: "d2", payer: "B", owner: "spouse", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 500, foreignPassiveIncomeCents: 20_000 },
      ],
    }),
    50_000,
    "ftc passive qss excludes spouse int and div",
  );
  assertEq(
    totalForeignPassiveIncomeCents({
      ...baseIn,
      filingStatus: "mfj",
      form1099Ints: [{ id: "i1", payer: "B", owner: "spouse", box1InterestCents: 10_000, box6ForeignTaxPaidCents: 100 }],
      form1099Divs: [{ id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 500, foreignPassiveIncomeCents: 50_000 }],
    }),
    undefined,
    "ftc passive mfj includes spouse int",
  );
  assertEq(
    totalForeignPassiveIncomeCents({
      ...baseIn,
      filingStatus: "mfj",
      form1099Divs: [
        { id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 0, foreignPassiveIncomeCents: 40_000 },
        { id: "d2", payer: "B", owner: "spouse", box1aOrdinaryDividendsCents: 10_000, box7ForeignTaxPaidCents: 0, foreignPassiveIncomeCents: 20_000 },
      ],
    }),
    60_000,
    "ftc passive mfj sums spouse div",
  );
  assertEq(totalForeignQdcgCents(baseIn), undefined, "ftc qdcg none");
  assertEq(
    totalForeignQdcgCents({
      ...baseIn,
      foreignQualifiedDividendsAndLtcgCents: 100_000,
      form1099Divs: [
        { id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 0, foreignQualifiedDividendsAndLtcgCents: 50_000 },
        { id: "d2", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 0 },
        { id: "d3", payer: "B", owner: "spouse", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 0, foreignQualifiedDividendsAndLtcgCents: 25_000 },
      ],
    }),
    150_000,
    "ftc qdcg single skips undef and spouse",
  );
  assertEq(
    totalForeignQdcgCents({
      ...baseIn,
      form1099Divs: [
        { id: "d1", payer: "B", owner: "primary", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 0, foreignQualifiedDividendsAndLtcgCents: 50_000 },
      ],
    }),
    50_000,
    "ftc qdcg div only",
  );
  const ltcg = p25s.federal.ltcgBrackets;
  const noQdcg = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 400_000,
      priorCarryforwardCents: 50_000,
      foreignPassiveIncomeCents: 1_000_000,
      relatedExpensesCents: 100_000,
      grossForeignIncomeCents: 1_200_000,
      worldwideGrossIncomeCents: 4_000_000,
      deductionCents: 800_000,
      worldwideTaxableIncomeCents: 3_000_000,
      regularTaxCents: 600_000,
    }, math);
  assertEq(noQdcg.foreignQdcgCents, 0, "ftc noQdcg foreignQdcg");
  assertEq(noQdcg.qdcgAdjustmentApplied, false, "ftc noQdcg flag");
  assertEq(noQdcg.priorCarryforwardCents, 50_000, "ftc noQdcg priorCf");
  assertEq(noQdcg.relatedExpensesCents, 100_000, "ftc noQdcg expenses");
  assertEq(noQdcg.allocatedDeductionCents, 240_000, "ftc noQdcg allocDed");
  assertEq(noQdcg.netForeignPassiveIncomeCents, 660_000, "ftc noQdcg netForeign");
  assertEq(noQdcg.limitationCents, 132_000, "ftc noQdcg limitation");
  assertEq(noQdcg.allowedCreditCents, 132_000, "ftc noQdcg allowed");
  assertEq(noQdcg.carryforwardOutCents, 318_000, "ftc noQdcg carryover");
  const smallLim = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 10_000,
      foreignPassiveIncomeCents: 5_000_000,
      worldwideGrossIncomeCents: 2_000_000,
      deductionCents: 200_000,
      worldwideTaxableIncomeCents: 1_000_000,
      regularTaxCents: 200_000,
    }, math);
  assertEq(smallLim.allocatedDeductionCents, 200_000, "ftc gross>wwGross caps allocDed at deductionCents");
  assertEq(smallLim.netForeignPassiveIncomeCents, 4_800_000, "ftc smallLim netForeign");
  assertEq(smallLim.limitationCents, 200_000, "ftc smallLim capped at regularTax");
  assertEq(smallLim.allowedCreditCents, 10_000, "ftc smallLim allowed=paid");
  const zeroBoundary = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 50_000,
      foreignPassiveIncomeCents: 0,
      relatedExpensesCents: 100,
      deductionCents: 1,
      worldwideGrossIncomeCents: 1,
      worldwideTaxableIncomeCents: 0,
      regularTaxCents: -100,
    }, math);
  assertEq(zeroBoundary.allocatedDeductionCents, 0, "ftc zero grossForeign allocDed=0");
  assertEq(zeroBoundary.netForeignPassiveIncomeCents, 0, "ftc netForeign clamped 0");
  assertEq(zeroBoundary.limitationCents, 0, "ftc zero wwTI/neg tax limitation=0");
  const oneCentBoundary = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 100,
      foreignPassiveIncomeCents: 1,
      grossForeignIncomeCents: 1,
      worldwideGrossIncomeCents: 1,
      deductionCents: 1,
      worldwideTaxableIncomeCents: 1,
      regularTaxCents: 1,
    }, math);
  assertEq(oneCentBoundary.allocatedDeductionCents, 1, "ftc 1c allocDed");
  assertEq(oneCentBoundary.netForeignPassiveIncomeCents, 0, "ftc 1c netForeign");
  const oneCentLim = calculateForm1116PassiveCredit({ foreignTaxPaidCents: 100, foreignPassiveIncomeCents: 1, worldwideTaxableIncomeCents: 1, regularTaxCents: 1, }, math);
  assertEq(oneCentLim.limitationCents, 1, "ftc 1c limitation");
  const fullQdcg37 = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 500_000,
      foreignPassiveIncomeCents: 3_000_000,
      worldwideTaxableIncomeCents: 70_000_000,
      regularTaxCents: 20_000_000,
      qdcg: {
        foreignQdcgCents: 4_000_000,
        worldwideNetCapitalGainCents: 50_000_000,
        worldwide25Cents: 2_000_000,
        worldwide28Cents: 1_000_000,
        ltcgBrackets: ltcg,
      },
    }, math);
  assertEq(fullQdcg37.qdcgAdjustmentApplied, true, "ftc fullQdcg37 applied");
  assertEq(fullQdcg37.foreignQdcgCents, 3_000_000, "ftc fullQdcg37 capped at foreignPassive");
  assertEq(fullQdcg37.adjustedForeignPassiveIncomeCents, 1_621_622, "ftc fullQdcg37 adjForeign 20/37");
  assertEq(fullQdcg37.adjustedWorldwideTaxableIncomeCents, 41_224_324, "ftc fullQdcg37 adjWW 15/20/25/28");
  const fullQdcg15And20 = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 500_000,
      foreignPassiveIncomeCents: 3_000_000,
      worldwideTaxableIncomeCents: 55_000_000,
      regularTaxCents: 12_000_000,
      qdcg: { foreignQdcgCents: 3_000_000, worldwideNetCapitalGainCents: 10_000_000, ltcgBrackets: ltcg, },
    }, math);
  assertEq(fullQdcg15And20.qdcgAdjustmentApplied, true, "ftc fullQdcg15And20 applied");
  assertEq(fullQdcg15And20.adjustedForeignPassiveIncomeCents, 1_440_540, "ftc fullQdcg15And20 split 20 and 15");
  const fullQdcg28Amt = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 500_000,
      foreignPassiveIncomeCents: 3_000_000,
      worldwideTaxableIncomeCents: 70_000_000,
      regularTaxCents: 15_000_000,
      qdcg: {
        foreignQdcgCents: 3_000_000,
        worldwideNetCapitalGainCents: 50_000_000,
        worldwide25Cents: 2_000_000,
        worldwide28Cents: 1_000_000,
        stackingBaseCents: 60_000_000,
        topRatePercent: 28,
        ltcgBrackets: ltcg,
      },
    }, math);
  assertEq(fullQdcg28Amt.qdcgAdjustmentApplied, true, "ftc fullQdcg28Amt applied");
  assertEq(fullQdcg28Amt.adjustedWorldwideTaxableIncomeCents, 47_403_571, "ftc fullQdcg28Amt excludes ww28 when topRate=28");
  const qdcgWw28Cap = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 100_000,
      foreignPassiveIncomeCents: 2_500_000,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 2_000_000,
      qdcg: {
        foreignQdcgCents: 2_500_000,
        worldwideNetCapitalGainCents: 1_000_000,
        worldwide25Cents: 7_000_000,
        worldwide28Cents: 5_000_000,
        topRatePercent: 37,
        ltcgBrackets: ltcg,
      },
    }, math);
  assertEq(qdcgWw28Cap.adjustedWorldwideTaxableIncomeCents, 7_000_000, "ftc ww28 capped at stackingBase - ww25");
  const qdcgExcTrue = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 1_500_000,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 1_500_000,
      qdcg: {
        foreignQdcgCents: 1_500_000,
        worldwideNetCapitalGainCents: 2_000_000,
        ltcgBrackets: ltcg,
        exception: { regularOrdinaryIncomeCents: 19_730_000, ordinaryTop24CeilingCents: 19_730_000, allBasketForeignQdcgCents: 1_999_999, amtOrdinaryCeilingCents: 23_910_000, },
      },
    }, math);
  assertEq(qdcgExcTrue.qdcgAdjustmentApplied, false, "ftc qdcg exception applies at ceiling");
  const qdcgExcAmtAtCeiling = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 1_500_000,
      worldwideTaxableIncomeCents: 30_000_000,
      regularTaxCents: 6_000_000,
      qdcg: {
        foreignQdcgCents: 1_500_000,
        worldwideNetCapitalGainCents: 2_000_000,
        stackingBaseCents: 25_910_000,
        topRatePercent: 28,
        ltcgBrackets: ltcg,
        exception: { regularOrdinaryIncomeCents: 5_000_000, ordinaryTop24CeilingCents: 19_730_000, allBasketForeignQdcgCents: 1_000_000, amtOrdinaryCeilingCents: 23_910_000, },
      },
    }, math);
  assertEq(qdcgExcAmtAtCeiling.qdcgAdjustmentApplied, false, "ftc qdcg exception applies when AMT stack === ceiling");
  const qdcgExcAmtOver = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 1_500_000,
      worldwideTaxableIncomeCents: 30_000_000,
      regularTaxCents: 6_000_000,
      qdcg: {
        foreignQdcgCents: 1_500_000,
        worldwideNetCapitalGainCents: 2_000_000,
        stackingBaseCents: 25_910_001,
        topRatePercent: 28,
        ltcgBrackets: ltcg,
        exception: { regularOrdinaryIncomeCents: 5_000_000, ordinaryTop24CeilingCents: 19_730_000, allBasketForeignQdcgCents: 1_000_000, amtOrdinaryCeilingCents: 23_910_000, },
      },
    }, math);
  assertEq(qdcgExcAmtOver.qdcgAdjustmentApplied, true, "ftc qdcg exception fails when AMT stack > ceiling");
  const qdcgNoExcUnder20k = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 1_999_999,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 1_500_000,
      qdcg: { foreignQdcgCents: 1_999_999, worldwideNetCapitalGainCents: 2_000_000, ltcgBrackets: ltcg, },
    }, math);
  assertEq(qdcgNoExcUnder20k.qdcgAdjustmentApplied, false, "ftc fallback exception <20k and ww20=0");
  const qdcgNoExcAt20k = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 2_000_000,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 1_500_000,
      qdcg: { foreignQdcgCents: 2_000_000, worldwideNetCapitalGainCents: 2_000_000, ltcgBrackets: ltcg, },
    }, math);
  assertEq(qdcgNoExcAt20k.qdcgAdjustmentApplied, true, "ftc fallback exception fails at 20k");
  const qdcgNoExcWw20One = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 500_000,
      worldwideTaxableIncomeCents: 53_340_001,
      regularTaxCents: 15_000_000,
      qdcg: { foreignQdcgCents: 500_000, worldwideNetCapitalGainCents: 1_000_000, ltcgBrackets: ltcg, },
    }, math);
  assertEq(qdcgNoExcWw20One.qdcgAdjustmentApplied, true, "ftc fallback exception fails when ww20=1");
  const qdcgZeroPref = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 2_500_000,
      worldwideTaxableIncomeCents: 1_000_000,
      regularTaxCents: 100_000,
      qdcg: { foreignQdcgCents: 2_500_000, worldwideNetCapitalGainCents: 0, ltcgBrackets: ltcg, },
    }, math);
  assertEq(qdcgZeroPref.qdcgAdjustmentApplied, false, "ftc zero totalWorldwidePref no adjust");
  const qdcgAmtLine17Zero = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 2_500_000,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 2_000_000,
      qdcg: {
        foreignQdcgCents: 2_500_000,
        worldwideNetCapitalGainCents: 3_000_000,
        topRatePercent: 28,
        ltcgBrackets: ltcg,
        amtRateGroups: { line17: 0, line30: 1_000_000, line33: 500_000 },
      },
    }, math);
  assertEq(qdcgAmtLine17Zero.adjustedWorldwideTaxableIncomeCents, 10_000_000, "ftc amt line17=0 keeps wwTI");
  const qdcgAmtLine17Pos = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 200_000,
      foreignPassiveIncomeCents: 2_500_000,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 2_000_000,
      qdcg: {
        foreignQdcgCents: 2_500_000,
        worldwideNetCapitalGainCents: 3_000_000,
        topRatePercent: 28,
        ltcgBrackets: ltcg,
        amtRateGroups: { line17: 1, line30: 1_000_000, line33: 500_000 },
      },
    }, math);
  assertEq(qdcgAmtLine17Pos.adjustedWorldwideTaxableIncomeCents, 7_892_857, "ftc amt line17>0 scales wwTI");
  const qdcgNeg = calculateForm1116PassiveCredit({
      vintagePriorCents: 12_345,
      foreignTaxPaidCents: 50_000,
      priorCarryforwardCents: 99_999,
      foreignPassiveIncomeCents: 1_000_000,
      relatedExpensesCents: -100,
      grossForeignIncomeCents: 0,
      worldwideGrossIncomeCents: -500,
      deductionCents: -200,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 1_000_000,
      qdcg: {
        foreignQdcgCents: -100,
        worldwideNetCapitalGainCents: -100,
        worldwide25Cents: -50,
        worldwide28Cents: -50,
        stackingBaseCents: -10,
        ltcgBrackets: [],
      },
    }, wdMath);
  assertEq(qdcgNeg.priorCarryforwardCents, 12_345, "ftc vintagePriorCents overrides priorCarryforward");
  assertEq(qdcgNeg.qdcgAdjustmentApplied, false, "ftc neg qdcg no adjust");
  assertEq(qdcgNeg.relatedExpensesCents, 0, "ftc neg expenses clamped 0");
  assertEq(qdcgNeg.allocatedDeductionCents, 0, "ftc neg ded clamped 0");
  const ctx = {
    foreignTaxPaidCents: 300_000,
    priorCarryforwardCents: 50_000,
    totalIncomeCents: 25_000_000,
    worldwideGrossIncomeCents: 26_000_000,
    deductionCents: 1_575_000,
    taxableIncomeBeforeFloorCents: 30_000_000,
    seniorDeductionCents: 100_000,
    netCapitalGainCents: 5_000_000,
    unrecapturedSection1250GainCents: 1_000_000,
    rate28GainCents: 500_000,
    scheduleDLine10Cents: 2_000_000,
    incomeTaxCents: 5_000_000,
  };
  assertEq(buildBasketQdcgInputs("passive", baseIn, { ...ctx, netCapitalGainCents: 0 }, p25s), undefined, "buildBasketQdcg ncg=0");
  assertEq(buildBasketQdcgInputs("passive", baseIn, { ...ctx, netCapitalGainCents: -1 }, p25s), undefined, "buildBasketQdcg ncg=-1");
  assertEq(buildBasketQdcgInputs("passive", baseIn, ctx, p25s), undefined, "buildBasketQdcg missing passive qdcg");
  assertEq(buildBasketQdcgInputs("general", baseIn, ctx, p25s)?.foreignQdcgCents, 0, "buildBasketQdcg missing general qdcg");
  assertEq(buildBasketQdcgInputs("foreignBranch", baseIn, ctx, p25s)?.foreignQdcgCents, 0, "buildBasketQdcg missing branch qdcg");
  assertEq(buildBasketQdcgInputs("section951a", baseIn, ctx, p25s)?.foreignQdcgCents, 0, "buildBasketQdcg missing 951a qdcg");
  const genQdcg = buildBasketQdcgInputs(
    "general",
    { ...baseIn, foreignQualifiedDividendsAndLtcgCents: 500_000, foreignGeneralQdcgCents: 600_000, foreignBranchQdcgCents: 400_000, foreignSection951aQdcgCents: 700_000 },
    ctx,
    undefined,
  );
  assertEq(genQdcg?.foreignQdcgCents, 600_000, "buildBasketQdcg general");
  assertEq(genQdcg?.exception?.allBasketForeignQdcgCents, 2_200_000, "buildBasketQdcg allBasket sum");
  assertEq(genQdcg?.exception?.ordinaryTop24CeilingCents, 19_730_000, "buildBasketQdcg top24 ceiling single");
  assertEq(genQdcg?.exception?.regularOrdinaryIncomeCents, 25_100_000, "buildBasketQdcg regOrd");
  assertEq(genQdcg?.worldwide25Cents, 1_000_000, "buildBasketQdcg ww25");
  assertEq(genQdcg?.worldwide28Cents, 500_000, "buildBasketQdcg ww28");
  assertEq(genQdcg?.topRatePercent, 37, "buildBasketQdcg topRate");
  const qssQdcg = buildBasketQdcgInputs(
    "general",
    { ...baseIn, filingStatus: "mfj", qualifyingSurvivingSpouse: true, foreignGeneralQdcgCents: 100_000 },
    { ...ctx, taxableIncomeBeforeFloorCents: 1_000_000, seniorDeductionCents: 0, netCapitalGainCents: 2_000_000, unrecapturedSection1250GainCents: undefined, rate28GainCents: undefined, scheduleDLine10Cents: undefined },
    undefined,
  );
  assertEq(qssQdcg?.exception?.ordinaryTop24CeilingCents, 39_460_000, "buildBasketQdcg qss ceiling");
  assertEq(qssQdcg?.exception?.regularOrdinaryIncomeCents, 0, "buildBasketQdcg regOrd clamped 0");
  assertEq(qssQdcg?.exception?.allBasketForeignQdcgCents, 100_000, "buildBasketQdcg allBasket single basket");
  assertEq(qssQdcg?.worldwide25Cents, undefined, "buildBasketQdcg undef s1250");
  assertEq(qssQdcg?.worldwide28Cents, undefined, "buildBasketQdcg undef r28");
  const oneCentRateGroups = buildBasketQdcgInputs(
    "general",
    { ...baseIn, foreignGeneralQdcgCents: 100_000 },
    { ...ctx, unrecapturedSection1250GainCents: 1, rate28GainCents: 1, scheduleDLine10Cents: undefined },
    p25s,
  );
  assertEq(oneCentRateGroups?.worldwide25Cents, 1, "buildBasketQdcg ww25=1");
  assertEq(oneCentRateGroups?.worldwide28Cents, 1, "buildBasketQdcg ww28=1");
  const customBrackets = buildBasketQdcgInputs(
    "foreignBranch",
    { ...baseIn, foreignBranchQdcgCents: 300_000 },
    { ...ctx, ltcgBrackets: p25mfj.federal.ltcgBrackets, unrecapturedSection1250GainCents: 0, rate28GainCents: 0, scheduleDLine10Cents: undefined },
    p25s,
  );
  assertEq(customBrackets?.worldwide25Cents, undefined, "buildBasketQdcg no ww25");
  assertEq(customBrackets?.worldwide28Cents, undefined, "buildBasketQdcg no ww28");
  assertEq(customBrackets?.ltcgBrackets[0]?.upToCents, p25mfj.federal.ltcgBrackets[0]?.upToCents, "buildBasketQdcg custom ltcg");
  assertEq(generalCategoryIncome({ ...baseIn, foreignGeneralIncomeCents: 500_000, foreignGeneralExpensesCents: 50_000 }, ctx).foreignIncomeCents, 500_000, "generalCategoryIncome fallback");
  assertEq(generalCategoryIncome(baseIn, { ...ctx, generalIncome: { foreignIncomeCents: 700_000, relatedExpensesCents: 10_000 } }).foreignIncomeCents, 700_000, "generalCategoryIncome ctx");
  assertEq(categoryIncome(undefined, undefined).foreignIncomeCents, 0, "categoryIncome default income");
  assertEq(categoryIncome(undefined, undefined).relatedExpensesCents, 0, "categoryIncome default expenses");
  assertEq(line18TaxableIncomeCents({ ...ctx, taxableIncomeBeforeFloorCents: -200_000, seniorDeductionCents: 50_000 }), 0, "line18 clamp");
  assertEq(line18TaxableIncomeCents(ctx), 30_100_000, "line18 sum");
  assertEq(line3eWorldwideGrossIncomeCents(ctx), 26_000_000, "line3e explicit");
  assertEq(line3eWorldwideGrossIncomeCents({ ...ctx, worldwideGrossIncomeCents: undefined }), 25_000_000, "line3e fallback");
  const passiveRes = computePassiveBasket(
    { ...baseIn, foreignPassiveExpensesCents: 100_000, foreignQualifiedDividendsAndLtcgCents: 2_500_000 },
    ctx,
    math,
    p25s,
    3_000_000,
    25_000,
  );
  assertEq(passiveRes.priorCarryforwardCents, 25_000, "computePassiveBasket vintagePrior");
  assertEq(passiveRes.relatedExpensesCents, 100_000, "computePassiveBasket expenses");
  assertEq(passiveRes.qdcgAdjustmentApplied, true, "computePassiveBasket qdcg applied");
  const passiveDef = computePassiveBasket(
    baseIn,
    { ...ctx, priorCarryforwardCents: undefined },
    math,
    p25s,
    1_000_000,
    undefined,
  );
  assertEq(passiveDef.priorCarryforwardCents, 0, "computePassiveBasket default priorCf=0");
  assertEq(passiveDef.relatedExpensesCents, 0, "computePassiveBasket default expenses=0");
  assertEq(zeroBoundary.regularTaxCents, 0, "ftc zeroBoundary regularTax=0");
  assertEq(zeroBoundary.worldwideGrossIncomeCents, 1, "ftc zeroBoundary wwGross=1");
  const zeroAll = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 100,
      foreignPassiveIncomeCents: 0,
      deductionCents: 100,
      worldwideTaxableIncomeCents: 0,
      regularTaxCents: 100,
      qdcg: { foreignQdcgCents: -5, worldwideNetCapitalGainCents: 1, ltcgBrackets: ltcg },
    }, math);
  assertEq(zeroAll.foreignQdcgCents, 0, "ftc zeroAll foreignQdcg clamped 0");
  assertEq(zeroAll.worldwideGrossIncomeCents, 0, "ftc zeroAll wwGross=0");
  assertEq(zeroAll.allocatedDeductionCents, 0, "ftc zeroAll allocDed=0");
  assertEq(zeroAll.limitationCents, 0, "ftc zeroAll lim=0");
  const zeroQdcgPosForeign = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 100,
      foreignPassiveIncomeCents: 100,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 1_000_000,
      qdcg: { foreignQdcgCents: 0, worldwideNetCapitalGainCents: 1_000_000, stackingBaseCents: 0, ltcgBrackets: [{ upToCents: 0, rate: 0 }, { upToCents: 0, rate: 0.15 }] },
    }, math);
  assertEq(zeroQdcgPosForeign.foreignQdcgCents, 0, "ftc foreignQdcg=0 with pos passive");
  assertEq(zeroQdcgPosForeign.qdcgAdjustmentApplied, false, "ftc stackingBase=0 no adjust");
  assertEq(zeroQdcgPosForeign.line3aDeductionCents, 0, "ftc undef ded=0");
  assertEq(buildBasketQdcgInputs("general", { ...baseIn, foreignGeneralQdcgCents: 100 }, { ...ctx, netCapitalGainCents: 0 }, p25s), undefined, "buildBasketQdcg general ncg=0 undef");
  const oneCentPref = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 100,
      foreignPassiveIncomeCents: 2_500_000,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 1_000_000,
      qdcg: { foreignQdcgCents: 2_500_000, worldwideNetCapitalGainCents: 1, ltcgBrackets: ltcg },
    }, math);
  assertEq(oneCentPref.qdcgAdjustmentApplied, true, "ftc 1c worldwide pref applies adjustment");
  const excAt20k = calculateForm1116PassiveCredit({
      foreignTaxPaidCents: 100,
      foreignPassiveIncomeCents: 1_000_000,
      worldwideTaxableIncomeCents: 10_000_000,
      regularTaxCents: 1_000_000,
      qdcg: {
        foreignQdcgCents: 1_000_000,
        worldwideNetCapitalGainCents: 2_000_000,
        ltcgBrackets: ltcg,
        exception: { regularOrdinaryIncomeCents: 5_000_000, ordinaryTop24CeilingCents: 19_730_000, allBasketForeignQdcgCents: 2_000_000, amtOrdinaryCeilingCents: 23_910_000, },
      },
    }, math);
  assertEq(excAt20k.qdcgAdjustmentApplied, true, "ftc exception fails at exact 20k allBasket");
  const ncgOne = buildBasketQdcgInputs("general", { ...baseIn, foreignGeneralQdcgCents: 100 }, { ...ctx, netCapitalGainCents: 1, unrecapturedSection1250GainCents: undefined, rate28GainCents: undefined, scheduleDLine10Cents: undefined }, p25s);
  assertEq(ncgOne?.worldwideNetCapitalGainCents, 1, "buildBasketQdcg ncg=1 defined");
  assertEq(ncgOne?.worldwide25Cents, undefined, "buildBasketQdcg high ord undef s1250 stays undef");
  assertEq(ncgOne?.worldwide28Cents, undefined, "buildBasketQdcg high ord undef r28 stays undef");
}
