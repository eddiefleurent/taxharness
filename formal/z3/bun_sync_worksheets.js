import { calculateEducatorExpenses, calculateStudentLoanInterest } from "./src/tax/core/individual-adjustments.ts";
import { makeLineMath } from "./src/tax/core/line-math.ts";
import { taxParamsFor } from "./src/tax/core/params.ts";
import { calculateForm1099Qs } from "./src/tax/form-1099q.ts";
import { basketVintages } from "./src/tax/form-1116-vintages.ts";
import { calculateForms4137And8919 } from "./src/tax/form-4137-8919.ts";
import { calculateForm5695PartI, calculateForm5695PartII } from "./src/tax/form-5695.ts";
import { calculateForm8396CurrentYear, finalizeForm8396Credit } from "./src/tax/form-8396.ts";
import { calculateForm8815 } from "./src/tax/form-8815.ts";
import { calculateForm8958 } from "./src/tax/form-8958.ts";
import { calculateHomeSaleExclusion } from "./src/tax/home-sale-exclusion.ts";
import { calculateIraDeduction } from "./src/tax/ira-deduction.ts";
import { calculateQcd } from "./src/tax/qcd.ts";
import { applyQsbsToLots } from "./src/tax/qsbs.ts";
import { calculateScheduleR } from "./src/tax/schedule-r.ts";
import { calculateSeHealthInsuranceDeduction, calculateSeRetirementDeduction } from "./src/tax/se-benefits.ts";
import { taxableStateTaxRefundCentsForTotal } from "./src/tax/state-tax-refund.ts";

const BASE_5695 = {
  solarElectricCostCents: 0, solarWaterHeatingCostCents: 0, smallWindEnergyCostCents: 0, geothermalHeatPumpCostCents: 0,
  batteryStorageCostCents: 0, batteryStorageAtLeast3Kwh: false, fuelCellCostCents: 0, fuelCellCapacityKw: 0,
  fuelCellMainHomeInUs: true, priorYearCarryforwardCents: 0, mainHomeInUs: true, originalUser: true,
  expectedUseAtLeast5Years: true, relatedToNewConstruction: false, insulationAndAirSealingCostCents: 0,
  exteriorDoorCostsCents: [], exteriorDoorsCostCents: 0, windowsAndSkylightsCostCents: 0, residenceInUs: true,
  originallyPlacedInServiceByTaxpayer: true, centralAirConditionerCostCents: 0, waterHeaterCostCents: 0,
  furnaceOrBoilerCostCents: 0, electricalPanelCostCents: 0, electricalPanelEnabledPropertyInstalled: false,
  homeEnergyAuditCostCents: 0, homeEnergyAuditCertified: false, heatPumpCostCents: 0, heatPumpWaterHeaterCostCents: 0,
  biomassStoveOrBoilerCostCents: 0, priorYearLifetimeSection25cCreditCents: 0, priorYearLifetimeWindowsCreditCents: 0,
};

const ACCT_TYPES_1099Q = ["529", "rothRolled529", "coverdell"];

