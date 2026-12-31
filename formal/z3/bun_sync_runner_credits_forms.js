import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateForm1099Qs, calculateForm1099QsForReturn } from "../../src/tax/form-1099q.ts";
import { calculateForms4137And8919, ssTaxableTipsAndWagesByOwner, tips8919IncomeCents } from "../../src/tax/form-4137-8919.ts";
import { applyForm8815Exclusion, calculateForm8815, form8815InputWithKnownAge } from "../../src/tax/form-8815.ts";
import { evaluateForm8958, evaluateForm8958FromEngine } from "../../src/tax/form-8958.ts";
import { applyScheduleJTax, evaluateIrc1341, resolveDeductionsWithIrc1341, specialCasesFederalFields } from "../../src/tax/irc-1341.ts";
import { calculateScheduleH } from "../../src/tax/schedule-h.ts";
import { evalFilerFacts } from "./filer_facts_sync.js";
import { evalLineItemFlow } from "./line_item_flows_sync.js";
import { evalPremiumCreditMonths } from "./premium_credit_months_sync.js";

const FORM_8958_CATEGORY_ORDER = [
  "wages", "interest", "dividends", "stateTaxRefund", "selfEmployment",
  "capitalGains", "pension", "rentsRoyalties", "seTaxDeduction", "seTax", "taxesWithheld",
];

function evalForm1099q(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year, c.status, Boolean(c.qss));
  const ira = c.ira
    ? {
        ...(c.ira.primary
          ? { primary: { traditionalContributionCents: c.ira.primary.trad, rothContributionCents: c.ira.primary.roth } }
          : {}),
        ...(c.ira.spouse
          ? { spouse: { traditionalContributionCents: c.ira.spouse.trad, rothContributionCents: c.ira.spouse.roth } }
          : {}),
      }
    : undefined;
  let ev;
  if (c.ret) {
    const input = {
      taxYear: c.year,
      filingStatus: c.status,
      form1099Qs: c.forms === null ? undefined : c.forms,
      ...(ira ? { iraDeduction: ira } : {}),
      ...(c.ret.primaryAge !== undefined ? { primaryAge: c.ret.primaryAge } : {}),
      ...(c.ret.spouseAge !== undefined ? { spouseAge: c.ret.spouseAge } : {}),
    };
    ev = calculateForm1099QsForReturn(input, params, c.ret.iraComp, math);
  } else {
    const ctx = c.ctx
      ? {
          ...(c.ctx.primary
            ? {
                primary: {
                  ...(c.ctx.primary.comp !== undefined ? { taxableCompensationCents: c.ctx.primary.comp } : {}),
                  ...(c.ctx.primary.age50 !== undefined ? { age50OrOlder: c.ctx.primary.age50 } : {}),
                },
              }
            : {}),
          ...(c.ctx.spouse
            ? {
                spouse: {
                  ...(c.ctx.spouse.comp !== undefined ? { taxableCompensationCents: c.ctx.spouse.comp } : {}),
                  ...(c.ctx.spouse.age50 !== undefined ? { age50OrOlder: c.ctx.spouse.age50 } : {}),
                },
              }
            : {}),
        }
      : undefined;
    ev = calculateForm1099Qs(c.forms === null ? undefined : c.forms, params, math, ira, ctx);
  }
  if (!ev.result) {
    return {
      present: false,
      formCount: 0,
      totalGrossDistributionCents: 0,
      totalTaxableEarningsCents: 0,
      totalAdditionalTaxCents: 0,
      f1Gross: 0,
      f1Earnings: 0,
      f1Basis: 0,
      f1QualNet: 0,
      f1EligibleRoth: 0,
      f1ExcessRoth: 0,
      f1TaxableEarnings: 0,
      f1PenaltyException: 0,
      f1AdditionalTax: 0,
      f2EligibleRoth: 0,
      f2ExcessRoth: 0,
      f2TaxableEarnings: 0,
      f2AdditionalTax: 0,
      warnCappedCount: 0,
      warnHasIraDetail: false,
      warnHasCompDetail: false,
      warnHas15YearDetail: false,
      warnHas5YearDetail: false,
    };
  }
  const r = ev.result;
  const f1 = r.forms[0];
  const f2 = r.forms[1];
  const capWarns = ev.warnings.filter((w) => w.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED");
  return {
    present: true,
    formCount: r.forms.length,
    totalGrossDistributionCents: r.totalGrossDistributionCents,
    totalTaxableEarningsCents: r.totalTaxableEarningsCents,
    totalAdditionalTaxCents: r.totalAdditionalTaxCents,
    f1Gross: f1?.grossDistributionCents ?? 0,
    f1Earnings: f1?.earningsCents ?? 0,
    f1Basis: f1?.basisCents ?? 0,
    f1QualNet: f1?.qualifiedEducationExpensesCents ?? 0,
    f1EligibleRoth: f1?.eligibleRothRolloverCents ?? 0,
    f1ExcessRoth: f1?.excessRothRolloverCents ?? 0,
    f1TaxableEarnings: f1?.taxableEarningsCents ?? 0,
    f1PenaltyException: f1?.penaltyExceptionAmountCents ?? 0,
    f1AdditionalTax: f1?.additionalTaxCents ?? 0,
    f2EligibleRoth: f2?.eligibleRothRolloverCents ?? 0,
    f2ExcessRoth: f2?.excessRothRolloverCents ?? 0,
    f2TaxableEarnings: f2?.taxableEarningsCents ?? 0,
    f2AdditionalTax: f2?.additionalTaxCents ?? 0,
    warnCappedCount: capWarns.length,
    warnHasIraDetail: capWarns.some((w) => w.message.includes("remaining after")),
    warnHasCompDetail: capWarns.some((w) => w.message.includes("of beneficiary taxable compensation")),
    warnHas15YearDetail: capWarns.some((w) => w.message.includes("maintained for at least 15 years")),
    warnHas5YearDetail: capWarns.some((w) => w.message.includes("within 5 years")),
  };
}

