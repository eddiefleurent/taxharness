import {
  socialSecurityExclusionAddBackCents,
  studentLoanExclusionAddBackCents,
} from "../../src/tax/core/individual-adjustments.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { Form5695InputSchema } from "../../src/tax/core/schemas-individual-breaks.ts";
import { Form6781InputSchema, Form982InputSchema, NolCarryforwardInputSchema, Section1244InputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateReturn } from "../../src/tax/engine.ts";
import { calculateAmendment } from "../../src/tax/form-1040x.ts";
import { calculateForm5695PartII } from "../../src/tax/form-5695.ts";
import { evaluateOwnerPartThree, evaluateOwnerPartFour } from "../../src/tax/form-5329-ira-excess.ts";
import { evaluateOwnerPartOne } from "../../src/tax/form-5329-part1.ts";
import { calculateForm5329 } from "../../src/tax/form-5329.ts";
import { calculateForm6781 } from "../../src/tax/form-6781.ts";
import { clampCents, line5WorksheetPreferential, prorateCents } from "../../src/tax/form-8615-worksheet.ts";
import { calculateForm982 } from "../../src/tax/form-982.ts";
import { calculateIraDeduction } from "../../src/tax/ira-deduction.ts";
import { calculateNolCarryforward } from "../../src/tax/nol-carryforward.ts";
import {
  buildOwnerSeEarnings,
  ownerSeProfitAndHalfTax,
  resolveSponsoringSePlan,
  seRetirementEarnings,
} from "../../src/tax/se-benefits-businesses.ts";
import { calculateSection1244 } from "../../src/tax/section-1244.ts";
import { run as retirementExciseRow } from "./retirement_excise_sync.js";

function norm1099r(f) {
  return {
    owner: "primary",
    payer: "Custodian",
    box2bTaxableAmountNotDetermined: false,
    box2bTotalDistribution: false,
    box4FedWithheldCents: 0,
    earlyDistributionException: false,
    isRothConversion: false,
    isRollover: false,
    isQualifiedCharitableDistribution: false,
    isPublicSafetyEmployee: false,
    qualifiedDisasterRecoveryDistribution: false,
    electOutOfThreeYearDisasterSpread: false,
    ...f,
  };
}

function warningLabel(message) {
  for (const prefix of ["Spouse Form 5329 Part IX", "Form 5329 Part IX", "Spouse 1099-R", "1099-R", "Spouse Form 5329"]) {
    if (message.startsWith(prefix)) return prefix;
  }
  return message;
}

