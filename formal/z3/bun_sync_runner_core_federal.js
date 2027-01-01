import {
  calculateSpecializedCharitableGifts,
  resolveGiftAnnuityScheduleDGain,
  specializedCharitableWarnings,
} from "../../src/tax/core/charitable-gifts.ts";
import {
  resolveForm2555MagiContext,
  resolveForm2555NiitMagi,
  resolveTerritoryExclusionMagiContext,
} from "../../src/tax/core/form-2555-magi.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { ScheduleAInputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  countTaxpayersAtLeastAge,
  federalStandardDeductionFor,
  federalStandardDeductionForReturn,
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
} from "../../src/tax/core/standard-deduction.ts";
import { excessSocialSecurityCredit } from "../../src/tax/credits.ts";
import { calculateDependentCredits } from "../../src/tax/dependent-credits.ts";
import { calculateAcceleratedDeathBenefits, calculateScheduleAMedicalAdditions } from "../../src/tax/health-exclusions.ts";
import { applyQcdScheduleAGuard, calculateQcd } from "../../src/tax/qcd.ts";
import {
  hasConfirmedPriorYearStateRefundWorksheet,
  isMissingPriorYearSaltCapFor2026,
  taxableStateTaxRefundCents,
  taxableStateTaxRefundCentsForTotal,
} from "../../src/tax/state-tax-refund.ts";
import { evaluateStatutoryExclusions } from "../../src/tax/statutory-exclusions.ts";
import { run as amtWorksheets } from "./amt_worksheets_sync.js";
import { run as federalDeductions } from "./federal_deductions_sync.js";
import { run as form1116GrossIncome } from "./form_1116_gross_income_sync.js";
import { run as incomeFixedPoint } from "./income_fixed_point_sync.js";
import { run as premiumDeduction } from "./premium_deduction_sync.js";

function evalStatutoryExclusions(c) {
  const math = makeLineMath(c.mode);
  const ev = evaluateStatutoryExclusions(
    c.hasInput
      ? {
          personalInjurySettlementCents: c.personalInjurySettlementCents,
          personalInjuryPunitiveOrInterestCents: c.personalInjuryPunitiveOrInterestCents,
          vaDisabilityPayCents: c.vaDisabilityPayCents,
          fosterCarePaymentsCents: c.fosterCarePaymentsCents,
          accountablePlanTravelStipendsCents: c.accountablePlanTravelStipendsCents,
          cardRewardsAndMilesCents: c.cardRewardsAndMilesCents,
          nonPurchaseBankOrReferralBonusCents: c.nonPurchaseBankOrReferralBonusCents,
          reportedInTaxableIncome: c.reportedInTaxableIncome,
        }
      : undefined,
    math,
  );
  if (!ev) {
    return {
      present: false,
      personalInjurySettlementCents: 0,
      personalInjuryPunitiveOrInterestCents: 0,
      vaDisabilityPayCents: 0,
      fosterCarePaymentsCents: 0,
      accountablePlanTravelStipendsCents: 0,
      cardRewardsAndMilesCents: 0,
      nonPurchaseBankOrReferralBonusCents: 0,
      totalExcludedReceiptsCents: 0,
      schedule1ExclusionAdjustmentCents: 0,
      reportedInTaxableIncome: false,
      warnReported: false,
      warnPunitive: false,
      warnBankBonus: false,
      itemInjury: false,
      itemVa: false,
      itemFoster: false,
      itemTravel: false,
      itemRewards: false,
    };
  }
  const repWarn = ev.warnings.find((w) => w.code === "STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE");
  const msg = repWarn?.message ?? "";
  return {
    present: true,
    ...ev.result,
    warnReported: Boolean(repWarn),
    warnPunitive: ev.warnings.some((w) => w.code === "STATUTORY_EXCLUSION_TAXABLE_COMPONENT" && w.message.includes("Punitive damages")),
    warnBankBonus: ev.warnings.some((w) => w.code === "STATUTORY_EXCLUSION_TAXABLE_COMPONENT" && w.message.includes("Non-purchase bank")),
    itemInjury: msg.includes("personal injury settlement"),
    itemVa: msg.includes("VA disability pay"),
    itemFoster: msg.includes("qualified foster care payments"),
    itemTravel: msg.includes("accountable-plan travel stipends"),
    itemRewards: msg.includes("purchase-rebate card rewards/miles"),
  };
}