function map4137Emp(e) {
  return {
    ...(e.owner !== undefined ? { owner: e.owner } : {}),
    cashTipsReceivedCents: e.cash ?? 0,
    tipsReportedToEmployerCents: e.rep ?? 0,
    tipsUnder20MonthlyCents: e.u20 ?? 0,
    allocatedTipsCents: e.alloc ?? 0,
  };
}

function map8919Emp(e) {
  return {
    ...(e.owner !== undefined ? { owner: e.owner } : {}),
    ...(e.name !== undefined ? { employerName: e.name } : {}),
    reasonCode: e.code,
    totalWagesCents: e.wages,
  };
}

function evalForm4137_8919(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year, c.status);
  const input = {
    w2s: (c.w2s ?? []).map((w, idx) => ({
      id: `t-w2-${idx}`,
      employer: "Synthetic",
      ...(w.owner !== undefined ? { owner: w.owner } : {}),
      box1WagesCents: 0,
      box2FedWithheldCents: 0,
      box3SsWagesCents: w.b3 ?? 0,
      ...(w.b7 !== undefined ? { box7SocialSecurityTipsCents: w.b7 } : {}),
      ...(w.rrta !== undefined ? { rrtaCompensationCents: w.rrta } : {}),
    })),
    ...(c.f4137
      ? {
          form4137: {
            ...map4137Emp(c.f4137),
            ...(c.f4137.employers !== undefined ? { employers: c.f4137.employers.map(map4137Emp) } : {}),
          },
        }
      : {}),
    ...(c.f8919
      ? {
          form8919: {
            ...(c.f8919.owner !== undefined ? { owner: c.f8919.owner } : {}),
            ...(c.f8919.name !== undefined ? { employerName: c.f8919.name } : {}),
            ...(c.f8919.code !== undefined ? { reasonCode: c.f8919.code } : {}),
            ...(c.f8919.wages !== undefined ? { totalWagesCents: c.f8919.wages } : {}),
            ...(c.f8919.employers !== undefined ? { employers: c.f8919.employers.map(map8919Emp) } : {}),
            ...(c.f8919.entries !== undefined ? { entries: c.f8919.entries.map(map8919Emp) } : {}),
          },
        }
      : {}),
  };
  const tipsIncome = tips8919IncomeCents(input, params, math);
  const calc = calculateForms4137And8919(input, params, math);
  const byOwner = ssTaxableTipsAndWagesByOwner(input, params, math);
  const f4 = calc.form4137;
  const f8 = calc.form8919;
  const p4 = f4?.owners.find((o) => o.owner === "primary");
  const s4 = f4?.owners.find((o) => o.owner === "spouse");
  const p8 = f8?.owners.find((o) => o.owner === "primary");
  const s8 = f8?.owners.find((o) => o.owner === "spouse");
  return {
    tipsIncomeCents: tipsIncome,
    hasForm4137: Boolean(f4),
    hasForm8919: Boolean(f8),
    owners4137Count: f4?.owners.length ?? 0,
    owners8919Count: f8?.owners.length ?? 0,
    f4TotalTaxCents: f4?.totalTaxCents ?? 0,
    f4SsTaxCents: f4?.ssTaxCents ?? 0,
    f4MedicareTaxCents: f4?.medicareTaxCents ?? 0,
    f4MedicareTipsCents: f4?.medicareTaxableTipsCents ?? 0,
    f4UnreportedIncomeCents: f4?.unreportedTipsIncomeCents ?? 0,
    f4PrimaryLine3: p4?.line3UnreportedTipsCents ?? 0,
    f4PrimaryLine6: p4?.line6MedicareTaxableTipsCents ?? 0,
    f4PrimaryLine9: p4?.line9RemainingSocialSecurityWageBaseCents ?? 0,
    f4PrimaryLine10: p4?.line10SsTaxableTipsCents ?? 0,
    f4SpouseLine10: s4?.line10SsTaxableTipsCents ?? 0,
    f8TotalTaxCents: f8?.totalTaxCents ?? 0,
    f8SsTaxCents: f8?.ssTaxCents ?? 0,
    f8MedicareTaxCents: f8?.medicareTaxCents ?? 0,
    f8TotalWagesCents: f8?.totalWagesCents ?? 0,
    f8SsTaxableWagesCents: f8?.ssTaxableWagesCents ?? 0,
    f8PrimaryLine8: p8?.line8SsWagesAndTipsBeforeCents ?? 0,
    f8PrimaryLine9: p8?.line9RemainingSocialSecurityWageBaseCents ?? 0,
    f8PrimaryLine10: p8?.line10SsTaxableWagesCents ?? 0,
    f8SpouseLine10: s8?.line10SsTaxableWagesCents ?? 0,
    f8EntryCount: f8?.entries.length ?? 0,
    f8NamedEntryCount: (f8?.entries ?? []).filter((e) => e.employerName !== undefined).length,
    byOwnerPrimary: byOwner.primary,
    byOwnerSpouse: byOwner.spouse,
  };
}

