import type { EngineWarning } from "../../core/engine-warning.js";
import { d, form1099MiscOtherIncomeCents, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { Form1099R, StateResidency, TaxReturnInput } from "../../core/schemas.js";
import { filerCount } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

function normalizedState(state?: string): string {
  return state?.trim().toUpperCase() ?? "";
}

function isGaState(state?: string): boolean {
  return normalizedState(state) === "GA";
}

function hasStateTag(state?: string): boolean {
  return normalizedState(state).length > 0;
}

function form1099RTaxableCents(form: Form1099R): number {
  if (form.box2aTaxableAmountCents !== undefined) return Math.max(0, form.box2aTaxableAmountCents);
  const code = form.box7DistributionCode.trim().toUpperCase();
  if (code === "G" || code === "H" || code === "Q") return 0;
  return Math.max(0, sumSafeCents([form.box1GrossDistributionCents, -(form.rolloverCents ?? 0)]));
}

function gaSpouseIncomeCents(
  input: TaxReturnInput,
  owner: "primary" | "spouse",
  seProfitCents: number,
  taxableIraCents: number,
  netRentsCents: number,
  nonIraPensionCents: number,
): { earnedCents: number; retirementAndMiscCents: number } {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const misc = input.form1099Miscs
    .filter((m) => miscOwner(m, input) === owner)
    .map((m) => sumSafeCents([m.subjectToSeTax ? 0 : m.box2RoyaltiesCents, form1099MiscOtherIncomeCents(m)]));
  return {
    earnedCents: Math.max(0, sumSafeCents([...w2, seProfitCents])),
    retirementAndMiscCents: sumSafeCents([taxableIraCents, netRentsCents, nonIraPensionCents, ...misc]),
  };
}

function gaPersonRetirementCapCents(age: number | undefined, atLeast65: boolean): number {
  if (atLeast65) return d(65_000);
  if (age !== undefined && age >= 62) return d(35_000);
  return 0;
}

function gaInvestmentByOwnerCents(
  input: TaxReturnInput,
  gaOnly = false,
): { primaryCents: number; spouseCents: number; jointCents: number; unattributedCents: number } {
  let primaryCents = 0;
  let spouseCents = 0;
  let jointCents = 0;
  let unattributedCents = 0;
  const add = (owner: "primary" | "spouse" | "joint" | undefined, cents: number) => {
    if (owner === "primary") primaryCents = sumSafeCents([primaryCents, cents]);
    else if (owner === "spouse") spouseCents = sumSafeCents([spouseCents, cents]);
    else if (owner === "joint") jointCents = sumSafeCents([jointCents, cents]);
    else unattributedCents = sumSafeCents([unattributedCents, cents]);
  };
  for (const form of input.form1099Ints) {
    if (gaOnly && !isGaState(form.state)) continue;
    add(form.owner, Math.max(0, form.box1InterestCents));
  }
  for (const form of input.form1099Divs) {
    if (gaOnly && !isGaState(form.state)) continue;
    add(form.owner, Math.max(0, sumSafeCents([form.box1aOrdinaryDividendsCents, -form.usTreasuryDividendCents])));
  }
  return { primaryCents, spouseCents, jointCents, unattributedCents };
}

export function gaRetirementExclusion(
  input: TaxReturnInput,
  federal: StateFederalContext,
  gaAgiCents: number,
  treasuryCents: number,
  math: LineMath,
): { exclusionCents: number; warnings: EngineWarning[] } {
  const isJoint = filerCount(input) === 2;
  const primaryCap = gaPersonRetirementCapCents(input.primaryAge, isPrimaryAtLeastAge(input, 65));
  const spouseCap = isJoint ? gaPersonRetirementCapCents(input.spouseAge, isSpouseAtLeastAge(input, 65)) : 0;
  const qualifyingCount = (primaryCap > 0 ? 1 : 0) + (spouseCap > 0 ? 1 : 0);
  if (qualifyingCount === 0) return { exclusionCents: 0, warnings: [] };
  const primaryIraCents = federal.primaryTaxableIraDistributionCents ?? 0;
  const spouseIraCents = federal.spouseTaxableIraDistributionCents ?? 0;
  const primaryRentsCents = federal.primaryNetMiscRentsCents ?? 0;
  const spouseRentsCents = federal.spouseNetMiscRentsCents ?? 0;
  const earnedLimit = d(input.taxYear >= 2024 ? 5_000 : 4_000);
  const otherUnearnedCents = sumSafeCents([
    federal.allowableCapitalGainLossCents ?? 0,
    sumSafeCents([federal.scheduleEOrdinaryIncomeCents ?? 0, -primaryRentsCents, -spouseRentsCents, -(federal.miscRoyaltiesCents ?? 0)]),
  ]);
  const primaryNonIraPensionCents = federal.primaryTaxableNonIraPensionCents ?? 0;
  const spouseNonIraPensionCents = federal.spouseTaxableNonIraPensionCents ?? 0;
  const primarySeProfitCents = federal.primarySeProfitCents ?? 0;
  const spouseSeProfitCents = federal.spouseSeProfitCents ?? 0;
  const jointUnearnedCents = sumSafeCents([
    federal.taxableInterestCents,
    federal.ordinaryDividendsCents,
    -treasuryCents,
    otherUnearnedCents,
  ]);
  const attributedInvestment = gaInvestmentByOwnerCents(input);
  const attributedInvestmentCents = sumSafeCents([
    attributedInvestment.primaryCents,
    attributedInvestment.spouseCents,
    attributedInvestment.jointCents,
  ]);
  const unattributedUnearnedCents = sumSafeCents([jointUnearnedCents, -attributedInvestmentCents]);
  const jointPrimaryShareCents = math.applyRationalRate(attributedInvestment.jointCents, 1n, 2n);
  const jointSpouseShareCents = sumSafeCents([attributedInvestment.jointCents, -jointPrimaryShareCents]);
  if (!isJoint) {
    const primaryIncome = gaSpouseIncomeCents(
      input,
      "primary",
      primarySeProfitCents,
      primaryIraCents,
      primaryRentsCents,
      primaryNonIraPensionCents,
    );
    const unearnedCents = Math.max(0, sumSafeCents([primaryIncome.retirementAndMiscCents, jointUnearnedCents]));
    const eligibleEarnedCents = Math.min(earnedLimit, primaryIncome.earnedCents);
    return { exclusionCents: Math.min(gaAgiCents, primaryCap, sumSafeCents([unearnedCents, eligibleEarnedCents])), warnings: [] };
  }
  if (primaryCap > 0 && spouseCap > 0) {
    const primaryIncome = gaSpouseIncomeCents(
      input,
      "primary",
      primarySeProfitCents,
      primaryIraCents,
      primaryRentsCents,
      primaryNonIraPensionCents,
    );
    const spouseIncome = gaSpouseIncomeCents(
      input,
      "spouse",
      spouseSeProfitCents,
      spouseIraCents,
      spouseRentsCents,
      spouseNonIraPensionCents,
    );
    const primaryUnattributedShareCents = math.applyRationalRate(unattributedUnearnedCents, 1n, 2n);
    const primaryJoint = sumSafeCents([attributedInvestment.primaryCents, jointPrimaryShareCents, primaryUnattributedShareCents]);
    const spouseJoint = sumSafeCents([
      attributedInvestment.spouseCents,
      jointSpouseShareCents,
      sumSafeCents([unattributedUnearnedCents, -primaryUnattributedShareCents]),
    ]);
    const primaryUnearned = Math.max(0, sumSafeCents([primaryIncome.retirementAndMiscCents, primaryJoint]));
    const spouseUnearned = Math.max(0, sumSafeCents([spouseIncome.retirementAndMiscCents, spouseJoint]));
    const primaryExcl = Math.min(primaryCap, sumSafeCents([primaryUnearned, Math.min(earnedLimit, primaryIncome.earnedCents)]));
    const spouseExcl = Math.min(spouseCap, sumSafeCents([spouseUnearned, Math.min(earnedLimit, spouseIncome.earnedCents)]));
    return { exclusionCents: Math.min(gaAgiCents, sumSafeCents([primaryExcl, spouseExcl])), warnings: [] };
  }
  const seniorOwner = primaryCap > 0 ? "primary" : "spouse";
  const qualifyingCapCents = primaryCap > 0 ? primaryCap : spouseCap;
  const seniorSe = seniorOwner === "primary" ? primarySeProfitCents : spouseSeProfitCents;
  const seniorIra = seniorOwner === "primary" ? primaryIraCents : spouseIraCents;
  const seniorRents = seniorOwner === "primary" ? primaryRentsCents : spouseRentsCents;
  const seniorNonIraPension = seniorOwner === "primary" ? primaryNonIraPensionCents : spouseNonIraPensionCents;
  const seniorIncome = gaSpouseIncomeCents(input, seniorOwner, seniorSe, seniorIra, seniorRents, seniorNonIraPension);
  const eligibleEarnedCents = Math.min(earnedLimit, seniorIncome.earnedCents);
  const seniorInvestmentCents =
    seniorOwner === "primary"
      ? sumSafeCents([attributedInvestment.primaryCents, jointPrimaryShareCents])
      : sumSafeCents([attributedInvestment.spouseCents, jointSpouseShareCents]);
  const exclusionCents = Math.min(
    gaAgiCents,
    qualifyingCapCents,
    sumSafeCents([Math.max(0, sumSafeCents([seniorIncome.retirementAndMiscCents, seniorInvestmentCents])), eligibleEarnedCents]),
  );
  const warnings: EngineWarning[] =
    sumSafeCents([attributedInvestment.unattributedCents, otherUnearnedCents]) > 0 && unattributedUnearnedCents > 0
      ? [
          {
            code: "GA_MIXED_AGE_RETIREMENT_EXCLUSION_REVIEW",
            message:
              "Only one spouse qualifies by age (62-64 or 65+); Georgia's retirement exclusion is limited to the qualifying spouse's own allocated wages and retirement income. Verify any unallocated joint investment or retirement income before filing.",
          },
        ]
      : [];
  return { exclusionCents, warnings };
}

function gaW2Box16OrBox1Cents(w: TaxReturnInput["w2s"][number]): number {
  return w.box16StateWagesCents > 0 ? w.box16StateWagesCents : w.box1WagesCents;
}

function gaW2WagesByOwnerCents(input: TaxReturnInput, owner: "primary" | "spouse", includeUntaggedWhenNoTagged: boolean): number {
  const hasAnyTaggedW2 = input.w2s.some((w) => hasStateTag(w.state));
  return Math.max(
    0,
    sumSafeCents(
      input.w2s
        .filter((w) => w.owner === owner && (isGaState(w.state) || (includeUntaggedWhenNoTagged && !hasAnyTaggedW2)))
        .map((w) => (isGaState(w.state) ? gaW2Box16OrBox1Cents(w) : w.box1WagesCents)),
    ),
  );
}

function gaNonresidentRetirementExclusionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  rawSourceCents: number,
  worldwideRetirementExclusionCents: number,
): number {
  if (rawSourceCents <= 0 || worldwideRetirementExclusionCents <= 0) return 0;
  const isJoint = filerCount(input) === 2;
  const primaryCap = gaPersonRetirementCapCents(input.primaryAge, isPrimaryAtLeastAge(input, 65));
  const spouseCap = isJoint ? gaPersonRetirementCapCents(input.spouseAge, isSpouseAtLeastAge(input, 65)) : 0;
  if (primaryCap === 0 && spouseCap === 0) return 0;
  const earnedLimit = d(input.taxYear >= 2024 ? 5_000 : 4_000);
  const primaryW2 = gaW2WagesByOwnerCents(input, "primary", true);
  const spouseW2 = isJoint ? gaW2WagesByOwnerCents(input, "spouse", true) : 0;
  const totalGaW2 = sumSafeCents([primaryW2, spouseW2]);
  const remainingForSe = Math.max(0, sumSafeCents([rawSourceCents, -totalGaW2]));
  const primarySe = Math.min(Math.max(0, federal.primarySeProfitCents ?? 0), remainingForSe);
  const spouseSe = isJoint
    ? Math.min(Math.max(0, federal.spouseSeProfitCents ?? 0), Math.max(0, sumSafeCents([remainingForSe, -primarySe])))
    : 0;
  const primaryExcl = primaryCap > 0 ? Math.min(primaryCap, earnedLimit, sumSafeCents([primaryW2, primarySe])) : 0;
  const spouseExcl = spouseCap > 0 ? Math.min(spouseCap, earnedLimit, sumSafeCents([spouseW2, spouseSe])) : 0;
  return Math.min(rawSourceCents, worldwideRetirementExclusionCents, sumSafeCents([primaryExcl, spouseExcl]));
}

