import { isIraDistribution, isRothIraDistribution, taxableAmountFor1099R } from "../../tax/core/form-1099r-helpers.js";
import { healthGivingParamsFor, type QcdSpouseInput } from "../../tax/core/index.js";
import { individualBreaksParamsFor } from "../../tax/core/individual-breaks-params.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { Form1099R, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";

const IRC_402L_ANNUAL_CAP_CENTS = 300_000;

interface TxfCoverageModifiers {
  hasForm8606: boolean;
  qcdExcludedCents: number;
  hasQcdModifier: boolean;
  publicSafety402lExcludedCents: number;
  hasPublicSafety402lModifier: boolean;
  disasterDeferredCents: number;
  hasDisasterDeferralModifier: boolean;
  has1099RModifier: boolean;
  passiveLossDisallowedCents: number;
  hasPassiveLossDisallowance: boolean;
}

function safePositiveCents(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function estimateOwnerQcdCents(
  entry: Partial<QcdSpouseInput> | undefined,
  ownerAge: number | undefined,
  ownerForms: readonly Form1099R[],
  annualCapCents: number,
  splitInterestCapCents: number,
  line: (cents: number) => number,
): number {
  if (!entry) return 0;
  const ageEligible = entry.age70HalfOrOlder !== undefined ? entry.age70HalfOrOlder : ownerAge !== undefined && ownerAge >= 71;
  if (!ageEligible) return 0;
  const regularClaimed = line(safePositiveCents(entry.distributionCents));
  const splitClaimed = line(safePositiveCents(entry.splitInterestDistributionCents));
  const splitAllowed =
    Boolean(entry.splitInterestElection) && !entry.priorSplitInterestElectionUsed && splitInterestCapCents > 0
      ? Math.min(splitClaimed, splitInterestCapCents)
      : 0;
  const claimed = sumSafeCents([regularClaimed, splitAllowed]);
  if (claimed <= 0) return 0;
  const eligibleIraTaxable = line(
    sumSafeCents(
      ownerForms
        .filter((form) => isIraDistribution(form) && !form.isRothConversion && !isRothIraDistribution(form))
        .map((form) => taxableAmountFor1099R(form)),
    ),
  );
  const tentative = Math.min(claimed, annualCapCents, Math.max(0, eligibleIraTaxable));
  const antiAbusePool = Math.max(
    0,
    sumSafeCents([line(safePositiveCents(entry.postAge70HalfDeductibleIraCents)), -line(safePositiveCents(entry.priorReducedQcdCents))]),
  );
  return Math.max(0, sumSafeCents([tentative, -Math.min(tentative, antiAbusePool)]));
}

function estimateDraftQcdCents(
  input: TaxReturnInputDraft,
  expandedInput: TaxReturnInput,
  includesSpouse: boolean,
  line: (cents: number) => number,
): number {
  if (!input.qcd) return 0;
  const annualCapCents = individualBreaksParamsFor(expandedInput.taxYear).qcdAnnualCapCents;
  const splitInterestCapCents = healthGivingParamsFor(expandedInput.taxYear).qcdSplitInterestCapCents;
  const primaryForms = expandedInput.form1099Rs.filter((form) => form.owner !== "spouse");
  const spouseForms = includesSpouse ? expandedInput.form1099Rs.filter((form) => form.owner === "spouse") : [];
  const primary = estimateOwnerQcdCents(input.qcd.primary, input.primaryAge, primaryForms, annualCapCents, splitInterestCapCents, line);
  const spouse = includesSpouse
    ? estimateOwnerQcdCents(input.qcd.spouse, input.spouseAge, spouseForms, annualCapCents, splitInterestCapCents, line)
    : 0;
  return sumSafeCents([primary, spouse]);
}

function estimateDraftPublicSafety402lCents(activeForms: readonly Form1099R[], line: (cents: number) => number): number {
  const remaining: Record<"primary" | "spouse", number> = { primary: IRC_402L_ANNUAL_CAP_CENTS, spouse: IRC_402L_ANNUAL_CAP_CENTS };
  let total = 0;
  for (const form of activeForms) {
    if (form.retiredPublicSafetyOfficer !== true || isIraDistribution(form)) continue;
    const premiums = line(safePositiveCents(form.publicSafetyHealthInsurancePremiumsCents));
    if (premiums <= 0) continue;
    const owner: "primary" | "spouse" = form.owner === "spouse" ? "spouse" : "primary";
    const baseTaxable = line(taxableAmountFor1099R(form));
    const excluded = Math.min(remaining[owner], premiums, baseTaxable);
    if (excluded <= 0) continue;
    remaining[owner] = sumSafeCents([remaining[owner], -excluded]);
    total = sumSafeCents([total, excluded]);
  }
  return total;
}

function estimateOwnerDisasterDeferredCents(
  ownerForms: readonly Form1099R[],
  perEventCapCents: number,
  line: (cents: number) => number,
  applyRationalRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const disasterForms = ownerForms.filter((form) => !form.isRothConversion && form.qualifiedDisasterRecoveryDistribution === true);
  if (disasterForms.length === 0) return 0;
  if (disasterForms.some((form) => form.electOutOfThreeYearDisasterSpread === true)) return 0;
  const usedByKey = new Map<string, number>();
  let deferred = 0;
  for (const form of disasterForms) {
    const key = form.disasterId ?? "default";
    const usedSoFar = usedByKey.get(key) ?? 0;
    const priorUsed = line(safePositiveCents(form.priorDisasterExclusionUsedCents));
    const remainingCap = Math.max(0, sumSafeCents([perEventCapCents, -priorUsed, -usedSoFar]));
    const taxable = Math.min(line(taxableAmountFor1099R(form)), remainingCap);
    if (taxable <= 0) continue;
    usedByKey.set(key, sumSafeCents([usedSoFar, taxable]));
    const currentYearTaxable = applyRationalRate(taxable, 1n, 3n);
    deferred = sumSafeCents([deferred, taxable, -currentYearTaxable]);
  }
  return deferred;
}

function estimateDraftDisasterDeferredCents(
  expandedInput: TaxReturnInput,
  includesSpouse: boolean,
  perEventCapCents: number,
  line: (cents: number) => number,
  applyRationalRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const primaryForms = expandedInput.form1099Rs.filter((form) => form.owner !== "spouse");
  const spouseForms = includesSpouse ? expandedInput.form1099Rs.filter((form) => form.owner === "spouse") : [];
  return sumSafeCents([
    estimateOwnerDisasterDeferredCents(primaryForms, perEventCapCents, line, applyRationalRate),
    estimateOwnerDisasterDeferredCents(spouseForms, perEventCapCents, line, applyRationalRate),
  ]);
}

export function detectTxfCoverageModifiers(
  input: TaxReturnInputDraft,
  expandedInput: TaxReturnInput,
  includesSpouse: boolean,
  result?: TaxCalculationResult,
): TxfCoverageModifiers {
  if (result) {
    const f = result.federal;
    const hasForm8606 = Boolean(f.form8606 || (includesSpouse && f.spouseForm8606));
    const qcdExcludedCents = Math.max(0, f.individualBreaks?.qcd?.excludedQcdCents ?? 0);
    const publicSafety402lExcludedCents = Math.max(0, f.publicSafety402l?.totalExcludedCents ?? 0);
    const disasterDeferredCents = Math.max(0, f.form5329?.totalDisasterDeferredIncomeCents ?? 0);
    const passiveLossDisallowedCents = Math.max(0, f.passiveLossDisallowedCents);
    const hasQcdModifier = qcdExcludedCents > 0;
    const hasPublicSafety402lModifier = publicSafety402lExcludedCents > 0;
    const hasDisasterDeferralModifier = disasterDeferredCents > 0;
    const has1099RModifier = hasForm8606 || hasQcdModifier || hasPublicSafety402lModifier || hasDisasterDeferralModifier;
    const hasPassiveLossDisallowance = passiveLossDisallowedCents > 0;
    return {
      hasForm8606,
      qcdExcludedCents,
      hasQcdModifier,
      publicSafety402lExcludedCents,
      hasPublicSafety402lModifier,
      disasterDeferredCents,
      hasDisasterDeferralModifier,
      has1099RModifier,
      passiveLossDisallowedCents,
      hasPassiveLossDisallowance,
    };
  }

  const params = taxParamsFor(expandedInput.taxYear, expandedInput.filingStatus, expandedInput.qualifyingSurvivingSpouse === true);
  const { line, applyRationalRate } = makeLineMath(expandedInput.roundingMode);
  const activeForms = includesSpouse ? expandedInput.form1099Rs : expandedInput.form1099Rs.filter((form) => form.owner !== "spouse");
  const hasForm8606 = Boolean(input.form8606 || (includesSpouse && input.spouseForm8606));
  const qcdExcludedCents = estimateDraftQcdCents(input, expandedInput, includesSpouse, line);
  const publicSafety402lExcludedCents = estimateDraftPublicSafety402lCents(activeForms, line);
  const disasterDeferredCents = estimateDraftDisasterDeferredCents(
    expandedInput,
    includesSpouse,
    params.federal.form5329.disasterPerEventCapCents,
    line,
    applyRationalRate,
  );
  const hasQcdModifier = qcdExcludedCents > 0;
  const hasPublicSafety402lModifier = publicSafety402lExcludedCents > 0;
  const hasDisasterDeferralModifier = disasterDeferredCents > 0;
  const has1099RModifier = hasForm8606 || hasQcdModifier || hasPublicSafety402lModifier || hasDisasterDeferralModifier;
  return {
    hasForm8606,
    qcdExcludedCents,
    hasQcdModifier,
    publicSafety402lExcludedCents,
    hasPublicSafety402lModifier,
    disasterDeferredCents,
    hasDisasterDeferralModifier,
    has1099RModifier,
    passiveLossDisallowedCents: 0,
    hasPassiveLossDisallowance: false,
  };
}

export function txfModifierManualEntryNotices(
  modifiers: TxfCoverageModifiers,
  options: { has1099R: boolean; hasScheduleEOrK1: boolean },
): string[] {
  const notices: string[] = [];
  if (options.has1099R && modifiers.hasForm8606) {
    notices.push(
      "Form 8606 nondeductible IRA basis modifies per-slip 1099-R taxable amounts beyond TXF codes; complete Form 8606 manually in desktop tax software and verify Form 1040 line 4b.",
    );
  }
  if (options.has1099R && modifiers.hasQcdModifier) {
    notices.push(
      `Qualified Charitable Distribution (QCD) exclusion (${formatUsd(modifiers.qcdExcludedCents)}) is not supported by TXF V042; TXF carries the raw Form 1099-R taxable amount, so enter the QCD exclusion manually in desktop tax software and verify Form 1040 line 4b shows the QCD notation.`,
    );
  }
  if (options.has1099R && modifiers.hasPublicSafety402lModifier) {
    notices.push(
      `Retired public safety officer health insurance exclusion under IRC section 402(l) (${formatUsd(modifiers.publicSafety402lExcludedCents)}) is not supported by TXF V042; TXF carries the raw Form 1099-R taxable amount, so enter the section 402(l) exclusion manually in desktop tax software and verify Form 1040 line 5b shows the PSO notation.`,
    );
  }
  if (options.has1099R && modifiers.hasDisasterDeferralModifier) {
    notices.push(
      `Form 8915-F qualified disaster recovery distribution 3-year income spread defers ${formatUsd(modifiers.disasterDeferredCents)} of Form 1099-R taxable income beyond TXF V042; TXF carries the raw Form 1099-R taxable amount, so complete Form 8915-F manually in desktop tax software and verify Form 1040 lines 4b and 5b.`,
    );
  }
  if (options.hasScheduleEOrK1 && modifiers.hasPassiveLossDisallowance) {
    notices.push(
      `Form 8582 passive activity loss rules disallow ${formatUsd(modifiers.passiveLossDisallowedCents)} of Schedule E passive loss (carried forward to next year), which TXF V042 does not apply to raw Schedule E property lines; verify passive activity status and Form 8582 carryforward in desktop tax software.`,
    );
  }
  return notices;
}
