import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { businessInvestorParamsFor, type ReturnTaxParams } from "./core/params.js";
import type { Form982Input } from "./core/schemas.js";

type Form982AppliedExclusion = "title11" | "insolvency" | "principal_residence" | "student_loan_death_disability" | "none";

interface Form982AttributeReductions {
  nolReductionCents: number;
  generalBusinessCreditReductionCents: number;
  minimumTaxCreditReductionCents: number;
  capitalLossCarryoverReductionCents: number;
  basisReductionCents: number;
  principalResidenceBasisReductionCents: number;
  passiveActivityLossReductionCents: number;
  foreignTaxCreditReductionCents: number;
  totalReportedReductionCents: number;
}

export interface Form982Result {
  canceledDebtCents: number;
  liabilitiesBeforeDischargeCents: number;
  assetsFmvBeforeDischargeCents: number;
  insolvencyAmountCents: number;
  title11Bankruptcy: boolean;
  insolvency: boolean;
  qualifiedFarmIndebtedness: boolean;
  qualifiedRealPropertyBusiness: boolean;
  qualifiedPrincipalResidence: boolean;
  studentLoanDeathOrDisability: boolean;
  appliedExclusion: Form982AppliedExclusion;
  principalResidenceCapCents: number;
  electBasisReductionFirst: boolean;
  excludedCanceledDebtCents: number;
  taxableCanceledDebtCents: number;
  requiredAttributeReductionCents: number;
  attributeReductions: Form982AttributeReductions;
}

interface Form982Evaluation {
  result: Form982Result;
  warnings: EngineWarning[];
}

