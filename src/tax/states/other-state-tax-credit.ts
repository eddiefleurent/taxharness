import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { expectDefined, type Rational, sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import { addR, cmpR, divR, maxR, minR, mulR, ONE, subR, ZERO } from "./apportionment-ratio.js";
import { borderStateWorksheetApplies, hasInvestmentOrPassiveIncome, isWageOnlyIncome } from "./ostc-eligibility.js";
import {
  type AggregateOstcCandidate,
  applyAggregateOstcGroup,
  buildAggregateOstcCandidate,
  claimingTaxOnIncomeCents,
  formIncomeCents,
  hasOtherStateTaxLiability,
  type OstcDraftRow,
  ostcDenominatorCents,
  prorateCentsByIncome,
  resolveOstcPtetAdjustment,
  stateAdjustedIncomeCents,
  taxOnDoubleTaxedIncomeCents,
  taxOnOverlapCents,
} from "./ostc-income-share.js";
import { EXCISE_ONLY_OSTC_EXCLUDED_SOURCES, flatRateForYear, OSTC_RULES } from "./ostc-rules.js";
import { hasWageReciprocity, isReverseCreditPair } from "./other-state-credit-warnings.js";
import { resolveOutOfStatePtetForOstc } from "./ptet-settlement.js";
import type { FilingStateCode, OtherStateTaxCreditItem, StateFederalContext } from "./types.js";

export { hasInvestmentOrPassiveIncome, isWageOnlyIncome };

interface ExplicitOstcInputs {
  doubleTaxedIncomeCents?: number;
  actualOtherStateTaxPaidCents?: number;
  entityLevelPtetPaidCents?: number;
}

const MIN_PART_YEAR_RATIO_OVERLAP: Rational = { num: 1n, den: 1_000n };

function resolveExplicitOstc(res: OstcDraftRow, nr: OstcDraftRow, singleNr: boolean, singleRes: boolean): ExplicitOstcInputs {
  const fromResList = res.entry.otherStateCredits?.find((item) => item.otherState === nr.entry.state);
  const fromNrList = nr.entry.otherStateCredits?.find((item) => item.otherState === res.entry.state);
  const doubleTaxedIncomeCents =
    fromResList?.doubleTaxedIncomeCents ??
    fromNrList?.doubleTaxedIncomeCents ??
    (singleRes ? nr.entry.doubleTaxedIncomeCents : undefined) ??
    (singleNr ? res.entry.doubleTaxedIncomeCents : undefined);
  const actualOtherStateTaxPaidCents =
    fromResList?.actualOtherStateTaxPaidCents ??
    fromNrList?.actualOtherStateTaxPaidCents ??
    (singleRes ? nr.entry.actualOtherStateTaxPaidCents : undefined) ??
    (singleNr ? res.entry.actualOtherStateTaxPaidCents : undefined);
  const entityLevelPtetPaidCents = fromResList?.entityLevelPtetPaidCents ?? fromNrList?.entityLevelPtetPaidCents;
  return { doubleTaxedIncomeCents, actualOtherStateTaxPaidCents, entityLevelPtetPaidCents };
}

interface PairEvalContext {
  input: TaxReturnInput;
  federal: StateFederalContext;
  math: LineMath;
  residents: readonly OstcDraftRow[];
  nonresidents: readonly OstcDraftRow[];
  flatClaimed: Map<FilingStateCode, number>;
  creditsByState: Map<FilingStateCode, OtherStateTaxCreditItem[]>;
  ptetWarningsByState?: Map<FilingStateCode, EngineWarning[]>;
}

function evaluateOstcPair(
  ctx: PairEvalContext,
  claimingRow: OstcDraftRow,
  otherDraft: OstcDraftRow,
  remClaim: Map<FilingStateCode, number>,
  remOther: Map<FilingStateCode, number>,
  explicit: ExplicitOstcInputs,
  reverseCredit: boolean,
  ratioOverlap: Rational,
): void {
  const { input, federal, math, residents, nonresidents, flatClaimed, creditsByState, ptetWarningsByState } = ctx;
  const otherRow = {
    ...otherDraft,
    apportionedTaxBeforeCreditsCents: otherDraft.taxPaidCents ?? otherDraft.apportionedTaxBeforeCreditsCents,
  };
  const rule = OSTC_RULES[claimingRow.entry.state];
  if (EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(otherRow.entry.state) || rule?.excludedSources?.has(otherRow.entry.state)) return;
  const claimingSupported = claimingRow.state.status === "calculated" || claimingRow.state.status === "no_income_tax";
  if (!claimingSupported || claimingRow.ratio.num <= 0n || claimingRow.apportionedTaxBeforeCreditsCents <= 0) {
    return;
  }
  const { eligiblePtetCents, ptetNetAdjustmentCents } = resolveOstcPtetAdjustment(
    claimingRow.entry.state,
    otherRow,
    input,
    explicit.entityLevelPtetPaidCents,
    math,
    ptetWarningsByState,
  );
  if (!hasOtherStateTaxLiability(otherRow, explicit.actualOtherStateTaxPaidCents, eligiblePtetCents)) return;
  const baseExplicitTaxPaid =
    explicit.actualOtherStateTaxPaidCents !== undefined ? math.line(explicit.actualOtherStateTaxPaidCents) : undefined;
  const explicitTaxPaid = baseExplicitTaxPaid !== undefined ? sumSafeCents([baseExplicitTaxPaid, eligiblePtetCents]) : undefined;
  const capMethod = rule?.capMethod;
  const flatRate = capMethod === "flat" ? flatRateForYear(rule, input.taxYear) : undefined;
  let claimingTaxOnOverlap: number;
  let otherTaxOnOverlap: number;
  let overlapRatio: number;
  let appliedFlatRate: Rational | undefined;
  let flatRateOverlapFallback = false;

  if (explicit.doubleTaxedIncomeCents !== undefined) {
    const doubleTaxed = explicit.doubleTaxedIncomeCents;
    const claimingTotalIncome = ostcDenominatorCents(claimingRow, rule, federal, math);
    claimingTaxOnOverlap = claimingTaxOnIncomeCents(claimingRow, otherRow.entry.state, doubleTaxed, rule, input.taxYear, federal, math);
    overlapRatio = claimingTotalIncome > 0 ? Math.min(1, doubleTaxed / claimingTotalIncome) : 0;
    const wiScale = capMethod === "wisconsin" ? expectDefined(rule?.ratioScale) : undefined;
    const proratesExplicitOtherTax = capMethod === "wisconsin" || capMethod === "washington";
    if (explicitTaxPaid !== undefined) {
      otherTaxOnOverlap = proratesExplicitOtherTax
        ? prorateCentsByIncome(explicitTaxPaid, doubleTaxed, stateAdjustedIncomeCents(otherRow, federal, math), math, wiScale)
        : explicitTaxPaid;
    } else {
      const otherTotalIncome = stateAdjustedIncomeCents(otherRow, federal, math);
      otherTaxOnOverlap = Math.max(
        0,
        sumSafeCents([
          taxOnDoubleTaxedIncomeCents(otherRow, doubleTaxed, otherTotalIncome, math, { scale: wiScale }),
          ptetNetAdjustmentCents,
        ]),
      );
    }
    if (flatRate !== undefined) {
      claimingTaxOnOverlap = math.applyRationalRate(Math.min(doubleTaxed, claimingRow.taxableIncomeCents), flatRate.num, flatRate.den);
      appliedFlatRate = flatRate;
    }
    if (borderStateWorksheetApplies(rule, claimingRow, otherRow, doubleTaxed, input, federal, residents.length, nonresidents.length)) {
      claimingTaxOnOverlap = claimingRow.apportionedTaxBeforeCreditsCents;
      overlapRatio = 1;
    }
  } else {
    if (ratioOverlap.num <= 0n) return;
    const incomeOnFormCents = formIncomeCents(claimingRow, otherRow, rule, math, eligiblePtetCents);
    if (incomeOnFormCents === undefined) {
      claimingTaxOnOverlap = taxOnOverlapCents(claimingRow, ratioOverlap, math);
      flatRateOverlapFallback = flatRate !== undefined && claimingRow.entry.residency === "full_year";
    } else if (flatRate !== undefined) {
      claimingTaxOnOverlap = math.applyRationalRate(
        Math.min(incomeOnFormCents, claimingRow.taxableIncomeCents),
        flatRate.num,
        flatRate.den,
      );
      appliedFlatRate = flatRate;
    } else {
      claimingTaxOnOverlap = claimingTaxOnIncomeCents(
        claimingRow,
        otherRow.entry.state,
        incomeOnFormCents,
        rule,
        input.taxYear,
        federal,
        math,
      );
    }
    otherTaxOnOverlap =
      explicitTaxPaid ?? Math.max(0, sumSafeCents([taxOnOverlapCents(otherRow, ratioOverlap, math), ptetNetAdjustmentCents]));
    if (incomeOnFormCents !== undefined) {
      const claimingTotalIncome = ostcDenominatorCents(claimingRow, rule, federal, math);
      overlapRatio = claimingTotalIncome > 0 ? Math.min(1, incomeOnFormCents / claimingTotalIncome) : 0;
    } else {
      overlapRatio = Number(ratioOverlap.num) / Number(ratioOverlap.den);
    }
  }

  if (rule?.otherStateTaxOnly?.has(otherRow.entry.state) && explicit.doubleTaxedIncomeCents !== 0) {
    claimingTaxOnOverlap = claimingRow.apportionedTaxBeforeCreditsCents;
  }

  const claimCap = expectDefined(remClaim.get(claimingRow.entry.state));
  const remOtherAvailable = expectDefined(remOther.get(otherRow.entry.state));
  const otherCap = explicitTaxPaid ?? Math.max(0, sumSafeCents([remOtherAvailable, ptetNetAdjustmentCents]));
  let creditCents = Math.max(0, Math.min(claimingTaxOnOverlap, otherTaxOnOverlap, claimCap, otherCap));
  if (appliedFlatRate !== undefined) {
    const claimedCents = flatClaimed.get(claimingRow.entry.state) ?? 0;
    const taxableCap = math.applyRationalRate(claimingRow.taxableIncomeCents, appliedFlatRate.num, appliedFlatRate.den);
    creditCents = Math.min(creditCents, sumSafeCents([taxableCap, -claimedCents]));
    flatClaimed.set(claimingRow.entry.state, sumSafeCents([claimedCents, creditCents]));
  }
  if (creditCents <= 0) return;
  if (flatRateOverlapFallback && ptetWarningsByState) {
    const warnings = ptetWarningsByState.get(claimingRow.entry.state) ?? [];
    warnings.push({
      code: "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE",
      message: `Estimated ${claimingRow.entry.state} credit for ${otherRow.entry.state} using proportional overlap because ${otherRow.entry.state} and ${claimingRow.entry.state} tax different income bases. Enter doubleTaxedIncomeCents ("Income taxed by both ${claimingRow.entry.state} and ${otherRow.entry.state}") to apply the statutory flat-rate credit.`,
    });
    ptetWarningsByState.set(claimingRow.entry.state, warnings);
  }

  remClaim.set(claimingRow.entry.state, sumSafeCents([claimCap, -creditCents]));
  if (explicitTaxPaid === undefined) {
    const usedFromIndividualTax = Math.min(
      remOtherAvailable,
      Math.max(0, sumSafeCents([creditCents, -Math.max(0, ptetNetAdjustmentCents)])),
    );
    remOther.set(otherRow.entry.state, sumSafeCents([remOtherAvailable, -usedFromIndividualTax]));
  }
  const items = creditsByState.get(claimingRow.entry.state) ?? [];
  items.push({
    otherState: otherRow.entry.state,
    overlapRatio,
    residentTaxOnOverlapCents: reverseCredit ? otherTaxOnOverlap : claimingTaxOnOverlap,
    nonresidentTaxPaidOnOverlapCents: reverseCredit ? claimingTaxOnOverlap : otherTaxOnOverlap,
    creditCents,
    ...(reverseCredit ? { reverseCredit: true } : {}),
    ...(explicit.doubleTaxedIncomeCents !== undefined ? { doubleTaxedIncomeCents: explicit.doubleTaxedIncomeCents } : {}),
    ...(explicitTaxPaid !== undefined ? { actualOtherStateTaxPaidCents: explicitTaxPaid } : {}),
    ...(eligiblePtetCents > 0 ? { entityLevelPtetPaidCents: eligiblePtetCents } : {}),
  });
  creditsByState.set(claimingRow.entry.state, items);
}

export function computeOtherStateTaxCredits(
  drafts: readonly OstcDraftRow[],
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  ptetWarningsByState?: Map<FilingStateCode, EngineWarning[]>,
  wageShares?: ReadonlyMap<FilingStateCode, Rational>,
): Map<FilingStateCode, OtherStateTaxCreditItem[]> {
  const creditsByState = new Map<FilingStateCode, OtherStateTaxCreditItem[]>();
  const byCode = (left: OstcDraftRow, right: OstcDraftRow) => left.entry.state.localeCompare(right.entry.state);
  const residents = drafts.filter((row) => row.entry.residency !== "nonresident").sort(byCode);
  const nonresidents = drafts.filter((row) => row.entry.residency === "nonresident").sort(byCode);
  const partYears = residents.filter((row) => row.entry.residency === "part_year");

  const remRes = new Map<FilingStateCode, number>(residents.map((row) => [row.entry.state, row.apportionedTaxBeforeCreditsCents]));
  const remNr = new Map<FilingStateCode, number>(nonresidents.map((row) => [row.entry.state, row.apportionedTaxBeforeCreditsCents]));
  const ctx: PairEvalContext = {
    input,
    federal,
    math,
    residents,
    nonresidents,
    flatClaimed: new Map(),
    creditsByState,
    ptetWarningsByState,
  };
  const wageOnly = isWageOnlyIncome(input, federal);

  const incomeResidents = residents.filter((row) => !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(row.entry.state));
  const incomeNonresidents = nonresidents.filter((row) => !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(row.entry.state));
  const singleNr = incomeNonresidents.length === 1;
  const singleResFor = (res: OstcDraftRow): boolean =>
    EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(res.entry.state) ? residents.length === 1 : incomeResidents.length === 1;
  const hasEligiblePtet = (claimingState: FilingStateCode, otherRow: OstcDraftRow, entityLevelPtetPaidCents?: number): boolean =>
    resolveOutOfStatePtetForOstc(claimingState, otherRow.entry.state, input, entityLevelPtetPaidCents, math).eligiblePtetPaidCents > 0;
  const computeResNrOverlap = (res: OstcDraftRow, nr: OstcDraftRow): Rational => {
    if (EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(res.entry.state)) return ZERO;
    const nrRatioOf = (row: OstcDraftRow) =>
      row.ostcPreExclusionRatio &&
      hasEligiblePtet(res.entry.state, row, resolveExplicitOstc(res, row, singleNr, singleResFor(res)).entityLevelPtetPaidCents)
        ? row.ostcPreExclusionRatio
        : row.ratio;
    const totalRes = incomeResidents.reduce((total, row) => addR(total, row.ratio), ZERO);
    const totalNr = incomeNonresidents.reduce((total, row) => (row.reciprocity?.exempt ? total : addR(total, nrRatioOf(row))), ZERO);
    const excess = subR(addR(totalRes, totalNr), ONE);
    const totalOverlap = minR(maxR(excess, ZERO), minR(totalRes, totalNr));
    return totalOverlap.num > 0n ? mulR(totalOverlap, mulR(divR(res.ratio, totalRes), divR(nrRatioOf(nr), totalNr))) : ZERO;
  };

  for (const res of residents) {
    const resRule = OSTC_RULES[res.entry.state];
    const aggregateCandidates: AggregateOstcCandidate[] | undefined =
      resRule?.aggregatesOutsideStates === true &&
      res.entry.residency === "full_year" &&
      res.otherStatesIncomeTaxCents !== undefined &&
      nonresidents.length >= 2 &&
      nonresidents.every((nr) => !isReverseCreditPair(res.entry.state, nr.entry.state))
        ? []
        : undefined;
    for (const nr of nonresidents) {
      const reverseCredit = isReverseCreditPair(res.entry.state, nr.entry.state);
      const explicit = resolveExplicitOstc(res, nr, singleNr, singleResFor(res));
      const hasExplicit =
        explicit.doubleTaxedIncomeCents !== undefined ||
        explicit.actualOtherStateTaxPaidCents !== undefined ||
        explicit.entityLevelPtetPaidCents !== undefined;
      if (!reverseCredit && !hasExplicit && (wageOnly || nr.reciprocity?.exempt) && hasWageReciprocity(res.entry.state, nr.entry.state))
        continue;
      const overlap = computeResNrOverlap(res, nr);
      if (aggregateCandidates !== undefined && resRule) {
        const candidate = buildAggregateOstcCandidate({
          res,
          nr,
          rule: resRule,
          explicit,
          overlap,
          remOther: remNr,
          input,
          federal,
          math,
          ptetWarningsByState,
        });
        if (candidate) aggregateCandidates.push(candidate);
        continue;
      }
      evaluateOstcPair(
        ctx,
        reverseCredit ? nr : res,
        reverseCredit ? res : nr,
        reverseCredit ? remNr : remRes,
        reverseCredit ? remRes : remNr,
        explicit,
        reverseCredit,
        overlap,
      );
    }
    if (aggregateCandidates !== undefined) {
      applyAggregateOstcGroup({ res, candidates: aggregateCandidates, remClaim: remRes, remOther: remNr, creditsByState, input, math });
    }
  }

  const incomePartYears = partYears.filter((row) => !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(row.entry.state));
  for (const [index, a] of partYears.entries()) {
    for (const b of partYears.slice(index + 1)) {
      const aToB = a.entry.otherStateCredits?.find((item) => item.otherState === b.entry.state);
      const bToA = b.entry.otherStateCredits?.find((item) => item.otherState === a.entry.state);
      if (aToB || bToA) {
        if (aToB) evaluateOstcPair(ctx, a, b, remRes, remRes, aToB, false, ZERO);
        if (bToA) evaluateOstcPair(ctx, b, a, remRes, remRes, bToA, false, ZERO);
        continue;
      }
      const pairAllowsTop =
        EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(a.entry.state) || EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(b.entry.state)
          ? partYears.length === 2
          : incomePartYears.length === 2;
      const aTop = pairAllowsTop && (a.entry.doubleTaxedIncomeCents !== undefined || a.entry.actualOtherStateTaxPaidCents !== undefined);
      const bTop = pairAllowsTop && (b.entry.doubleTaxedIncomeCents !== undefined || b.entry.actualOtherStateTaxPaidCents !== undefined);
      if (aTop || bTop) {
        const claiming = aTop ? a : b;
        const other = aTop ? b : a;
        evaluateOstcPair(
          ctx,
          claiming,
          other,
          remRes,
          remRes,
          {
            doubleTaxedIncomeCents: claiming.entry.doubleTaxedIncomeCents ?? other.entry.doubleTaxedIncomeCents,
            actualOtherStateTaxPaidCents: claiming.entry.actualOtherStateTaxPaidCents ?? other.entry.actualOtherStateTaxPaidCents,
          },
          false,
          ZERO,
        );
        continue;
      }
      if (!EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(a.entry.state) && !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(b.entry.state)) {
        const reverseCredit = isReverseCreditPair(a.entry.state, b.entry.state);
        const claiming = reverseCredit ? b : a;
        const other = reverseCredit ? a : b;
        const otherRatio =
          other.ostcPreExclusionRatio && hasEligiblePtet(claiming.entry.state, other) ? other.ostcPreExclusionRatio : other.ratio;
        const totalPy = incomePartYears.reduce(
          (total, row) => addR(total, wageShares?.get(row.entry.state) ?? (row.entry.state === other.entry.state ? otherRatio : row.ratio)),
          ZERO,
        );
        const pyExcess = maxR(subR(totalPy, ONE), ZERO);
        if (cmpR(pyExcess, MIN_PART_YEAR_RATIO_OVERLAP) > 0) {
          const pairOverlap = minR(pyExcess, minR(claiming.ratio, otherRatio));
          evaluateOstcPair(ctx, claiming, other, remRes, remRes, {}, reverseCredit, pairOverlap);
        }
      }
    }
  }

  return creditsByState;
}
