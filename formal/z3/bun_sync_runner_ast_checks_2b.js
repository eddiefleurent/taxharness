import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateSelfEmploymentTax, summarizeNecAndMisc } from "../../src/tax/core/self-employment.ts";
import {
  applyForm5329IraExcessParts,
  calculateForm5329,
  calculateRetirementWithForm5329,
} from "../../src/tax/form-5329.ts";
import { evaluateOwnerPartFour, evaluateOwnerPartThree } from "../../src/tax/form-5329-ira-excess.ts";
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

  if ((extra.form5329 ?? []).length > 0 || (extra.form5329Part1 ?? []).length > 0) {
    const p25 = taxParamsFor(2025, "mfj");
    const math = makeLineMath("cents");
    const mkR = (overrides) => ({
      id: "r1",
      payer: "P",
      owner: "primary",
      box1GrossDistributionCents: 1_000_000,
      box2aTaxableAmountCents: 1_000_000,
      box2bTaxableNotDetermined: false,
      box2bTotalDistribution: false,
      box4FedWithheldCents: 0,
      box5EmployeeContributionsCents: 0,
      box7DistributionCode: "1",
      iraSepSimple: true,
      isRothIra: false,
      isRothConversion: false,
      isQualifiedCharitableDistribution: false,
      isRollover: false,
      isSimpleIraWithinTwoYears: false,
      ...overrides,
    });

    const retNone = calculateRetirementWithForm5329([], undefined, math, { includesSpouseWages: false, yearParams: p25.federal.form5329 });
    assertEq(retNone.earlyDistribution10PctBaseCents, 0, "ret5329 no spouse 10% base=0");
    assertEq(retNone.earlyDistribution25PctBaseCents, 0, "ret5329 no spouse 25% base=0");
    assertEq(retNone.form5329, undefined, "ret5329 empty form5329=undefined");
    assertEq(retNone.warnings.length, 0, "ret5329 empty no warnings");

    const retOneCent = calculateRetirementWithForm5329(
      [mkR({ box1GrossDistributionCents: 10, box2aTaxableAmountCents: 10, box2bTaxableNotDetermined: true })],
      undefined,
      math,
      { includesSpouseWages: false, primaryAge: 40, yearParams: p25.federal.form5329 },
    );
    assertEq(retOneCent.earlyDistributionPenaltyCents, 1, "ret5329 1c penalty");
    assertEq(retOneCent.warnings.filter((w) => w.code === "FORM_1099R_EARLY_DISTRIBUTION_PENALTY").length, 1, "ret5329 1c single penalty warning");

    const retDisNoSpread = calculateRetirementWithForm5329(
      [mkR({ box1GrossDistributionCents: 1, box2aTaxableAmountCents: 1, qualifiedDisasterRecoveryDistribution: true, electOutOfThreeYearDisasterSpread: true })],
      undefined,
      math,
      { includesSpouseWages: false, primaryAge: 40, yearParams: p25.federal.form5329 },
    );
    assertEq(Boolean(retDisNoSpread.form5329), true, "ret5329 disaster dist=1 creates form5329");
    const retSpouseOnly = calculateRetirementWithForm5329(
      [mkR({ owner: "spouse", box1GrossDistributionCents: 100, box2aTaxableAmountCents: 100 })],
      undefined,
      math,
      { includesSpouseWages: true, primaryAge: 40, spouseAge: 40, yearParams: p25.federal.form5329 },
    );
    assertEq(Boolean(retSpouseOnly.form5329), true, "ret5329 spouse-only creates form5329");

    assertEq(applyForm5329IraExcessParts(undefined, { form5329Input: { spouseTraditionalIraExcess: { priorYearExcessCents: 0 } }, includesSpouseWages: false, math }).warnings.length, 0, "hasExcessInput 0 -> false");
    assertEq(applyForm5329IraExcessParts(undefined, { form5329Input: { spouseTraditionalIraExcess: { priorYearExcessCents: 1 } }, includesSpouseWages: false, math }).warnings.length, 1, "hasExcessInput prior=1 -> true");
    assertEq(applyForm5329IraExcessParts(undefined, { form5329Input: { spouseTraditionalIraExcess: { priorYearExcessCents: 0, currentYearExcessOverrideCents: 0 } }, includesSpouseWages: false, math }).warnings.length, 0, "hasExcessInput override=0 -> false");
    assertEq(applyForm5329IraExcessParts(undefined, { form5329Input: { spouseRothIraExcess: { priorYearExcessCents: 0, currentYearExcessOverrideCents: 1 } }, includesSpouseWages: false, math }).warnings.length, 1, "hasExcessInput override=1 -> true");

    const appNoExNoAct = applyForm5329IraExcessParts(undefined, {
      iraWarnings: [
        { code: "OTHER_WARN", message: "keep" },
        { code: "IRA_EXCESS_CONTRIBUTION", message: "keep-no-ded" },
      ],
      includesSpouseWages: false,
      math,
    });
    assertEq(appNoExNoAct.form5329, undefined, "apply5329 none");
    assertEq(appNoExNoAct.warnings[0]?.message, "keep", "apply5329 preserves OTHER_WARN");
    assertEq(appNoExNoAct.warnings[1]?.message, "keep-no-ded", "apply5329 no iraDeduction keeps excess warning");
    const appZeroExciseWarn = applyForm5329IraExcessParts(undefined, {
      iraDeduction: {
        primary: {
          contributionCapCents: 0,
          traditionalContributionCents: 0,
          rothContributionCents: 0,
          rothContributionLimitCents: 0,
          traditionalExcessContributionCents: 100_000,
          rothExcessContributionCents: 0,
        },
        spouse: {
          contributionCapCents: 0,
          traditionalContributionCents: 0,
          rothContributionCents: 0,
          rothContributionLimitCents: 0,
          traditionalExcessContributionCents: 0,
          rothExcessContributionCents: 0,
        },
        totalExcessContributionCents: 100_000,
      },
      form5329Input: { primaryTraditionalIraExcess: { priorYearExcessCents: 0, timelyWithdrawnExcessCents: 100_000 } },
      iraWarnings: [{ code: "IRA_EXCESS_CONTRIBUTION", message: "placeholder" }],
      includesSpouseWages: false,
      math,
    });
    assertEq(appZeroExciseWarn.warnings[0]?.message.includes("$0.00"), true, "apply5329 formatWarnings(0) formats $0.00");
    const appP3Only = applyForm5329IraExcessParts(undefined, {
      form5329Input: { primaryTraditionalIraExcess: { priorYearExcessCents: 100 } },
      includesSpouseWages: true,
      math,
    });
    assertEq(appP3Only.form5329?.totalPartThreeTaxCents, 6, "apply5329 p3 only totalPartThreeTaxCents=6");
    assertEq(appP3Only.form5329?.primary.hasActivity, true, "apply5329 p3 only primary.hasActivity");
    assertEq(appP3Only.form5329?.spouse, undefined, "apply5329 p3 only spouse=undefined");
    assertEq(appP3Only.form5329?.totalPartOneTaxCents, 0, "apply5329 p3 only part1=0");
    assertEq(appP3Only.form5329?.totalPartFourTaxCents, 0, "apply5329 p3 only part4=0");
    assertEq(appP3Only.form5329?.totalPartNineTaxCents, 0, "apply5329 p3 only part9=0");
    assertEq(appP3Only.form5329?.totalDisasterDeferredIncomeCents, 0, "apply5329 p3 only disDef=0");
    assertEq(appP3Only.form5329?.totalDisasterDistributionCents, 0, "apply5329 p3 only disDist=0");
    assertEq(appP3Only.form5329?.primaryDisasterDeferredIraCents, 0, "apply5329 p3 only pDisIra=0");
    assertEq(appP3Only.form5329?.spouseDisasterDeferredIraCents, 0, "apply5329 p3 only sDisIra=0");

    const appP4Only = applyForm5329IraExcessParts(undefined, { form5329Input: { primaryRothIraExcess: { priorYearExcessCents: 100 } }, includesSpouseWages: false, math });
    assertEq(appP4Only.form5329?.primary.hasActivity, true, "apply5329 p4 only");
    const appS3Only = applyForm5329IraExcessParts(undefined, { form5329Input: { spouseTraditionalIraExcess: { priorYearExcessCents: 100 } }, includesSpouseWages: true, math });
    assertEq(appS3Only.form5329?.spouse?.hasActivity, true, "apply5329 s3 only");
    const appS4Only = applyForm5329IraExcessParts(undefined, { form5329Input: { spouseRothIraExcess: { priorYearExcessCents: 100 } }, includesSpouseWages: true, math });
    assertEq(appS4Only.form5329?.spouse?.hasActivity, true, "apply5329 s4 only");
    const appKeepExisting = applyForm5329IraExcessParts(retSpouseOnly.form5329, { includesSpouseWages: true, math });
    assertEq(appKeepExisting.form5329?.spouse?.hasActivity, true, "apply5329 keeps existing spouse");

    const iraOverCap = { contributionCapCents: 100, traditionalContributionCents: 200, rothContributionCents: 200, rothContributionLimitCents: 100, traditionalExcessContributionCents: 0, rothExcessContributionCents: 0 };
    const iraRoom = { contributionCapCents: 500, traditionalContributionCents: 100, rothContributionCents: 100, rothContributionLimitCents: 500, traditionalExcessContributionCents: 0, rothExcessContributionCents: 0 };
    const p3Over = evaluateOwnerPartThree(iraOverCap, { priorYearExcessCents: 100 }, math);
    assertEq(p3Over.line10UnusedLimitCents, 0, "p3 overCap line10=0");
    assertEq(p3Over.line11TaxableDistributionsCents, 0, "p3 overCap line11=0");
    assertEq(p3Over.line12PriorExcessDistributionsCents, 0, "p3 overCap line12=0");
    const p3NoIra = evaluateOwnerPartThree(undefined, { priorYearExcessCents: 100 }, math);
    assertEq(p3NoIra.line10UnusedLimitCents, 0, "p3 noIra line10=0");
    assertEq("yearEndTraditionalIraValueCents" in p3NoIra, false, "p3 omits undefined yearEnd");
    const p3ZeroPrior = evaluateOwnerPartThree(iraRoom, { priorYearExcessCents: 0, taxableDistributionsCents: 100, priorYearExcessDistributionsCents: 100, currentYearExcessOverrideCents: 1 }, math);
    assertEq(p3ZeroPrior.line10UnusedLimitCents, 0, "p3 zeroPrior line10=0");
    assertEq(p3ZeroPrior.line11TaxableDistributionsCents, 0, "p3 zeroPrior line11=0");
    assertEq(p3ZeroPrior.line12PriorExcessDistributionsCents, 0, "p3 zeroPrior line12=0");
    assertEq(p3ZeroPrior.line13TotalReductionsCents, 0, "p3 zeroPrior line13=0");
    assertEq(p3ZeroPrior.line15CurrentYearExcessCents, 1, "p3 zeroPrior line15=1");
    assertEq(p3ZeroPrior.hasActivity, true, "p3 zeroPrior line15=1 hasActivity");
    const p3OnePrior = evaluateOwnerPartThree(iraRoom, { priorYearExcessCents: 1, taxableDistributionsCents: 10, priorYearExcessDistributionsCents: 20, yearEndTraditionalIraValueCents: 0 }, math);
    assertEq(p3OnePrior.line10UnusedLimitCents, 300, "p3 onePrior line10=300");
    assertEq(p3OnePrior.line11TaxableDistributionsCents, 10, "p3 onePrior line11=10");
    assertEq(p3OnePrior.line12PriorExcessDistributionsCents, 20, "p3 onePrior line12=20");
    assertEq(p3OnePrior.line13TotalReductionsCents, 330, "p3 onePrior line13=330");
    assertEq(p3OnePrior.hasActivity, true, "p3 onePrior hasActivity even when line16=0");
    assertEq("yearEndTraditionalIraValueCents" in p3OnePrior, true, "p3 includes yearEnd=0");

    const p4Over = evaluateOwnerPartFour(iraOverCap, { priorYearExcessCents: 100 }, math);
    assertEq(p4Over.line19UnusedLimitCents, 0, "p4 overCap line19=0");
    assertEq(p4Over.line20RothDistributionsCents, 0, "p4 overCap line20=0");
    const p4NoIra = evaluateOwnerPartFour(undefined, { priorYearExcessCents: 100 }, math);
    assertEq(p4NoIra.line19UnusedLimitCents, 0, "p4 noIra line19=0");
    assertEq("yearEndRothIraValueCents" in p4NoIra, false, "p4 omits undefined yearEnd");
    const p4ZeroPrior = evaluateOwnerPartFour(iraRoom, { priorYearExcessCents: 0, rothDistributionsCents: 100, currentYearExcessOverrideCents: 1 }, math);
    assertEq(p4ZeroPrior.line19UnusedLimitCents, 0, "p4 zeroPrior line19=0");
    assertEq(p4ZeroPrior.line20RothDistributionsCents, 0, "p4 zeroPrior line20=0");
    assertEq(p4ZeroPrior.line21TotalReductionsCents, 0, "p4 zeroPrior line21=0");
    assertEq(p4ZeroPrior.line23CurrentYearExcessCents, 1, "p4 zeroPrior line23=1");
    assertEq(p4ZeroPrior.hasActivity, true, "p4 zeroPrior line23=1 hasActivity");
    const p4OnePrior = evaluateOwnerPartFour(iraRoom, { priorYearExcessCents: 1, rothDistributionsCents: 10, yearEndRothIraValueCents: 0 }, math);
    assertEq(p4OnePrior.line19UnusedLimitCents, 400, "p4 onePrior line19=400");
    assertEq(p4OnePrior.line20RothDistributionsCents, 10, "p4 onePrior line20=10");
    assertEq(p4OnePrior.line21TotalReductionsCents, 410, "p4 onePrior line21=410");
    assertEq(p4OnePrior.hasActivity, true, "p4 onePrior hasActivity even when line24=0");
    assertEq("yearEndRothIraValueCents" in p4OnePrior, true, "p4 includes yearEnd=0");

    const p1Home = calculateForm5329({
      primaryForms: [
        mkR({ id: "a-roth", earlyDistributionExceptionCode: "09", isRothConversion: true, box1GrossDistributionCents: 800_000, box2aTaxableAmountCents: 800_000, priorHomebuyerExclusionUsedCents: 1_000_000 }),
        mkR({ id: "h-dis", earlyDistributionExceptionCode: "09", qualifiedDisasterRecoveryDistribution: true, priorHomebuyerExclusionUsedCents: 1_000_000 }),
        mkR({ id: "h-code19", earlyDistributionExceptionCode: "19", box1GrossDistributionCents: 100_000, box2aTaxableAmountCents: 100_000, priorHomebuyerExclusionUsedCents: 1_000_000 }),
        mkR({ id: "h-nonira", iraSepSimple: false, earlyDistributionExceptionCode: "09", box1GrossDistributionCents: 300_000, box2aTaxableAmountCents: 300_000 }),
        mkR({ id: "h-ok", earlyDistributionExceptionCode: "09", box1GrossDistributionCents: 800_000, box2aTaxableAmountCents: 800_000 }),
      ],
      spouseForms: [
        mkR({ id: "h-old", owner: "spouse", earlyDistributionExceptionCode: "09", box7DistributionCode: "7", priorHomebuyerExclusionUsedCents: 1_000_000 }),
        mkR({ id: "h-sp-ok", owner: "spouse", earlyDistributionExceptionCode: "09", box1GrossDistributionCents: 500_000, box2aTaxableAmountCents: 500_000 }),
        mkR({ id: "b-old", owner: "spouse", earlyDistributionExceptionCode: "19", box7DistributionCode: "7", birthOrAdoptionChildCount: 5 }),
        mkR({ id: "b-roth", owner: "spouse", earlyDistributionExceptionCode: "19", isRothConversion: true, birthOrAdoptionChildCount: 5 }),
        mkR({ id: "b-dis", owner: "spouse", earlyDistributionExceptionCode: "19", qualifiedDisasterRecoveryDistribution: true, birthOrAdoptionChildCount: 5 }),
        mkR({ id: "b-ok", owner: "spouse", iraSepSimple: false, earlyDistributionExceptionCode: "19", box1GrossDistributionCents: 700_000, box2aTaxableAmountCents: 700_000 }),
        mkR({ id: "d-ok", owner: "spouse", iraSepSimple: false, earlyDistributionExceptionCode: "22", box1GrossDistributionCents: 300_000, box2aTaxableAmountCents: 300_000 }),
      ],
      yearParams: p25.federal.form5329,
      math,
      includesSpouseWages: true,
      primaryAge: 40,
      spouseAge: 40,
    });
    assertEq(p1Home.result.primary.partOne.line2ExcludedAmountCents, 900_000, "part1 homebuyer excludes only eligible IRA + code19");
    assertEq(p1Home.result.spouse?.partOne.line2ExcludedAmountCents, 1_300_000, "part1 spouse homebuyer(5k) + birth(5k) + domesticAbuse(3k)");

    const p1DisKey = calculateForm5329({
      primaryForms: [
        mkR({ id: "d1", box1GrossDistributionCents: 1_500_000, box2aTaxableAmountCents: 1_500_000, qualifiedDisasterRecoveryDistribution: true }),
        mkR({ id: "d2", box1GrossDistributionCents: 1_500_000, box2aTaxableAmountCents: 1_500_000, qualifiedDisasterRecoveryDistribution: true, disasterId: "default" }),
      ],
      spouseForms: [],
      yearParams: p25.federal.form5329,
      math,
      includesSpouseWages: false,
      primaryAge: 40,
    });
    assertEq(p1DisKey.result.primary.partOne.disasterDistributionCents, 2_200_000, "part1 disasterId undefined shares default bucket");
  }
}