function hasSeparatedGaPeriodRetirementInputs(input: TaxReturnInput, federal: StateFederalContext): boolean {
  const hasUnseparatedForm1099R = input.form1099Rs.some((r) => form1099RTaxableCents(r) > 0 && !hasStateTag(r.state));
  const hasUnseparatedInt = input.form1099Ints.some((f) => f.box1InterestCents > 0 && !hasStateTag(f.state));
  const hasUnseparatedDiv = input.form1099Divs.some(
    (f) => sumSafeCents([f.box1aOrdinaryDividendsCents, -f.usTreasuryDividendCents]) > 0 && !hasStateTag(f.state),
  );
  const hasUnseparatedMisc = input.form1099Miscs.some(
    (m) => sumSafeCents([m.subjectToSeTax ? 0 : m.box2RoyaltiesCents, form1099MiscOtherIncomeCents(m)]) > 0 && !hasStateTag(m.state),
  );
  const hasUnseparatedW2 = input.w2s.some((w) => w.box1WagesCents > 0 && !hasStateTag(w.state));
  const hasForm8606MixedIra =
    (input.form8606 !== undefined || input.spouseForm8606 !== undefined) &&
    input.form1099Rs.some((r) => r.iraSepSimple && isGaState(r.state)) &&
    input.form1099Rs.some((r) => r.iraSepSimple && !isGaState(r.state));
  const primaryRentsCents = federal.primaryNetMiscRentsCents ?? 0;
  const spouseRentsCents = federal.spouseNetMiscRentsCents ?? 0;
  const otherUnearnedCents = sumSafeCents([
    federal.allowableCapitalGainLossCents ?? 0,
    sumSafeCents([federal.scheduleEOrdinaryIncomeCents ?? 0, -primaryRentsCents, -spouseRentsCents, -(federal.miscRoyaltiesCents ?? 0)]),
  ]);
  const hasUntaggedNonFormIncome =
    otherUnearnedCents > 0 ||
    primaryRentsCents > 0 ||
    spouseRentsCents > 0 ||
    (federal.primarySeProfitCents ?? 0) > 0 ||
    (federal.spouseSeProfitCents ?? 0) > 0;
  return !(
    hasUnseparatedForm1099R ||
    hasUnseparatedInt ||
    hasUnseparatedDiv ||
    hasUnseparatedMisc ||
    hasUnseparatedW2 ||
    hasForm8606MixedIra ||
    hasUntaggedNonFormIncome
  );
}

