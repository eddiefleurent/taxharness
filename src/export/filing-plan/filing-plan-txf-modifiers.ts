import { formatUsd } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { calculateReturnWithState } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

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

const EMPTY_TXF_COVERAGE_MODIFIERS: TxfCoverageModifiers = {
  hasForm8606: false,
  qcdExcludedCents: 0,
  hasQcdModifier: false,
  publicSafety402lExcludedCents: 0,
  hasPublicSafety402lModifier: false,
  disasterDeferredCents: 0,
  hasDisasterDeferralModifier: false,
  has1099RModifier: false,
  passiveLossDisallowedCents: 0,
  hasPassiveLossDisallowance: false,
};

function hasModifierTrigger(expandedInput: TaxReturnInput, includesSpouse: boolean): boolean {
  if (expandedInput.form8606 || (includesSpouse && expandedInput.spouseForm8606) || expandedInput.iraDeduction) return true;
  if (expandedInput.qcd) return true;
  if (
    expandedInput.form1099Rs.some(
      (form) =>
        (includesSpouse || form.owner !== "spouse") &&
        (form.retiredPublicSafetyOfficer === true || form.qualifiedDisasterRecoveryDistribution === true),
    )
  ) {
    return true;
  }
  return (
    (expandedInput.scheduleEProperties?.length ?? 0) > 0 ||
    (expandedInput.k1s?.length ?? 0) > 0 ||
    (expandedInput.passiveActivities?.length ?? 0) > 0
  );
}

function modifiersFromFederal(federal: TaxCalculationResult["federal"], includesSpouse: boolean): TxfCoverageModifiers {
  const hasForm8606 = Boolean(federal.form8606 || (includesSpouse && federal.spouseForm8606));
  const qcdExcludedCents = Math.max(0, federal.individualBreaks?.qcd?.excludedQcdCents ?? 0);
  const publicSafety402lExcludedCents = Math.max(0, federal.publicSafety402l?.totalExcludedCents ?? 0);
  const disasterDeferredCents = Math.max(0, federal.form5329?.totalDisasterDeferredIncomeCents ?? 0);
  const passiveLossDisallowedCents = Math.max(0, federal.passiveLossDisallowedCents);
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

export function detectTxfCoverageModifiers(
  calcInput: TaxReturnInput,
  expandedInput: TaxReturnInput,
  includesSpouse: boolean,
  result?: TaxCalculationResult,
): TxfCoverageModifiers {
  if (result) return modifiersFromFederal(result.federal, includesSpouse);
  if (!hasModifierTrigger(expandedInput, includesSpouse)) return EMPTY_TXF_COVERAGE_MODIFIERS;
  const { partYearStates: _partYearStates, ...federalOnlyInput } = calcInput;
  const computed = calculateReturnWithState({ ...federalOnlyInput, state: "none" });
  return modifiersFromFederal(computed.federal, includesSpouse);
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