function evalHealthExclusions(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year, "single");
  if (c.kind === "adb") {
    const ev = calculateAcceleratedDeathBenefits(
      c.hasInput
        ? {
            grossBenefitsReceivedCents: c.gross,
            ...(c.gltc !== undefined ? { grossLtcPaymentsCents: c.gltc } : {}),
            ...(c.qltc !== undefined ? { qualifiedLtcPaymentsCents: c.qltc } : {}),
            ...(c.adbAmt !== undefined ? { acceleratedDeathBenefitsCents: c.adbAmt } : {}),
            illnessStatus: c.illness,
            qualifiedLongTermCareCostsCents: c.costs,
            reimbursementsCents: c.reimb,
            certifiedDays: c.days,
            isPerDiem: c.isPerDiem,
            viaticalSettlementProviderLicensed: c.licensed,
            form1099LtcReceived: true,
          }
        : undefined,
      params,
      math,
    );
    if (!ev) {
      return {
        present: false,
        grossBenefitsReceivedCents: 0,
        grossLtcPaymentsCents: 0,
        qualifiedLtcPaymentsCents: 0,
        acceleratedDeathBenefitsCents: 0,
        dailyPerDiemCapCents: 0,
        perDiemLimitCents: 0,
        qualifiedCostsCents: 0,
        reimbursementsCents: 0,
        perDiemLimitationCents: 0,
        excludedCents: 0,
        taxableExcessCents: 0,
        warn1099Ltc: false,
        warnUnlicensed: false,
      };
    }
    const { illnessStatus: _ill, ...rest } = ev.result;
    return {
      present: true,
      ...rest,
      warn1099Ltc: ev.warnings.some((w) => w.code === "FORM_1099_LTC_RECONCILIATION"),
      warnUnlicensed: ev.warnings.some((w) => w.code === "ACCELERATED_DEATH_BENEFITS_UNLICENSED_PROVIDER"),
    };
  }
  const schA = c.omitArrays
    ? {}
    : {
        longTermCarePremiums: (c.ltc ?? []).map((item) => ({
          owner: item.owner,
          premiumsPaidCents: item.paid,
          ...(item.age !== undefined ? { insuredAge: item.age } : {}),
          ...(item.insuredId !== undefined ? { insuredId: item.insuredId } : {}),
          qualifiedContract: item.qual,
        })),
        medicalHomeImprovements: (c.hi ?? []).map((item) => ({
          costCents: item.cost,
          homeValueIncreaseCents: item.val,
          disabilityAccessibility: item.access,
        })),
      };
  return calculateScheduleAMedicalAdditions(schA, params, math, c.ctx);
}

function evalStateTaxRefund(c) {
  const input = {
    ...(c.taxYear !== undefined ? { taxYear: c.taxYear } : {}),
    filingStatus: c.filingStatus,
    ...(c.priorYearItemizedDeductions !== undefined ? { priorYearItemizedDeductions: c.priorYearItemizedDeductions } : {}),
    ...(c.priorYearSaltPaidCents !== undefined ? { priorYearSaltPaidCents: c.priorYearSaltPaidCents } : {}),
    ...(c.priorYearSaltCapCents !== undefined ? { priorYearSaltCapCents: c.priorYearSaltCapCents } : {}),
    ...(c.priorYearItemizedExcessOverStandardCents !== undefined
      ? { priorYearItemizedExcessOverStandardCents: c.priorYearItemizedExcessOverStandardCents }
      : {}),
    ...(c.nested !== undefined ? { priorYearStateRefundWorksheet: c.nested } : {}),
    form1099Gs: (c.forms ?? [c.totalBox2]).map((val, idx) => ({
      id: `g-${idx}`,
      payer: "State",
      ...(val !== null && val !== undefined ? { box2StateLocalRefundCents: val } : {}),
    })),
  };
  return {
    missingSaltCapFor2026: isMissingPriorYearSaltCapFor2026(input),
    hasConfirmedWorksheet: hasConfirmedPriorYearStateRefundWorksheet(input),
    taxableForTotalCents: taxableStateTaxRefundCentsForTotal(input, c.totalBox2),
    taxableFromFormsCents: taxableStateTaxRefundCents(input),
  };
}