const fmtDateKey = (k) => {
  const y = Math.floor(k / 10_000);
  const m = Math.floor((k % 10_000) / 100);
  const d = k % 100;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

const adapters = {
  form_5695_part2([d1, d2, d3, win, ins, hp, limit], math, _mode, params) {
    const doors = [d1, d2, d3].filter((v) => v > 0);
    return calculateForm5695PartII(
      { ...BASE_5695, exteriorDoorCostsCents: doors, windowsAndSkylightsCostCents: win, insulationAndAirSealingCostCents: ins, heatPumpCostCents: hp },
      params, math.line(limit), math,
    ).result;
  },
  form_5695_part1([solar, batt, battOk, fc, halfKw, prior, limit], math, _mode, params) {
    return calculateForm5695PartI(
      {
        ...BASE_5695, solarElectricCostCents: solar, batteryStorageCostCents: batt,
        batteryStorageAtLeast3Kwh: battOk === 1, fuelCellCostCents: fc, fuelCellCapacityKw: halfKw * 0.5,
        priorYearCarryforwardCents: prior,
      },
      params, math.line(limit), math,
    ).result;
  },
  ira_deduction([magi, pWages, sWages, pTrad, sTrad, pCov, sCov, pAge50, livedApart], math, _mode, params) {
    const res = calculateIraDeduction(
      {
        taxYear: params.taxYear, filingStatus: params.filingStatus,
        mfsLivedApartAllYear: livedApart === 1,
        iraDeduction: {
          foreignEarnedIncomeExclusionCents: 0, foreignHousingExclusionOrDeductionCents: 0,
          excludedSavingsBondInterestCents: 0, excludedEmployerAdoptionBenefitsCents: 0,
          spouseCoveredByWorkplacePlan: sCov === 1,
          primary: { traditionalContributionCents: pTrad, rothContributionCents: 0, coveredByWorkplacePlan: pCov === 1, age50OrOlder: pAge50 === 1 },
          spouse: { traditionalContributionCents: sTrad, rothContributionCents: 0, coveredByWorkplacePlan: sCov === 1, age50OrOlder: false },
        },
      },
      params, math.line(magi),
      {
        primaryWagesCents: math.line(pWages), spouseWagesCents: math.line(sWages),
        primarySeProfitCents: 0, spouseSeProfitCents: 0,
        primaryDeductibleHalfSeTaxCents: 0, spouseDeductibleHalfSeTaxCents: 0,
      },
      math,
    ).result;
    return {
      combinedCompensationCents: res.combinedCompensationCents,
      primaryCompCapCents: res.primary.compensationCapCents,
      spouseCompCapCents: res.spouse?.compensationCapCents ?? 0,
      primaryPhaseoutLimitCents: res.primary.phaseoutDeductionLimitCents,
      spousePhaseoutLimitCents: res.spouse?.phaseoutDeductionLimitCents ?? 0,
      deductionCents: res.deductionCents,
      nondeductibleContributionCents: res.nondeductibleContributionCents,
      excessContributionCents: res.excessContributionCents,
      mfsLivedApartApplied: res.mfsLivedApartApplied ? 1 : 0,
    };
  },
  qsbs_exclusion([p1, b1, acq1, sold1, p2, b2, acq2, sold2, priorElig], math, _mode, params) {
    const lots = [
      {
        id: "lot1", description: "QSBS 1", proceedsCents: p1, costBasisCents: b1, washSaleDisallowedCents: 0,
        term: "long", isQsbs: true, qsbsIssuer: "ACME", qsbsPriorEligibleGainCents: priorElig,
        dateAcquired: fmtDateKey(acq1), dateSold: fmtDateKey(sold1),
      },
      {
        id: "lot2", description: "QSBS 2", proceedsCents: p2, costBasisCents: b2, washSaleDisallowedCents: 0,
        term: "long", isQsbs: true, qsbsIssuer: "ACME", qsbsPriorEligibleGainCents: 0,
        dateAcquired: fmtDateKey(acq2), dateSold: fmtDateKey(sold2),
      },
    ];
    const { summary } = applyQsbsToLots(lots, params.filingStatus, params.taxYear, math);
    const [l1, l2] = summary.lots;
    return {
      lot1ExclusionPercent: l1.exclusionPercent,
      lot1EligibleGainCents: l1.eligibleGainCents,
      lot1ExcludedGainCents: l1.excludedGainCents,
      lot1AmtPreferenceCents: l1.amtPreferenceCents,
      lot2ExclusionPercent: l2.exclusionPercent,
      lot2EligibleGainCents: l2.eligibleGainCents,
      lot2ExcludedGainCents: l2.excludedGainCents,
      lot2AmtPreferenceCents: l2.amtPreferenceCents,
      totalEligibleGainCents: summary.totalEligibleGainCents,
      totalExcludedGainCents: summary.totalExcludedGainCents,
      total28RateGainCents: summary.total28RateGainCents,
      totalAmtPreferenceCents: summary.totalAmtPreferenceCents,
    };
  },
  home_sale_exclusion([salePrice, expenses, basis, sec1250, nonqualDays, qualDays, modeFlag], math, _mode, params) {
    const isPartial = modeFlag === 1;
    const isSurv = modeFlag === 2;
    return calculateHomeSaleExclusion(
      {
        salePriceCents: salePrice, sellingExpensesCents: expenses, adjustedBasisCents: basis,
        unrecapturedSection1250GainCents: sec1250, ownershipMonths: isPartial ? 12 : 36,
        useMonths: isPartial ? 12 : 36, bothSpousesMeetUseTest: params.includesSpouseWages,
        priorExclusionWithinTwoYears: false, spousePriorExclusionWithinTwoYears: false,
        partialExclusionReason: isPartial ? "work" : "none",
        qualifyingDays: isPartial ? qualDays : undefined,
        spouseQualifyingDays: isPartial && params.includesSpouseWages ? qualDays : undefined,
        nonqualifiedUseDays: nonqualDays, totalOwnershipDays: 1000,
        soldWithinTwoYearsOfSpouseDeath: isSurv, survivingSpouseMetJointRequirementsBeforeDeath: isSurv,
      },
      params, math,
    ).result;
  },
  form_8396([interest, ratePct, sharePct, cf3, cf2, cf1, limit], math, _mode, params) {
    const input = {
      mortgageInterestPaidCents: interest, certificateCreditRatePercent: ratePct,
      ownershipSharePercent: sharePct, carryforwardFromThreeYearsAgoCents: cf3,
      carryforwardFromTwoYearsAgoCents: cf2, carryforwardFromOneYearAgoCents: cf1,
    };
    const cur = calculateForm8396CurrentYear(input, params, math);
    return finalizeForm8396Credit(input, cur, math.line(limit), math).result;
  },
  se_benefits([profit, halfSe, empReq, erReq, w2Def, premiums, months, planFlag], math, _mode, params) {
    const age = planFlag === 1 ? 40 : planFlag === 2 ? 55 : 61;
    const input = {
      taxYear: params.taxYear, filingStatus: params.filingStatus, scheduleCOwner: "primary", primaryAge: age,
      w2s: w2Def > 0 ? [{ owner: "primary", box12: [{ code: "D", amountCents: w2Def }] }] : [],
      seRetirement: {
        planType: planFlag === 0 ? "sep_ira" : "solo_401k", owner: "primary",
        employeeDeferralCents: empReq, employerContributionCents: erReq,
      },
      seHealthInsurance: {
        owner: "primary", premiumsPaidCents: premiums, employerSubsidizedPlanEligible: false, eligibleMonths: months,
      },
    };
    const primaryProfit = math.line(profit);
    const primaryHalfSe = math.line(halfSe);
    const se = {
      primary: { profitCents: primaryProfit, deductibleHalfSeTaxCents: primaryHalfSe, businesses: [] },
      spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0, businesses: [] },
      totalProfitCents: primaryProfit,
      totalDeductibleHalfSeTaxCents: primaryHalfSe,
    };
    const ret = calculateSeRetirementDeduction(input, params, se, math);
    const hlth = calculateSeHealthInsuranceDeduction(input, params, se, ret, math);
    return {
      netAdjustedSeEarningsCents: ret.netAdjustedSeEarningsCents,
      allowedEmployeeDeferralCents: ret.allowedEmployeeDeferralCents,
      catchUpDeferralCents: ret.catchUpDeferralCents,
      employerContributionCapCents: ret.employerContributionCapCents,
      allowedEmployerContributionCents: ret.allowedEmployerContributionCents,
      retirementDeductionCents: ret.deductionCents,
      retirementExcessCents: ret.excessContributionCents,
      healthEarnedIncomeLimitCents: hlth.earnedIncomeLimitCents,
      healthEligiblePremiumsCents: hlth.eligiblePremiumsCents,
      healthDeductionCents: hlth.deductionCents,
      healthExcessPremiumsCents: hlth.excessPremiumsForScheduleACents,
    };
  },
  form_4137_8919([w2Ss, w2Box7, cash, reported, allocated, under20, wages8919], math, _mode, params) {
    const res = calculateForms4137And8919(
      {
        w2s: [{ owner: "primary", box3SsWagesCents: w2Ss, box7SocialSecurityTipsCents: w2Box7 }],
        form4137: {
          owner: "primary", cashTipsReceivedCents: cash, tipsReportedToEmployerCents: reported,
          tipsUnder20MonthlyCents: under20, allocatedTipsCents: allocated,
        },
        form8919: { owner: "primary", reasonCode: "G", totalWagesCents: wages8919 },
      },
      params, math,
    );
    const o4 = res.form4137.owners[0];
    const o8 = res.form8919.owners[0];
    return {
      form4137Line6Cents: o4.line6MedicareTaxableTipsCents,
      form4137Line9Cents: o4.line9RemainingSocialSecurityWageBaseCents,
      form4137Line10Cents: o4.line10SsTaxableTipsCents,
      form4137TotalTaxCents: o4.line13TotalTaxCents,
      form8919Line8Cents: o8.line8SsWagesAndTipsBeforeCents,
      form8919Line9Cents: o8.line9RemainingSocialSecurityWageBaseCents,
      form8919Line10Cents: o8.line10SsTaxableWagesCents,
      form8919TotalTaxCents: o8.line13TotalTaxCents,
    };
  },
  qcd_exclusion([claimed, taxableIra, post70, priorRed, curDed, ageOk], math, _mode, params) {
    return calculateQcd(
      {
        taxYear: params.taxYear, filingStatus: params.filingStatus,
        qcd: {
          primary: {
            distributionCents: claimed, age70HalfOrOlder: ageOk === 1,
            postAge70HalfDeductibleIraCents: post70, priorReducedQcdCents: priorRed,
          },
        },
      },
      params,
      {
        grossIraDistributionsCents: math.line(taxableIra), primaryTaxableIraCents: math.line(taxableIra),
        spouseTaxableIraCents: 0, primaryCurrentYearDeductibleIraCents: math.line(curDed),
      },
      math,
    ).result.primary;
  },
  form_8815_exclusion([interest, expenses, benefits, magi, taxableInt, age24], math, _mode, params) {
    const base = calculateForm8815(
      {
        totalProceedsCents: 1_000_000, interestRedeemedCents: interest,
        qualifiedHigherEducationExpensesCents: expenses, nontaxableEducationalBenefitsCents: benefits,
        foreignEarnedIncomeExclusionCents: 0, foreignHousingExclusionOrDeductionCents: 0,
        excludedEmployerAdoptionBenefitsCents: 0, ownerAge24BeforeIssue: age24 === 1,
      },
      params, math.line(magi), math.line(taxableInt), math,
    ).result;
    const withTerritory = calculateForm8815(
      {
        totalProceedsCents: 1_000_000, interestRedeemedCents: interest,
        qualifiedHigherEducationExpensesCents: expenses, nontaxableEducationalBenefitsCents: benefits,
        foreignEarnedIncomeExclusionCents: 0, foreignHousingExclusionOrDeductionCents: 0,
        excludedEmployerAdoptionBenefitsCents: 0, ownerAge24BeforeIssue: age24 === 1,
      },
      params, math.line(magi), math.line(taxableInt), math, 0, undefined, 500_000,
    ).result;
    if (withTerritory.magiCents !== Math.max(0, math.line(magi) + 500_000)) {
      throw new RangeError("calculateForm8815 territoryAddBackCents MAGI mismatch");
    }
    return base;
  },
  form_1099q([earn1, qual1, roll1, priorRoll, penEx1, earn2, qual2, roll2, acct1, acct2], math, _mode, params) {
    const res = calculateForm1099Qs(
      [
        {
          accountType: ACCT_TYPES_1099Q[acct1], box1GrossDistributionCents: 2_000_000, box2EarningsCents: earn1, box3BasisCents: 2_000_000 - earn1,
          qualifiedEducationExpensesCents: qual1, educationCreditClaimedExpensesCents: 0,
          rothRolloverCents: roll1, priorRothRolloverCents: priorRoll, penaltyExceptionAmountCents: penEx1,
        },
        {
          accountType: ACCT_TYPES_1099Q[acct2], box1GrossDistributionCents: 2_000_000, box2EarningsCents: earn2, box3BasisCents: 2_000_000 - earn2,
          qualifiedEducationExpensesCents: qual2, educationCreditClaimedExpensesCents: 0,
          rothRolloverCents: roll2, priorRothRolloverCents: 0, penaltyExceptionAmountCents: 0,
        },
      ],
      params, math,
    ).result;
    return {
      eligibleRoth1Cents: res.forms[0].eligibleRothRolloverCents,
      excessRoth1Cents: res.forms[0].excessRothRolloverCents,
      eligibleRoth2Cents: res.forms[1].eligibleRothRolloverCents,
      excessRoth2Cents: res.forms[1].excessRothRolloverCents,
      totalTaxableEarningsCents: res.totalTaxableEarningsCents,
      totalAdditionalTaxCents: res.totalAdditionalTaxCents,
    };
  },
  form_1116_vintages([vExp, vOld, vNew, paid, allowed], math, mode, params) {
    const yr = params.taxYear;
    const v = basketVintages(
      {
        taxYear: yr, roundingMode: mode,
        foreignTaxCreditVintages: [
          { basket: "passive", taxYear: yr - 11, amountCents: vExp },
          { basket: "passive", taxYear: yr - 10, amountCents: vOld },
          { basket: "passive", taxYear: yr - 5, amountCents: vNew },
        ],
      },
      "passive", 0,
    );
    const mock = { foreignTaxPaidCents: math.line(paid), allowedCreditCents: math.line(allowed) };
    v.settle(mock, []);
    const remOld = mock.vintages.remainingVintages.find((x) => x.taxYear === yr - 10)?.amountCents ?? 0;
    const remNew = mock.vintages.remainingVintages.find((x) => x.taxYear === yr - 5)?.amountCents ?? 0;
    return {
      priorCents: v.priorCents,
      expiredCents: v.expiredCents,
      appliedCarryforwardCents: mock.vintages.appliedCarryforwardCents,
      currentExcessCents: mock.vintages.currentExcessCents,
      remOldCents: remOld,
      remNewCents: remNew,
    };
  },
  form_8958(xs) {
    const [
      wTp, wSp, wComm, iTp, iSp, iComm,
      seTp, seSp, seComm, sedTp, sedSp, sedComm,
      othTot, othTp, othSp, othPres,
      repW, repI, repSe, repSed, repOth, confirmed,
    ] = xs;
    const ownershipItems = [];
    const pushCat = (category, tp, sp, comm) => {
      if (tp + sp + comm === 0) return;
      ownershipItems.push(
        { category, ownership: "taxpayer", amountCents: tp },
        { category, ownership: "spouse", amountCents: sp },
        { category, ownership: "community", amountCents: comm },
      );
    };
    pushCat("wages", wTp, wSp, wComm);
    pushCat("interest", iTp, iSp, iComm);
    pushCat("seTax", seTp, seSp, seComm);
    pushCat("seTaxDeduction", sedTp, sedSp, sedComm);
    const otherItems = othPres === 1 ? [{ label: "Other income", totalCents: othTot, taxpayerCents: othTp, spouseCents: othSp }] : [];
    try {
      const res = calculateForm8958(
        { spouseAllocationConfirmed: confirmed === 1, ownershipItems, otherItems },
        {
          wagesCents: repW, taxableInterestCents: repI, ordinaryDividendsCents: 0, stateTaxRefundCents: 0,
          scheduleCNetProfitCents: 0, allowableCapitalGainLossCents: 0, taxableIraAndPensionCents: 0,
          scheduleEOrdinaryIncomeCents: 0, deductibleHalfSeTaxCents: repSed, seTaxCents: repSe,
          totalWithheldCents: 0, otherReportedIncomeCents: repOth, totalIncomeCents: repW + repI + repOth,
        },
      );
      const wagesLine = res.lines.find((l) => l.key === "wages");
      return {
        seGuardError: 0,
        totalAmountCents: res.totalAmountCents,
        totalTaxpayerAllocatedCents: res.totalTaxpayerAllocatedCents,
        totalSpouseAllocatedCents: res.totalSpouseAllocatedCents,
        discrepancyCents: wagesLine?.discrepancyCents ?? 0,
        missingCategoryCount: res.missingReportedCategories.length,
        allRowsBalanced: res.allRowsBalanced ? 1 : 0,
        coversReportedIncome: res.coversReportedIncome ? 1 : 0,
        isComplete: res.isComplete ? 1 : 0,
      };
    } catch (err) {
      if (err instanceof RangeError && err.message.includes("Self-employment tax requires separate ownership")) {
        return {
          seGuardError: 1,
          totalAmountCents: 0,
          totalTaxpayerAllocatedCents: 0,
          totalSpouseAllocatedCents: 0,
          discrepancyCents: 0,
          missingCategoryCount: 0,
          allRowsBalanced: 0,
          coversReportedIncome: 0,
          isComplete: 0,
        };
      }
      throw err;
    }
  },
  schedule_r([agi, nontaxSs, nontaxPen, limit, bothQual, livedApart], math, _mode, params) {
    const res = calculateScheduleR(
      {
        primaryAge: 67, spouseAge: bothQual === 1 ? 66 : 60,
        scheduleR: {
          livedApartAllYear: livedApart === 1, primaryDisabled: false, spouseDisabled: false,
          nontaxablePensionAndDisabilityCents: math.line(nontaxPen),
        },
      },
      params, math,
      { agiCents: math.line(agi), nontaxableSocialSecurityCents: math.line(nontaxSs), taxLimitCents: math.line(limit) },
    );
    if (!res) {
      return { eligible: 0, initialAmountCents: 0, reductionCents: 0, creditBaseCents: 0, tentativeCreditCents: 0, creditCents: 0 };
    }
    return {
      eligible: 1,
      initialAmountCents: res.initialAmountCents,
      reductionCents: res.reductionCents,
      creditBaseCents: res.creditBaseCents,
      tentativeCreditCents: res.tentativeCreditCents,
      creditCents: res.creditCents,
    };
  },
  state_tax_refund([box2, saltPaid, saltCap, itemExcess, itemized, useDefault], _math, _mode, params) {
    return {
      taxableRefundCents: taxableStateTaxRefundCentsForTotal(
        {
          taxYear: params.taxYear, filingStatus: params.filingStatus,
          priorYearItemizedDeductions: itemized === 1,
          priorYearSaltPaidCents: saltPaid,
          ...(useDefault === 0 ? { priorYearSaltCapCents: saltCap } : {}),
          priorYearItemizedExcessOverStandardCents: itemExcess,
        },
        box2,
      ),
    };
  },
  individual_adjustments([pEd, sEd, slInt, magi, pElig, sElig, disq], math, _mode, params) {
    const ed = calculateEducatorExpenses(
      { primaryEligibleEducator: pElig === 1, primaryExpensesCents: pEd, spouseEligibleEducator: sElig === 1, spouseExpensesCents: sEd },
      params, math,
    );
    const sl = calculateStudentLoanInterest({ interestPaidCents: slInt, disqualified: disq === 1 }, params, math.line(magi), math);
    return {
      primaryEducatorCents: ed.primaryDeductionCents,
      spouseEducatorCents: ed.spouseDeductionCents,
      educatorDeductionCents: ed.deductionCents,
      studentLoanReductionCents: sl.phaseoutReductionCents,
      studentLoanDeductionCents: sl.deductionCents,
    };
  },
};

const rows = await Bun.stdin.json();
for (const { name, year, status, mode, xs, expected } of rows) {
  const params = taxParamsFor(year, status);
  const actual = adapters[name](xs, makeLineMath(mode), mode, params);
  for (const [field, value] of Object.entries(expected)) {
    if (actual[field] !== value) throw new Error(`${name} ${year} ${status} ${mode} ${xs} ${field}: expected ${value}, got ${actual[field]}`);
  }
}
console.log(rows.length);
