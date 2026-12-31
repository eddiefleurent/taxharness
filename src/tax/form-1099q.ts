import type { EngineWarning } from "./core/engine-warning.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { Form1099Q } from "./core/schemas-forms.js";
import { type IraCompensationContext, ownerCompensationCents, resolveAge50OrOlder } from "./ira-deduction.js";

export const FORM_1099Q_ROTH_LIFETIME_CAP_CENTS = 3_500_000;

interface Form1099QFormResult {
  grossDistributionCents: number;
  earningsCents: number;
  basisCents: number;
  qualifiedEducationExpensesCents: number;
  eligibleRothRolloverCents: number;
  excessRothRolloverCents: number;
  taxableEarningsCents: number;
  penaltyExceptionAmountCents: number;
  additionalTaxCents: number;
}

export interface Form1099QResult {
  forms: Form1099QFormResult[];
  totalGrossDistributionCents: number;
  totalTaxableEarningsCents: number;
  totalAdditionalTaxCents: number;
}

type BeneficiaryOwner = "primary" | "spouse";

interface Form1099QOwnerContext {
  taxableCompensationCents?: number;
  age50OrOlder?: boolean;
}

interface Form1099QBeneficiaryContext {
  primary?: Form1099QOwnerContext;
  spouse?: Form1099QOwnerContext;
}

interface BeneficiaryCapState {
  beneficiaryIraContributionsCents: number;
  priorRothRolloverCents: number;
  explicitCompCents: number | undefined;
  taxableCompensationCents: number | undefined;
  explicitAge50: boolean | undefined;
  age50OrOlder: boolean;
  statutoryAnnualCapCents: number;
  availableAnnualRothCents: number;
  remainingAnnualRothCents: number;
  remainingLifetimeRothCents: number;
}

function ownerIraContributionsCents(iraInput: TaxReturnInput["iraDeduction"], owner: BeneficiaryOwner, line: LineMath["line"]): number {
  const entry = iraInput?.[owner];
  if (!entry) return 0;
  return sumSafeCents([line(entry.traditionalContributionCents), line(entry.rothContributionCents)]);
}

function formatCapCents(cents: number): string {
  const formatted = formatUsd(cents);
  return formatted.endsWith(".00") ? formatted.slice(0, -3) : formatted;
}

function buildForm1099QBeneficiaryContext(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  iraComp: IraCompensationContext,
  math: LineMath,
): Form1099QBeneficiaryContext {
  const { line } = math;
  const primaryAge50 = resolveAge50OrOlder(input.iraDeduction?.primary, input.primaryAge);
  const primaryOwnComp = ownerCompensationCents(
    input.iraDeduction?.primary,
    iraComp.primaryWagesCents,
    iraComp.primarySeProfitCents,
    iraComp.primaryDeductibleHalfSeTaxCents,
    line(iraComp.primarySeRetirementDeductionCents ?? 0),
    line,
    line(iraComp.primaryExcludedForeignEarnedIncomeCents ?? 0),
  );
  if (!params.includesSpouseWages) {
    return { primary: { taxableCompensationCents: primaryOwnComp, age50OrOlder: primaryAge50 } };
  }
  const iraParams = individualBreaksParamsFor(params.taxYear).ira;
  const baseLimit = line(iraParams.contributionLimitCents);
  const catchUpLimit = line(iraParams.catchUpLimitCents);
  const spouseAge50 = resolveAge50OrOlder(input.iraDeduction?.spouse, input.spouseAge);
  const primaryStatutory = primaryAge50 ? sumSafeCents([baseLimit, catchUpLimit]) : baseLimit;
  const spouseStatutory = spouseAge50 ? sumSafeCents([baseLimit, catchUpLimit]) : baseLimit;
  const spouseOwnComp = ownerCompensationCents(
    input.iraDeduction?.spouse,
    iraComp.spouseWagesCents,
    iraComp.spouseSeProfitCents,
    iraComp.spouseDeductibleHalfSeTaxCents,
    line(iraComp.spouseSeRetirementDeductionCents ?? 0),
    line,
    line(iraComp.spouseExcludedForeignEarnedIncomeCents ?? 0),
  );
  const combinedComp = sumSafeCents([primaryOwnComp, spouseOwnComp]);
  const primaryIraContrib = ownerIraContributionsCents(input.iraDeduction, "primary", line);
  const spouseIraContrib = ownerIraContributionsCents(input.iraDeduction, "spouse", line);
  const primaryComp =
    primaryOwnComp < spouseOwnComp
      ? Math.max(0, sumSafeCents([combinedComp, -Math.min(spouseIraContrib, spouseStatutory, spouseOwnComp)]))
      : primaryOwnComp;
  const spouseComp =
    spouseOwnComp < primaryOwnComp
      ? Math.max(0, sumSafeCents([combinedComp, -Math.min(primaryIraContrib, primaryStatutory, primaryOwnComp)]))
      : spouseOwnComp;
  return {
    primary: { taxableCompensationCents: primaryComp, age50OrOlder: primaryAge50 },
    spouse: { taxableCompensationCents: spouseComp, age50OrOlder: spouseAge50 },
  };
}