function evalCharitableGifts(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(2025, "single");
  const schA = {
    ...ScheduleAInputSchema.parse({
      charitableNonCashCents: c.generalNonCash ?? 0,
      ...(c.cga
        ? {
            charitableGiftAnnuity: {
              propertyType: c.cga.propertyType,
              transferFmvCents: c.cga.fmv,
              annuityPresentValueCents: c.cga.pv,
              adjustedBasisCents: c.cga.basis,
              longTermCapitalGainProperty: c.cga.lt,
            },
          }
        : {}),
      ...(c.rr
        ? {
            residenceRemainder: {
              certifiedRemainderValueCents: c.rr.cert,
              propertyFmvCents: c.rr.fmv,
              adjustedBasisCents: c.rr.basis,
              heldLongTerm: c.rr.lt,
              qualifiedAppraisalObtained: c.rr.appraised ?? true,
            },
          }
        : {}),
      ...(c.art
        ? {
            museumArtGift: {
              fairMarketValueCents: c.art.fmv,
              adjustedBasisCents: c.art.basis,
              relatedUseCertified: c.art.rel,
              heldLongTerm: c.art.lt,
            },
          }
        : {}),
      ...(c.life
        ? {
            lifeInsuranceGift: {
              fairMarketValueCents: c.life.fmv,
              costBasisCents: c.life.basis,
              charityIsOwnerAndBeneficiary: c.life.owner,
            },
          }
        : {}),
      ...(c.ce
        ? {
            conservationEasement: {
              fairMarketValueCents: c.ce.fmv,
              priorYearCarryforwardCents: c.ce.carry,
              qualifiedFarmerOrRancher: c.ce.farmer,
            },
          }
        : {}),
    }),
    ...(c.miles !== undefined ? { charitableVolunteerMiles: c.miles } : { charitableVolunteerMiles: undefined }),
  };
  const bd = calculateSpecializedCharitableGifts(schA, params, math);
  const fullInput = {
    scheduleA: schA,
    form1099Rs: c.rCode ? [{ box7DistributionCode: c.rCode }] : [],
    capitalLots: c.lot
      ? [
          {
            id: "cga-lot",
            description: c.lot.desc,
            proceedsCents: c.lot.proceeds,
            costBasisCents: c.lot.basis,
            washSaleDisallowedCents: 0,
            ...(c.lot.adj !== 0 ? { adjustmentCents: c.lot.adj, adjustmentCode: "O" } : {}),
          },
        ]
      : [],
  };
  const schD = resolveGiftAnnuityScheduleDGain(fullInput, math);
  const warns = specializedCharitableWarnings(schA, math);
  return {
    ...bd,
    scheduleDShortTermGainCents: schD.shortTermGainCents,
    scheduleDLongTermGainCents: schD.longTermGainCents,
    scheduleDTotalGainCents: schD.totalGainCents,
    warnAppraisal: warns.some((w) => w.code === "CHARITABLE_FORM_8283_APPRAISAL_REVIEW"),
    warnSectionA: warns.some((w) => w.code === "CHARITABLE_FORM_8283_SECTION_A_REVIEW"),
    warnCga1099R: warns.some((w) => w.code === "CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW"),
    warnRrAppraisal: warns.some((w) => w.code === "RESIDENCE_REMAINDER_APPRAISAL_REQUIRED"),
  };
}