function evalForm8815(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year, c.status, Boolean(c.qss));
  const rawForm =
    c.hasInput === false
      ? undefined
      : {
          totalProceedsCents: c.proceeds ?? 0,
          interestRedeemedCents: c.interest ?? 0,
          qualifiedHigherEducationExpensesCents: c.qual ?? 0,
          nontaxableEducationalBenefitsCents: c.ben ?? 0,
          foreignEarnedIncomeExclusionCents: c.feie ?? 0,
          foreignHousingExclusionOrDeductionCents: c.housing ?? 0,
          excludedEmployerAdoptionBenefitsCents: c.adopt ?? 0,
          ownerAge24BeforeIssue: c.age24 ?? true,
        };
  const effInput = form8815InputWithKnownAge(
    {
      form8815: rawForm,
      ...(c.pAge !== undefined ? { primaryAge: c.pAge } : {}),
      ...(c.sAge !== undefined ? { spouseAge: c.sAge } : {}),
    },
    params.includesSpouseWages,
  );
  const applied =
    c.territory !== undefined
      ? applyForm8815Exclusion(
          effInput,
          params,
          c.magi,
          { taxableInterestCents: c.taxInt, usTreasuryInterestCents: c.treas },
          c.totInc,
          math,
          c.s911,
          c.adoptOverride,
          c.territory,
        )
      : applyForm8815Exclusion(
          effInput,
          params,
          c.magi,
          { taxableInterestCents: c.taxInt, usTreasuryInterestCents: c.treas },
          c.totInc,
          math,
          c.s911,
          c.adoptOverride,
        );
  const direct = calculateForm8815(effInput, params, c.magi, c.taxInt, math, c.s911, c.adoptOverride, ...(c.territory === undefined ? [] : [c.territory]));
  const r = applied.form8815;
  return {
    present: Boolean(r),
    knownAgeOwner24: Boolean(effInput?.ownerAge24BeforeIssue),
    directMagiCents: direct?.result.magiCents ?? 0,
    totalProceedsCents: r?.totalProceedsCents ?? 0,
    interestRedeemedCents: r?.interestRedeemedCents ?? 0,
    qualifiedHigherEducationExpensesCents: r?.qualifiedHigherEducationExpensesCents ?? 0,
    nontaxableEducationalBenefitsCents: r?.nontaxableEducationalBenefitsCents ?? 0,
    netQualifiedExpensesCents: r?.netQualifiedExpensesCents ?? 0,
    magiCents: r?.magiCents ?? 0,
    phaseoutStartCents: r ? r.phaseoutStartCents : 0,
    phaseoutEndCents: r ? r.phaseoutEndCents : 0,
    tentativeExclusionCents: r?.tentativeExclusionCents ?? 0,
    phaseoutReductionCents: r?.phaseoutReductionCents ?? 0,
    excludableInterestCents: r?.excludableInterestCents ?? 0,
    appliedExclusionCents: r?.appliedExclusionCents ?? 0,
    disallowedMfs: r?.disallowedReason === "married_filing_separately",
    disallowedAge: r?.disallowedReason === "owner_under_age_24",
    warnCapped: applied.warnings.some((w) => w.code === "FORM_8815_CAPPED_AT_TAXABLE_INTEREST"),
    afterTaxableInterestCents: applied.taxableInterestCents,
    afterUsTreasuryInterestCents: applied.usTreasuryInterestCents,
    afterTotalIncomeCents: applied.totalIncomeCents,
  };
}

