import type { EngineWarning } from "./core/engine-warning.js";
import { resolveForm2555MagiContext, resolveTerritoryExclusionMagiContext } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { excessSocialSecurityCredit } from "./credits.js";
import { calculateDependentCredits } from "./dependent-credits.js";
import { disabilityPensionEarnedIncomeCents } from "./disability-retirement.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { calculateForm5695PartII, combineForm5695 } from "./form-5695.js";
import { evaluateEducationAndEicCredits } from "./household-credits.js";
import { individualBreakAmounts } from "./individual-breaks.js";
import { calculateSaversCredit, saversCreditWarnings } from "./individual-credits.js";
import { coordinateSchedule8812WorksheetB } from "./schedule-8812-worksheet-b.js";
import { calculateScheduleR } from "./schedule-r.js";

export function calculateFederalHouseholdCredits(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  values: {
    agiCents: number;
    wagesCents: number;
    taxAfterForeignCreditCents: number;
    childAndDependentCareCreditCents: number;
    foreignTaxCreditRequiresForm1116: boolean;
    additionalMedicareWageTaxCents: number;
    additionalMedicareSeTaxCents: number;
    ficaAdditionalMedicareWithheldCents: number;
    nontaxableSocialSecurityCents: number;
    eicScheduleEInvestmentIncomeCents?: number;
  },
) {
  const { line } = math;
  const { taxableInterestCents, taxExemptInterestCents, ordinaryDividendsCents, scheduleD } = sources;
  const scheduleCNetProfitCents = sources.seEarnings.totalProfitCents;
  const deductibleHalfSeTaxCents = sources.seEarnings.totalDeductibleHalfSeTaxCents;
  const {
    agiCents,
    wagesCents,
    taxAfterForeignCreditCents,
    childAndDependentCareCreditCents,
    foreignTaxCreditRequiresForm1116,
    additionalMedicareWageTaxCents,
    additionalMedicareSeTaxCents,
    ficaAdditionalMedicareWithheldCents,
    nontaxableSocialSecurityCents,
    eicScheduleEInvestmentIncomeCents,
  } = values;
  const warnings: ReturnType<typeof evaluateEducationAndEicCredits>["warnings"] = [];
  const taxAfterCareCreditCents = sumSafeCents([taxAfterForeignCreditCents, -childAndDependentCareCreditCents]);
  const hhCredits = evaluateEducationAndEicCredits(
    input,
    params,
    taxAfterCareCreditCents,
    {
      agiCents,
      wagesCents,
      taxableInterestCents,
      taxExemptInterestCents,
      ordinaryDividendsCents,
      scheduleD,
      scheduleCNetProfitCents,
      deductibleHalfSeTaxCents,
      disabilityPensionEarnedIncomeCents: disabilityPensionEarnedIncomeCents(input, params, math),
      scheduleEInvestmentIncomeCents: eicScheduleEInvestmentIncomeCents,
    },
    math,
  );
  const { form8863, educationNonrefundableCreditCents, educationRefundableCreditCents, earnedIncomeCredit, earnedIncomeCreditCents } =
    hhCredits;
  warnings.push(...hhCredits.warnings);
  const taxAfterEducationCreditCents = sumSafeCents([taxAfterCareCreditCents, -educationNonrefundableCreditCents]);
  const saversInput = input.saversCredit && {
    primary: {
      ...input.saversCredit.primary,
      ineligible:
        input.saversCredit.primary.ineligible ||
        input.primaryClaimable === true ||
        (input.primaryAge !== undefined && input.primaryAge < 18),
    },
    ...(input.saversCredit.spouse && {
      spouse: {
        ...input.saversCredit.spouse,
        ineligible:
          input.saversCredit.spouse.ineligible || input.spouseClaimable === true || (input.spouseAge !== undefined && input.spouseAge < 18),
      },
    }),
  };
  const scheduleR = calculateScheduleR(input, params, math, {
    agiCents,
    nontaxableSocialSecurityCents,
    taxLimitCents: taxAfterEducationCreditCents,
  });
  const scheduleRCreditCents = scheduleR?.creditCents ?? 0;
  const taxAfterScheduleRCents = sumSafeCents([taxAfterEducationCreditCents, -scheduleRCreditCents]);
  const territoryAddBackCents = resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents;
  const section911MagiCents = sumSafeCents([
    agiCents,
    resolveForm2555MagiContext(input, math).totalSection911AddBackCents,
    territoryAddBackCents,
  ]);
  const saversCredit = calculateSaversCredit(saversInput, params, section911MagiCents, taxAfterScheduleRCents, math);
  warnings.push(...saversCreditWarnings(saversCredit));
  const saversCreditCents = saversCredit?.creditCents ?? 0;
  const taxAfterSaversCreditCents = sumSafeCents([taxAfterScheduleRCents, -saversCreditCents]);
  const form5695PartIIEval = calculateForm5695PartII(input.form5695, params, taxAfterSaversCreditCents, math);
  if (form5695PartIIEval) warnings.push(...form5695PartIIEval.warnings);
  const form5695PartIICreditCents = form5695PartIIEval?.result.creditCents ?? 0;
  const taxAfterForm5695PartIICents = sumSafeCents([taxAfterSaversCreditCents, -form5695PartIICreditCents]);
  const socialSecurity = excessSocialSecurityCredit(input.w2s, params);
  const excessSocialSecurityCreditCents = line(socialSecurity.creditCents);
  for (const owner of socialSecurity.owners) {
    if (owner.employerCount < 2 || owner.employerOvercollectionCents === 0) continue;
    warnings.push({
      code: "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY",
      message: `For the ${owner.owner} filer, ${formatUsd(owner.employerOvercollectionCents)} in Social Security overwithholding must be refunded by the employers that exceeded the annual limit. Schedule 3 excludes this amount.`,
      target: { section: "review-group-w2s" },
    });
  }
  const dependentCreditInputs = {
    agiCents,
    taxAfterForeignCreditCents: taxAfterForm5695PartIICents,
    foreignTaxCreditRequiresForm1116,
    wagesCents,
    scheduleCNetProfitCents,
    deductibleHalfSeTaxCents,
    disabilityPensionEarnedIncomeCents: disabilityPensionEarnedIncomeCents(input, params, math),
    earnedIncomeCreditCents,
    excessSocialSecurityCreditCents,
    additionalMedicareWageTaxCents,
    additionalMedicareSeTaxCents,
    ficaAdditionalMedicareWithheldCents,
  };
  const { dependentCredits, coordinatedDependentCreditInputs, form8396Eval, adoptionCredit, form5695PartIEval } =
    coordinateSchedule8812WorksheetB(input, params, math, dependentCreditInputs, {
      form8396CurrentYear: sources.form8396CurrentYear,
      section911MagiCents,
      taxAfterForm5695PartIICents,
    });
  if (dependentCredits.warnings) warnings.push(...dependentCredits.warnings);
  const { childTaxCreditAndOdcCents, additionalChildTaxCreditCents } = dependentCredits;
  if (form8396Eval) warnings.push(...form8396Eval.warnings);
  const form8396 = form8396Eval?.result;
  const mortgageInterestCreditCents = form8396?.creditCents ?? 0;
  const { adoptionNonrefundableCreditCents, adoptionRefundableCreditCents } = individualBreakAmounts({ adoptionCredit });
  if (form5695PartIEval) warnings.push(...form5695PartIEval.warnings);
  warnings.push(
    ...schedule3aAdvisory(input.taxYear, {
      earnedIncomeCreditCents,
      additionalChildTaxCreditCents,
      educationRefundableCreditCents,
      adoptionRefundableCreditCents,
    }),
  );
  const form5695 = combineForm5695(form5695PartIEval?.result, form5695PartIIEval?.result);
  return {
    form8863,
    educationNonrefundableCreditCents,
    educationRefundableCreditCents,
    earnedIncomeCredit,
    earnedIncomeCreditCents,
    saversCredit,
    saversCreditCents,
    scheduleR,
    scheduleRCreditCents,
    taxAfterSaversCreditCents,
    excessSocialSecurityCreditCents,
    underSixCreditBaseCents: coloradoCreditBase(input, params, math, coordinatedDependentCreditInputs),
    dependentCredits,
    childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents,
    adoptionCredit,
    adoptionNonrefundableCreditCents,
    adoptionRefundableCreditCents,
    form5695,
    form5695PartIICreditCents,
    form8396,
    mortgageInterestCreditCents,
    warnings,
  };
}