function evalQcd(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year, c.status);
  const buildSp = (x) =>
    x
      ? {
          ...(x.dist !== undefined ? { distributionCents: x.dist } : {}),
          ...(x.split !== undefined ? { splitInterestDistributionCents: x.split } : {}),
          ...(x.splitEl !== undefined ? { splitInterestElection: x.splitEl } : {}),
          ...(x.priorSplit !== undefined ? { priorSplitInterestElectionUsed: x.priorSplit } : {}),
          ...(x.age70 !== undefined ? { age70HalfOrOlder: x.age70 } : {}),
          ...(x.post70 !== undefined ? { postAge70HalfDeductibleIraCents: x.post70 } : {}),
          ...(x.priorRed !== undefined ? { priorReducedQcdCents: x.priorRed } : {}),
        }
      : undefined;
  const input = {
    taxYear: c.year,
    filingStatus: c.status,
    ...(c.pAge !== undefined ? { primaryAge: c.pAge } : {}),
    ...(c.sAge !== undefined ? { spouseAge: c.sAge } : {}),
    ...(c.hasQcd !== false
      ? {
          qcd: {
            primary: buildSp(c.p),
            ...(c.s ? { spouse: buildSp(c.s) } : {}),
            ...(c.includesQcd !== undefined ? { charitableCashIncludesQcd: c.includesQcd } : {}),
          },
        }
      : {}),
    ...("schA" in c ? { scheduleA: c.schA === null ? {} : { charitableCashCents: c.schA } } : {}),
    ...("obbb" in c ? { obbbDeductions: c.obbb === null ? {} : { nonItemizerCharitableCashCents: c.obbb } } : {}),
  };
  const ev = calculateQcd(
    input,
    params,
    {
      grossIraDistributionsCents: (c.pTax ?? 0) + (c.sTax ?? 0),
      primaryTaxableIraCents: c.pTax ?? 0,
      spouseTaxableIraCents: c.sTax ?? 0,
      ...(c.pCurDed !== undefined ? { primaryCurrentYearDeductibleIraCents: c.pCurDed } : {}),
      ...(c.sCurDed !== undefined ? { spouseCurrentYearDeductibleIraCents: c.sCurDed } : {}),
    },
    math,
  );
  const guard = applyQcdScheduleAGuard(input, ev?.result, math);
  const r = ev?.result;
  const w = ev?.warnings ?? [];
  return {
    present: Boolean(r),
    claimedQcdCents: r?.claimedQcdCents ?? 0,
    antiAbuseReductionCents: r?.antiAbuseReductionCents ?? 0,
    excludedQcdCents: r?.excludedQcdCents ?? 0,
    taxableIraBeforeQcdCents: r?.taxableIraBeforeQcdCents ?? 0,
    taxableIraAfterQcdCents: r?.taxableIraAfterQcdCents ?? 0,
    pAge70Half: Boolean(r?.primary.age70HalfOrOlder),
    pHasSplit: Boolean(r && r.primary.splitInterestClaimedCents !== undefined),
    pSplitAllowed: r?.primary.splitInterestAllowedCents ?? 0,
    pSplitDisallowed: r?.primary.splitInterestDisallowedCents ?? 0,
    pTentative: r?.primary.tentativeQcdCents ?? 0,
    pTaxableAfter: r?.primary.taxableIraAfterQcdCents ?? 0,
    pDisIneligibleAge: r?.primary.disallowedIneligibleAgeCents ?? 0,
    pDisOverCap: r?.primary.disallowedOverCapCents ?? 0,
    pDisOverTaxable: r?.primary.disallowedOverTaxableIraCents ?? 0,
    hasSpouseResult: Boolean(r?.spouse),
    sExcluded: r?.spouse?.excludedQcdCents ?? 0,
    sDisOverCap: r?.spouse?.disallowedOverCapCents ?? 0,
    warnSpouseIgnored: w.some((x) => x.code === "QCD_SPOUSE_IGNORED_NON_JOINT"),
    warnIneligibleAge: w.some((x) => x.code === "QCD_INELIGIBLE_AGE"),
    warnOverCap: w.some((x) => x.code === "QCD_OVER_ANNUAL_CAP"),
    warnAntiAbuse: w.some((x) => x.code === "QCD_ANTI_ABUSE_REDUCTION"),
    warnSplitLimited: w.some((x) => x.code === "QCD_SPLIT_INTEREST_LIMITED"),
    guardSameRef: guard.input === input,
    guardSchAHasCash: guard.input.scheduleA?.charitableCashCents !== undefined,
    guardSchACash: guard.input.scheduleA?.charitableCashCents ?? 0,
    guardObbbHasCash: guard.input.obbbDeductions?.nonItemizerCharitableCashCents !== undefined,
    guardObbbCash: guard.input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0,
    guardWarnNoDouble: guard.warnings.some((x) => x.code === "QCD_NO_SCHEDULE_A_DOUBLE_COUNT"),
    guardWarnExcluded: guard.warnings.some((x) => x.code === "QCD_EXCLUDED_FROM_SCHEDULE_A"),
  };
}