function gaPeriodSeparatedRetirementExclusionCents(
  input: TaxReturnInput,
  rawSourceCents: number,
  worldwideRetirementExclusionCents: number,
  math: LineMath,
): number {
  const isJoint = filerCount(input) === 2;
  const primaryCap = gaPersonRetirementCapCents(input.primaryAge, isPrimaryAtLeastAge(input, 65));
  const spouseCap = isJoint ? gaPersonRetirementCapCents(input.spouseAge, isSpouseAtLeastAge(input, 65)) : 0;
  if (primaryCap === 0 && spouseCap === 0) return 0;
  const earnedLimit = d(input.taxYear >= 2024 ? 5_000 : 4_000);
  const gaRetirementByOwner = (owner: "primary" | "spouse") => {
    const r1099 = input.form1099Rs
      .filter((r) => (r.owner ?? "primary") === owner && isGaState(r.state))
      .map((r) => form1099RTaxableCents(r));
    const misc = input.form1099Miscs
      .filter((m) => miscOwner(m, input) === owner && isGaState(m.state))
      .map((m) => sumSafeCents([m.subjectToSeTax ? 0 : m.box2RoyaltiesCents, form1099MiscOtherIncomeCents(m)]));
    return sumSafeCents([...r1099, ...misc]);
  };
  const inv = gaInvestmentByOwnerCents(input, true);
  const jointPrimaryShare = math.applyRationalRate(inv.jointCents, 1n, 2n);
  const jointSpouseShare = sumSafeCents([inv.jointCents, -jointPrimaryShare]);
  const primaryEarned = gaW2WagesByOwnerCents(input, "primary", false);
  const spouseEarned = isJoint ? gaW2WagesByOwnerCents(input, "spouse", false) : 0;
  if (!isJoint) {
    const unearned = Math.max(0, sumSafeCents([gaRetirementByOwner("primary"), inv.primaryCents, inv.jointCents, inv.unattributedCents]));
    return Math.min(
      rawSourceCents,
      worldwideRetirementExclusionCents,
      primaryCap,
      sumSafeCents([unearned, Math.min(earnedLimit, primaryEarned)]),
    );
  }
  if (primaryCap > 0 && spouseCap > 0) {
    const primaryUnattr = math.applyRationalRate(inv.unattributedCents, 1n, 2n);
    const spouseUnattr = sumSafeCents([inv.unattributedCents, -primaryUnattr]);
    const primaryUnearned = Math.max(0, sumSafeCents([gaRetirementByOwner("primary"), inv.primaryCents, jointPrimaryShare, primaryUnattr]));
    const spouseUnearned = Math.max(0, sumSafeCents([gaRetirementByOwner("spouse"), inv.spouseCents, jointSpouseShare, spouseUnattr]));
    const primaryExcl = Math.min(primaryCap, sumSafeCents([primaryUnearned, Math.min(earnedLimit, primaryEarned)]));
    const spouseExcl = Math.min(spouseCap, sumSafeCents([spouseUnearned, Math.min(earnedLimit, spouseEarned)]));
    return Math.min(rawSourceCents, worldwideRetirementExclusionCents, sumSafeCents([primaryExcl, spouseExcl]));
  }
  const seniorOwner = primaryCap > 0 ? "primary" : "spouse";
  const cap = primaryCap > 0 ? primaryCap : spouseCap;
  const earned = seniorOwner === "primary" ? primaryEarned : spouseEarned;
  const seniorInv =
    seniorOwner === "primary" ? sumSafeCents([inv.primaryCents, jointPrimaryShare]) : sumSafeCents([inv.spouseCents, jointSpouseShare]);
  const unearned = Math.max(0, sumSafeCents([gaRetirementByOwner(seniorOwner), seniorInv]));
  return Math.min(rawSourceCents, worldwideRetirementExclusionCents, cap, sumSafeCents([unearned, Math.min(earnedLimit, earned)]));
}