export function calculateForm1099QsForReturn(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  iraComp: IraCompensationContext,
  math: LineMath,
): { result?: Form1099QResult; warnings: EngineWarning[] } {
  return calculateForm1099Qs(
    input.form1099Qs,
    params,
    math,
    input.iraDeduction,
    buildForm1099QBeneficiaryContext(input, params, iraComp, math),
  );
}

export function calculateForm1099Qs(
  forms: readonly Form1099Q[] | undefined,
  params: ReturnTaxParams,
  math: LineMath,
  iraInput?: TaxReturnInput["iraDeduction"],
  beneficiaryContext?: Form1099QBeneficiaryContext,
): { result?: Form1099QResult; warnings: EngineWarning[] } {
  const warnings: EngineWarning[] = [];
  if (!forms || forms.length === 0) return { warnings };
  const { line, roundRational, applyRationalRate } = math;
  const iraParams = individualBreaksParamsFor(params.taxYear).ira;
  const baseAnnualIraLimitCents = line(iraParams.contributionLimitCents);
  const catchUpIraLimitCents = line(iraParams.catchUpLimitCents);
  const ownerState = new Map<BeneficiaryOwner, BeneficiaryCapState>();
  for (const owner of ["primary", "spouse"] as const) {
    const ctx = beneficiaryContext?.[owner];
    ownerState.set(owner, {
      beneficiaryIraContributionsCents: 0,
      priorRothRolloverCents: 0,
      explicitCompCents: undefined,
      taxableCompensationCents: ctx?.taxableCompensationCents === undefined ? undefined : line(ctx.taxableCompensationCents),
      explicitAge50: undefined,
      age50OrOlder: ctx?.age50OrOlder === true,
      statutoryAnnualCapCents: baseAnnualIraLimitCents,
      availableAnnualRothCents: 0,
      remainingAnnualRothCents: 0,
      remainingLifetimeRothCents: 0,
    });
  }
  const formOwner = (form: Form1099Q): BeneficiaryOwner => (params.includesSpouseWages && form.owner === "spouse" ? "spouse" : "primary");
  for (const form of forms) {
    const owner = formOwner(form);
    const state = ownerState.get(owner);
    if (!state) throw new Error("Missing Form 1099-Q beneficiary cap state");
    const explicit = form.beneficiaryIraContributionsCents;
    const inferred = ownerIraContributionsCents(iraInput, owner, line);
    const effective = explicit === undefined ? inferred : line(explicit);
    state.beneficiaryIraContributionsCents = Math.max(state.beneficiaryIraContributionsCents, effective);
    state.priorRothRolloverCents = Math.max(state.priorRothRolloverCents, line(form.priorRothRolloverCents));
    if (form.beneficiaryTaxableCompensationCents !== undefined) {
      const explicitComp = line(form.beneficiaryTaxableCompensationCents);
      state.explicitCompCents = state.explicitCompCents === undefined ? explicitComp : Math.max(state.explicitCompCents, explicitComp);
    }
    if (form.beneficiaryAge !== undefined) {
      const formAge50 = form.beneficiaryAge >= 50;
      state.explicitAge50 = state.explicitAge50 === undefined ? formAge50 : state.explicitAge50 || formAge50;
    }
  }
  for (const state of ownerState.values()) {
    if (state.explicitCompCents !== undefined) {
      state.taxableCompensationCents = state.explicitCompCents;
    }
    if (state.explicitAge50 !== undefined) {
      state.age50OrOlder = state.explicitAge50;
    }
    state.statutoryAnnualCapCents = state.age50OrOlder
      ? sumSafeCents([baseAnnualIraLimitCents, catchUpIraLimitCents])
      : baseAnnualIraLimitCents;
    const annualCapCents =
      state.taxableCompensationCents === undefined
        ? state.statutoryAnnualCapCents
        : Math.min(state.statutoryAnnualCapCents, state.taxableCompensationCents);
    state.availableAnnualRothCents = Math.max(0, sumSafeCents([annualCapCents, -state.beneficiaryIraContributionsCents]));
    state.remainingAnnualRothCents = state.availableAnnualRothCents;
    state.remainingLifetimeRothCents = Math.max(0, sumSafeCents([FORM_1099Q_ROTH_LIFETIME_CAP_CENTS, -state.priorRothRolloverCents]));
  }
  const results: Form1099QFormResult[] = forms.map((form) => {
    const owner = formOwner(form);
    const state = ownerState.get(owner);
    if (!state) throw new Error("Missing Form 1099-Q beneficiary cap state");
    const gross = line(form.box1GrossDistributionCents);
    const earnings = line(form.box2EarningsCents);
    const qualifiedNet = Math.max(
      0,
      sumSafeCents([line(form.qualifiedEducationExpensesCents), -line(form.educationCreditClaimedExpensesCents)]),
    );
    const requestedRollover = line(form.rothRolloverCents);
    const unseasonedRollover = line(form.unseasonedRolloverCents ?? 0);
    const accountSeasoned15Years = form.accountMaintainedAtLeast15Years !== false;
    const seasonedRequestedRollover = accountSeasoned15Years ? Math.max(0, sumSafeCents([requestedRollover, -unseasonedRollover])) : 0;
    const is529 = form.accountType === "529" || form.accountType === "rothRolled529";
    const eligibleRollover =
      params.taxYear >= 2024 && is529
        ? Math.min(seasonedRequestedRollover, state.remainingAnnualRothCents, state.remainingLifetimeRothCents)
        : 0;
    state.remainingAnnualRothCents = Math.max(0, sumSafeCents([state.remainingAnnualRothCents, -eligibleRollover]));
    state.remainingLifetimeRothCents = Math.max(0, sumSafeCents([state.remainingLifetimeRothCents, -eligibleRollover]));
    const excessRollover = sumSafeCents([requestedRollover, -eligibleRollover]);
    if (excessRollover > 0 && requestedRollover > 0) {
      const compDetail =
        state.taxableCompensationCents !== undefined && state.taxableCompensationCents < state.statutoryAnnualCapCents
          ? `, limited to ${formatUsd(state.taxableCompensationCents)} of beneficiary taxable compensation`
          : "";
      const iraDetail =
        state.beneficiaryIraContributionsCents > 0
          ? ` (${formatCapCents(state.availableAnnualRothCents)} remaining after ${formatUsd(state.beneficiaryIraContributionsCents)} of beneficiary IRA contributions)`
          : "";
      const seasoningDetail = !accountSeasoned15Years
        ? ", and requires a 529 account maintained for at least 15 years"
        : unseasonedRollover > 0
          ? `, excluding ${formatUsd(unseasonedRollover)} of unseasoned contributions/earnings within 5 years`
          : "";
      warnings.push({
        code: "FORM_1099Q_ROTH_ROLLOVER_CAPPED",
        message: `529-to-Roth rollover is capped at ${formatCapCents(state.statutoryAnnualCapCents)} per year for tax year ${params.taxYear}${compDetail}${iraDetail} and ${formatCapCents(FORM_1099Q_ROTH_LIFETIME_CAP_CENTS)} lifetime (SECURE 2.0, 2024+)${seasoningDetail}. ${formatUsd(excessRollover)} of the requested rollover is not excluded from the distribution.`,
      });
    }
    const excluded = Math.min(gross, sumSafeCents([qualifiedNet, eligibleRollover]));
    const taxableEarnings =
      gross <= 0 ? 0 : earnings <= 0 ? 0 : roundRational(BigInt(earnings) * BigInt(sumSafeCents([gross, -excluded])), BigInt(gross));
    const penaltyBase = Math.max(0, sumSafeCents([taxableEarnings, -line(form.penaltyExceptionAmountCents)]));
    const additionalTax = applyRationalRate(penaltyBase, 1n, 10n);
    return {
      grossDistributionCents: gross,
      earningsCents: earnings,
      basisCents: line(form.box3BasisCents),
      qualifiedEducationExpensesCents: qualifiedNet,
      eligibleRothRolloverCents: eligibleRollover,
      excessRothRolloverCents: excessRollover,
      taxableEarningsCents: taxableEarnings,
      penaltyExceptionAmountCents: line(form.penaltyExceptionAmountCents),
      additionalTaxCents: additionalTax,
    };
  });
  return {
    result: {
      forms: results,
      totalGrossDistributionCents: sumSafeCents(results.map((r) => r.grossDistributionCents)),
      totalTaxableEarningsCents: sumSafeCents(results.map((r) => r.taxableEarningsCents)),
      totalAdditionalTaxCents: sumSafeCents(results.map((r) => r.additionalTaxCents)),
    },
    warnings,
  };
}