function evalDependentCredits(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year, c.status);
  const w2s = (c.w2s ?? []).map((w, idx) => ({
    id: `dc-w2-${idx}`,
    employer: "Synthetic",
    owner: w.owner ?? "primary",
    box1WagesCents: 0,
    box2FedWithheldCents: 0,
    socialSecurityTaxWithheldCents: w.ss ?? 0,
    box6MedicareWithheldCents: w.med ?? 0,
    ...(w.rrtaComp !== undefined ? { rrtaCompensationCents: w.rrtaComp } : {}),
    ...(w.rrta !== undefined ? { rrtaTier1TaxCents: w.rrta } : {}),
    box12: w.box12 ?? [],
  }));
  const parsed = TaxReturnInputSchema.parse({
    taxYear: c.year,
    filingStatus: c.status,
    roundingMode: c.mode,
    w2s,
    ...(c.primaryClaimable !== undefined ? { primaryClaimable: c.primaryClaimable } : {}),
    ...(c.spouseClaimable !== undefined ? { spouseClaimable: c.spouseClaimable } : {}),
    ...(c.includeMedicaid !== undefined ? { includeMedicaidWaiverInEarnedIncome: c.includeMedicaid } : {}),
    ...(c.includeCombat !== undefined ? { includeCombatPayInEarnedIncome: c.includeCombat } : {}),
    ...(c.scheduleCOwner !== undefined ? { scheduleCOwner: c.scheduleCOwner } : {}),
    ...(c.form2555 !== undefined ? { form2555: c.form2555 } : {}),
  });
  const filing = c.omitFacts ? parsed : { ...parsed, federalDependentCredits: c.facts };
  const res = calculateDependentCredits(filing, params, math, {
    agiCents: c.agi ?? 0,
    taxAfterForeignCreditCents: c.tax ?? 0,
    foreignTaxCreditRequiresForm1116: Boolean(c.ftc1116),
    wagesCents: c.wages ?? 0,
    scheduleCNetProfitCents: c.profit ?? 0,
    ...(c.schF !== undefined ? { scheduleFNetProfitCents: c.schF } : {}),
    ...(c.disPen !== undefined ? { disabilityPensionEarnedIncomeCents: c.disPen } : {}),
    deductibleHalfSeTaxCents: c.halfSe ?? 0,
    ...(c.eic !== undefined ? { earnedIncomeCreditCents: c.eic } : {}),
    ...(c.excessSs !== undefined ? { excessSocialSecurityCreditCents: c.excessSs } : {}),
    ...(c.addlMedWage !== undefined ? { additionalMedicareWageTaxCents: c.addlMedWage } : {}),
    ...(c.addlMedSe !== undefined ? { additionalMedicareSeTaxCents: c.addlMedSe } : {}),
    ...(c.addlMedWh !== undefined ? { ficaAdditionalMedicareWithheldCents: c.addlMedWh } : {}),
    ...(c.wsB !== undefined ? { creditLimitWorksheetBCents: c.wsB } : {}),
  });
  const l = res.schedule8812?.lines;
  const warns = res.warnings ?? [];
  const missingDepMatch = res.finding?.code === "dependent_facts" ? /dependent (-?\d+)/.exec(res.finding.message) : null;
  return {
    finding: res.finding ? `${res.finding.kind}:${res.finding.code}` : null,
    missingDepNum: missingDepMatch ? Number(missingDepMatch[1]) : 0,
    nonrefundable: res.childTaxCreditAndOdcCents,
    actc: res.additionalChildTaxCreditCents,
    hasSchedule: Boolean(l),
    line2a: l?.["2a"] ?? 0,
    line2b: l?.["2b"] ?? 0,
    line2c: l?.["2c"] ?? 0,
    line2d: l?.["2d"] ?? 0,
    line3: l?.[3] ?? 0,
    line4: l?.[4] ?? 0,
    line5: l?.[5] ?? 0,
    line6: l?.[6] ?? 0,
    line7: l?.[7] ?? 0,
    line8: l?.[8] ?? 0,
    line9: l?.[9] ?? 0,
    line10: l?.[10] ?? 0,
    line11: l?.[11] ?? 0,
    hasLine12: l?.[12] !== undefined,
    line12: l?.[12] ?? 0,
    line13: l?.[13] ?? 0,
    line14: l?.[14] ?? 0,
    hasLine16a: l?.["16a"] !== undefined,
    line16a: l?.["16a"] ?? 0,
    line16b: l?.["16b"] ?? 0,
    hasLine17: l?.[17] !== undefined,
    line17: l?.[17] ?? 0,
    line18a: l?.["18a"] ?? 0,
    line18b: l?.["18b"] ?? 0,
    hasLine19: l?.[19] !== undefined,
    line19: l?.[19] ?? 0,
    line20: l?.[20] ?? 0,
    hasPartIib: l?.[21] !== undefined,
    line21: l?.[21] ?? 0,
    line22: l?.[22] ?? 0,
    line23: l?.[23] ?? 0,
    line24: l?.[24] ?? 0,
    line25: l?.[25] ?? 0,
    line26: l?.[26] ?? 0,
    line27: l?.[27] ?? 0,
    warnClaimable: warns.some((w) => w.code === "DEPENDENT_CREDITS_CLAIMABLE_DEPENDENT"),
    warnForm2555: warns.some((w) => w.code === "ACTC_FORM_2555"),
    warnUncollFica: warns.some((w) => w.code === "SCHEDULE_8812_UNCOLLECTED_FICA"),
    dependentClasses: res.dependentClasses,
  };
}

