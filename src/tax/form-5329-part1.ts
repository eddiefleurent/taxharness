import type { EngineWarning } from "./core/engine-warning.js";
import { checkForm5329DateGate, isSimpleIraDistribution, nonRollover1099RGrossCents } from "./core/form-1099r-helpers.js";
import type { LineMath } from "./core/line-math.js";
import { expectDefined, formatUsd, sumSafeCents } from "./core/money.js";
import type { Form5329YearParams } from "./core/params.js";
import type { Form1099R, Form5329ExceptionCode } from "./core/schemas.js";
import type {
  DisasterShare,
  Form5329DisasterLine,
  Form5329FormBreakdown,
  Form5329IncomeExclusions,
  Form5329PartOneOwnerResult,
} from "./form-5329-types.js";
import {
  type Form8606Result,
  isCoveredTraditionalDistribution,
  isEarlyDistribution,
  isIraDistribution,
  taxableAmountFor1099R,
} from "./form-8606.js";

export function evaluateOwnerPartOne(
  owner: "primary" | "spouse",
  ownerForms: readonly Form1099R[],
  form8606: Form8606Result | undefined,
  yearParams: Form5329YearParams,
  math: LineMath,
  recipientAge: number | undefined,
  warnings: EngineWarning[],
  exclusions?: Form5329IncomeExclusions,
): Form5329PartOneOwnerResult {
  const { line, applyRationalRate } = math;
  const ownerPrefix = owner === "spouse" ? "Spouse 1099-R" : "1099-R";
  const tenParts: number[] = [];
  const simpleParts: number[] = [];
  const excludedParts: number[] = [];
  const usedCodes = new Set<Form5329ExceptionCode>();
  const byFormId: Record<string, Form5329FormBreakdown> = {};
  const disasterLines: Form5329DisasterLine[] = [];
  let hasUncodedException = false;
  let disasterDeferredIncomeCents = 0;
  let disasterDeferredIraIncomeCents = 0;
  let disasterDistributionCents = 0;
  const homebuyerPriorMax = ownerForms.reduce((maxPrior, form) => {
    if (
      form.isRothConversion ||
      form.qualifiedDisasterRecoveryDistribution ||
      !isEarlyDistribution(form, recipientAge) ||
      form.earlyDistributionExceptionCode !== "09" ||
      !isIraDistribution(form)
    ) {
      return maxPrior;
    }
    return Math.max(maxPrior, line(form.priorHomebuyerExclusionUsedCents ?? 0));
  }, 0);
  const birthAdoptionChildren = ownerForms.reduce((maxChildren, form) => {
    if (
      form.isRothConversion ||
      form.qualifiedDisasterRecoveryDistribution ||
      !isEarlyDistribution(form, recipientAge) ||
      form.earlyDistributionExceptionCode !== "19"
    ) {
      return maxChildren;
    }
    return Math.max(maxChildren, form.birthOrAdoptionChildCount ?? 1);
  }, 1);
  let emergencyUsedThisYear = 0;
  let emergencyDistributionCount = 0;
  let ltcUsedThisYear = 0;
  const disasterUsedByKey = new Map<string, number>();

  const reportedTaxableForForm = (form: Form1099R): number => {
    if (form8606 && isCoveredTraditionalDistribution(form)) {
      if (form8606.traditionalIraDistributionsCents <= 0) return 0;
      const gross = BigInt(form8606.traditionalIraDistributionsCents);
      const clampedGross = BigInt(Math.min(nonRollover1099RGrossCents(form), form8606.traditionalIraDistributionsCents));
      return applyRationalRate(form8606.taxableTraditionalIraDistributionsCents, clampedGross, gross);
    }
    return line(taxableAmountFor1099R(form));
  };
  const taxableForForm = (form: Form1099R): number =>
    Math.max(0, sumSafeCents([reportedTaxableForForm(form), -(exclusions?.excludedByForm.get(form) ?? 0)]));
  let iraIncomeLeftCents = exclusions?.iraIncomeAfterQcdCents;
  const qualifiedDisasterIncome = ({ form, taxableCents, paidCents, costCents, qualifiedCents }: DisasterShare): number => {
    if (!isIraDistribution(form)) return Math.max(0, sumSafeCents([qualifiedCents, -costCents]));
    if (!form8606 || !isCoveredTraditionalDistribution(form)) return Math.min(taxableCents, qualifiedCents);
    return paidCents > 0 ? applyRationalRate(taxableCents, BigInt(qualifiedCents), BigInt(paidCents)) : 0;
  };

  const preallocatedExclusion = new Map<number, number>();
  const allocateDeterministic = (
    targetCode: "09" | "19" | "22",
    totalCapCents: number,
    perFormCap: (form: Form1099R, formTaxable: number) => number,
    requireIra: boolean,
  ): void => {
    const candidates: Array<{ index: number; isSimple: boolean; id: string; eligible: number }> = [];
    for (let index = 0; index < ownerForms.length; index += 1) {
      const form = ownerForms[index];
      if (
        !form ||
        form.isRothConversion ||
        form.qualifiedDisasterRecoveryDistribution ||
        !isEarlyDistribution(form, recipientAge) ||
        form.earlyDistributionExceptionCode !== targetCode
      ) {
        continue;
      }
      if (requireIra && !isIraDistribution(form)) continue;
      const formTaxable = taxableForForm(form);
      candidates.push({
        index,
        isSimple: isSimpleIraDistribution(form),
        id: form.id,
        eligible: Math.min(formTaxable, perFormCap(form, formTaxable)),
      });
    }
    candidates.sort(
      (a, b) => Number(b.isSimple) - Number(a.isSimple) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || b.eligible - a.eligible,
    );
    let remaining = Math.max(0, totalCapCents);
    for (const item of candidates) {
      const allocated = Math.min(item.eligible, remaining);
      preallocatedExclusion.set(item.index, allocated);
      remaining = sumSafeCents([remaining, -allocated]);
    }
  };
  allocateDeterministic(
    "09",
    Math.max(0, sumSafeCents([yearParams.firstTimeHomebuyerLifetimeCapCents, -homebuyerPriorMax])),
    (_form, formTaxable) => formTaxable,
    true,
  );
  allocateDeterministic(
    "19",
    yearParams.birthOrAdoptionPerChildCapCents * birthAdoptionChildren,
    (_form, formTaxable) => formTaxable,
    false,
  );
  if (yearParams.domesticAbuseCapCents > 0) {
    allocateDeterministic(
      "22",
      yearParams.domesticAbuseCapCents,
      (form) =>
        form.vestedPlanBalanceCents !== undefined
          ? applyRationalRate(line(form.vestedPlanBalanceCents), 1n, 2n)
          : yearParams.domesticAbuseCapCents,
      false,
    );
  }

  const disasterShares = new Map<number, DisasterShare>();
  for (const [index, form] of ownerForms.entries()) {
    if (form.isRothConversion || !form.qualifiedDisasterRecoveryDistribution) continue;
    let taxableCents = taxableForForm(form);
    if (isIraDistribution(form) && iraIncomeLeftCents !== undefined) {
      taxableCents = Math.min(taxableCents, iraIncomeLeftCents);
      iraIncomeLeftCents = sumSafeCents([iraIncomeLeftCents, -taxableCents]);
    }
    const outsideIncomeCents = sumSafeCents([reportedTaxableForForm(form), -taxableCents]);
    const paidCents = sumSafeCents([line(nonRollover1099RGrossCents(form)), -outsideIncomeCents]);
    const early = isEarlyDistribution(form, recipientAge);
    const costCents = sumSafeCents([paidCents, -taxableCents]);
    disasterShares.set(index, { form, taxableCents, outsideIncomeCents, paidCents, costCents, early, qualifiedCents: paidCents });
  }
  const leastCostFirst = [...disasterShares.values()].sort(
    (a, b) =>
      a.costCents - b.costCents ||
      b.paidCents - a.paidCents ||
      Number(b.early) - Number(a.early) ||
      Number(isSimpleIraDistribution(b.form)) - Number(isSimpleIraDistribution(a.form)),
  );
  for (const share of leastCostFirst) {
    const key = share.form.disasterId ?? "default";
    const usedThisYear = disasterUsedByKey.get(key) ?? 0;
    const used = sumSafeCents([line(share.form.priorDisasterExclusionUsedCents ?? 0), usedThisYear]);
    share.qualifiedCents = Math.min(share.qualifiedCents, Math.max(0, sumSafeCents([yearParams.disasterPerEventCapCents, -used])));
    disasterUsedByKey.set(key, sumSafeCents([usedThisYear, share.qualifiedCents]));
  }

  const hasDisasterElectOut = leastCostFirst.some(({ form }) => form.electOutOfThreeYearDisasterSpread);
  if (hasDisasterElectOut && leastCostFirst.some(({ form }) => !form.electOutOfThreeYearDisasterSpread)) {
    warnings.push({
      code: "FORM_5329_DISASTER_MIXED_ELECT_OUT",
      message: `${ownerPrefix}: mixed 3-year disaster spread elections across Form 1099-R records were unified to elect out across all qualified disaster distributions on Form 8915-F.`,
    });
  }

  for (let formIndex = 0; formIndex < ownerForms.length; formIndex += 1) {
    const form = ownerForms[formIndex];
    if (!form) continue;
    if (form.isRothConversion) continue;
    const isSimple = isSimpleIraDistribution(form);
    const isIra = isIraDistribution(form);
    const early = isEarlyDistribution(form, recipientAge);

    const share = disasterShares.get(formIndex);
    if (share) {
      const { taxableCents: formTaxable, outsideIncomeCents, paidCents, qualifiedCents } = share;
      const eligible = qualifiedDisasterIncome(share);
      let formDeferred = 0;
      if (qualifiedCents > 0) {
        disasterDistributionCents = sumSafeCents([disasterDistributionCents, qualifiedCents]);
        if (eligible > 0 && !hasDisasterElectOut) {
          const currentYearTaxable = applyRationalRate(eligible, 1n, 3n);
          formDeferred = sumSafeCents([eligible, -currentYearTaxable]);
          disasterDeferredIncomeCents = sumSafeCents([disasterDeferredIncomeCents, formDeferred]);
          if (isIra) disasterDeferredIraIncomeCents = sumSafeCents([disasterDeferredIraIncomeCents, formDeferred]);
          warnings.push({
            code: "FORM_5329_DISASTER_THREE_YEAR_SPREAD",
            message: `${ownerPrefix} (${form.payer}): qualified disaster recovery distribution spread ${formatUsd(formDeferred)} of taxable income to the next two tax years on Form 8915-F.`,
          });
        }
        warnings.push({
          code: "FORM_5329_DISASTER_FORM_8915F",
          message: `${ownerPrefix} (${form.payer}): qualified disaster recovery distribution of ${formatUsd(qualifiedCents)} is reported on Form 8915-F, not Form 5329 line 2.`,
        });
      }
      const excessTaxable = Math.max(0, sumSafeCents([formTaxable, -eligible]));
      const subjectToTax = early ? excessTaxable : 0;
      const formPenalty = isSimple ? applyRationalRate(subjectToTax, 1n, 4n) : applyRationalRate(subjectToTax, 1n, 10n);
      if (eligible > 0 || subjectToTax > 0) {
        (isSimple ? simpleParts : tenParts).push(subjectToTax);
        byFormId[form.id] = {
          formId: form.id,
          earlyTaxableCents: sumSafeCents([formTaxable, outsideIncomeCents]),
          excludedCents: eligible,
          subjectToTaxCents: subjectToTax,
          penaltyCents: formPenalty,
          disasterDeferredIncomeCents: formDeferred,
        };
      }
      disasterLines.push({
        paidCents: sumSafeCents([paidCents, outsideIncomeCents]),
        qualifiedCents,
        qualifiedTaxableCents: eligible,
        excessTaxableCents: excessTaxable,
        deferredCents: formDeferred,
      });
      continue;
    }

    if (!early) continue;
    const formTaxable = taxableForForm(form);
    let excluded = 0;
    const code = form.earlyDistributionExceptionCode;

    if (code) {
      if (code === "01") {
        if (isIra) {
          warnings.push({
            code: "FORM_5329_CODE_01_EMPLOYER_PLAN_ONLY",
            message: `${ownerPrefix} (${form.payer}): exception code 01 (Rule of 55 / public safety) applies only to employer retirement plans, not IRAs.`,
          });
        } else if (form.isPublicSafetyEmployee) {
          if (recipientAge !== undefined && recipientAge >= 50) excluded = formTaxable;
          else if ((form.publicSafetyYearsOfService ?? 0) >= 25) {
            if (checkForm5329DateGate("01", form.distributionDate, yearParams, ownerPrefix, warnings)) excluded = formTaxable;
          } else if (recipientAge === undefined) excluded = formTaxable;
          else {
            warnings.push({
              code: "FORM_5329_CODE_01_PUBLIC_SAFETY_INELIGIBLE",
              message: `${ownerPrefix} (${form.payer}): public safety exception (code 01) requires age 50+ or 25+ years of service.`,
            });
          }
        } else if (recipientAge === undefined || recipientAge >= 55) {
          excluded = formTaxable;
        } else {
          warnings.push({
            code: "FORM_5329_CODE_01_AGE_INELIGIBLE",
            message: `${ownerPrefix} (${form.payer}): Rule of 55 exception (code 01) requires separation from service at age 55 or older.`,
          });
        }
      } else if (code === "02" || code === "11" || code === "21") {
        excluded = formTaxable;
      } else if (code === "20") {
        if (checkForm5329DateGate("20", form.distributionDate, yearParams, ownerPrefix, warnings)) excluded = formTaxable;
      } else if (code === "06") {
        if (isIra)
          warnings.push({
            code: "FORM_5329_CODE_06_EMPLOYER_PLAN_ONLY",
            message: `${ownerPrefix} (${form.payer}): QDRO exception (code 06) applies only to qualified employer plans, not IRAs.`,
          });
        else excluded = formTaxable;
      } else if (code === "09") {
        if (!isIra)
          warnings.push({
            code: "FORM_5329_CODE_09_IRA_ONLY",
            message: `${ownerPrefix} (${form.payer}): first-time homebuyer exception (code 09) applies only to IRAs.`,
          });
        else excluded = expectDefined(preallocatedExclusion.get(formIndex));
      } else if (code === "19") {
        excluded = expectDefined(preallocatedExclusion.get(formIndex));
      } else if (code === "22") {
        if (yearParams.domesticAbuseCapCents <= 0) {
          warnings.push({
            code: "FORM_5329_CODE_22_YEAR_INELIGIBLE",
            message: `${ownerPrefix} (${form.payer}): domestic abuse victim exception (code 22) applies to distributions made in 2024 or later.`,
          });
        } else excluded = expectDefined(preallocatedExclusion.get(formIndex));
      } else if (code === "23") {
        if (yearParams.emergencyPersonalExpenseCapCents <= 0) {
          warnings.push({
            code: "FORM_5329_CODE_23_YEAR_INELIGIBLE",
            message: `${ownerPrefix} (${form.payer}): emergency personal expense exception (code 23) applies to distributions made in 2024 or later.`,
          });
        } else {
          emergencyDistributionCount += 1;
          if (emergencyDistributionCount > 1) {
            warnings.push({
              code: "FORM_5329_CODE_23_ONE_PER_YEAR",
              message: `${ownerPrefix} (${form.payer}): only one emergency personal expense distribution may be treated as an exception per calendar year.`,
            });
          } else {
            const vestedLimit =
              form.vestedPlanBalanceCents !== undefined
                ? Math.max(0, sumSafeCents([line(form.vestedPlanBalanceCents), -yearParams.emergencyPersonalExpenseCapCents]))
                : yearParams.emergencyPersonalExpenseCapCents;
            const annualCap = Math.min(yearParams.emergencyPersonalExpenseCapCents, vestedLimit);
            const remaining = Math.max(0, sumSafeCents([annualCap, -emergencyUsedThisYear]));
            excluded = Math.min(formTaxable, remaining);
            emergencyUsedThisYear = sumSafeCents([emergencyUsedThisYear, excluded]);
          }
        }
      } else if (code === "24") {
        if (yearParams.longTermCareAnnualCapCents <= 0) {
          warnings.push({
            code: "FORM_5329_CODE_24_YEAR_INELIGIBLE",
            message: `${ownerPrefix} (${form.payer}): qualified long-term care exception (code 24) applies to distributions made after December 29, 2025.`,
          });
        } else if (checkForm5329DateGate("24", form.distributionDate, yearParams, ownerPrefix, warnings)) {
          if (isIra) {
            warnings.push({
              code: "FORM_5329_CODE_24_EMPLOYER_PLAN_ONLY",
              message: `${ownerPrefix} (${form.payer}): qualified long-term care exception (code 24) applies only to employer retirement plans, not IRAs.`,
            });
          } else {
            const annualRemaining = Math.max(0, sumSafeCents([yearParams.longTermCareAnnualCapCents, -ltcUsedThisYear]));
            const vestedLimit =
              form.vestedPlanBalanceCents !== undefined ? applyRationalRate(line(form.vestedPlanBalanceCents), 1n, 10n) : annualRemaining;
            const premiumLimit =
              form.longTermCarePremiumsPaidCents !== undefined ? line(form.longTermCarePremiumsPaidCents) : annualRemaining;
            const cap = Math.min(annualRemaining, vestedLimit, premiumLimit);
            excluded = Math.min(formTaxable, cap);
            ltcUsedThisYear = sumSafeCents([ltcUsedThisYear, excluded]);
          }
        }
      }
      if (excluded > 0) usedCodes.add(code);
    } else if (form.earlyDistributionException) {
      excluded = formTaxable;
      if (excluded > 0) hasUncodedException = true;
    }

    const subjectToTax = Math.max(0, sumSafeCents([formTaxable, -excluded]));
    excludedParts.push(excluded);
    (isSimple ? simpleParts : tenParts).push(subjectToTax);
    const formPenalty = isSimple ? applyRationalRate(subjectToTax, 1n, 4n) : applyRationalRate(subjectToTax, 1n, 10n);
    byFormId[form.id] = {
      formId: form.id,
      earlyTaxableCents: formTaxable,
      excludedCents: excluded,
      subjectToTaxCents: subjectToTax,
      penaltyCents: formPenalty,
      ...(code && excluded > 0 ? { exceptionCode: code } : {}),
      disasterDeferredIncomeCents: 0,
    };
  }

  const tenPercentBaseCents = line(sumSafeCents(tenParts));
  const twentyFivePercentBaseCents = line(sumSafeCents(simpleParts));
  const line2ExcludedAmountCents = line(sumSafeCents(excludedParts));
  const line3SubjectToTaxCents = sumSafeCents([tenPercentBaseCents, twentyFivePercentBaseCents]);
  const line1EarlyDistributionsCents = sumSafeCents([line3SubjectToTaxCents, line2ExcludedAmountCents]);
  const line4AdditionalTaxCents = sumSafeCents([
    applyRationalRate(tenPercentBaseCents, 1n, 10n),
    applyRationalRate(twentyFivePercentBaseCents, 1n, 4n),
  ]);
  const line2ExceptionCode =
    !hasUncodedException && usedCodes.size === 1 ? [...usedCodes][0] : !hasUncodedException && usedCodes.size > 1 ? "99" : undefined;

  return {
    line1EarlyDistributionsCents,
    line2ExcludedAmountCents,
    ...(line2ExceptionCode && { line2ExceptionCode }),
    line3SubjectToTaxCents,
    line4AdditionalTaxCents,
    tenPercentBaseCents,
    twentyFivePercentBaseCents,
    hasActivity: line1EarlyDistributionsCents > 0 || line4AdditionalTaxCents > 0,
    hasUncodedException,
    disasterDeferredIncomeCents,
    disasterDeferredIraIncomeCents,
    disasterDistributionCents,
    byFormId,
    disasterLines,
  };
}