export function calculateForm982(input: Form982Input | undefined, params: ReturnTaxParams, math: LineMath): Form982Evaluation | undefined {
  if (!input) return undefined;
  const canceledDebtCents = math.line(input.canceledDebtCents);
  if (canceledDebtCents <= 0) return undefined;

  const liabilitiesBeforeDischargeCents = math.line(input.liabilitiesBeforeDischargeCents);
  const assetsFmvBeforeDischargeCents = math.line(input.assetsFmvBeforeDischargeCents);
  const insolvencyAmountCents = Math.max(0, sumSafeCents([liabilitiesBeforeDischargeCents, -assetsFmvBeforeDischargeCents]));
  const principalResidenceParams = businessInvestorParamsFor(params.taxYear).form982PrincipalResidence;
  const principalResidenceCapCents = principalResidenceParams.capCents[params.filingStatus];

  let appliedExclusion: Form982AppliedExclusion = "none";
  let excludedCanceledDebtCents = 0;
  if (input.studentLoanDeathOrDisability) {
    appliedExclusion = "student_loan_death_disability";
    excludedCanceledDebtCents = canceledDebtCents;
  } else if (input.title11Bankruptcy) {
    appliedExclusion = "title11";
    excludedCanceledDebtCents = canceledDebtCents;
  } else if (input.qualifiedPrincipalResidence && principalResidenceParams.eligible) {
    appliedExclusion = "principal_residence";
    excludedCanceledDebtCents = Math.min(canceledDebtCents, principalResidenceCapCents);
  } else if (input.insolvency && insolvencyAmountCents > 0) {
    appliedExclusion = "insolvency";
    excludedCanceledDebtCents = Math.min(canceledDebtCents, insolvencyAmountCents);
  }
  const taxableCanceledDebtCents = sumSafeCents([canceledDebtCents, -excludedCanceledDebtCents]);

  const nolReductionCents = math.line(input.nolReductionCents);
  const generalBusinessCreditReductionCents = math.line(input.generalBusinessCreditReductionCents);
  const minimumTaxCreditReductionCents = math.line(input.minimumTaxCreditReductionCents);
  const capitalLossCarryoverReductionCents = math.line(input.capitalLossCarryoverReductionCents);
  const basisReductionCents = math.line(input.basisReductionCents);
  const principalResidenceBasisReductionCents = math.line(input.principalResidenceBasisReductionCents);
  const passiveActivityLossReductionCents = math.line(input.passiveActivityLossReductionCents);
  const foreignTaxCreditReductionCents = math.line(input.foreignTaxCreditReductionCents);
  const totalReportedReductionCents = sumSafeCents([
    nolReductionCents,
    generalBusinessCreditReductionCents,
    minimumTaxCreditReductionCents,
    capitalLossCarryoverReductionCents,
    basisReductionCents,
    principalResidenceBasisReductionCents,
    passiveActivityLossReductionCents,
    foreignTaxCreditReductionCents,
  ]);

  const warnings: EngineWarning[] = [];
  if (input.qualifiedPrincipalResidence && !principalResidenceParams.eligible) {
    warnings.push({
      code: "FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026",
      message: `Qualified principal residence indebtedness exclusion (IRC 108(a)(1)(E)) expired after 2025 and does not apply for tax year ${params.taxYear}; Form 982 box 1e is not applied.`,
    });
  }
  if (input.qualifiedFarmIndebtedness || input.qualifiedRealPropertyBusiness) {
    const unsupported: string[] = [];
    if (input.qualifiedFarmIndebtedness) unsupported.push("qualified farm indebtedness (IRC 108(g), box 1c)");
    if (input.qualifiedRealPropertyBusiness) unsupported.push("qualified real property business indebtedness (IRC 108(c), box 1d)");
    warnings.push({
      code: "FORM_982_UNSUPPORTED_EXCLUSION",
      message: `Form 982 ${unsupported.join(" and ")} is not modeled; the exclusion is not applied and must be prepared outside TaxHarness.`,
    });
  }
  const requiredAttributeReductionCents = appliedExclusion === "student_loan_death_disability" ? 0 : excludedCanceledDebtCents;
  if (appliedExclusion === "student_loan_death_disability") {
    warnings.push({
      code: "FORM_982_STUDENT_LOAN_DEATH_DISABILITY_EXCLUDED",
      message: `Excluded ${formatUsd(excludedCanceledDebtCents)} of student loan debt discharged due to death or total and permanent disability under IRC 108(f)(5) with no tax attribute reduction required.`,
    });
  }
  const missingRequiredReduction =
    appliedExclusion === "principal_residence" ? principalResidenceBasisReductionCents === 0 : totalReportedReductionCents === 0;
  if (requiredAttributeReductionCents > 0 && missingRequiredReduction) {
    warnings.push({
      code: "FORM_982_ATTRIBUTE_REDUCTION_REVIEW",
      message:
        appliedExclusion === "principal_residence"
          ? `Form 982 excludes ${formatUsd(excludedCanceledDebtCents)} of qualified principal residence debt under IRC 108(a)(1)(E); enter the required principal residence basis reduction on Form 982 Line 10b under IRC 108(h)(1).`
          : `Form 982 excludes ${formatUsd(excludedCanceledDebtCents)} of canceled debt under IRC 108; reduce tax attributes (NOLs, credits, capital losses, or property basis) in Part II under IRC 108(b).`,
    });
  }
  if (taxableCanceledDebtCents > 0) {
    const taxableReason =
      appliedExclusion === "principal_residence"
        ? `Canceled principal residence debt exceeding the ${formatUsd(principalResidenceCapCents)} IRC 108(h)(2) cap`
        : appliedExclusion === "insolvency"
          ? "Canceled debt exceeding insolvency"
          : "Canceled debt not excluded on Form 982";
    warnings.push({
      code: "FORM_982_TAXABLE_CANCELED_DEBT",
      message: `${taxableReason} (${formatUsd(taxableCanceledDebtCents)}) is included in taxable other income on Schedule 1.`,
    });
  }

  return {
    result: {
      canceledDebtCents,
      liabilitiesBeforeDischargeCents,
      assetsFmvBeforeDischargeCents,
      insolvencyAmountCents,
      title11Bankruptcy: input.title11Bankruptcy,
      insolvency: input.insolvency,
      qualifiedFarmIndebtedness: input.qualifiedFarmIndebtedness,
      qualifiedRealPropertyBusiness: input.qualifiedRealPropertyBusiness,
      qualifiedPrincipalResidence: input.qualifiedPrincipalResidence,
      studentLoanDeathOrDisability: input.studentLoanDeathOrDisability,
      appliedExclusion,
      principalResidenceCapCents,
      electBasisReductionFirst: input.electBasisReductionFirst,
      excludedCanceledDebtCents,
      taxableCanceledDebtCents,
      requiredAttributeReductionCents,
      attributeReductions: {
        nolReductionCents,
        generalBusinessCreditReductionCents,
        minimumTaxCreditReductionCents,
        capitalLossCarryoverReductionCents,
        basisReductionCents,
        principalResidenceBasisReductionCents,
        passiveActivityLossReductionCents,
        foreignTaxCreditReductionCents,
        totalReportedReductionCents,
      },
    },
    warnings,
  };
}
