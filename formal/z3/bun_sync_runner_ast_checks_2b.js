import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateSelfEmploymentTax, summarizeNecAndMisc } from "../../src/tax/core/self-employment.ts";
import {
  calculateForm6251Line7Tax,
  calculateForm6251PartThree,
  calculateTentativeForm6251,
} from "../../src/tax/form-6251.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks2b(input) {
  const extra = input.extraForms ?? {};
  const ws = input.worksheets ?? {};

  if ((ws.se ?? []).length > 0) {
    const math = makeLineMath("cents");
    const pSingle = taxParamsFor(2025, "single");
    const pMfj = taxParamsFor(2025, "mfj");
    const sum = (draft, params = pMfj) => summarizeNecAndMisc(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: params.filingStatus, ...draft }), params, math);

    assertEq(sum({ form1099Miscs: [{ id: "m", payer: "M", owner: "spouse", subjectToSeTax: true, box3OtherIncomeCents: 100 }] }, pSingle).spouseSeProfitCents, 0, "single spouseMiscSe=0");
    assertEq(sum({ scheduleCNetProfitCents: -1, form1099Necs: [{ id: "n", payer: "N", owner: "primary", box1NonemployeeCompensationCents: 1 }] }).primaryHasScalarActivity, true, "pNec=1 net=0");
    assertEq(sum({ scheduleCNetProfitCents: -1, form1099Ks: [{ id: "k", payer: "K", owner: "primary", box1aGrossAmountCents: 1, isPersonalOrNonBusiness: false }] }).primaryHasScalarActivity, true, "pK=1 net=0");
    assertEq(sum({ scheduleCNetProfitCents: -1, form1099Miscs: [{ id: "m", payer: "M", owner: "primary", subjectToSeTax: true, box3OtherIncomeCents: 1 }] }).primaryHasScalarActivity, true, "pMisc=1 net=0");
    assertEq(sum({ scheduleCNetProfitCents: 1, scheduleCExpensesCents: 1 }).primaryHasScalarActivity, true, "pExp=1 net=0");
    assertEq(sum({ scheduleCBusinesses: [{ id: "b", owner: "primary", grossReceiptsCents: 0 }] }).primaryHasActivity, true, "pBiz len=1 net=0");
    assertEq(sum({ scheduleCBusinesses: [{ id: "b", owner: "primary", grossReceiptsCents: 0 }] }).hasScheduleCActivity, true, "hasAct primary only");

    assertEq(sum({ spouseScheduleCNetProfitCents: -1, form1099Necs: [{ id: "n", payer: "N", owner: "spouse", box1NonemployeeCompensationCents: 1 }] }).spouseHasScalarActivity, true, "sNec=1 net=0");
    assertEq(sum({ spouseScheduleCNetProfitCents: -1, form1099Ks: [{ id: "k", payer: "K", owner: "spouse", box1aGrossAmountCents: 1, isPersonalOrNonBusiness: false }] }).spouseHasScalarActivity, true, "sK=1 net=0");
    assertEq(sum({ spouseScheduleCNetProfitCents: -1, form1099Miscs: [{ id: "m", payer: "M", owner: "spouse", subjectToSeTax: true, box3OtherIncomeCents: 1 }] }).spouseHasScalarActivity, true, "sMisc=1 net=0");
    assertEq(sum({ scheduleCOwner: "spouse", scheduleCNetProfitCents: 1, scheduleCExpensesCents: 1 }).spouseHasScalarActivity, true, "sExp=1 net=0");
    assertEq(sum({ scheduleCOwner: "spouse", scheduleCNetProfitCents: 1, spouseScheduleCNetProfitCents: -1 }).spouseHasScalarActivity, true, "sBase=1 net=0");
    assertEq(sum({ scheduleCOwner: "primary", scheduleCNetProfitCents: 1 }).spouseHasScalarActivity, false, "sBase false when owner=primary");
    assertEq(sum({ scheduleCOwner: "spouse", scheduleCNetProfitCents: 0 }).spouseHasScalarActivity, false, "sBase=0 false when owner=spouse");
    assertEq(sum({ scheduleCBusinesses: [{ id: "b", owner: "spouse", grossReceiptsCents: 0 }] }).spouseHasActivity, true, "sBiz len=1 net=0");
    assertEq(sum({ scheduleCBusinesses: [{ id: "b", owner: "spouse", grossReceiptsCents: 0 }] }).hasScheduleCActivity, true, "hasAct spouse only");

    const seSpouseExempt = calculateSelfEmploymentTax(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj" }),
      pMfj,
      0,
      1_000_000,
      math,
      undefined,
      { spouseClergySeExempt: true },
    );
    assertEq(seSpouseExempt.seTaxCents, 0, "calculateSelfEmploymentTax spouseClergySeExempt=true");
  }

  if ((extra.form6251 ?? []).length > 0) {
    const p25 = taxParamsFor(2025, "single");
    const math = makeLineMath("cents");
    const amtBrackets = [
      { upToCents: p25.federal.amt.rate28ThresholdCents, rate: 0.26 },
      { upToCents: Number.POSITIVE_INFINITY, rate: 0.28 },
    ];
    const ptNeg = calculateForm6251PartThree(
      { amtTaxableExcessCents: -10, taxableIncomeCents: 100, netCapitalGainCents: 500, unrecapturedSection1250GainCents: 1, rate28GainCents: 1, scheduleDLine10Cents: -5 },
      amtBrackets,
      p25.federal.ltcgBrackets,
      p25.federal.ordinaryBrackets,
      "cents",
      math,
    );
    assertEq(ptNeg.lines[0], 0, "part3 neg excess -> line12=0");
    assertEq(ptNeg.unrecapturedSection1250GainCents, 0, "part3 neg schD10 -> s1250=0");
    const ptOne = calculateForm6251PartThree(
      { amtTaxableExcessCents: 100, taxableIncomeCents: 100, netCapitalGainCents: 100, unrecapturedSection1250GainCents: 1, rate28GainCents: 1, scheduleDLine10Cents: 500 },
      amtBrackets,
      p25.federal.ltcgBrackets,
      p25.federal.ordinaryBrackets,
      "cents",
      math,
    );
    assertEq(ptOne.resultFields.unrecapturedSection1250GainCents, 1, "part3 s1250=1 in resultFields");
    assertEq(ptOne.resultFields.rate28GainCents, 1, "part3 rate28=1 in resultFields");
    assertEq(ptOne.lines[3], 99, "part3 line15 min(99, 100)=99");
    const pt25 = calculateForm6251PartThree(
      { amtTaxableExcessCents: 60_000_000, taxableIncomeCents: 55_000_000, netCapitalGainCents: 50_000_000, unrecapturedSection1250GainCents: 5_000_000, rate28GainCents: 3_000_000, scheduleDLine10Cents: 10_000_000 },
      amtBrackets,
      p25.federal.ltcgBrackets,
      p25.federal.ordinaryBrackets,
      "cents",
      math,
    );
    assertEq(pt25.lines[25], 1_250_000, "part3 line37 25% of 5M s1250");
    const ptCeil = calculateForm6251PartThree(
      { amtTaxableExcessCents: 40_000_000, taxableIncomeCents: 35_000_000, netCapitalGainCents: 30_000_000, unrecapturedSection1250GainCents: 25_000_000, scheduleDLine10Cents: 25_000_000 },
      amtBrackets,
      p25.federal.ltcgBrackets,
      p25.federal.ordinaryBrackets,
      "cents",
      math,
    );
    assertEq(ptCeil.lines[15], p25.federal.ordinaryBrackets[3].upToCents, "part3 line27 capped at 24% bracket ceiling");
    const ptOrd = calculateForm6251PartThree(
      { amtTaxableExcessCents: 60_000_000, taxableIncomeCents: 50_000_000, netCapitalGainCents: 60_000_000 },
      amtBrackets,
      p25.federal.ltcgBrackets,
      p25.federal.ordinaryBrackets,
      "cents",
      math,
    );
    assertEq(ptOrd.lines[15], 0, "part3 ordinaryIncome floor 0");
    const ptL29 = calculateForm6251PartThree(
      { amtTaxableExcessCents: 80_000_000, taxableIncomeCents: 80_000_000, netCapitalGainCents: 10_000_000 },
      amtBrackets,
      p25.federal.ltcgBrackets,
      p25.federal.ordinaryBrackets,
      "cents",
      math,
    );
    assertEq(ptL29.lines[17], 0, "part3 line29 floor 0");

    const l7Neg = calculateForm6251Line7Tax({ amtTaxableExcessCents: -5, taxableIncomeCents: 0, netCapitalGainCents: 0 }, p25.federal, "cents", math);
    assertEq(l7Neg.line7Cents, 0, "line7 neg excess");
    assertEq(l7Neg.excludedTaxCents, 0, "line7 neg excluded");
    assertEq(l7Neg.partThree.lines[0], 0, "line7 neg partThree line12=0");
    const l7One = calculateForm6251Line7Tax({ amtTaxableExcessCents: 1, taxableIncomeCents: 1, netCapitalGainCents: 1 }, p25.federal, "cents", math);
    assertEq(l7One.usesPartThree, true, "line7 excess=1 ncg=1 usesPartThree");
    const l7OneNoNcg = calculateForm6251Line7Tax({ amtTaxableExcessCents: 1, taxableIncomeCents: 1, netCapitalGainCents: 0 }, p25.federal, "cents", math);
    assertEq(l7OneNoNcg.line7Cents, 0, "line7 excess=1 stack=undefined -> 0 not 1");
    const l7ZeroWithStack = calculateForm6251Line7Tax({ amtTaxableExcessCents: 0, taxableIncomeCents: 0, netCapitalGainCents: 0, form2555StackingCents: 100_000 }, p25.federal, "cents", math);
    assertEq(l7ZeroWithStack.excludedTaxCents, 0, "line7 excess=0 with stack -> excludedTax=0");
    const l7StackDiff = calculateForm6251Line7Tax({ amtTaxableExcessCents: 1_000_000, taxableIncomeCents: 1_000_000, netCapitalGainCents: 0, form2555StackingCents: 500_000 }, p25.federal, "cents", math);
    assertEq(l7StackDiff.line7Cents, 260_000, "line7 stacked subtracts excludedTax");
    const l7NoNcg = calculateForm6251Line7Tax({ amtTaxableExcessCents: 100, taxableIncomeCents: 100, netCapitalGainCents: 0, form2555StackingCents: -5 }, p25.federal, "cents", math);
    assertEq(l7NoNcg.usesPartThree, false, "line7 ncg=0 usesPartThree=false");
    assertEq(l7NoNcg.excludedTaxCents, 0, "line7 neg stack excluded=0");
    assertEq(l7NoNcg.line7Cents, 26, "line7 100c at 26%");
    const l7Stack1 = calculateForm6251Line7Tax({ amtTaxableExcessCents: 100, taxableIncomeCents: 100, netCapitalGainCents: 0, form2555StackingCents: 1 }, p25.federal, "cents", math);
    assertEq(l7Stack1.excludedTaxCents, 0, "line7 stack=1 excluded=0");
    const l7StackFloor = calculateForm6251Line7Tax({ amtTaxableExcessCents: 100_000, taxableIncomeCents: 100_000, netCapitalGainCents: 200_000, form2555StackingCents: 100_000 }, p25.federal, "cents", math);
    assertEq(l7StackFloor.line7Cents, 0, "line7 stack floor 0 when line40 < excludedTax");

    const mkB = (tax, inc, carry, wg = 40_000_000, qdcg) => ({
      foreignTaxPaidCents: tax,
      ...(carry !== undefined && { priorCarryforwardCents: carry }),
      foreignIncomeCents: inc,
      relatedExpensesCents: 0,
      grossForeignIncomeCents: inc,
      worldwideGrossIncomeCents: wg,
      ...(qdcg && { qdcg }),
    });
    const fDist = calculateTentativeForm6251(
      {
        isoBargainElementCents: 15_000_000,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 20_000_000,
        taxableIncomeCents: 20_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: p25.federal.standardDeductionCents,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 4_000_000,
        appliedForeignTaxCreditCents: 0,
        amtForm1116Baskets: {
          passive: mkB(10_000, 5_000_000, undefined),
          general: mkB(20_000, 5_000_000, 0),
          foreignBranch: mkB(30_000, 5_000_000, 5_000),
          section951a: mkB(40_000, 5_000_000, 5_000),
        },
      },
      p25,
      "cents",
      math,
    );
    assertEq(fDist?.amtForm1116Baskets?.passiveAllowedCreditCents, 10_000, "baskets distinct passive");
    assertEq(fDist?.amtForm1116Baskets?.generalAllowedCreditCents, 20_000, "baskets distinct general");
    assertEq(fDist?.amtForm1116Baskets?.foreignBranchAllowedCreditCents, 35_000, "baskets distinct branch with carry");
    assertEq(fDist?.amtForm1116Baskets?.section951aAllowedCreditCents, 40_000, "baskets distinct 951a no carry");

    const fTmtZero = calculateTentativeForm6251(
      {
        isoBargainElementCents: 100,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 0,
        taxableIncomeCents: 0,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: 0,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 0,
        appliedForeignTaxCreditCents: 0,
        amtForm1116Baskets: { passive: mkB(10_000, 100_000, 0, -500) },
      },
      p25,
      "cents",
      math,
    );
    assertEq(fTmtZero?.amtForm1116Baskets?.tentativeMinimumTaxCapCents, 0, "baskets tmtCap=0");

    const fCapOne = calculateTentativeForm6251(
      {
        isoBargainElementCents: 15_000_000,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 20_000_000,
        taxableIncomeCents: 20_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: p25.federal.standardDeductionCents,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 4_000_000,
        appliedForeignTaxCreditCents: 0,
        amtForm1116Baskets: {
          passive: mkB(fDist.tentativeMinimumTaxBeforeFtcCents, 40_000_000, 0),
          general: mkB(1, 5_000_000, 0),
        },
      },
      p25,
      "cents",
      math,
    );
    assertEq(fCapOne?.amtForm1116Baskets?.tentativeMinimumTaxCapAppliedCents, 1, "baskets capApplied=1");
    assertEq(fCapOne?.amtForeignTaxCreditCents, fDist.tentativeMinimumTaxBeforeFtcCents, "baskets capApplied=1 reduces total");

    const fEq3839 = calculateTentativeForm6251(
      {
        isoBargainElementCents: 15_000_000,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 20_000_000,
        taxableIncomeCents: 20_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "itemized",
        deductionCents: 3_000_000,
        saltCappedCents: 1_000_000,
        taxAfterForeignCreditCents: 4_000_000,
        appliedForeignTaxCreditCents: 0,
        amtForm1116Baskets: {
          passive: mkB(5_000_000, 10_000_000, 0, 40_000_000, { ltcgBrackets: p25.federal.ltcgBrackets, foreignQdcgCents: 5_000_000 }),
        },
      },
      p25,
      "cents",
      math,
    );
    assertEq(fEq3839?.amtForm1116Baskets?.passiveAllowedCreditCents, 1_909_874, "baskets line38==line39 exact credit without qdcg");
    const fWgZero = calculateTentativeForm6251(
      {
        isoBargainElementCents: 0,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 20_000_000,
        taxableIncomeCents: 20_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "itemized",
        deductionCents: 3_000_000,
        saltCappedCents: 1_000_000,
        taxAfterForeignCreditCents: 4_000_000,
        appliedForeignTaxCreditCents: 0,
        amtForm1116Baskets: {
          passive: mkB(5_000_000, 10_000_000, 0, -500),
        },
      },
      p25,
      "cents",
      math,
    );
    assertEq(fWgZero?.amtForm1116Baskets?.passiveAllowedCreditCents, 1_207_390, "baskets wg<=0 clamps to 0 not 1");
  }
}
