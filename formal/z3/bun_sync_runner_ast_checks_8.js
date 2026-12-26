import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { scheduleCProfitForOwner } from "../../src/tax/core/self-employment.ts";
import { calculateReturn } from "../../src/tax/engine.ts";
import { calculateForm6251PartThree } from "../../src/tax/form-6251.ts";
import { evaluateAmtWithExclusionItems } from "../../src/tax/form-8801.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function seChecks() {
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

function amtChecks() {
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
}

export function runAstMutationChecks8() {
  seChecks();
  amtChecks();
}
