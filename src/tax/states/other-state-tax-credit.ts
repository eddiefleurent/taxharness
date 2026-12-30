import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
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
import type { FilingStateCode, OtherStateTaxCreditItem, StateFederalContext } from "./types.js";

export { hasInvestmentOrPassiveIncome, isWageOnlyIncome };

const WISCONSIN_SHARE_SCALE = 10_000n;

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

interface FlatClaimLedger {
  total: number;
  bySource: Map<string, number>;
}

function flatUsesLedger(ledgers: Map<FilingStateCode, FlatClaimLedger>, state: FilingStateCode): FlatClaimLedger {
  const existing = ledgers.get(state);
  if (existing !== undefined) return existing;
  const created: FlatClaimLedger = { total: 0, bySource: new Map<string, number>() };
  ledgers.set(state, created);
  return created;
}

interface PairEvalContext {
  input: TaxReturnInput;
  federal: StateFederalContext;
  math: LineMath;
  residents: readonly OstcDraftRow[];
  nonresidents: readonly OstcDraftRow[];
  flatClaimed: Map<FilingStateCode, FlatClaimLedger>;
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
  if (claimingRow.state.status !== "calculated" || claimingRow.ratio.num <= 0n || claimingRow.apportionedTaxBeforeCreditsCents <= 0) {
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

  if (explicit.doubleTaxedIncomeCents !== undefined) {
    const doubleTaxed = explicit.doubleTaxedIncomeCents;
    const claimingTotalIncome = ostcDenominatorCents(claimingRow, rule, federal, math);
    claimingTaxOnOverlap = claimingTaxOnIncomeCents(claimingRow, otherRow.entry.state, doubleTaxed, rule, input.taxYear, federal, math);
    overlapRatio = claimingTotalIncome > 0 ? Math.min(1, doubleTaxed / claimingTotalIncome) : 0;
    const wiScale = rule?.ratioScale ?? WISCONSIN_SHARE_SCALE;
    if (explicitTaxPaid !== undefined) {
      otherTaxOnOverlap =
        capMethod === "wisconsin"
          ? prorateCentsByIncome(explicitTaxPaid, doubleTaxed, stateAdjustedIncomeCents(otherRow, federal, math), math, wiScale)
          : explicitTaxPaid;
    } else {
      const otherTotalIncome = stateAdjustedIncomeCents(otherRow, federal, math);
      const otherOptions = capMethod === "wisconsin" ? { scale: wiScale } : undefined;
      otherTaxOnOverlap = Math.max(
        0,
        sumSafeCents([taxOnDoubleTaxedIncomeCents(otherRow, doubleTaxed, otherTotalIncome, math, otherOptions), ptetNetAdjustmentCents]),
      );
    }
    if (flatRate !== undefined) {
      claimingTaxOnOverlap = math.applyRationalRate(Math.min(doubleTaxed, claimingRow.taxableIncomeCents), flatRate.num, flatRate.den);
    }
    if (borderStateWorksheetApplies(rule, claimingRow, otherRow, doubleTaxed, input, federal, residents.length, nonresidents.length)) {
      claimingTaxOnOverlap = claimingRow.apportionedTaxBeforeCreditsCents;
      overlapRatio = 1;
    }
  } else {
    if (ratioOverlap.num <= 0n) return;
    const incomeOnFormCents = formIncomeCents(claimingRow, otherRow, rule, math);
    claimingTaxOnOverlap =
      incomeOnFormCents === undefined
        ? taxOnOverlapCents(claimingRow, ratioOverlap, math)
        : claimingTaxOnIncomeCents(claimingRow, otherRow.entry.state, incomeOnFormCents, rule, input.taxYear, federal, math);
    otherTaxOnOverlap =
      explicitTaxPaid ?? Math.max(0, sumSafeCents([taxOnOverlapCents(otherRow, ratioOverlap, math), ptetNetAdjustmentCents]));
    overlapRatio = Number(ratioOverlap.num) / Number(ratioOverlap.den);
  }

  if (rule?.otherStateTaxOnly?.has(otherRow.entry.state) && explicit.doubleTaxedIncomeCents !== 0) {
    claimingTaxOnOverlap = claimingRow.apportionedTaxBeforeCreditsCents;
  }

  const claimCap = remClaim.get(claimingRow.entry.state) ?? 0;
  const remOtherAvailable = remOther.get(otherRow.entry.state) ?? 0;
  const otherCap = explicitTaxPaid ?? Math.max(0, sumSafeCents([remOtherAvailable, ptetNetAdjustmentCents]));
  let creditCents = Math.max(0, Math.min(claimingTaxOnOverlap, otherTaxOnOverlap, claimCap, otherCap));
  if (creditCents > 0 && flatRate !== undefined && explicit.doubleTaxedIncomeCents !== undefined) {
    const qualifyingCents = Math.min(explicit.doubleTaxedIncomeCents, claimingRow.taxableIncomeCents);
    const ledger = flatUsesLedger(flatClaimed, claimingRow.entry.state);
    const sourceKey = `${otherRow.entry.state}:${qualifyingCents}`;
    const claimedForIncome = ledger.bySource.get(sourceKey) ?? 0;
    const incomeCap = sumSafeCents([math.applyRationalRate(qualifyingCents, flatRate.num, flatRate.den), -claimedForIncome]);
    const totalCap = sumSafeCents([math.applyRationalRate(claimingRow.taxableIncomeCents, flatRate.num, flatRate.den), -ledger.total]);
    creditCents = Math.max(0, Math.min(creditCents, incomeCap, totalCap));
    if (creditCents > 0) {
      ledger.bySource.set(sourceKey, sumSafeCents([claimedForIncome, creditCents]));
      ledger.total = sumSafeCents([ledger.total, creditCents]);
    }
  }
  if (creditCents <= 0) return;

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
  if (residents.length === 0 || (nonresidents.length === 0 && partYears.length < 2)) return creditsByState;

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

  if (nonresidents.length > 0) {
    const incomeResidents = residents.filter((row) => !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(row.entry.state));
    const incomeNonresidents = nonresidents.filter((row) => !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(row.entry.state));
    const totalRes = incomeResidents.reduce((total, row) => addR(total, row.ratio), ZERO);
    const totalNr = incomeNonresidents.reduce((total, row) => (row.reciprocity?.exempt ? total : addR(total, row.ratio)), ZERO);
    const excess = subR(addR(totalRes, totalNr), ONE);
    const totalOverlap = totalRes.num > 0n && totalNr.num > 0n ? minR(maxR(excess, ZERO), minR(totalRes, totalNr)) : ZERO;
    const singleNr = incomeNonresidents.length === 1;
    const singleRes = incomeResidents.length === 1;

    for (const res of residents) {
      const resExcluded = EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(res.entry.state);
      const resShare = !resExcluded && totalRes.num > 0n ? divR(res.ratio, totalRes) : ZERO;
      const resRule = OSTC_RULES[res.entry.state];
      const aggregateCandidates: AggregateOstcCandidate[] | undefined =
        !resExcluded &&
        resRule?.aggregatesOutsideStates === true &&
        res.entry.residency === "full_year" &&
        res.otherStatesIncomeTaxCents !== undefined &&
        nonresidents.length >= 2 &&
        nonresidents.every((nr) => !isReverseCreditPair(res.entry.state, nr.entry.state))
          ? []
          : undefined;
      for (const nr of nonresidents) {
        const nrExcluded = EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(nr.entry.state);
        const reverseCredit = isReverseCreditPair(res.entry.state, nr.entry.state);
        const explicit = resolveExplicitOstc(res, nr, singleNr, singleRes);
        const hasExplicit =
          explicit.doubleTaxedIncomeCents !== undefined ||
          explicit.actualOtherStateTaxPaidCents !== undefined ||
          explicit.entityLevelPtetPaidCents !== undefined;
        if (!reverseCredit && !hasExplicit && (wageOnly || nr.reciprocity?.exempt) && hasWageReciprocity(res.entry.state, nr.entry.state))
          continue;
        const overlap =
          !resExcluded && !nrExcluded && totalOverlap.num > 0n && resShare.num > 0n && totalNr.num > 0n
            ? mulR(totalOverlap, mulR(resShare, divR(nr.ratio, totalNr)))
            : ZERO;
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
      if (aggregateCandidates !== undefined && aggregateCandidates.length > 0) {
        applyAggregateOstcGroup({ res, candidates: aggregateCandidates, remClaim: remRes, remOther: remNr, creditsByState, input, math });
      }
    }
  }

  if (partYears.length >= 2) {
    const incomePartYears = partYears.filter((row) => !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(row.entry.state));
    const totalPy = incomePartYears.reduce((total, row) => addR(total, wageShares?.get(row.entry.state) ?? row.ratio), ZERO);
    const pyExcess = maxR(subR(totalPy, ONE), ZERO);
    const singlePyPair = incomePartYears.length === 2;
    for (let i = 0; i < partYears.length; i++) {
      for (let j = i + 1; j < partYears.length; j++) {
        const a = partYears[i];
        const b = partYears[j];
        if (!a || !b) continue;
        const aToB = a.entry.otherStateCredits?.find((item) => item.otherState === b.entry.state);
        const bToA = b.entry.otherStateCredits?.find((item) => item.otherState === a.entry.state);
        if (aToB || bToA) {
          if (aToB) evaluateOstcPair(ctx, a, b, remRes, remRes, aToB, false, ZERO);
          if (bToA) evaluateOstcPair(ctx, b, a, remRes, remRes, bToA, false, ZERO);
          continue;
        }
        const aTop = singlePyPair && (a.entry.doubleTaxedIncomeCents !== undefined || a.entry.actualOtherStateTaxPaidCents !== undefined);
        const bTop = singlePyPair && (b.entry.doubleTaxedIncomeCents !== undefined || b.entry.actualOtherStateTaxPaidCents !== undefined);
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
        if (
          !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(a.entry.state) &&
          !EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(b.entry.state) &&
          cmpR(pyExcess, MIN_PART_YEAR_RATIO_OVERLAP) > 0
        ) {
          const pairOverlap = minR(pyExcess, minR(a.ratio, b.ratio));
          const reverseCredit = isReverseCreditPair(a.entry.state, b.entry.state);
          evaluateOstcPair(ctx, reverseCredit ? b : a, reverseCredit ? a : b, remRes, remRes, {}, reverseCredit, pairOverlap);
        }
      }
    }
  }

  return creditsByState;
}
