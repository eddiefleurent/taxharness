import type { EngineWarning } from "./core/engine-warning.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { Form1099Q } from "./core/schemas-forms.js";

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

interface BeneficiaryCapState {
  beneficiaryIraContributionsCents: number;
  priorRothRolloverCents: number;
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

export function calculateForm1099Qs(
  forms: readonly Form1099Q[] | undefined,
  params: ReturnTaxParams,
  math: LineMath,
  iraInput?: TaxReturnInput["iraDeduction"],
): { result?: Form1099QResult; warnings: EngineWarning[] } {
  const warnings: EngineWarning[] = [];
  if (!forms || forms.length === 0) return { warnings };
  const { line, roundRational, applyRationalRate } = math;
  const annualIraLimitCents = line(individualBreaksParamsFor(params.taxYear).ira.contributionLimitCents);
  const ownerState = new Map<BeneficiaryOwner, BeneficiaryCapState>();
  for (const owner of ["primary", "spouse"] as const) {
    ownerState.set(owner, {
      beneficiaryIraContributionsCents: 0,
      priorRothRolloverCents: 0,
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
  }
  for (const state of ownerState.values()) {
    state.availableAnnualRothCents = Math.max(0, sumSafeCents([annualIraLimitCents, -state.beneficiaryIraContributionsCents]));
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
    const is529 = form.accountType === "529" || form.accountType === "rothRolled529";
    const eligibleRollover =
      params.taxYear >= 2024 && is529 ? Math.min(requestedRollover, state.remainingAnnualRothCents, state.remainingLifetimeRothCents) : 0;
    state.remainingAnnualRothCents = Math.max(0, sumSafeCents([state.remainingAnnualRothCents, -eligibleRollover]));
    state.remainingLifetimeRothCents = Math.max(0, sumSafeCents([state.remainingLifetimeRothCents, -eligibleRollover]));
    const excessRollover = sumSafeCents([requestedRollover, -eligibleRollover]);
    if (excessRollover > 0 && requestedRollover > 0) {
      const iraDetail =
        state.beneficiaryIraContributionsCents > 0
          ? ` (${formatCapCents(state.availableAnnualRothCents)} remaining after ${formatUsd(state.beneficiaryIraContributionsCents)} of beneficiary IRA contributions)`
          : "";
      warnings.push({
        code: "FORM_1099Q_ROTH_ROLLOVER_CAPPED",
        message: `529-to-Roth rollover is capped at ${formatCapCents(annualIraLimitCents)} per year for tax year ${params.taxYear}${iraDetail} and ${formatCapCents(FORM_1099Q_ROTH_LIFETIME_CAP_CENTS)} lifetime (SECURE 2.0, 2024+). ${formatUsd(excessRollover)} of the requested rollover is not excluded from the distribution.`,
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