function evalForm8958(c) {
  const empty = (present, seGuardError) => ({
    present,
    seGuardError,
    lineCount: 0,
    lineNumSig: 0,
    totalAmountCents: 0,
    totalTaxpayerAllocatedCents: 0,
    totalSpouseAllocatedCents: 0,
    discrepancySumCents: 0,
    allRowsBalanced: false,
    unbalancedLineCount: 0,
    missingCategoryCount: 0,
    coversReportedIncome: false,
    spouseAllocationConfirmed: false,
    isComplete: false,
    warnAttach: false,
    allLabelsNonEmpty: false,
  });
  let ev;
  try {
    if (c.kind === "direct") {
      const rep = {
        wagesCents: 0,
        taxableInterestCents: 0,
        ordinaryDividendsCents: 0,
        stateTaxRefundCents: 0,
        scheduleCNetProfitCents: 0,
        allowableCapitalGainLossCents: 0,
        taxableIraAndPensionCents: 0,
        scheduleEOrdinaryIncomeCents: 0,
        deductibleHalfSeTaxCents: 0,
        seTaxCents: 0,
        totalWithheldCents: 0,
        otherReportedIncomeCents: 0,
        totalIncomeCents: 0,
        ...c.reported,
      };
      ev = evaluateForm8958({ form8958: c.form ?? undefined }, rep, c.applies);
    } else {
      const math = makeLineMath(c.mode ?? "cents");
      const conf = c.confirmedRefund;
      const input = {
        taxYear: 2025,
        filingStatus: c.status,
        form8958: c.form ?? undefined,
        form1099Gs: (c.g1099 ?? []).map((val, idx) => ({
          id: `g-${idx}`,
          payer: "State",
          ...(val !== null && val !== undefined ? { box2StateLocalRefundCents: val } : {}),
        })),
        ...(conf
          ? {
              priorYearItemizedDeductions: conf.itemized,
              priorYearSaltPaidCents: conf.saltPaid,
              priorYearSaltCapCents: conf.saltCap,
              priorYearItemizedExcessOverStandardCents: conf.excess,
            }
          : {}),
      };
      ev = evaluateForm8958FromEngine(
        input,
        input,
        c.state,
        math.line,
        {
          ordinaryDividendsCents: c.dividends ?? 0,
          scheduleCNetProfitCents: c.schC ?? 0,
          ...(c.schF !== undefined ? { scheduleFNetProfitCents: c.schF } : {}),
          scheduleD: { allowableCapitalGainLossCents: c.capGain ?? 0 },
          form4797OrdinaryLossCents: c.f4797 ?? 0,
          deductibleHalfSeTaxCents: c.halfSe ?? 0,
          seTaxCents: c.seTax ?? 0,
        },
        {
          taxableInterestCents: c.interest ?? 0,
          taxableIraAndPensionCents: c.pension ?? 0,
          scheduleEOrdinaryIncomeCents: c.schE ?? 0,
          otherIncomeCents: c.otherInc ?? 0,
          socialSecurityTaxableCents: c.ssTax ?? 0,
          totalIncomeCents: c.totInc ?? 0,
        },
        c.wages ?? 0,
        c.withheld ?? 0,
      );
    }
  } catch (err) {
    if (err instanceof RangeError && err.message.includes("Self-employment tax requires separate ownership")) {
      return empty(true, true);
    }
    throw err;
  }
  if (!ev) return empty(false, false);
  const r = ev.result;
  let lineNumSig = 0;
  let discrepancySumCents = 0;
  for (const row of r.lines) {
    discrepancySumCents += row.discrepancyCents;
    if (row.key === "otherItems") {
      lineNumSig += row.lineNumber * 13;
    } else {
      lineNumSig += row.lineNumber * (FORM_8958_CATEGORY_ORDER.indexOf(row.key) + 1);
    }
  }
  return {
    present: true,
    seGuardError: false,
    lineCount: r.lines.length,
    lineNumSig,
    totalAmountCents: r.totalAmountCents,
    totalTaxpayerAllocatedCents: r.totalTaxpayerAllocatedCents,
    totalSpouseAllocatedCents: r.totalSpouseAllocatedCents,
    discrepancySumCents,
    allRowsBalanced: r.allRowsBalanced,
    unbalancedLineCount: r.unbalancedLines.length,
    missingCategoryCount: r.missingReportedCategories.length,
    coversReportedIncome: r.coversReportedIncome,
    spouseAllocationConfirmed: r.spouseAllocationConfirmed,
    isComplete: r.isComplete,
    warnAttach: ev.warnings.some((w) => w.code === "COMMUNITY_PROPERTY_FORM_8958_ATTACH"),
    allLabelsNonEmpty: r.lines.every((row) => typeof row.label === "string" && row.label.length > 0),
  };
}

