import type { EngineWarning } from "./engine-warning.js";
import { individualBreaksParamsFor } from "./individual-breaks-params.js";
import type { LineMath } from "./line-math.js";
import { formatUsd, sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./params.js";
import { normalizeBox12Code, type TaxReturnInput, type TaxYear, type W2 } from "./schemas.js";
import { SECTION_402G_BOX12_CODES, SECTION_501C18D_BOX12_CODE } from "./w2-box12-evidence.js";

const SECTION_402G_PRETAX_BOX12_CODES = ["D", "E", "F", "S"] as const;
const SECTION_402G_ROTH_BOX12_CODES = ["AA", "BB"] as const;

const SECTION_402G_CODE_SET: ReadonlySet<string> = new Set(SECTION_402G_BOX12_CODES);
const SECTION_402G_PRETAX_SET: ReadonlySet<string> = new Set(SECTION_402G_PRETAX_BOX12_CODES);
const SECTION_402G_ROTH_SET: ReadonlySet<string> = new Set(SECTION_402G_ROTH_BOX12_CODES);

interface ElectiveDeferralLimits {
  baseLimitCents: number;
  catchUpLimitCents: number;
  combinedLimitCents: number;
  maxAgeCatchUpLimitCents: number;
  maxPossibleCombinedLimitCents: number;
  simpleBaseLimitCents: number;
  simpleCatchUpLimitCents: number;
  simpleCombinedLimitCents: number;
  simpleMaxAgeCatchUpLimitCents: number;
  simpleMaxPossibleCombinedLimitCents: number;
  mandatoryRothCatchUpFicaThresholdCents: number;
}

interface OwnerElectiveDeferralResult {
  owner: "primary" | "spouse";
  pretaxDeferralsCents: number;
  rothDeferralsCents: number;
  section501c18dDeferralsCents: number;
  totalDeferralsCents: number;
  baseLimitCents: number;
  catchUpLimitCents: number;
  combinedLimitCents: number;
  maxPossibleCombinedLimitCents: number;
  employerCount: number;
  excessCents: number;
  pretaxExcessCents: number;
  rothExcessCents: number;
  section501c18dExcessCents: number;
  taxableExcessAddBackCents: number;
  suppressedAddBackCents: number;
  ageUnconfirmedSuppressed: boolean;
  ownerUncertainSuppressed: boolean;
}

export interface ElectiveDeferralsResult {
  primary?: OwnerElectiveDeferralResult;
  spouse?: OwnerElectiveDeferralResult;
  totalDeferralsCents: number;
  totalSection501c18dDeferralsCents: number;
  totalExcessCents: number;
  totalTaxableExcessAddBackCents: number;
  totalSuppressedAddBackCents: number;
}

interface ElectiveDeferralsEvaluation {
  result?: ElectiveDeferralsResult;
  warnings: EngineWarning[];
}

export function catchUpLimitForAge(age: number | undefined, catchUp50PlusCents: number, superCatchUp60To63Cents: number): number {
  if (age === undefined || age < 50) return 0;
  if (age >= 60 && age <= 63 && superCatchUp60To63Cents > 0) return superCatchUp60To63Cents;
  return catchUp50PlusCents;
}

function electiveDeferralLimitsForOwner(taxYear: TaxYear, age: number | undefined): ElectiveDeferralLimits {
  const yearLimits = individualBreaksParamsFor(taxYear).seRetirement;
  const baseLimitCents = yearLimits.electiveDeferral402gCents;
  const catchUpLimitCents = catchUpLimitForAge(age, yearLimits.catchUp50PlusCents, yearLimits.superCatchUp60To63Cents);
  const combinedLimitCents = sumSafeCents([baseLimitCents, catchUpLimitCents]);
  const maxAgeCatchUpLimitCents = Math.max(yearLimits.catchUp50PlusCents, yearLimits.superCatchUp60To63Cents);
  const maxPossibleCombinedLimitCents = sumSafeCents([baseLimitCents, maxAgeCatchUpLimitCents]);
  const simpleBaseLimitCents = yearLimits.simpleIraDeferralCapCents;
  const simpleCatchUpLimitCents = catchUpLimitForAge(
    age,
    yearLimits.simpleIraCatchUp50PlusCents,
    yearLimits.simpleIraSuperCatchUp60To63Cents,
  );
  const simpleCombinedLimitCents = sumSafeCents([simpleBaseLimitCents, simpleCatchUpLimitCents]);
  const simpleMaxAgeCatchUpLimitCents = Math.max(yearLimits.simpleIraCatchUp50PlusCents, yearLimits.simpleIraSuperCatchUp60To63Cents);
  const simpleMaxPossibleCombinedLimitCents = sumSafeCents([simpleBaseLimitCents, simpleMaxAgeCatchUpLimitCents]);
  return {
    baseLimitCents,
    catchUpLimitCents,
    combinedLimitCents,
    maxAgeCatchUpLimitCents,
    maxPossibleCombinedLimitCents,
    simpleBaseLimitCents,
    simpleCatchUpLimitCents,
    simpleCombinedLimitCents,
    simpleMaxAgeCatchUpLimitCents,
    simpleMaxPossibleCombinedLimitCents,
    mandatoryRothCatchUpFicaThresholdCents: yearLimits.mandatoryRothCatchUpFicaThresholdCents,
  };
}

export function ownerW2ElectiveDeferralsCents(w2s: readonly W2[], owner: "primary" | "spouse"): number {
  return sumSafeCents(
    w2s
      .filter((w2) => w2.owner === owner)
      .flatMap((w2) =>
        (w2.box12 ?? []).filter((entry) => SECTION_402G_CODE_SET.has(normalizeBox12Code(entry.code))).map((entry) => entry.amountCents),
      ),
  );
}

interface IndexedW2 {
  w2: W2;
  index: number;
}

function normalizeEmployer(employer: string): string {
  return employer.trim().toLowerCase().replace(/\s+/g, " ");
}

function evaluateOwnerElectiveDeferrals(
  owner: "primary" | "spouse",
  ownerAge: number | undefined,
  taxYear: TaxYear,
  ownerEntries: readonly IndexedW2[],
  line: (cents: number) => number,
): { result?: OwnerElectiveDeferralResult; warnings: EngineWarning[] } {
  const pretaxParts: number[] = [];
  const simpleParts: number[] = [];
  const rothParts: number[] = [];
  const section501c18dParts: number[] = [];
  const contributing: IndexedW2[] = [];
  let has403b = false;
  let hasSepOrSimple = false;

  for (const entry of ownerEntries) {
    let w2HasDeferral = false;
    for (const box12 of entry.w2.box12 ?? []) {
      const code = normalizeBox12Code(box12.code);
      if (box12.amountCents <= 0) continue;
      if (code === "F" || code === "S") hasSepOrSimple = true;
      if (code === "S") simpleParts.push(box12.amountCents);
      if (code === "E" || code === "BB") has403b = true;
      if (code === SECTION_501C18D_BOX12_CODE) {
        section501c18dParts.push(box12.amountCents);
        w2HasDeferral = true;
      } else if (SECTION_402G_PRETAX_SET.has(code)) {
        pretaxParts.push(box12.amountCents);
        w2HasDeferral = true;
      } else if (SECTION_402G_ROTH_SET.has(code)) {
        rothParts.push(box12.amountCents);
        w2HasDeferral = true;
      }
    }
    if (w2HasDeferral) contributing.push(entry);
  }

  if (contributing.length === 0) return { warnings: [] };

  const pretaxDeferralsCents = sumSafeCents(pretaxParts);
  const simpleDeferralsCents = sumSafeCents(simpleParts);
  const rothDeferralsCents = sumSafeCents(rothParts);
  const section501c18dDeferralsCents = sumSafeCents(section501c18dParts);
  const totalDeferralsCents = sumSafeCents([pretaxDeferralsCents, rothDeferralsCents, section501c18dDeferralsCents]);
  const employerSet = new Set(contributing.map(({ w2 }) => normalizeEmployer(w2.employer)));
  const employerCount = employerSet.size;
  const isMultiEmployer = employerCount > 1;
  const hasUnconfirmedOwnership = contributing.some(({ w2 }) => w2.ownerUncertain === true);
  const limits = electiveDeferralLimitsForOwner(taxYear, ownerAge);
  const firstIndex = contributing[0]?.index ?? 0;
  const firstTarget = { group: "w2s" as const, index: firstIndex };
  const deadline = `April 15, ${taxYear + 1}`;
  const note403b = has403b
    ? " If eligible for the special 15-year 403(b) catch-up election under IRC §402(g)(7), confirm the adjusted limit with your plan administrator."
    : "";

  const warnings: EngineWarning[] = [];
  const combinedAgeMissingAboveBase = ownerAge === undefined && totalDeferralsCents > limits.baseLimitCents;
  const simpleAgeMissingAboveBase = ownerAge === undefined && simpleDeferralsCents > limits.simpleBaseLimitCents;
  const ageMissingAboveBase = combinedAgeMissingAboveBase || simpleAgeMissingAboveBase;
  const inCatchUpBandWithMissingAge =
    ageMissingAboveBase &&
    totalDeferralsCents <= limits.maxPossibleCombinedLimitCents &&
    simpleDeferralsCents <= limits.simpleMaxPossibleCombinedLimitCents;
  const effectiveLimitCents = ownerAge !== undefined ? limits.combinedLimitCents : limits.maxPossibleCombinedLimitCents;
  const effectiveSimpleLimitCents = ownerAge !== undefined ? limits.simpleCombinedLimitCents : limits.simpleMaxPossibleCombinedLimitCents;
  const rawCombinedExcessCents = Math.max(0, sumSafeCents([totalDeferralsCents, -effectiveLimitCents]));
  const rawSimpleExcessCents = Math.max(0, sumSafeCents([simpleDeferralsCents, -effectiveSimpleLimitCents]));
  const rawExcessCents = Math.max(rawCombinedExcessCents, rawSimpleExcessCents);
  const rawSection501c18dExcessCents = Math.min(sumSafeCents([rawExcessCents, -rawSimpleExcessCents]), section501c18dDeferralsCents);
  const rawPretaxExcessCents = Math.min(sumSafeCents([rawExcessCents, -rawSection501c18dExcessCents]), pretaxDeferralsCents);
  const rawRothExcessCents = sumSafeCents([rawExcessCents, -rawPretaxExcessCents]);
  const rawDesignatedRothExcessCents = sumSafeCents([rawRothExcessCents, -rawSection501c18dExcessCents]);

  let excessCents = rawExcessCents;
  let pretaxExcessCents = rawPretaxExcessCents;
  let rothExcessCents = rawDesignatedRothExcessCents;
  let section501c18dExcessCents = rawSection501c18dExcessCents;
  let taxableExcessAddBackCents = 0;
  let suppressedAddBackCents = 0;
  let ageUnconfirmedSuppressed = false;
  let ownerUncertainSuppressed = false;

  if (ageMissingAboveBase) {
    if (inCatchUpBandWithMissingAge) {
      ageUnconfirmedSuppressed = true;
      const baseCombinedExcess = Math.max(0, sumSafeCents([totalDeferralsCents, -limits.baseLimitCents]));
      const baseSimpleExcess = Math.max(0, sumSafeCents([simpleDeferralsCents, -limits.simpleBaseLimitCents]));
      const baseExcess = Math.max(baseCombinedExcess, baseSimpleExcess);
      suppressedAddBackCents = line(Math.min(baseExcess, pretaxDeferralsCents));
      const simpleOnly = simpleAgeMissingAboveBase && !combinedAgeMissingAboveBase;
      warnings.push({
        code: "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED",
        message: simpleOnly
          ? `${owner} W-2 Box 12 Code S SIMPLE IRA deferrals (${formatUsd(simpleDeferralsCents)}) exceed the ${taxYear} base IRC §408(p)(2)(E) SIMPLE limit (${formatUsd(limits.simpleBaseLimitCents)}) but fall within the SIMPLE age catch-up ceiling (${formatUsd(limits.simpleMaxPossibleCombinedLimitCents)}). Enter ${owner} age to confirm catch-up eligibility; automatic Form 1040 line 1h add-back is suppressed.`
          : `${owner} W-2 Box 12 elective deferrals (${formatUsd(totalDeferralsCents)}) exceed the ${taxYear} base IRC §402(g) limit (${formatUsd(limits.baseLimitCents)}) but fall within the age catch-up ceiling (${formatUsd(limits.maxPossibleCombinedLimitCents)}). Enter ${owner} age to confirm catch-up eligibility; automatic Form 1040 line 1h add-back is suppressed.`,
        target: firstTarget,
      });
    } else {
      const simpleOnlyCeiling =
        simpleDeferralsCents > limits.simpleMaxPossibleCombinedLimitCents && totalDeferralsCents <= limits.maxPossibleCombinedLimitCents;
      warnings.push({
        code: "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED",
        message: simpleOnlyCeiling
          ? `${owner} age is omitted and W-2 Box 12 Code S SIMPLE IRA deferrals (${formatUsd(simpleDeferralsCents)}) exceed even the maximum ${taxYear} SIMPLE catch-up ceiling (${formatUsd(limits.simpleMaxPossibleCombinedLimitCents)}). Enter ${owner} age so the exact IRC §408(p)(2)(E)/414(v) limit applies.`
          : `${owner} age is omitted and W-2 Box 12 elective deferrals (${formatUsd(totalDeferralsCents)}) exceed even the maximum ${taxYear} catch-up ceiling (${formatUsd(limits.maxPossibleCombinedLimitCents)}). Enter ${owner} age so the exact IRC §402(g)/414(v) limit applies.`,
        target: firstTarget,
      });
    }
  }

  if (hasUnconfirmedOwnership && rawExcessCents > 0) {
    ownerUncertainSuppressed = true;
    suppressedAddBackCents = sumSafeCents([suppressedAddBackCents, line(rawPretaxExcessCents)]);
    excessCents = 0;
    pretaxExcessCents = 0;
    rothExcessCents = 0;
    section501c18dExcessCents = 0;
    const uncertainIndex = contributing.find(({ w2 }) => w2.ownerUncertain === true)?.index ?? firstIndex;
    warnings.push({
      code: "EXCESS_402G_OWNER_UNCONFIRMED",
      message: `${owner} W-2 ownership is unconfirmed. Potential excess IRC §402(g) deferral add-back (${formatUsd(rawPretaxExcessCents)}) is not added to Form 1040 line 1h. Confirm each W-2 owner in Review & Fix.`,
      target: { group: "w2s" as const, index: uncertainIndex },
    });
  } else if (rawExcessCents > 0) {
    taxableExcessAddBackCents = line(rawPretaxExcessCents);
    const planNote =
      hasSepOrSimple && taxYear >= 2023
        ? " Box 12 codes F and S are assumed pre-tax. Check for Roth SEP or SIMPLE amounts already included in Box 1 before using line 1h."
        : "";
    const allocationNote =
      rothDeferralsCents > 0 && pretaxDeferralsCents > 0
        ? " This estimate allocates excess to section 501(c)(18)(D) and pre-tax contributions first. Confirm the allocation with your plans before filing. Roth corrections already included in wages must be excluded from line 1h."
        : "";
    const secure2SimpleCapCents = Math.trunc((effectiveSimpleLimitCents * 11) / 10);
    const secure2SimpleNote =
      taxYear >= 2024 && rawSimpleExcessCents > 0 && simpleDeferralsCents <= secure2SimpleCapCents
        ? ` Under SECURE 2.0 §117, eligible small employers (25 or fewer employees, or 26-100 employees meeting enhanced contribution rules) may qualify for a 110% SIMPLE IRA limit (${formatUsd(secure2SimpleCapCents)}); verify employer size with your plan administrator.`
        : "";
    const simpleBinding = rawSimpleExcessCents > 0 && rawSimpleExcessCents >= rawCombinedExcessCents;
    if (rawPretaxExcessCents === 0 && rawDesignatedRothExcessCents > 0 && rawSection501c18dExcessCents === 0) {
      warnings.push({
        code: "EXCESS_402G_ROTH_ONLY",
        message: `${owner} designated Roth elective deferrals (${formatUsd(rothDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawDesignatedRothExcessCents)}. No amount is added to Form 1040 line 1h because Roth deferrals are already included in W-2 Box 1 wages. Request a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}`,
        target: firstTarget,
      });
    } else if (rawPretaxExcessCents === 0 && rawSection501c18dExcessCents > 0 && rawDesignatedRothExcessCents === 0) {
      warnings.push({
        code: "EXCESS_402G_SECTION501C18D_ONLY",
        message: `${owner} combined W-2 Box 12 §402(g) elective deferrals (${formatUsd(totalDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawExcessCents)}. Under the Code H-first allocation, ${formatUsd(rawSection501c18dExcessCents)} of section 501(c)(18)(D) deferrals (${formatUsd(section501c18dDeferralsCents)}) is treated as excess. No amount is added to Form 1040 line 1h because section 501(c)(18)(D) deferrals are already included in W-2 Box 1 wages; the excess reduces the Schedule 1 line 24f deduction. Request a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}`,
        target: firstTarget,
      });
    } else if (rawPretaxExcessCents === 0 && rawRothExcessCents > 0) {
      warnings.push({
        code: "EXCESS_402G_INCLUDED_IN_WAGES",
        message: `${owner} designated Roth and section 501(c)(18)(D) elective deferrals (${formatUsd(totalDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawRothExcessCents)}. No amount is added to Form 1040 line 1h because those deferrals are already included in W-2 Box 1 wages. Request a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}`,
        target: firstTarget,
      });
    } else if (isMultiEmployer) {
      warnings.push({
        code: "EXCESS_402G_CROSS_EMPLOYER",
        message: simpleBinding
          ? `${owner} W-2 Box 12 Code S SIMPLE IRA deferrals (${formatUsd(simpleDeferralsCents)}) across ${employerCount} employers exceed the ${taxYear} IRC §408(p)(2)(E) SIMPLE IRA limit (${formatUsd(effectiveSimpleLimitCents)}) by ${formatUsd(rawExcessCents)}. Pre-tax excess of ${formatUsd(taxableExcessAddBackCents)} is added to Form 1040 line 1h. Request a corrective distribution by ${deadline} under IRC §402(g)(2) to avoid double taxation.${note403b}${allocationNote}${planNote}${secure2SimpleNote}`
          : `${owner} combined W-2 Box 12 elective deferrals across ${employerCount} employers (${formatUsd(totalDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawExcessCents)}. Pre-tax excess of ${formatUsd(taxableExcessAddBackCents)} is added to Form 1040 line 1h. Request a corrective distribution by ${deadline} under IRC §402(g)(2) to avoid double taxation.${note403b}${allocationNote}${planNote}${secure2SimpleNote}`,
        target: firstTarget,
      });
    } else {
      warnings.push({
        code: "EXCESS_402G_SINGLE_EMPLOYER",
        message: simpleBinding
          ? `${owner} W-2 Box 12 Code S SIMPLE IRA deferrals (${formatUsd(simpleDeferralsCents)}) from one employer exceed the ${taxYear} IRC §408(p)(2)(E) SIMPLE IRA limit (${formatUsd(effectiveSimpleLimitCents)}) by ${formatUsd(rawExcessCents)}. Pre-tax excess of ${formatUsd(taxableExcessAddBackCents)} is added to Form 1040 line 1h. Contact your employer plan administrator for a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}${secure2SimpleNote}`
          : `${owner} W-2 Box 12 elective deferrals (${formatUsd(totalDeferralsCents)}) from one employer exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawExcessCents)}. Pre-tax excess of ${formatUsd(taxableExcessAddBackCents)} is added to Form 1040 line 1h. Contact your employer plan administrator for a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}${secure2SimpleNote}`,
        target: firstTarget,
      });
    }
  }

  if (
    limits.mandatoryRothCatchUpFicaThresholdCents > 0 &&
    ownerAge !== undefined &&
    ownerAge >= 50 &&
    pretaxDeferralsCents > limits.baseLimitCents
  ) {
    const eligible = contributing.find(({ w2 }) =>
      w2.box12?.some(({ code, amountCents }) => amountCents > 0 && ["D", "E"].includes(normalizeBox12Code(code))),
    );
    if (eligible) {
      warnings.push({
        code: "MANDATORY_ROTH_CATCHUP_414V7_REVIEW",
        message: `${owner} has pre-tax deferrals above the base limit. For each 401(k) or 403(b) plan, check whether ${taxYear - 1} FICA wages from that employer exceeded ${formatUsd(limits.mandatoryRothCatchUpFicaThresholdCents)}. If so, confirm with the plan that any age-based catch-up contributions were designated Roth under IRC §414(v)(7).`,
        target: { group: "w2s", index: eligible.index },
      });
    }
  }

  return {
    result: {
      owner,
      pretaxDeferralsCents,
      rothDeferralsCents,
      section501c18dDeferralsCents,
      totalDeferralsCents,
      baseLimitCents: limits.baseLimitCents,
      catchUpLimitCents: limits.catchUpLimitCents,
      combinedLimitCents: effectiveLimitCents,
      maxPossibleCombinedLimitCents: limits.maxPossibleCombinedLimitCents,
      employerCount,
      excessCents,
      pretaxExcessCents,
      rothExcessCents,
      section501c18dExcessCents,
      taxableExcessAddBackCents,
      suppressedAddBackCents,
      ageUnconfirmedSuppressed,
      ownerUncertainSuppressed,
    },
    warnings,
  };
}

export function evaluateElectiveDeferrals(
  input: Pick<TaxReturnInput, "w2s" | "primaryAge" | "spouseAge">,
  params: Pick<ReturnTaxParams, "taxYear" | "includesSpouseWages">,
  math?: Pick<LineMath, "line">,
): ElectiveDeferralsEvaluation {
  const line = math ? math.line : (cents: number) => cents;
  const primaryEntries: IndexedW2[] = [];
  const spouseEntries: IndexedW2[] = [];
  input.w2s.forEach((w2, index) => {
    if (w2.owner === "spouse") {
      if (params.includesSpouseWages) spouseEntries.push({ w2, index });
    } else {
      primaryEntries.push({ w2, index });
    }
  });

  const primaryEval = evaluateOwnerElectiveDeferrals("primary", input.primaryAge, params.taxYear, primaryEntries, line);
  const spouseEval = params.includesSpouseWages
    ? evaluateOwnerElectiveDeferrals("spouse", input.spouseAge, params.taxYear, spouseEntries, line)
    : { warnings: [] };

  const warnings = [...primaryEval.warnings, ...spouseEval.warnings];
  if (!primaryEval.result && !spouseEval.result) {
    return { warnings };
  }

  return {
    result: {
      ...(primaryEval.result && { primary: primaryEval.result }),
      ...(spouseEval.result && { spouse: spouseEval.result }),
      totalDeferralsCents: sumSafeCents([primaryEval.result?.totalDeferralsCents ?? 0, spouseEval.result?.totalDeferralsCents ?? 0]),
      totalSection501c18dDeferralsCents: sumSafeCents([
        primaryEval.result?.section501c18dDeferralsCents ?? 0,
        spouseEval.result?.section501c18dDeferralsCents ?? 0,
      ]),
      totalExcessCents: sumSafeCents([primaryEval.result?.excessCents ?? 0, spouseEval.result?.excessCents ?? 0]),
      totalTaxableExcessAddBackCents: sumSafeCents([
        primaryEval.result?.taxableExcessAddBackCents ?? 0,
        spouseEval.result?.taxableExcessAddBackCents ?? 0,
      ]),
      totalSuppressedAddBackCents: sumSafeCents([
        primaryEval.result?.suppressedAddBackCents ?? 0,
        spouseEval.result?.suppressedAddBackCents ?? 0,
      ]),
    },
    warnings,
  };
}
