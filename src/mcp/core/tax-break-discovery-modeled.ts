import {
  catchUpLimitForAge,
  type individualBreaksParamsFor,
  isIraDistribution,
  isPrimaryAtLeastAge,
  isRothIraDistribution,
  isSpouseAtLeastAge,
  makeLineMath,
  mulRateHalfUp,
  type ReturnTaxParams,
  summarizeNecAndMisc,
  sumSafeCents,
  taxableAmountFor1099R,
} from "../../tax/core/index.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { k1SeEarnings } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import {
  form5695ProbePatch,
  homeOfficeProbePatch,
  qcdProbePatch,
  seHealthInsuranceProbePatch,
  seRetirementProbePatch,
} from "./tax-break-probes.js";
import type { TaxBreakPatchHintContext } from "./tax-break-shapes.js";
import type { ProbePatch } from "./tax-break-simulator.js";

const SE_HEALTH_PROBE_CAP_CENTS = 12_000 * 100;

interface ModeledFederalDiscoveryInput {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  params: ReturnTaxParams;
  joint: boolean;
  yearParams: ReturnType<typeof individualBreaksParamsFor>;
  taxLimitCents: number;
  addSimulated: (
    id: string,
    title: string,
    question: string,
    inputField: string,
    patch: ProbePatch,
    hintContext?: TaxBreakPatchHintContext,
  ) => void;
}

