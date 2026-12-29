import { form8949AdjustmentCents } from "./core/capital-adjustments.js";
import { mulRateHalfUp, rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "./core/money.js";
import { type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { StateCode, TaxReturnInputDraft } from "./core/schemas.js";
import { form1099MiscSeCents } from "./core/self-employment.js";
import {
  EQUITY_COMP_WAGE_THRESHOLD_CENTS,
  ESTIMATED_PAYMENT_DUE_THRESHOLD_CENTS,
  findMarginalOrdinaryRate,
  hasW2Box12Code,
  normalizePayerName,
  normalizeStateCode,
} from "./quick-check-helpers.js";
import { combinedScheduleCProfit } from "./quick-check-schedule-c.js";
import { buildMissingDocRadar, buildOpportunities, computeItemizedGap } from "./quick-check-sections.js";
import type { DeductionOpportunity, ItemizedGapSummary, MissingDocCategory, PriorReturnDiffContext } from "./quick-check-types.js";
import type { TaxCalculationResult } from "./results.js";

export type { DeductionOpportunity, ItemizedGapSummary, MissingDocCategory, PriorReturnDiffContext } from "./quick-check-types.js";

interface QuickCheckClue {
  id: string;
  severity: "high" | "info";
  title: string;
  detail: string;
  targetAnchor?: string;
  estimatedImpactCents?: number;
}

interface InferredBasics {
  inferredState: StateCode | null;
  detectedStates: StateCode[];
  multiStateDetected: boolean;
  distinctW2OwnerCount: number;
  suggestFilingStatusCheck: boolean;
}

interface QuickCheckAnalysis {
  inferred: InferredBasics;
  clues: QuickCheckClue[];
  missingDocRadar: MissingDocCategory[];
  itemizedGap: ItemizedGapSummary;
  opportunities: DeductionOpportunity[];
}

export function inferReturnBasics(input: TaxReturnInputDraft): InferredBasics {
  const seen = new Set<StateCode>();
  const recordState = (raw: string | undefined) => {
    const code = normalizeStateCode(raw);
    if (code) seen.add(code);
  };
  const w2s = input.w2s ?? [];
  for (const w2 of w2s) recordState(w2.state);
  for (const r of input.form1099Rs ?? []) recordState(r.state);
  for (const nec of input.form1099Necs ?? []) recordState(nec.state);
  for (const misc of input.form1099Miscs ?? []) recordState(misc.state);
  for (const entry of input.partYearStates ?? []) recordState(entry.state);

  const detectedStates = [...seen];
  const owners = new Set(w2s.flatMap((w2) => (!w2.ownerUncertain && w2.owner !== undefined ? [w2.owner] : [])));
  const distinctW2OwnerCount = owners.size;
  const params = taxParamsFor(input.taxYear, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true);
  const suggestFilingStatusCheck = params.includesSpouseWages
    ? w2s.length > 0 && distinctW2OwnerCount === 1
    : owners.has("primary") && owners.has("spouse");

  return {
    inferredState: detectedStates.length === 1 ? (detectedStates[0] ?? null) : null,
    detectedStates,
    multiStateDetected: detectedStates.length > 1,
    distinctW2OwnerCount,
    suggestFilingStatusCheck,
  };
}

function hasOtherSpouseEarnedIncome(input: TaxReturnInputDraft, w2Owners: ReadonlySet<"primary" | "spouse">): boolean {
  if (w2Owners.size !== 1) return false;
  const otherOwner: "primary" | "spouse" = w2Owners.has("primary") ? "spouse" : "primary";
  const schCOwner = input.scheduleCOwner ?? "primary";
  if (
    (input.form1099Necs ?? []).some((nec) => (nec.owner ?? "primary") === otherOwner && (nec.box1NonemployeeCompensationCents ?? 0) > 0)
  ) {
    return true;
  }
  if ((input.scheduleCBusinesses ?? []).some((biz) => (biz.owner ?? "primary") === otherOwner)) {
    return true;
  }
  if (otherOwner === "spouse" && (input.spouseScheduleCNetProfitCents ?? 0) !== 0) return true;
  if (schCOwner === otherOwner && (input.scheduleCNetProfitCents ?? 0) !== 0) return true;
  if ((input.form1099Miscs ?? []).some((misc) => (misc.owner ?? schCOwner) === otherOwner && form1099MiscSeCents(misc) > 0)) {
    return true;
  }
  if (
    (input.k1s ?? []).some(
      (k1) =>
        (k1.owner ?? "primary") === otherOwner &&
        ((k1.selfEmploymentEarningsCents ?? 0) !== 0 || ((k1.entityType ?? "P") === "P" && (k1.nonpassiveIncomeCents ?? 0) > 0)),
    )
  ) {
    return true;
  }
  if (
    (input.scheduleK1s ?? []).some(
      (k1) =>
        (k1.owner ?? "primary") === otherOwner &&
        ((k1.selfEmploymentEarningsCents ?? 0) !== 0 ||
          (k1.form === "1065" &&
            ((k1.guaranteedPaymentsCents ?? 0) > 0 ||
              (k1.guaranteedPaymentsServicesCents ?? 0) > 0 ||
              (!k1.limitedPartner && (k1.ordinaryBusinessCents ?? 0) > 0)))),
    )
  ) {
    return true;
  }
  if ((input.qbiTrades ?? []).some((trade) => trade.seOwner === otherOwner && trade.qbiCents !== 0)) {
    return true;
  }
  return false;
}

function buildClues(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
  prior: PriorReturnDiffContext | null | undefined,
  params: ReturnTaxParams,
  inferred: InferredBasics,
): QuickCheckClue[] {
  const clues: QuickCheckClue[] = [];
  const seenIds = new Set<string>();
  const addClue = (
    id: string,
    severity: "high" | "info",
    title: string,
    detail: string,
    targetAnchor?: string,
    estimatedImpactCents?: number,
  ) => {
    if (seenIds.has(id)) return;
    seenIds.add(id);
    clues.push({
      id,
      severity,
      title,
      detail,
      ...(targetAnchor !== undefined ? { targetAnchor } : {}),
      ...(estimatedImpactCents !== undefined ? { estimatedImpactCents } : {}),
    });
  };

  const w2s = input.w2s ?? [];
  const box10TotalCents = sumSafeCents(w2s.map((w2) => w2.box10DependentCareBenefitsCents ?? 0));
  if (box10TotalCents > 0 && (input.dependentCareExpensesCents ?? 0) === 0) {
    const marginalRate = rateToRational(findMarginalOrdinaryRate(result, params));
    const rateBps = roundRationalHalfUpToCents(marginalRate.num * 10_000n, marginalRate.den);
    addClue(
      "w2_box10_missing_care",
      "high",
      "Dependent Care FSA benefits reported without care expenses",
      "W-2 Box 10 Dependent Care FSA benefits may be treated as taxable income unless qualifying childcare expenses are entered.",
      "#review-section-obbb",
      mulRateHalfUp(box10TotalCents, rateBps, 10_000),
    );
  }

  const hasPersonalHsa =
    (input.hsa?.directContributionsCents ?? 0) > 0 ||
    (input.hsa?.spouseDirectContributionsCents ?? 0) > 0 ||
    (input.form1099SAs?.length ?? 0) > 0;
  if (hasW2Box12Code(input, "W") && !hasPersonalHsa) {
    addClue(
      "w2_hsa_clue",
      "info",
      "Employer HSA contribution detected",
      "W-2 Box 12 code W shows HSA contributions. Confirm personal HSA contributions or Form 1099-SA distributions.",
      "#review-group-form1099SAs",
    );
  }

  const totalW2WagesCents = sumSafeCents(w2s.map((w2) => w2.box1WagesCents));
  const capitalLots = input.capitalLots ?? [];
  const hasOptionExercise = hasW2Box12Code(input, "V");
  if ((hasOptionExercise || totalW2WagesCents >= EQUITY_COMP_WAGE_THRESHOLD_CENTS) && capitalLots.length === 0) {
    addClue(
      "equity_comp_no_brokerage",
      "info",
      "Check for RSU, ESPP, or stock sales",
      hasOptionExercise
        ? "W-2 Box 12 code V shows a stock option exercise. Add any 1099-B brokerage sales if shares were sold this year."
        : "At this W-2 wage level, pay may include RSU or ESPP shares. Add any 1099-B brokerage sales if shares were sold this year.",
      "#review-group-capitalLots",
    );
  }

  const zeroBasisLots = capitalLots.filter(
    (lot) =>
      lot.proceedsCents > 0 &&
      lot.costBasisCents === 0 &&
      form8949AdjustmentCents({ ...lot, covered: lot.covered ?? true, washSaleDisallowedCents: lot.washSaleDisallowedCents ?? 0 }) === 0,
  );
  if (zeroBasisLots.length > 0) {
    const ordRate = rateToRational(findMarginalOrdinaryRate(result, params));
    const ordRateBps = roundRationalHalfUpToCents(ordRate.num * 10_000n, ordRate.den);
    const shortProceedsCents = sumSafeCents(zeroBasisLots.filter((l) => l.term === "short").map((l) => l.proceedsCents));
    const longProceedsCents = sumSafeCents(zeroBasisLots.filter((l) => l.term === "long").map((l) => l.proceedsCents));
    const impactCents = sumSafeCents([
      mulRateHalfUp(shortProceedsCents, ordRateBps, 10_000),
      mulRateHalfUp(longProceedsCents, 1_500, 10_000),
    ]);
    addClue(
      "zero_basis_lots",
      "high",
      `${zeroBasisLots.length} stock sale lot(s) with $0 cost basis`,
      "Missing RSU or stock cost basis causes full sale proceeds to be taxed as gain. Review Form 1099-B or supplemental basis statements.",
      "#review-group-capitalLots",
      impactCents,
    );
  }

  if (params.includesSpouseWages && w2s.length > 0 && inferred.distinctW2OwnerCount === 1) {
    const w2Owners = new Set(
      w2s.flatMap((w2) => (!w2.ownerUncertain && (w2.owner === "primary" || w2.owner === "spouse") ? [w2.owner] : [])),
    );
    if (!hasOtherSpouseEarnedIncome(input, w2Owners)) {
      addClue(
        "mfj_single_earner_w2",
        "info",
        "Only one spouse has W-2s on a joint return",
        "Confirm whether the other spouse had any W-2s, 1099s, or other income to include.",
        "#review-group-w2s",
      );
    }
  }

  const balanceDueCents = result ? Math.max(0, -result.federal.refundOrOwedCents) : 0;
  const hasSelfEmployment = (input.form1099Necs?.length ?? 0) > 0 || combinedScheduleCProfit(input, params) > 0;
  if ((balanceDueCents >= ESTIMATED_PAYMENT_DUE_THRESHOLD_CENTS || hasSelfEmployment) && (input.fedEstimatedPaymentsCents ?? 0) === 0) {
    addClue(
      "estimated_payments_clue",
      "info",
      "Check quarterly estimated tax payments",
      "With self-employment income or a balance due of $1,000 or more, verify whether any federal quarterly estimated payments were made.",
      "#review-section-manual",
    );
  }

  const currentDependentCount = input.federalDependentCredits?.dependents?.length ?? 0;
  if ((prior?.dependentCount ?? 0) > currentDependentCount) {
    addClue(
      "prior_year_missing_dependents",
      "high",
      "Fewer dependents entered than last year",
      `Prior return included ${prior?.dependentCount ?? 0} dependent(s), while ${currentDependentCount} entered so far.`,
      "#review-section-dependents",
    );
  }

  if (prior?.payers && prior.payers.length > 0) {
    const currentPayers = [
      ...w2s.map((w2) => w2.employer),
      ...(input.form1099Ints ?? []).map((f) => f.payer),
      ...(input.form1099Divs ?? []).map((f) => f.payer),
      ...(input.form1099Rs ?? []).map((f) => f.payer),
      ...(input.form1099Necs ?? []).map((f) => f.payer),
      ...(input.form1099Miscs ?? []).map((f) => f.payer),
      ...capitalLots.map((l) => l.broker),
    ]
      .map(normalizePayerName)
      .filter(Boolean);

    const missingPayers = prior.payers.filter((raw) => {
      const norm = normalizePayerName(raw);
      return (
        norm.length > 0 &&
        !currentPayers.some((cur) => cur === norm || (norm.length >= 4 && cur.includes(norm)) || (cur.length >= 4 && norm.includes(cur)))
      );
    });
    if (missingPayers.length > 0) {
      const preview = missingPayers.slice(0, 4).join(", ");
      const extra = missingPayers.length > 4 ? ` (+${missingPayers.length - 4} more)` : "";
      addClue(
        "prior_year_missing_payers",
        "high",
        "Prior-year payers not yet on this return",
        `Missing documents from: ${preview}${extra}.`,
        "#documents",
      );
    }
  }

  return clues;
}

export function analyzeReturnGaps(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
  prior?: PriorReturnDiffContext | null,
): QuickCheckAnalysis {
  const params = taxParamsFor(input.taxYear, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true);
  const inferred = inferReturnBasics(input);
  const clues = buildClues(input, result, prior, params, inferred);
  const missingDocRadar = buildMissingDocRadar(input, prior);
  const itemizedGap = computeItemizedGap(input, result, params);
  const opportunities = buildOpportunities(input, result, params, itemizedGap);
  return { inferred, clues, missingDocRadar, itemizedGap, opportunities };
}
