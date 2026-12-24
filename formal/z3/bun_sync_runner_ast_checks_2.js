import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  calculateSelfEmploymentTax,
  scheduleCProfitForOwner,
  summarizeNecAndMisc,
} from "../../src/tax/core/self-employment.ts";
import {
  applyForm5329IraExcessParts,
  calculateForm5329,
  calculateRetirementWithForm5329,
} from "../../src/tax/form-5329.ts";
import {
  computeTaxableRothConversionCents,
  evaluateOwnerPartFour,
  evaluateOwnerPartThree,
} from "../../src/tax/form-5329-ira-excess.ts";
import {
  calculateForm6251Line7Tax,
  calculateForm6251PartThree,
  calculateTentativeForm6251,
  exposeForm6251,
  otherAmtPreferencesCentsFor,
} from "../../src/tax/form-6251.ts";
import { runAstMutationChecks2b } from "./bun_sync_runner_ast_checks_2b.js";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks2(input) {
  const extra = input.extraForms ?? {};
  const ws = input.worksheets ?? {};

  if ((ws.se ?? []).length > 0) {
    const math = makeLineMath("cents");
    const pSingle = taxParamsFor(2025, "single");
    const pMfj = taxParamsFor(2025, "mfj");
    const baseSe = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      scheduleCNetProfitCents: 1_000_000,
      scheduleCExpensesCents: 200_000,
      scheduleCOwner: "primary",
      spouseScheduleCNetProfitCents: 300_000,
      scheduleCBusinesses: [
        { id: "b1", owner: "primary", grossReceiptsCents: 500_000, expensesCents: 100_000 },
        { id: "b2", owner: "spouse", grossReceiptsCents: 400_000, expensesCents: 50_000 },
      ],
      form1099Necs: [
        { id: "n1", payer: "P1", owner: "primary", box1NonemployeeCompensationCents: 150_000, box4FedWithheldCents: 10_000 },
        { id: "n2", payer: "P2", owner: "spouse", box1NonemployeeCompensationCents: 250_000, box4FedWithheldCents: 20_000 },
      ],
      form1099Ks: [
        { id: "k1", payer: "K1", owner: "primary", box1aGrossAmountCents: 80_000, isPersonalOrNonBusiness: false },
        { id: "k2", payer: "K2", owner: "primary", box1aGrossAmountCents: 90_000, isPersonalOrNonBusiness: true },
        { id: "k3", payer: "K3", owner: "spouse", box1aGrossAmountCents: 70_000, isPersonalOrNonBusiness: false },
      ],
      form1099Miscs: [
        {
          id: "m1",
          payer: "M1",
          owner: "primary",
          subjectToSeTax: true,
          box1RentsCents: 10_000,
          box2RoyaltiesCents: 20_000,
          box3OtherIncomeCents: 30_000,
          box8SubstitutePaymentsCents: 40_000,
          box4FedWithheldCents: 5_000,
        },
        {
          id: "m2",
          payer: "M2",
          owner: "spouse",
          subjectToSeTax: true,
          box1RentsCents: 5_000,
          box2RoyaltiesCents: 0,
          box3OtherIncomeCents: 15_000,
          box8SubstitutePaymentsCents: 0,
          box4FedWithheldCents: 3_000,
        },
        {
          id: "m3",
          payer: "M3",
          owner: "primary",
          subjectToSeTax: false,
          box1RentsCents: 12_000,
          box2RoyaltiesCents: 18_000,
          box3OtherIncomeCents: 22_000,
          box8SubstitutePaymentsCents: 8_000,
          box4FedWithheldCents: 2_000,
        },
      ],
    });
    assertEq(scheduleCProfitForOwner(baseSe, "primary", true), 1_630_000, "scheduleCProfitForOwner primary mfj");
    assertEq(scheduleCProfitForOwner(baseSe, "spouse", true), 1_040_000, "scheduleCProfitForOwner spouse mfj");
    assertEq(scheduleCProfitForOwner(baseSe, "spouse", false), 0, "scheduleCProfitForOwner spouse non-joint");
    assertEq(
      scheduleCProfitForOwner({ scheduleCNetProfitCents: 500_000, scheduleCOwner: "spouse", spouseScheduleCNetProfitCents: 100_000 }, "spouse", true),
      600_000,
      "scheduleCProfitForOwner spouse owner scalar",
    );
    assertEq(
      scheduleCProfitForOwner({ scheduleCNetProfitCents: 500_000, scheduleCOwner: "spouse", spouseScheduleCNetProfitCents: 100_000 }, "primary", true),
      0,
      "scheduleCProfitForOwner primary when scheduleCOwner=spouse",
    );

    const sumMfj = summarizeNecAndMisc(baseSe, pMfj, math);
    assertEq(sumMfj.primarySeProfitCents, 1_630_000, "summarizeNecAndMisc mfj primarySe");
    assertEq(sumMfj.spouseSeProfitCents, 1_040_000, "summarizeNecAndMisc mfj spouseSe");
    assertEq(sumMfj.scheduleCNetProfitCents, 2_670_000, "summarizeNecAndMisc mfj totalSe");
    assertEq(sumMfj.primaryExpensesCents, 200_000, "summarizeNecAndMisc mfj primaryExp");
    assertEq(sumMfj.spouseExpensesCents, 0, "summarizeNecAndMisc mfj spouseExp");
    assertEq(sumMfj.miscRentsCents, 12_000, "summarizeNecAndMisc mfj miscRents");
    assertEq(sumMfj.miscRoyaltiesCents, 18_000, "summarizeNecAndMisc mfj miscRoyalties");
    assertEq(sumMfj.miscScheduleECents, 30_000, "summarizeNecAndMisc mfj miscSchE");
    assertEq(sumMfj.otherIncomeCents, 30_000, "summarizeNecAndMisc mfj otherIncome");
    assertEq(sumMfj.necAndMiscFedWithheldCents, 40_000, "summarizeNecAndMisc mfj withheld");
    assertEq(sumMfj.hasScheduleCActivity, true, "summarizeNecAndMisc mfj hasActivity");

    const sumSingle = summarizeNecAndMisc(baseSe, pSingle, math);
    assertEq(sumSingle.spouseSeProfitCents, 0, "summarizeNecAndMisc single spouseSe=0");
    assertEq(sumSingle.spouseHasActivity, false, "summarizeNecAndMisc single spouseHasActivity=false");
    assertEq(sumSingle.necAndMiscFedWithheldCents, 17_000, "summarizeNecAndMisc single excludes spouse withheld");

    const spOwner = summarizeNecAndMisc(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        scheduleCNetProfitCents: 200_000,
        scheduleCExpensesCents: 200_000,
        scheduleCOwner: "spouse",
      }),
      pMfj,
      math,
    );
    assertEq(spOwner.spouseExpensesCents, 200_000, "summarizeNecAndMisc spouseOwner expenses");
    assertEq(spOwner.spouseScalarSeProfitCents, 0, "summarizeNecAndMisc spouseOwner net 0");
    assertEq(spOwner.spouseHasScalarActivity, true, "summarizeNecAndMisc spouseOwner scalar activity when net 0");
    assertEq(spOwner.primaryHasActivity, false, "summarizeNecAndMisc spouseOwner primary inactive");

    const zeroAct = summarizeNecAndMisc(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj" }),
      pMfj,
      math,
    );
    assertEq(zeroAct.hasScheduleCActivity, false, "summarizeNecAndMisc empty inactive");

    const seClergy = calculateSelfEmploymentTax(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj" }),
      pMfj,
      1_000_000,
      1_000_000,
      math,
      undefined,
      {
        primaryFarmProfitCents: 200_000,
        spouseFarmProfitCents: 100_000,
        primaryClergyHousingCents: 300_000,
        primaryClergySeExempt: false,
        spouseClergySeExempt: true,
        spouseExemptProfitCents: 500_000,
      },
    );
    const seClergyNoExp = calculateSelfEmploymentTax(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" }),
      pSingle,
      1_000_000,
      0,
      math,
      undefined,
      { primaryClergySeExempt: true },
    );
    assertEq(seClergyNoExp.seTaxCents, 0, "calculateSelfEmploymentTax clergy exempt all");
    assertEq(seClergy.seTaxCents > 0, true, "calculateSelfEmploymentTax clergy housing + partial exempt");
    const seClergyPartial = calculateSelfEmploymentTax(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" }),
      pSingle,
      1_000_000,
      0,
      math,
      undefined,
      { primaryClergySeExempt: true, primaryExemptProfitCents: 400_000 },
    );
    assertEq(seClergyPartial.seNetEarningsCents, 554_100, "calculateSelfEmploymentTax clergy partial exempt");
  }

  if ((extra.form6251 ?? []).length > 0) {
    const p25 = taxParamsFor(2025, "single");
    const math = makeLineMath("cents");
    assertEq(otherAmtPreferencesCentsFor({}, math), 0, "otherAmtPreferencesCentsFor empty");
    assertEq(otherAmtPreferencesCentsFor({}, math, 50_000), 50_000, "otherAmtPreferencesCentsFor oilGas");
    assertEq(
      otherAmtPreferencesCentsFor(
        {
          amtPreferences: {
            depreciationAdjustmentCents: 10_000,
            passiveActivitiesAdjustmentCents: 20_000,
            lossLimitationsAdjustmentCents: 30_000,
            depletionPreferenceCents: 40_000,
            intangibleDrillingCostsCents: 50_000,
            otherAdjustmentsCents: 60_000,
            taxRefundAdjustmentCents: 5_000,
          },
        },
        math,
        10_000,
      ),
      215_000,
      "otherAmtPreferencesCentsFor full",
    );

    const amtBrackets = [
      { upToCents: p25.federal.amt.rate28ThresholdCents, rate: 0.26 },
      { upToCents: Number.POSITIVE_INFINITY, rate: 0.28 },
    ];
    const pt3 = calculateForm6251PartThree(
      {
        amtTaxableExcessCents: 60_000_000,
        taxableIncomeCents: 60_000_000,
        netCapitalGainCents: 50_000_000,
        unrecapturedSection1250GainCents: 5_000_000,
        rate28GainCents: 3_000_000,
        scheduleDLine10Cents: 10_000_000,
      },
      amtBrackets,
      p25.federal.ltcgBrackets,
      p25.federal.ordinaryBrackets,
      "cents",
      math,
    );
    assertEq(pt3.unrecapturedSection1250GainCents, 5_000_000, "part3 s1250");
    assertEq(pt3.rate28GainCents, 3_000_000, "part3 rate28");
    assertEq(pt3.resultFields.unrecapturedSection1250GainCents, 5_000_000, "part3 resultFields s1250");
    assertEq(pt3.resultFields.rate28GainCents, 3_000_000, "part3 resultFields rate28");
    assertEq(pt3.line40 < pt3.line39, true, "part3 line40 < line39");

    const l7Zero = calculateForm6251Line7Tax(
      { amtTaxableExcessCents: 0, taxableIncomeCents: 0, netCapitalGainCents: 0 },
      p25.federal,
      "cents",
      math,
    );
    assertEq(l7Zero.line7Cents, 0, "line7 zero excess");
    assertEq(l7Zero.usesPartThree, false, "line7 zero usesPartThree");
    const l7Stack = calculateForm6251Line7Tax(
      { amtTaxableExcessCents: 30_000_000, taxableIncomeCents: 30_000_000, netCapitalGainCents: 10_000_000, form2555StackingCents: 5_000_000 },
      p25.federal,
      "cents",
      math,
    );
    assertEq(l7Stack.excludedTaxCents, 1_300_000, "line7 stacked excludedTaxCents");
    assertEq(l7Stack.usesPartThree, true, "line7 stacked usesPartThree");

    const mkBasket = (tax, inc, carry = 0) => ({
      foreignTaxPaidCents: tax,
      priorCarryforwardCents: carry,
      foreignIncomeCents: inc,
      relatedExpensesCents: 0,
      grossForeignIncomeCents: inc,
      worldwideGrossIncomeCents: 40_000_000,
      qdcg: {
        ltcgBrackets: p25.federal.ltcgBrackets,
        foreignQdcgCents: 3_000_000,
      },
    });
    const fBaskets = calculateTentativeForm6251(
      {
        isoBargainElementCents: 15_000_000,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 20_000_000,
        taxableIncomeCents: 20_000_000,
        netCapitalGainCents: 10_000_000,
        deductionUsed: "itemized",
        deductionCents: 3_000_000,
        saltCappedCents: 1_000_000,
        amtLine3aExcludedDeductionsCents: 500_000,
        taxAfterForeignCreditCents: 4_000_000,
        appliedForeignTaxCreditCents: 0,
        amtForm1116Baskets: {
          passive: mkBasket(5_000_000, 15_000_000, 100_000),
          general: mkBasket(5_000_000, 15_000_000, 100_000),
          foreignBranch: mkBasket(5_000_000, 15_000_000, 100_000),
          section951a: mkBasket(100_000, 5_000_000, 500_000),
        },
      },
      p25,
      "cents",
      math,
    );
    assertEq(Boolean(fBaskets?.amtForm1116Baskets), true, "form6251 amtForm1116Baskets present");
    assertEq((fBaskets?.amtForm1116Baskets?.tentativeMinimumTaxCapAppliedCents ?? 0) > 0, true, "form6251 amtForm1116Baskets cap applied");
    assertEq(fBaskets?.amtForm1116Baskets?.section951aAllowedCreditCents <= 100_000, true, "form6251 section951a disallows carryover");

    const fEmptyBaskets = calculateTentativeForm6251(
      {
        isoBargainElementCents: 0,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 20_000_000,
        taxableIncomeCents: 20_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: p25.federal.standardDeductionCents,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 5_000_000,
        appliedForeignTaxCreditCents: 0,
        amtForm1116Baskets: {},
      },
      p25,
      "cents",
      math,
    );
    assertEq(fEmptyBaskets?.amtForm1116Baskets, undefined, "form6251 empty baskets undefined");
    assertEq(exposeForm6251(undefined), undefined, "exposeForm6251 undefined");
    const calmForm = {
      ...fEmptyBaskets,
      amtCents: 0,
      tentativeMinimumTaxBeforeFtcCents: 100_000,
      isoBargainElementCents: 0,
      privateActivityBondInterestCents: 0,
      qsbsAmtPreferenceCents: 0,
      otherAmtPreferencesCents: 0,
      priorYearAmtCreditAvailableCents: 0,
    };
    assertEq(exposeForm6251(calmForm, 100_000), undefined, "exposeForm6251 not triggered");
    assertEq(Boolean(exposeForm6251({ ...calmForm, amtCents: 1 }, 100_000)), true, "exposeForm6251 amtCents");
    assertEq(Boolean(exposeForm6251(calmForm, 99_999)), true, "exposeForm6251 tmt > regTax");
    assertEq(Boolean(exposeForm6251({ ...calmForm, isoBargainElementCents: 1 }, 100_000)), true, "exposeForm6251 iso");
    assertEq(Boolean(exposeForm6251({ ...calmForm, privateActivityBondInterestCents: 1 }, 100_000)), true, "exposeForm6251 pab");
    assertEq(Boolean(exposeForm6251({ ...calmForm, qsbsAmtPreferenceCents: 1 }, 100_000)), true, "exposeForm6251 qsbs");
    assertEq(Boolean(exposeForm6251({ ...calmForm, otherAmtPreferencesCents: -1 }, 100_000)), true, "exposeForm6251 otherAmt");
    assertEq(Boolean(exposeForm6251({ ...calmForm, priorYearAmtCreditAvailableCents: 1 }, 100_000)), true, "exposeForm6251 priorCredit");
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
    assertEq(
      computeTaxableRothConversionCents(
        [mkR({ isRothConversion: true, box2aTaxableAmountCents: 300_000 }), mkR({ id: "r2", owner: "spouse", isRothConversion: true, box2aTaxableAmountCents: 200_000 })],
        undefined,
        undefined,
        true,
        math.line,
      ),
      500_000,
      "computeTaxableRothConversionCents mfj without 8606",
    );
    assertEq(
      computeTaxableRothConversionCents(
        [mkR({ isRothConversion: true, box2aTaxableAmountCents: 300_000 }), mkR({ id: "r2", owner: "spouse", isRothConversion: true, box2aTaxableAmountCents: 200_000 })],
        { taxableConversionCents: 120_000 },
        { taxableConversionCents: 80_000 },
        true,
        math.line,
      ),
      200_000,
      "computeTaxableRothConversionCents mfj with 8606",
    );
    assertEq(
      computeTaxableRothConversionCents(
        [mkR({ id: "r2", owner: "spouse", isRothConversion: true, box2aTaxableAmountCents: 200_000 })],
        undefined,
        undefined,
        false,
        math.line,
      ),
      0,
      "computeTaxableRothConversionCents single ignores spouse",
    );

    const iraSpouse = {
      contributionCapCents: 700_000,
      traditionalContributionCents: 200_000,
      rothContributionCents: 100_000,
      rothContributionLimitCents: 700_000,
      traditionalExcessContributionCents: 150_000,
      rothExcessContributionCents: 250_000,
    };
    const p3Full = evaluateOwnerPartThree(
      iraSpouse,
      {
        priorYearExcessCents: 1_000_000,
        taxableDistributionsCents: 100_000,
        priorYearExcessDistributionsCents: 50_000,
        timelyWithdrawnExcessCents: 50_000,
        yearEndTraditionalIraValueCents: 400_000,
      },
      math,
    );
    assertEq(p3Full.line10UnusedLimitCents, 400_000, "part3 line10 unused");
    assertEq(p3Full.line13TotalReductionsCents, 550_000, "part3 line13 reductions");
    assertEq(p3Full.line14RemainingPriorExcessCents, 450_000, "part3 line14 remaining");
    assertEq(p3Full.line15CurrentYearExcessCents, 100_000, "part3 line15 current");
    assertEq(p3Full.line16TotalExcessCents, 550_000, "part3 line16 total");
    assertEq(p3Full.taxableBaseCents, 400_000, "part3 yearEnd cap");
    assertEq(p3Full.line17AdditionalTaxCents, 24_000, "part3 6% tax");
    assertEq(p3Full.hasActivity, true, "part3 hasActivity");
    const p3Override = evaluateOwnerPartThree(
      undefined,
      { priorYearExcessCents: 0, currentYearExcessOverrideCents: 300_000, timelyWithdrawnExcessCents: 0 },
      math,
    );
    assertEq(p3Override.line15CurrentYearExcessCents, 300_000, "part3 override");
    assertEq(p3Override.line17AdditionalTaxCents, 18_000, "part3 override tax");
    const p3Empty = evaluateOwnerPartThree(undefined, undefined, math);
    assertEq(p3Empty.hasActivity, false, "part3 empty");

    const p4Full = evaluateOwnerPartFour(
      iraSpouse,
      {
        priorYearExcessCents: 1_000_000,
        rothDistributionsCents: 100_000,
        timelyWithdrawnExcessCents: 50_000,
        yearEndRothIraValueCents: 350_000,
      },
      math,
    );
    assertEq(p4Full.line19UnusedLimitCents, 600_000, "part4 line19 unused");
    assertEq(p4Full.line21TotalReductionsCents, 700_000, "part4 line21 reductions");
    assertEq(p4Full.line22RemainingPriorExcessCents, 300_000, "part4 line22 remaining");
    assertEq(p4Full.line23CurrentYearExcessCents, 200_000, "part4 line23 current");
    assertEq(p4Full.line24TotalExcessCents, 500_000, "part4 line24 total");
    assertEq(p4Full.taxableBaseCents, 350_000, "part4 yearEnd cap");
    assertEq(p4Full.line25AdditionalTaxCents, 21_000, "part4 6% tax");
    const p4Override = evaluateOwnerPartFour(
      undefined,
      { priorYearExcessCents: 0, currentYearExcessOverrideCents: 200_000, timelyWithdrawnExcessCents: 0 },
      math,
    );
    assertEq(p4Override.line23CurrentYearExcessCents, 200_000, "part4 override");
    assertEq(p4Override.line25AdditionalTaxCents, 12_000, "part4 override tax");
    const p4Empty = evaluateOwnerPartFour(undefined, undefined, math);
    assertEq(p4Empty.hasActivity, false, "part4 empty");

    const ret5329 = calculateRetirementWithForm5329(
      [
        mkR({ id: "r1", owner: "primary", box1GrossDistributionCents: 900_000, box2aTaxableAmountCents: 900_000, qualifiedDisasterRecoveryDistribution: true, disasterThreeYearSpread: true }),
        mkR({ id: "r2", owner: "spouse", box1GrossDistributionCents: 500_000, box2aTaxableAmountCents: 500_000 }),
      ],
      undefined,
      math,
      { includesSpouseWages: true, primaryAge: 40, spouseAge: 40, yearParams: p25.federal.form5329 },
    );
    assertEq(ret5329.earlyDistributionPenaltyCents, 50_000, "ret5329 spouse early penalty");
    assertEq(ret5329.taxableIraAndPensionCents, 800_000, "ret5329 disaster deferral reduces taxable");
    assertEq(ret5329.warnings.some((w) => w.code === "FORM_1099R_EARLY_DISTRIBUTION_PENALTY"), true, "ret5329 penalty warning");

    const applied = applyForm5329IraExcessParts(ret5329.form5329, {
      iraDeduction: { primary: iraSpouse, spouse: iraSpouse },
      iraWarnings: [{ code: "IRA_EXCESS_CONTRIBUTION", message: "placeholder" }],
      form5329Input: {
        primaryTraditionalIraExcess: { priorYearExcessCents: 500_000 },
        spouseRothIraExcess: { priorYearExcessCents: 200_000 },
      },
      includesSpouseWages: true,
      math,
    });
    assertEq(applied.form5329?.totalPartThreeTaxCents > 0, true, "apply5329 part3 tax");
    assertEq(applied.form5329?.totalPartFourTaxCents > 0, true, "apply5329 part4 tax");
    assertEq(applied.form5329?.totalPartOneTaxCents, 50_000, "apply5329 preserves part1");
    assertEq(applied.warnings.some((w) => w.code === "IRA_EXCESS_CONTRIBUTION" && w.message !== "placeholder"), true, "apply5329 rewrites warning");

    const nonJointExcess = applyForm5329IraExcessParts(undefined, {
      form5329Input: { spouseTraditionalIraExcess: { priorYearExcessCents: 100_000 } },
      includesSpouseWages: false,
      math,
    });
    assertEq(nonJointExcess.form5329, undefined, "apply5329 non-joint spouse excess ignored");
    assertEq(nonJointExcess.warnings.some((w) => w.code === "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN"), true, "apply5329 non-joint warning");

    const p1Cases = calculateForm5329({
      primaryForms: [
        mkR({ id: "c09a", box1GrossDistributionCents: 600_000, box2aTaxableAmountCents: 600_000, earlyDistributionExceptionCode: "09", birthOrAdoptionChildCount: 2 }),
        mkR({ id: "c09roth", box1GrossDistributionCents: 500_000, box2aTaxableAmountCents: 500_000, earlyDistributionExceptionCode: "09", isRothConversion: true }),
        mkR({ id: "c09dis", box1GrossDistributionCents: 500_000, box2aTaxableAmountCents: 500_000, earlyDistributionExceptionCode: "09", qualifiedDisasterRecoveryDistribution: true }),
        mkR({ id: "c19", box1GrossDistributionCents: 200_000, box2aTaxableAmountCents: 200_000, earlyDistributionExceptionCode: "19" }),
        mkR({ id: "c22", box1GrossDistributionCents: 200_000, box2aTaxableAmountCents: 200_000, earlyDistributionExceptionCode: "22" }),
      ],
      spouseForms: [
        mkR({ id: "ps24", owner: "spouse", iraSepSimple: false, isPublicSafetyEmployee: true, box1GrossDistributionCents: 100_000, box2aTaxableAmountCents: 100_000, earlyDistributionExceptionCode: "01", publicSafetyYearsOfService: 24 }),
        mkR({ id: "ps25", owner: "spouse", iraSepSimple: false, isPublicSafetyEmployee: true, box1GrossDistributionCents: 100_000, box2aTaxableAmountCents: 100_000, earlyDistributionExceptionCode: "01", publicSafetyYearsOfService: 25 }),
      ],
      yearParams: p25.federal.form5329,
      math,
      includesSpouseWages: true,
      primaryAge: 40,
      spouseAge: 49,
    });
    assertEq(p1Cases.result.primary.partOne.line2ExceptionCode, "99", "part1 multiple exception codes -> 99");
    assertEq(p1Cases.result.spouse?.partOne.line3SubjectToTaxCents, 100_000, "part1 publicSafety 24 vs 25 yrs");

    const p1Age54 = calculateForm5329({
      primaryForms: [
        mkR({ id: "sep54", iraSepSimple: false, box1GrossDistributionCents: 100_000, box2aTaxableAmountCents: 100_000, earlyDistributionExceptionCode: "01" }),
      ],
      spouseForms: [
        mkR({ id: "sep55", owner: "spouse", iraSepSimple: false, box1GrossDistributionCents: 100_000, box2aTaxableAmountCents: 100_000, earlyDistributionExceptionCode: "01" }),
      ],
      yearParams: p25.federal.form5329,
      math,
      includesSpouseWages: true,
      primaryAge: 54,
      spouseAge: 55,
    });
    assertEq(p1Age54.result.primary.partOne.line3SubjectToTaxCents, 100_000, "part1 sep age 54 subject");
    assertEq(p1Age54.result.spouse?.partOne.line3SubjectToTaxCents, 0, "part1 sep age 55 excluded");
    assertEq(p1Age54.result.spouse?.partOne.line2ExceptionCode, "01", "part1 single exception code -> 01");
  }
  runAstMutationChecks2b(input);
}