export function discoverModeledFederalTaxBreaks(arg: ModeledFederalDiscoveryInput): void {
  const { input, result, params, joint, yearParams, taxLimitCents, addSimulated } = arg;
  const seNetEarningsCents = result.federal.seNetEarningsCents;
  const math = makeLineMath(input.roundingMode);
  const necMisc = summarizeNecAndMisc(input, params, math);
  const dep = result.federal.form4562;
  const primaryScheduleCProfitCents = sumSafeCents([necMisc.primarySeProfitCents, -(dep?.primaryScheduleCDepreciationCents ?? 0)]);
  const spouseScheduleCProfitCents = joint ? sumSafeCents([necMisc.spouseSeProfitCents, -(dep?.spouseScheduleCDepreciationCents ?? 0)]) : 0;
  const farm = result.federal.scheduleF;
  const primaryFarmCents = farm?.owner === "primary" ? farm.line34NetFarmProfitCents : 0;
  const spouseFarmCents = joint && farm?.owner === "spouse" ? farm.line34NetFarmProfitCents : 0;
  const k1Se = k1SeEarnings(input.k1s ?? [], joint, math.line);
  const primarySeEarningsCents = sumSafeCents([primaryScheduleCProfitCents, primaryFarmCents, k1Se.primaryK1SeEarningsCents]);
  const spouseSeEarningsCents = joint ? sumSafeCents([spouseScheduleCProfitCents, spouseFarmCents, k1Se.spouseK1SeEarningsCents]) : 0;
  const primaryOnlySe = primarySeEarningsCents > 0 && spouseSeEarningsCents <= 0;
  const spouseOnlySe = joint && primarySeEarningsCents <= 0 && spouseSeEarningsCents > 0;
  const spouseOnlyHomeOffice = joint && primaryScheduleCProfitCents <= 0 && spouseScheduleCProfitCents > 0;

  if (seNetEarningsCents > 0) {
    const seBaseCents = spouseOnlySe
      ? Math.max(0, spouseSeEarningsCents)
      : Math.max(result.federal.scheduleCNetProfitCents, seNetEarningsCents);
    const netAdjustedSeCents = Math.max(0, sumSafeCents([seBaseCents, -result.federal.deductibleHalfSeTaxCents]));
    const seOwner: "primary" | "spouse" = spouseOnlySe ? "spouse" : "primary";

    const hasBusinessSep =
      input.scheduleCBusinesses?.some((b) => (joint || b.owner !== "spouse") && (b.sepContributionCents ?? 0) > 0) ?? false;
    const seRetClaimed = (result.federal.individualBreaks?.seRetirement?.deductionCents ?? 0) > 0;
    if (input.seRetirement === undefined && !hasBusinessSep && !seRetClaimed) {
      const seRet = yearParams.seRetirement;
      const primaryCatchUp = catchUpLimitForAge(input.primaryAge, seRet.catchUp50PlusCents, seRet.superCatchUp60To63Cents);
      const spouseCatchUp = joint ? catchUpLimitForAge(input.spouseAge, seRet.catchUp50PlusCents, seRet.superCatchUp60To63Cents) : 0;
      const catchUpCents = spouseOnlySe ? spouseCatchUp : primaryOnlySe ? primaryCatchUp : Math.max(primaryCatchUp, spouseCatchUp);
      const maxEmployeeCents = Math.min(netAdjustedSeCents, sumSafeCents([seRet.electiveDeferral402gCents, catchUpCents]));
      const maxEmployerCents = mulRateHalfUp(netAdjustedSeCents, 1n, 5n);
      const seRetCapCents = Math.min(
        netAdjustedSeCents,
        sumSafeCents([seRet.section415cLimitCents, catchUpCents]),
        sumSafeCents([maxEmployeeCents, maxEmployerCents]),
      );
      if (seRetCapCents > 0) {
        const employerProbeCents = Math.min(maxEmployerCents, Math.max(0, sumSafeCents([seRetCapCents, -maxEmployeeCents])));
        const seRetQuestion = spouseOnlySe
          ? 'Did your spouse contribute (or plan to contribute before the filing deadline) to a SEP-IRA or Solo 401(k) from their self-employment income? Set seRetirement.owner to "spouse" so the deduction uses your spouse\'s earnings.'
          : "Did you contribute (or plan to contribute before the filing deadline) to a SEP-IRA or Solo 401(k) from your self-employment income?";
        addSimulated(
          "se_retirement",
          "Self-Employed Retirement Plan (SEP-IRA / Solo 401(k))",
          seRetQuestion,
          "seRetirement",
          seRetirementProbePatch(seOwner, maxEmployeeCents, employerProbeCents),
          spouseOnlySe ? { owner: "spouse" } : undefined,
        );
      }
    }

    const seHealthClaimed = (result.federal.individualBreaks?.seHealthInsurance?.deductionCents ?? 0) > 0;
    const seHealthProbeCents = Math.min(netAdjustedSeCents, SE_HEALTH_PROBE_CAP_CENTS);
    if (input.seHealthInsurance === undefined && !seHealthClaimed && seHealthProbeCents > 0) {
      const seHealthQuestion = spouseOnlySe
        ? 'Did your spouse pay health, dental, or qualified long-term care insurance premiums while self-employed without eligibility for an employer-subsidized plan? Set seHealthInsurance.owner to "spouse" so the deduction uses your spouse\'s self-employment earnings.'
        : "Did you pay health, dental, or qualified long-term care insurance premiums while self-employed without eligibility for an employer-subsidized plan?";
      addSimulated(
        "se_health_insurance",
        "Self-Employed Health Insurance Deduction (Form 7206)",
        seHealthQuestion,
        "seHealthInsurance",
        seHealthInsuranceProbePatch(seOwner, seHealthProbeCents),
        spouseOnlySe ? { owner: "spouse" } : undefined,
      );
    }
  }

  const hasBusinessHomeOffice =
    input.scheduleCBusinesses?.some((b) => (joint || b.owner !== "spouse") && (b.homeOfficeCents ?? 0) > 0) ?? false;
  const homeOfficeClaimed = (result.federal.individualBreaks?.form8829?.deductionCents ?? 0) > 0;
  if (result.federal.scheduleCNetProfitCents > 0 && input.homeOffice === undefined && !hasBusinessHomeOffice && !homeOfficeClaimed) {
    const homeOfficeQuestion = spouseOnlyHomeOffice
      ? 'Did your spouse use part of your home regularly and exclusively for their Schedule C business? Set homeOffice.owner to "spouse" so the deduction uses your spouse\'s Schedule C profit.'
      : "Did you use part of your home regularly and exclusively for your Schedule C business?";
    addSimulated(
      "home_office",
      "Home Office Deduction (Form 8829)",
      homeOfficeQuestion,
      "homeOffice",
      homeOfficeProbePatch(spouseOnlyHomeOffice),
      spouseOnlyHomeOffice ? { owner: "spouse" } : undefined,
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
      const primaryQcdCents = Math.min(primaryIraCents, yearParams.qcdAnnualCapCents);
      const spouseQcdCents = Math.min(spouseIraCents, yearParams.qcdAnnualCapCents);
      if (primaryQcdCents > 0 || spouseQcdCents > 0) {
        const primaryConfirm70 = primaryEligible && primaryIraCents > 0 && input.primaryAge === 70;
        const spouseConfirm70 = spouseEligible && spouseIraCents > 0 && input.spouseAge === 70;
        const confirmFields = [
          ...(primaryConfirm70 ? ["qcd.primary.age70HalfOrOlder: true"] : []),
          ...(spouseConfirm70 ? ["qcd.spouse.age70HalfOrOlder: true"] : []),
        ];
        const qcdQuestion =
          confirmFields.length > 0
            ? `Did you transfer any of your traditional IRA distributions directly to a qualified charity (age 70.5 or older on the distribution date)? Because age is 70, also set ${confirmFields.join(" and ")} alongside the distribution amount.`
            : "Did you transfer any of your traditional IRA distributions directly to a qualified charity (age 70.5 or older on the distribution date)?";
        addSimulated(
          "qcd",
          "Qualified Charitable Distribution (QCD)",
          qcdQuestion,
          "qcd",
          qcdProbePatch({ primaryCents: primaryQcdCents, spouseCents: spouseQcdCents, primaryConfirm70, spouseConfirm70 }),
        );
      }
    }
  }

  const f5695 = yearParams.form5695;
  if (input.form5695 === undefined && taxLimitCents > 0 && (f5695.partIPropertyActive || f5695.partIIActive)) {
    const form5695ClaimFields = [
      ...(f5695.partIPropertyActive ? ["solarElectricCostCents"] : []),
      ...(f5695.partIIActive ? ["insulationAndAirSealingCostCents", "heatPumpCostCents"] : []),
    ];
    addSimulated(
      "residential_energy_credits",
      "Residential Energy Credits (Form 5695)",
      "Did you install qualifying solar, battery storage, heat pump, insulation, window, or other home energy improvements this year?",
      "form5695",
      form5695ProbePatch(f5695.partIPropertyActive, taxLimitCents),
      { claimFields: form5695ClaimFields },
    );
  }
}