const given = (key, value) => (value === undefined ? {} : { [key]: value });

function ageFacts({ primary = {}, spouse = {} }) {
  return {
    ...given("primaryAge", primary.age),
    ...given("spouseAge", spouse.age),
    ...given("primaryBlind", primary.blind),
    ...given("spouseBlind", spouse.blind),
    ...given("primaryClaimable", primary.claimable),
    ...given("spouseClaimable", spouse.claimable),
    ...((primary.senior ?? spouse.senior) !== undefined && {
      obbbDeductions: { ...given("primaryAge65OrOlder", primary.senior), ...given("spouseAge65OrOlder", spouse.senior) },
    }),
    ...((primary.over55 ?? spouse.over55) !== undefined && {
      hsa: { ...given("age55OrOlder", primary.over55), ...given("spouseAge55OrOlder", spouse.over55) },
    }),
  };
}

function evalStandardDeduction(c) {
  const facts = ageFacts(c);
  if (c.kind === "age") {
    return {
      primary: isPrimaryAtLeastAge(facts, c.minimum),
      spouse: isSpouseAtLeastAge(facts, c.minimum),
      count: countTaxpayersAtLeastAge(facts, c.minimum, c.joint),
    };
  }
  const [first, second] = c.businesses ?? [];
  const input = {
    ...facts,
    taxYear: c.year,
    filingStatus: c.status,
    qualifyingSurvivingSpouse: c.survivingSpouse,
    ...given("roundingMode", c.mode),
    ...given("earnedIncomeCents", c.earned),
    ...given("w2WagesCents", c.wages),
    ...given("w2s", c.w2s?.map((w2) => ({ ...given("owner", w2.owner), ...given("box1WagesCents", w2.cents) }))),
    ...given("scheduleCOwner", first?.owner),
    ...given("scheduleCNetProfitCents", first?.cents),
    ...given("spouseScheduleCNetProfitCents", second?.cents),
    ...given("scheduleFNetProfitCents", c.farm),
    ...given("deductibleHalfSeTaxCents", c.halfSeTax),
  };
  if (c.limits === undefined) return federalStandardDeductionForReturn(input);
  const [minimumCents, earnedAddonCents] = c.limits;
  const params = taxParamsFor(c.year, c.status, c.survivingSpouse);
  const federal = { ...params.federal, dependentStandardDeduction: { minimumCents, earnedAddonCents } };
  return federalStandardDeductionFor(input, { ...params, federal });
}