function gaColumnCTipsOvertimeExclusionCents(
  input: TaxReturnInput,
  gaAgiCents: number,
  rawSourceCents: number,
  remainingSourceCents: number,
  tipsOvertimeExclusionCents: number,
  math: LineMath,
): number {
  if (tipsOvertimeExclusionCents <= 0 || remainingSourceCents <= 0) return 0;
  const hasAnyTaggedW2 = input.w2s.some((w) => hasStateTag(w.state));
  const totalW2Cents = Math.max(0, sumSafeCents(input.w2s.map((w) => w.box1WagesCents)));
  if (hasAnyTaggedW2 && totalW2Cents > 0) {
    const gaW2Cents = Math.max(0, sumSafeCents(input.w2s.filter((w) => isGaState(w.state)).map(gaW2Box16OrBox1Cents)));
    const shareCents = math.applyRationalRate(tipsOvertimeExclusionCents, BigInt(gaW2Cents), BigInt(totalW2Cents));
    return Math.min(remainingSourceCents, tipsOvertimeExclusionCents, shareCents);
  }
  if (gaAgiCents <= 0) return 0;
  const shareCents = math.applyRationalRate(tipsOvertimeExclusionCents, BigInt(Math.min(rawSourceCents, gaAgiCents)), BigInt(gaAgiCents));
  return Math.min(remainingSourceCents, tipsOvertimeExclusionCents, shareCents);
}