function coloradoCreditBase(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  amounts: Parameters<typeof calculateDependentCredits>[3],
): number {
  const facts = input.federalDependentCredits;
  if (!facts || input.taxYear > 2023 || (input.state !== "CO" && !input.partYearStates?.some((s) => s.state === "CO"))) return 0;
  const dependents = facts.dependents?.filter(
    (dep) =>
      dep.qualifyingChildUnder17 === true &&
      (dep.age ?? (dep.eicDetails?.birthYear === undefined ? 17 : input.taxYear - dep.eicDetails.birthYear)) < 6 &&
      dep.meetsCitizenshipRequirement === true &&
      (dep.tin === "work_ssn" || dep.tin === "other_timely_tin"),
  );
  if (!dependents?.length) return 0;
  const worksheet = calculateDependentCredits(
    { ...input, federalDependentCredits: { ...facts, dependents: dependents.map((dep) => ({ ...dep, tin: "work_ssn" as const })) } },
    params,
    math,
    amounts,
  );
  return sumSafeCents([worksheet.childTaxCreditAndOdcCents, worksheet.additionalChildTaxCreditCents]);
}

const SCHEDULE_3A_FIRST_TAX_YEAR = 2026;

interface RefundableCreditLines {
  earnedIncomeCreditCents: number;
  additionalChildTaxCreditCents: number;
  educationRefundableCreditCents: number;
  adoptionRefundableCreditCents: number;
}

function schedule3aAdvisory(taxYear: number, credits: RefundableCreditLines): EngineWarning[] {
  if (taxYear < SCHEDULE_3A_FIRST_TAX_YEAR) return [];
  const lines = [
    ["27a", "earned income credit", credits.earnedIncomeCreditCents],
    ["28", "additional child tax credit", credits.additionalChildTaxCreditCents],
    ["29", "American opportunity credit", credits.educationRefundableCreditCents],
    ["30", "refundable adoption credit", credits.adoptionRefundableCreditCents],
  ] as const;
  const claimed = lines.filter(([, , cents]) => cents > 0);
  if (claimed.length === 0) return [];
  const list = claimed.map(([line, label]) => `line ${line} (${label})`).join(", ");
  return [
    {
      code: "SCHEDULE_3A_PUBLIC_BENEFIT_ELIGIBILITY",
      message: `This ${taxYear} return claims refundable credits on Form 1040 ${list}. Attach ${taxYear} Schedule 3-A (Federal Public Benefit eligibility) once the IRS finalizes it.`,
    },
  ];
}