function evalIrc1341(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(2025, "single");
  const hasRepay = c.hasRepay !== false;
  const repayInput = hasRepay
    ? {
        repaidAmountCents: c.repaid ?? 0,
        priorYearTaxReductionCents: c.priorRed ?? 0,
        ...(c.desc !== undefined ? { description: c.desc } : {}),
      }
    : undefined;
  let ircRes;
  let ircWarns = [];
  let resolvedDed = c.baseDed ?? 0;
  if (c.customBase !== undefined) {
    const ev = evaluateIrc1341(repayInput, c.customBase, c.customDed, math);
    ircRes = ev?.result;
    ircWarns = ev?.warnings ?? [];
    if (ircRes?.method === "deduction") resolvedDed += ircRes.repaidAmountCents;
  } else {
    const res = resolveDeductionsWithIrc1341(
      { roundingMode: c.mode, ...(repayInput ? { irc1341Repayment: repayInput } : {}) },
      params,
      math,
      c.agi ?? 0,
      {},
      (extras) => ({
        deductionCents: (c.baseDed ?? 0) + (extras.irc1341DeductionCents ?? 0),
        obbbDeductionsCents: c.obbb ?? 0,
        qbiDeductionCents: c.qbi ?? 0,
        netCapitalGainCents: 0,
        unrecapturedSection1250GainCents: 0,
        rate28GainCents: 0,
      }),
    );
    ircRes = res.irc1341;
    ircWarns = res.warnings;
    resolvedDed = res.ded.deductionCents;
  }
  const sjIn = c.sj
    ? {
        electedFarmIncomeCents: c.sj.elected,
        electedCapitalGainCents: 0,
        electedUnrecapturedSection1250GainCents: 0,
        baseYear1TaxableIncomeCents: c.sj.b1Ti,
        baseYear1TaxCents: c.sj.b1Tax,
        baseYear1NetCapitalGainCents: 0,
        baseYear1UnrecapturedSection1250GainCents: 0,
        baseYear1Rate28GainCents: 0,
        baseYear2TaxableIncomeCents: c.sj.b2Ti,
        baseYear2TaxCents: c.sj.b2Tax,
        baseYear2NetCapitalGainCents: 0,
        baseYear2UnrecapturedSection1250GainCents: 0,
        baseYear2Rate28GainCents: 0,
        baseYear3TaxableIncomeCents: c.sj.b3Ti,
        baseYear3TaxCents: c.sj.b3Tax,
        baseYear3NetCapitalGainCents: 0,
        baseYear3UnrecapturedSection1250GainCents: 0,
        baseYear3Rate28GainCents: 0,
      }
    : undefined;
  const sjOrd = c.sjBaseOrd ?? 0;
  const sjPref = c.sjBasePref ?? 0;
  const sjOut = applyScheduleJTax(
    sjIn,
    c.sjCurTi ?? 0,
    { ordinaryTaxCents: sjOrd, preferentialTaxCents: sjPref, incomeTaxCents: sjOrd + sjPref },
    params,
    c.mode,
    math,
  );
  const sp = c.special ?? Array(10).fill(false);
  const fieldsObj = specialCasesFederalFields(
    {
      ...(sp[0] ? { publicSafety402l: {} } : {}),
      ...(sp[1] ? { clergyTax: {} } : {}),
      ...(sp[2] ? { scheduleF: {} } : {}),
      ...(sp[3] ? { statutoryExclusions: {} } : {}),
    },
    {
      ...(sp[4] ? { form2106: {} } : {}),
      ...(sp[5] ? { form3903: {} } : {}),
      ...(sp[6] ? { legalFeeAdjustments: {} } : {}),
      ...(sp[7] ? { section501c18d: {} } : {}),
    },
    sp[8] ? {} : undefined,
    sp[9] ? {} : undefined,
  );
  const spKeys = [
    "publicSafety402l", "clergyTax", "scheduleF", "statutoryExclusions",
    "form2106", "form3903", "legalFeeAdjustments", "section501c18d", "irc1341", "scheduleJ",
  ];
  let specialMask = 0;
  for (let i = 0; i < spKeys.length; i += 1) {
    if (fieldsObj[spKeys[i]] !== undefined) specialMask |= 1 << i;
  }
  const methodCode = !ircRes ? 0 : ircRes.method === "none" ? 1 : ircRes.method === "credit" ? 2 : 3;
  return {
    present: Boolean(ircRes),
    methodCode,
    repaidAmountCents: ircRes?.repaidAmountCents ?? 0,
    priorYearTaxReductionCents: ircRes?.priorYearTaxReductionCents ?? 0,
    deductionTaxSavingsCents: ircRes?.deductionTaxSavingsCents ?? 0,
    scheduleALine16DeductionCents: ircRes?.scheduleALine16DeductionCents ?? 0,
    schedule3Line13zCreditCents: ircRes?.schedule3Line13zCreditCents ?? 0,
    taxBenefitCents: ircRes?.taxBenefitCents ?? 0,
    defaultDesc: ircRes?.description === "IRC 1341 claim-of-right repayment",
    warnBelow: ircWarns.some((w) => w.code === "IRC_1341_BELOW_THRESHOLD"),
    warnCredit: ircWarns.some((w) => w.code === "IRC_1341_CREDIT_SELECTED"),
    warnDed: ircWarns.some((w) => w.code === "IRC_1341_DEDUCTION_SELECTED"),
    resolvedDeductionCents: resolvedDed,
    sjApplied: Boolean(sjOut.scheduleJ?.applied),
    sjIncomeTaxCents: sjOut.incomeTaxCents,
    sjPreferentialTaxCents: sjOut.preferentialTaxCents,
    sjOrdinaryTaxCents: sjOut.ordinaryTaxCents,
    sjWarnCount: sjOut.warnings.length,
    specialMask,
  };
}