export function gaSchedule3ColumnCAdjustments(
  input: TaxReturnInput,
  federal: StateFederalContext,
  entry: StateResidency,
  gaAgiCents: number,
  rawSourceCents: number,
  worldwideRetirementExclusionCents: number,
  tipsOvertimeExclusionCents: number,
  math: LineMath,
): { retirementExclusionCents: number; tipsOvertimeExclusionCents: number; totalExclusionCents: number; warnings: EngineWarning[] } {
  const warnings: EngineWarning[] = [];
  let colCRetirementCents = 0;
  if (worldwideRetirementExclusionCents > 0 && rawSourceCents > 0) {
    if (entry.residency === "nonresident") {
      colCRetirementCents = gaNonresidentRetirementExclusionCents(input, federal, rawSourceCents, worldwideRetirementExclusionCents);
    } else if (entry.residency === "part_year") {
      colCRetirementCents = gaPeriodSeparatedRetirementExclusionCents(input, rawSourceCents, worldwideRetirementExclusionCents, math);
      if (!hasSeparatedGaPeriodRetirementInputs(input, federal)) {
        warnings.push({
          code: "GA_PART_YEAR_RETIREMENT_EXCLUSION_REVIEW",
          message:
            "Georgia part-year Schedule 3 Line 7 Column C limits the retirement income exclusion to Georgia-tagged retirement income plus eligible Georgia earned income when inputs are not separated by state; verify the Georgia-period retirement exclusion amount before filing.",
        });
      }
    }
  }
  const roundedRetirementCents = Math.min(rawSourceCents, math.line(colCRetirementCents));
  const remainingSourceCents = Math.max(0, sumSafeCents([rawSourceCents, -roundedRetirementCents]));
  const roundedTipsOvertimeCents = Math.min(
    remainingSourceCents,
    math.line(
      gaColumnCTipsOvertimeExclusionCents(input, gaAgiCents, rawSourceCents, remainingSourceCents, tipsOvertimeExclusionCents, math),
    ),
  );
  const totalExclusionCents = Math.min(rawSourceCents, sumSafeCents([roundedRetirementCents, roundedTipsOvertimeCents]));
  return {
    retirementExclusionCents: roundedRetirementCents,
    tipsOvertimeExclusionCents: roundedTipsOvertimeCents,
    totalExclusionCents,
    warnings,
  };
}