export function runLossAmendment(extraForms) {
  const form982 = (extraForms.form982 ?? []).map((c) => {
    const out = calculateForm982(Form982InputSchema.parse(c), taxParamsFor(c.year, c.status), makeLineMath(c.mode));
    if (!out) return null;
    return {
      canceledDebtCents: out.result.canceledDebtCents,
      insolvencyAmountCents: out.result.insolvencyAmountCents,
      appliedExclusion: out.result.appliedExclusion,
      principalResidenceCapCents: out.result.principalResidenceCapCents,
      excludedCanceledDebtCents: out.result.excludedCanceledDebtCents,
      taxableCanceledDebtCents: out.result.taxableCanceledDebtCents,
      requiredAttributeReductionCents: out.result.requiredAttributeReductionCents,
      totalReportedReductionCents: out.result.attributeReductions.totalReportedReductionCents,
      warningCodes: out.warnings.map((w) => w.code),
      warningMessages: out.warnings.map((w) => w.message),
    };
  });

  const form6781 = (extraForms.form6781 ?? []).map((c) => {
    const out = calculateForm6781(Form6781InputSchema.parse(c), taxParamsFor(c.year, c.status), makeLineMath(c.mode));
    if (!out) return null;
    const { contracts: _c, ...rest } = out.result;
    return { ...rest, warningCodes: out.warnings.map((w) => w.code) };
  });

  const section1244 = (extraForms.section1244 ?? []).map((c) => {
    const out = calculateSection1244(
      Section1244InputSchema.parse({ losses: c.losses }),
      taxParamsFor(c.year, c.status, c.qss === true),
      makeLineMath(c.mode),
    );
    if (!out) return null;
    const { entries, ...rest } = out.result;
    return { ...rest, entriesOrdinary: entries.map((e) => e.ordinaryLossCents) };
  });

  const nolCarryforward = (extraForms.nolCarryforward ?? []).map((c) => {
    const out = calculateNolCarryforward(
      NolCarryforwardInputSchema.parse({
        pre2018CarryforwardCents: c.pre2018CarryforwardCents,
        post2017CarryforwardCents: c.post2017CarryforwardCents,
      }),
      c.taxableIncomeBeforeNolCents,
      taxParamsFor(c.year, c.status),
      makeLineMath(c.mode),
    );
    if (c.year === 2025 && c.status === "single" && c.taxableIncomeBeforeNolCents >= 0) {
      const wages = c.taxableIncomeBeforeNolCents + 1_575_000;
      const result = calculateReturn({
        taxYear: c.year,
        filingStatus: c.status,
        roundingMode: c.mode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        nolCarryforward: { pre2018CarryforwardCents: c.pre2018CarryforwardCents, post2017CarryforwardCents: c.post2017CarryforwardCents },
      });
      if (result.federal.nolCarryforward?.taxableIncomeBeforeNolCents !== out?.result.taxableIncomeBeforeNolCents ||
          result.federal.agiCents !== wages + (out?.result.schedule1Line8aCents ?? 0)) {
        throw new RangeError("2025 single pre-NOL taxable income or AGI disagrees with the NOL worksheet");
      }
    }
    if (!out) return null;
    return { ...out.result, hasCarryforwardWarning: out.warnings.some((w) => w.code === "NOL_CARRYFORWARD_OUT") };
  });

  if ((extraForms.form8615Worksheet ?? []).length > 0) {
    if (prorateCents(-100, 50, 100) !== 0) {
      throw new RangeError("prorateCents negative amountCents expected 0");
    }
  }
  const form8615Worksheet = (extraForms.form8615Worksheet ?? []).map((c) => {
    const math = makeLineMath(c.mode);
    if (c.kind === "clamp") return { value: clampCents(c.value, c.lo, c.hi) };
    if (c.kind === "prorate") return { value: prorateCents(c.amountCents, c.numeratorCents, c.denominatorCents, c.noMath ? undefined : math) };
    return line5WorksheetPreferential({ ...c, math });
  });

  const form5329Part1 = (extraForms.form5329Part1 ?? []).map((c) => {
    const warnings = [];
    const res = evaluateOwnerPartOne(
      "primary",
      c.forms.map(norm1099r),
      c.form8606,
      taxParamsFor(c.year, "single").federal.form5329,
      makeLineMath(c.mode),
      c.age,
      warnings,
    );
    return {
      line1EarlyDistributionsCents: res.line1EarlyDistributionsCents,
      line2ExcludedAmountCents: res.line2ExcludedAmountCents,
      line2ExceptionCode: res.line2ExceptionCode ?? null,
      line3SubjectToTaxCents: res.line3SubjectToTaxCents,
      line4AdditionalTaxCents: res.line4AdditionalTaxCents,
      tenPercentBaseCents: res.tenPercentBaseCents,
      twentyFivePercentBaseCents: res.twentyFivePercentBaseCents,
      hasActivity: res.hasActivity,
      disasterDeferredIncomeCents: res.disasterDeferredIncomeCents,
      disasterDeferredIraIncomeCents: res.disasterDeferredIraIncomeCents,
      disasterDistributionCents: res.disasterDistributionCents,
      byFormId: Object.fromEntries(
        Object.entries(res.byFormId).map(([id, b]) => [
          id,
          {
            excludedCents: b.excludedCents,
            penaltyCents: b.penaltyCents,
            exceptionCode: b.exceptionCode ?? null,
            disasterDeferredIncomeCents: b.disasterDeferredIncomeCents,
          },
        ]),
      ),
      warningCodes: warnings.map((w) => w.code),
      warningLabels: warnings.map((w) => warningLabel(w.message)),
    };
  });

  const form5329 = (extraForms.form5329 ?? []).map((c) => {
    const out = calculateForm5329({
      primaryForms: (c.primaryForms ?? []).map(norm1099r),
      spouseForms: (c.spouseForms ?? []).map(norm1099r),
      form5329Input: { primaryRmd: c.primaryRmd, spouseRmd: c.spouseRmd },
      yearParams: taxParamsFor(c.year, c.includesSpouseWages ? "mfj" : "single").federal.form5329,
      math: makeLineMath(c.mode),
      includesSpouseWages: c.includesSpouseWages,
      primaryAge: c.primaryAge,
      spouseAge: c.spouseAge,
    });
    const p9 = out.result.primary.partNine;
    return {
      traditionalExcise: evaluateOwnerPartThree(undefined, { currentYearExcessOverrideCents: 500000, yearEndTraditionalIraValueCents: 300000 }, makeLineMath(c.mode)).line17AdditionalTaxCents,
      rothExcise: evaluateOwnerPartFour(undefined, { currentYearExcessOverrideCents: 500000, yearEndRothIraValueCents: 600000 }, makeLineMath(c.mode)).line25AdditionalTaxCents,
      primaryPartNine: {
        rawShortfallCents: p9.rawShortfallCents,
        reasonableCauseWaiverCents: p9.reasonableCauseWaiverCents,
        taxableShortfallCents: p9.taxableShortfallCents,
        appliedRatePercent: p9.appliedRatePercent,
        line52aCents: p9.line52aCents,
        line52bCents: p9.line52bCents,
        line53aCents: p9.line53aCents,
        line53bCents: p9.line53bCents,
        line54aCents: p9.line54aCents,
        line54bCents: p9.line54bCents,
        line55AdditionalTaxCents: p9.line55AdditionalTaxCents,
        hasActivity: p9.hasActivity,
      },
      primaryHasActivity: out.result.primary.hasActivity,
      spouseHasActivity: Boolean(out.result.spouse?.hasActivity),
      hasSpouse: out.result.spouse !== undefined,
      totalPartOneTaxCents: out.result.totalPartOneTaxCents,
      totalPartNineTaxCents: out.result.totalPartNineTaxCents,
      totalAdditionalTaxCents: out.result.totalAdditionalTaxCents,
      totalDisasterDeferredIncomeCents: out.result.totalDisasterDeferredIncomeCents,
      totalDisasterDistributionCents: out.result.totalDisasterDistributionCents,
      primaryDisasterDeferredIraCents: out.result.primaryDisasterDeferredIraCents,
      spouseDisasterDeferredIraCents: out.result.spouseDisasterDeferredIraCents,
      warningCodes: out.warnings.map((w) => w.code),
      warningLabels: out.warnings.map((w) => warningLabel(w.message)),
    };
  });

  const form1040xRows = extraForms.form1040x ?? [];
  const baseResult =
    form1040xRows.length > 0
      ? calculateReturn(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" }))
      : null;
  const form1040x = form1040xRows.map((c) => {
    const mode = c.mode ?? "cents";
    const origIn = TaxReturnInputSchema.parse({
      taxYear: 2025, filingStatus: c.status ?? "single", qualifyingSurvivingSpouse: c.qss === true, roundingMode: mode, state: "none",
      form1099Ints: [{ id: "o", payer: "B", box1InterestCents: 1 }],
    });
    const corrIn = TaxReturnInputSchema.parse({
      taxYear: 2025, filingStatus: c.status ?? "single", qualifyingSurvivingSpouse: c.qss === true, roundingMode: mode, state: "none",
      form1099Ints: [{ id: "c", payer: "B", box1InterestCents: 2 }],
    });
    const synth = (spec) => {
      const rawTi = spec.agiCents - spec.deductionCents - spec.qbiDeductionCents - spec.obbbDeductionsCents;
      return {
        ...baseResult,
        invariants: [],
        warnings: spec.hasWarning ? [{ code: "SYNTH", message: "Synthetic warning" }] : [],
        federal: {
          ...baseResult.federal,
          agiCents: spec.agiCents,
          deductionCents: spec.deductionCents,
          qbiDeductionCents: spec.qbiDeductionCents,
          obbbDeductionsCents: spec.obbbDeductionsCents,
          taxableIncomeCents: Math.max(0, rawTi),
          incomeTaxCents: spec.totalTaxCents,
          amtCents: 0,
          excessAptcRepaymentCents: 0,
          childTaxCreditAndOdcCents: 0,
          totalTaxCents: spec.totalTaxCents,
          totalWithheldCents: spec.totalPaymentsCents,
          excessSocialSecurityCreditCents: 0,
          estimatedPaymentsCents: 0,
          earnedIncomeCreditCents: 0,
          totalPaymentsCents: spec.totalPaymentsCents,
        },
      };
    };
    const report = calculateAmendment(
      corrIn,
      { original: origIn, previouslyAdjusted: false, paidCents: c.paidCents, overpaymentCents: c.overpaymentCents, reason: "income", confirmed: true },
      (inp) => synth(inp.form1099Ints[0]?.box1InterestCents === 1 ? c.original : c.corrected),
    );
    const pick = (line) => {
      const r = report.rows.find((row) => row.line === line);
      return { originalCents: r.originalCents, changeCents: r.changeCents, correctedCents: r.correctedCents };
    };
    return {
      taxYear: report.taxYear,
      qualifyingSurvivingSpouse: report.qualifyingSurvivingSpouse,
      explanation: report.explanation,
      warningCount: report.warnings.length,
      line1: pick("1"), line3: pick("3"), line4a: pick("4a"), line5: pick("5"), settlement: report.settlement,
    };
  });

  const seBenefitsBusinesses = (extraForms.seBenefitsBusinesses ?? []).map((c) => {
    if (c.kind === "build") {
      return buildOwnerSeEarnings(
        c.owner,
        c.scheduleCProfitCents,
        c.farmProfitCents,
        c.k1SeEarningsCents,
        c.k1PositiveSeEarningsCents ?? undefined,
        c.deductibleHalfSeTaxCents,
        c.allBusinesses ?? undefined,
      );
    }
    if (c.kind === "owner") {
      const se = {
        primary: { profitCents: c.primaryProfit, deductibleHalfSeTaxCents: c.primaryHalfSe },
        spouse: { profitCents: c.spouseProfit, deductibleHalfSeTaxCents: c.spouseHalfSe },
        totalProfitCents: c.primaryProfit + c.spouseProfit,
        totalDeductibleHalfSeTaxCents: c.primaryHalfSe + c.spouseHalfSe,
      };
      return ownerSeProfitAndHalfTax(c.owner, taxParamsFor(2025, c.status), se);
    }
    if (c.kind === "resolve") {
      const plan = {
        planType: "sep_ira",
        employeeDeferralCents: 0,
        employerContributionCents: 0,
        ...(c.planOwner !== null ? { owner: c.planOwner } : {}),
        ...(c.key !== null ? { scheduleCBusinessId: c.key } : {}),
      };
      const se = {
        primary: { profitCents: 0, deductibleHalfSeTaxCents: 0, ...c.se.primary },
        spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0, ...c.se.spouse },
        totalProfitCents: 0,
        totalDeductibleHalfSeTaxCents: 0,
      };
      const res = resolveSponsoringSePlan(plan, c.defaultOwner, c.includesSpouse, se);
      return {
        owner: res.owner,
        matchedProfitCents: res.matched?.profitCents ?? null,
        notFound: res.notFound,
      };
    }
    const params = taxParamsFor(2025, c.status);
    const se = {
      primary: {
        profitCents: c.primaryProfit,
        deductibleHalfSeTaxCents: c.primaryHalfSe,
        ...(c.primaryPositive !== null ? { positiveProfitCents: c.primaryPositive } : {}),
      },
      spouse: {
        profitCents: c.spouseProfit,
        deductibleHalfSeTaxCents: c.spouseHalfSe,
        ...(c.spousePositive !== null ? { positiveProfitCents: c.spousePositive } : {}),
      },
      totalProfitCents: c.primaryProfit + c.spouseProfit,
      totalDeductibleHalfSeTaxCents: c.primaryHalfSe + c.spouseHalfSe,
    };
    const matched = c.matchedProfit !== null ? { id: "m", profitCents: c.matchedProfit } : undefined;
    return seRetirementEarnings(c.owner, matched, params, se, makeLineMath(c.mode).applyRationalRate);
  });

  const magiAddBacks = (extraForms.magiAddBacks ?? []).map((c) => {
    const math = makeLineMath(c.mode);
    if (c.kind === "studentLoan") {
      const addBackCents = studentLoanExclusionAddBackCents(
        {
          iraDeduction: {
            excludedSavingsBondInterestCents: c.iraBond,
            excludedEmployerAdoptionBenefitsCents: c.iraAdopt,
          },
          form8815: {
            totalProceedsCents: c.f8815Proc,
            interestRedeemedCents: c.f8815Int,
            qualifiedHigherEducationExpensesCents: c.f8815Qual,
            excludedEmployerAdoptionBenefitsCents: c.f8815Adopt,
          },
          form8582MagiAdjustments: {
            excludedSavingsBondInterestCents: c.f8582Bond,
            excludedEmployerAdoptionBenefitsCents: c.f8582Adopt,
          },
        },
        c.f8815Applied,
        math,
      );
      return { addBackCents };
    }
    if (c.kind === "socialSecurity") {
      const addBackCents = socialSecurityExclusionAddBackCents(
        c.omitNested
          ? {}
          : {
              iraDeduction: {
                excludedSavingsBondInterestCents: c.iraBond,
                excludedEmployerAdoptionBenefitsCents: c.iraAdopt,
              },
              form8815: {
                totalProceedsCents: c.f8815Proc,
                interestRedeemedCents: c.f8815Int,
                qualifiedHigherEducationExpensesCents: c.f8815Qual,
                excludedEmployerAdoptionBenefitsCents: c.f8815Adopt,
              },
              federalDependentCredits: { puertoRicoExcludedIncomeCents: c.puertoRico, form4563ExclusionCents: c.form4563 },
              scheduleA: {
                possessionIncomeExclusionCents: c.schedAPoss,
              },
              form8582MagiAdjustments: {
                excludedSavingsBondInterestCents: c.f8582Bond,
                excludedEmployerAdoptionBenefitsCents: c.f8582Adopt,
                possessionIncomeExclusionCents: c.f8582Poss,
              },
            },
        math,
      );
      return { addBackCents };
    }
    if (c.kind === "iraRothPhaseout") {
      const status = c.status ?? "mfs";
      const params = taxParamsFor(2025, status);
      const out = calculateIraDeduction(
        {
          taxYear: 2025,
          filingStatus: status,
          mfsLivedApartAllYear: false,
          iraDeduction: {
            foreignEarnedIncomeExclusionCents: 0,
            foreignHousingExclusionOrDeductionCents: 0,
            excludedSavingsBondInterestCents: 0,
            excludedEmployerAdoptionBenefitsCents: 0,
            primary: {
              traditionalContributionCents: 0,
              rothContributionCents: c.capCents,
              coveredByWorkplacePlan: false,
              age50OrOlder: false,
            },
          },
        },
        params,
        c.baseMagi,
        {
          primaryWagesCents: c.capCents,
          spouseWagesCents: 0,
          primarySeProfitCents: 0,
          spouseSeProfitCents: 0,
          primaryDeductibleHalfSeTaxCents: 0,
          spouseDeductibleHalfSeTaxCents: 0,
        },
        math,
      );
      return { rothPhaseoutLimitCents: out.result.primary.rothPhaseoutLimitCents };
    }
    const params = taxParamsFor(2025, "single");
    const out = calculateIraDeduction(
      {
        taxYear: 2025,
        filingStatus: "single",
        iraDeduction: {
          foreignEarnedIncomeExclusionCents: 0,
          foreignHousingExclusionOrDeductionCents: 0,
          excludedSavingsBondInterestCents: c.iraBond,
          excludedEmployerAdoptionBenefitsCents: c.iraAdopt,
          primary: { traditionalContributionCents: 500_000, rothContributionCents: 0, coveredByWorkplacePlan: true, age50OrOlder: false },
        },
        ...(c.hasForm8815
          ? {
              form8815: {
                totalProceedsCents: c.f8815Proc,
                interestRedeemedCents: c.f8815Int,
                qualifiedHigherEducationExpensesCents: 0,
                excludedEmployerAdoptionBenefitsCents: c.f8815Adopt,
              },
            }
          : {}),
        form8582MagiAdjustments: {
          excludedEmployerAdoptionBenefitsCents: c.f8582Adopt,
        },
      },
      params,
      c.baseMagi,
      {
        primaryWagesCents: 10_000_000,
        spouseWagesCents: 0,
        primarySeProfitCents: 0,
        spouseSeProfitCents: 0,
        primaryDeductibleHalfSeTaxCents: 0,
        spouseDeductibleHalfSeTaxCents: 0,
      },
      math,
    );
    return { magiCents: out.result.magiCents };
  });

  const form5695 = (extraForms.form5695 ?? []).map((c) => {
    const out = calculateForm5695PartII(Form5695InputSchema.parse(c.input), taxParamsFor(c.year ?? 2025, "single"), c.taxLimitCents ?? 10_000_000, makeLineMath(c.mode ?? "cents"));
    return out ? { exteriorDoorsCreditCents: out.result.exteriorDoorsCreditCents, warningCodes: out.warnings.map((w) => w.code) } : null;
  });

  return { form982, form6781, section1244, nolCarryforward, form8615Worksheet, form5329Part1, form5329, form1040x, seBenefitsBusinesses, magiAddBacks, retirementExcise: (extraForms.retirementExcise ?? []).map(retirementExciseRow), ...(extraForms.form5695 ? { form5695 } : {}) };
}