function section911Reports({ reports, dependent }) {
  const { structured, form2555, scheduleA, form8582, ira, form8815 } = reports;
  const separate = (form) => ({
    ...given("foreignEarnedIncomeExclusionCents", form.earned),
    ...given("foreignHousingExclusionCents", form.housing),
    ...given("foreignHousingDeductionCents", form.deduction),
  });
  const combined = (form) => ({
    ...given("foreignEarnedIncomeExclusionCents", form.earned),
    ...given("foreignHousingExclusionOrDeductionCents", form.either),
  });
  const input = {
    ...(form2555 && { form2555: { ...separate(form2555), ...given("disallowedDeductionsCents", form2555.disallowed) } }),
    ...(scheduleA && { scheduleA: separate(scheduleA) }),
    ...(form8582 && { form8582MagiAdjustments: separate(form8582) }),
    ...(ira && { iraDeduction: combined(ira) }),
    ...(form8815 && { form8815: combined(form8815) }),
    ...(dependent !== undefined && { federalDependentCredits: { form2555ExclusionCents: dependent } }),
  };
  const summary = structured && {
    foreignEarnedIncomeExclusionCents: structured.earned ?? 0,
    housingExclusionCents: structured.housing ?? 0,
    deductionsAllocableCents: structured.disallowed ?? 0,
    housingDeductionCents: structured.deduction ?? 0,
  };
  return [Object.keys(input).length > 0 ? input : undefined, summary];
}

function evalForm2555Magi(c) {
  const math = makeLineMath(c.mode);
  if (c.kind === "territory") {
    const [scheduleA, form8582MagiAdjustments] = c.reported.map((cents) =>
      cents === 0 ? undefined : { possessionIncomeExclusionCents: cents },
    );
    const itemized = {
      ...given("puertoRicoExcludedIncomeCents", c.puertoRico || undefined),
      ...given("form4563ExclusionCents", c.form4563 || undefined),
    };
    return resolveTerritoryExclusionMagiContext(
      { scheduleA, form8582MagiAdjustments, ...(Object.keys(itemized).length > 0 && { federalDependentCredits: itemized }) },
      math,
    );
  }
  const [input, summary] = section911Reports(c);
  return c.kind === "niit" ? resolveForm2555NiitMagi(input, math) : resolveForm2555MagiContext(input, math, summary);
}

function evalExcessSocialSecurity(c) {
  const w2s = c.w2s.map(({ cents, ...w2 }) => ({ ...w2, socialSecurityTaxWithheldCents: cents }));
  return excessSocialSecurityCredit(w2s, taxParamsFor(c.year, "mfj"));
}

export function runCoreFederalSync(extraForms) {
  return {
    statutoryExclusions: (extraForms.statutoryExclusions ?? []).map(evalStatutoryExclusions),
    healthExclusions: (extraForms.healthExclusions ?? []).map(evalHealthExclusions),
    stateTaxRefund: (extraForms.stateTaxRefund ?? []).map(evalStateTaxRefund),
    charitableGifts: (extraForms.charitableGifts ?? []).map(evalCharitableGifts),
    qcd: (extraForms.qcd ?? []).map(evalQcd),
    dependentCredits: (extraForms.dependentCredits ?? []).map(evalDependentCredits),
    amtWorksheets: (extraForms.amtWorksheets ?? []).map(amtWorksheets),
    standardDeduction: (extraForms.standardDeduction ?? []).map(evalStandardDeduction),
    form2555Magi: (extraForms.form2555Magi ?? []).map(evalForm2555Magi),
    excessSocialSecurity: (extraForms.excessSocialSecurity ?? []).map(evalExcessSocialSecurity),
    incomeFixedPoint: (extraForms.incomeFixedPoint ?? []).map(incomeFixedPoint),
    form1116GrossIncome: (extraForms.form1116GrossIncome ?? []).map(form1116GrossIncome),
    federalDeductions: (extraForms.federalDeductions ?? []).map(federalDeductions),
    premiumDeduction: (extraForms.premiumDeduction ?? []).map(premiumDeduction),
  };
}
