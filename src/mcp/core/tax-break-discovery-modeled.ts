import {
  catchUpLimitForAge,
  type individualBreaksParamsFor,
  isIraDistribution,
  isPrimaryAtLeastAge,
  isRothIraDistribution,
  isSpouseAtLeastAge,
  mulRateHalfUp,
  sumSafeCents,
  taxableAmountFor1099R,
} from "../../tax/core/index.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS } from "../../tax/form-8829.js";
import type { TaxCalculationResult } from "../../tax/results.js";

interface ModeledFederalDiscoveryInput {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  joint: boolean;
  yearParams: ReturnType<typeof individualBreaksParamsFor>;
  taxLimitCents: number;
  add: (id: string, title: string, question: string, inputField: string, maxPotentialBenefitCents: number | null) => void;
  pushDed: (id: string, title: string, question: string, inputField: string, capCents: number) => void;
}

export function discoverModeledFederalTaxBreaks(arg: ModeledFederalDiscoveryInput): void {
  const { input, result, joint, yearParams, taxLimitCents, add, pushDed } = arg;
  const seNetEarningsCents = result.federal.seNetEarningsCents;

  if (seNetEarningsCents > 0) {
    const hasBusinessSep =
      input.scheduleCBusinesses?.some((b) => (joint || b.owner !== "spouse") && (b.sepContributionCents ?? 0) > 0) ?? false;
    const seRetClaimed = (result.federal.individualBreaks?.seRetirement?.deductionCents ?? 0) > 0;
    if (input.seRetirement === undefined && !hasBusinessSep && !seRetClaimed) {
      const seRet = yearParams.seRetirement;
      const seBaseCents = Math.max(result.federal.scheduleCNetProfitCents, seNetEarningsCents);
      const netAdjustedSeCents = Math.max(0, sumSafeCents([seBaseCents, -result.federal.deductibleHalfSeTaxCents]));
      const primaryCatchUp = catchUpLimitForAge(input.primaryAge, seRet.catchUp50PlusCents, seRet.superCatchUp60To63Cents);
      const spouseCatchUp = joint ? catchUpLimitForAge(input.spouseAge, seRet.catchUp50PlusCents, seRet.superCatchUp60To63Cents) : 0;
      const catchUpCents = Math.max(primaryCatchUp, spouseCatchUp);
      const maxEmployeeCents = Math.min(netAdjustedSeCents, sumSafeCents([seRet.electiveDeferral402gCents, catchUpCents]));
      const maxEmployerCents = mulRateHalfUp(netAdjustedSeCents, 1n, 5n);
      const seRetCapCents = Math.min(
        netAdjustedSeCents,
        sumSafeCents([seRet.section415cLimitCents, catchUpCents]),
        sumSafeCents([maxEmployeeCents, maxEmployerCents]),
      );
      if (seRetCapCents > 0) {
        pushDed(
          "se_retirement",
          "Self-Employed Retirement Plan (SEP-IRA / Solo 401(k))",
          "Did you contribute (or plan to contribute before the filing deadline) to a SEP-IRA or Solo 401(k) from your self-employment income?",
          "seRetirement",
          seRetCapCents,
        );
      }
    }

    const seHealthClaimed = (result.federal.individualBreaks?.seHealthInsurance?.deductionCents ?? 0) > 0;
    if (input.seHealthInsurance === undefined && !seHealthClaimed) {
      add(
        "se_health_insurance",
        "Self-Employed Health Insurance Deduction (Form 7206)",
        "Did you pay health, dental, or qualified long-term care insurance premiums while self-employed without eligibility for an employer-subsidized plan?",
        "seHealthInsurance",
        null,
      );
    }
  }

  if (result.federal.scheduleCNetProfitCents > 0 && input.homeOffice === undefined) {
    const homeOfficeCapCents = Math.min(FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS, result.federal.scheduleCNetProfitCents);
    pushDed(
      "home_office",
      "Home Office Deduction (Form 8829)",
      "Did you use part of your home regularly and exclusively for your Schedule C business?",
      "homeOffice",
      homeOfficeCapCents,
    );
  }

  if (input.qcd === undefined && input.form1099Rs.length > 0) {
    const primaryEligible = isPrimaryAtLeastAge(input, 70);
    const spouseEligible = joint && isSpouseAtLeastAge(input, 70);
    if (primaryEligible || spouseEligible) {
      let primaryIraCents = 0;
      let spouseIraCents = 0;
      for (const form of input.form1099Rs) {
        if (!isIraDistribution(form) || form.isRothConversion || isRothIraDistribution(form)) continue;
        const taxableCents = taxableAmountFor1099R(form);
        if (taxableCents <= 0) continue;
        if (form.owner === "spouse") {
          if (spouseEligible) spouseIraCents = sumSafeCents([spouseIraCents, taxableCents]);
        } else if (primaryEligible) {
          primaryIraCents = sumSafeCents([primaryIraCents, taxableCents]);
        }
      }
      const qcdCapCents = sumSafeCents([
        Math.min(primaryIraCents, yearParams.qcdAnnualCapCents),
        Math.min(spouseIraCents, yearParams.qcdAnnualCapCents),
      ]);
      if (qcdCapCents > 0) {
        pushDed(
          "qcd",
          "Qualified Charitable Distribution (QCD)",
          "Did you transfer any of your traditional IRA distributions directly to a qualified charity (age 70.5 or older on the distribution date)?",
          "qcd",
          qcdCapCents,
        );
      }
    }
  }

  const f5695 = yearParams.form5695;
  if (input.form5695 === undefined && taxLimitCents > 0 && (f5695.partIPropertyActive || f5695.partIIActive)) {
    const partIICapCents =
      f5695.partIIRegime === "pre_ira_2022"
        ? f5695.generalAnnualCapCents
        : sumSafeCents([f5695.generalAnnualCapCents, f5695.heatPumpAndBiomassAnnualCapCents]);
    add(
      "residential_energy_credits",
      "Residential Energy Credits (Form 5695)",
      "Did you install qualifying solar, battery storage, heat pump, insulation, window, or other home energy improvements this year?",
      "form5695",
      f5695.partIPropertyActive ? taxLimitCents : Math.min(taxLimitCents, partIICapCents),
    );
  }
}