function evalScheduleH(c) {
  const math = makeLineMath(c.mode);
  const params = c.year === 2027 ? { ...taxParamsFor(2026, "single"), taxYear: 2027 } : taxParamsFor(c.year, "single");
  const input = {
    cashWagesCents: c.cash ?? 0,
    ...(c.futaWages !== undefined ? { futaWagesCents: c.futaWages } : {}),
    ...(c.futaApplies !== undefined ? { futaApplies: c.futaApplies } : {}),
    ...(c.maxQ !== undefined ? { maxQuarterlyFutaWagesCents: c.maxQ } : {}),
    ...(c.creditBps !== undefined ? { stateUnemploymentCreditRateBps: c.creditBps } : {}),
    socialSecurityMedicareWithheldCents: c.ssWh ?? 0,
    federalIncomeTaxWithheldCents: c.fedWh ?? 0,
    ...(c.emps !== undefined
      ? {
          employees: c.emps.map((e) => ({
            cashWagesCents: e.cash ?? 0,
            ...(e.futaWages !== undefined ? { futaWagesCents: e.futaWages } : {}),
            ...(e.maxQ !== undefined ? { maxQuarterlyWagesCents: e.maxQ } : {}),
            ...(e.futaApplies !== undefined ? { futaApplies: e.futaApplies } : {}),
          })),
        }
      : {}),
  };
  const r = calculateScheduleH(input, params, math);
  const { futaQuarterlyAssumed, ...rest } = r;
  return { ...rest, hasAssumedFlag: futaQuarterlyAssumed === true };
}

export function runCreditsFormsSync(extraForms) {
  return {
    form1099q: (extraForms.form1099q ?? []).map(evalForm1099q),
    form4137_8919: (extraForms.form4137_8919 ?? []).map(evalForm4137_8919),
    form8815: (extraForms.form8815 ?? []).map(evalForm8815),
    form8958: (extraForms.form8958 ?? []).map(evalForm8958),
    irc1341: (extraForms.irc1341 ?? []).map(evalIrc1341),
    filerFacts: (extraForms.filerFacts ?? []).map(evalFilerFacts),
    premiumCreditMonths: (extraForms.premiumCreditMonths ?? []).map(evalPremiumCreditMonths),
    lineItemFlows: (extraForms.lineItemFlows ?? []).map(evalLineItemFlow),
    scheduleH: (extraForms.scheduleH ?? []).map(evalScheduleH),
  };
}
