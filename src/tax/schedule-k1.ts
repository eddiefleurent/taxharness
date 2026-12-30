import type { EngineWarning } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { ScheduleK1Detail } from "./core/schemas-k1.js";
import {
  type AtRiskActivityInput,
  type AtRiskTierTotals,
  BASIS_LOSS_CATEGORIES,
  type BasisLossCategory,
  type PartnershipBasisInput,
  SCORP_INCREASE_FIELDS,
  type SCorpBasisInput,
} from "./core/schemas-pass-through.js";
import { zip } from "./core/zip.js";
import { calculateForm6198 } from "./form-6198.js";
import { calculateForm7203, calculatePartnershipBasis, proRataShares } from "./form-7203.js";

interface K1CategoryTier {
  category: BasisLossCategory;
  grossCents: number;
  afterBasisCents: number;
  afterAtRiskCents: number;
}

export interface K1TierRow {
  id: string;
  entityName: string;
  form: ScheduleK1Detail["form"];
  categories: K1CategoryTier[];
  basisTracked: boolean;
  atRiskTracked: boolean;
  priorAtRiskUsedCents: number;
  priorAtRiskUsedByTier: AtRiskTierTotals;
}

interface K1TierInputs {
  sCorpBases: SCorpBasisInput[];
  partnershipBases: PartnershipBasisInput[];
  atRiskActivities: AtRiskActivityInput[];
}

function loss(value: number): number {
  return Math.max(0, -value);
}

function gain(value: number): number {
  return Math.max(0, value);
}

export function k1CurrentLosses(k1: ScheduleK1Detail): Record<BasisLossCategory, number> {
  return {
    ordinaryBusiness: loss(k1.ordinaryBusinessCents),
    netRentalRealEstate: loss(k1.netRentalRealEstateCents),
    otherNetRental: loss(k1.otherNetRentalCents),
    netCapital: sumSafeCents([loss(k1.netShortTermCapitalGainCents), loss(k1.netLongTermCapitalGainCents)]),
    netSection1231: loss(k1.netSection1231GainCents),
    other: loss(k1.otherIncomeLossCents),
    section179: k1.section179Cents,
    charitable: k1.charitableCashCents,
    investmentInterest: k1.investmentInterestCents,
    section59e: 0,
    otherDeductions: k1.otherDeductionsCents,
    foreignTaxes: k1.foreignTaxesPaidCents,
  };
}

function k1ActivityIncome(k1: ScheduleK1Detail): number {
  return sumSafeCents([
    gain(k1.ordinaryBusinessCents),
    gain(k1.netRentalRealEstateCents),
    gain(k1.otherNetRentalCents),
    gain(k1.otherIncomeLossCents),
    gain(k1.netShortTermCapitalGainCents),
    gain(k1.netLongTermCapitalGainCents),
    gain(k1.netSection1231GainCents),
  ]);
}

function basisIncreases(k1: ScheduleK1Detail): Partial<Record<(typeof SCORP_INCREASE_FIELDS)[number], number>> {
  return {
    ordinaryBusinessIncomeCents: gain(k1.ordinaryBusinessCents),
    netRentalRealEstateIncomeCents: gain(k1.netRentalRealEstateCents),
    otherNetRentalIncomeCents: gain(k1.otherNetRentalCents),
    interestIncomeCents: k1.interestCents,
    ordinaryDividendsCents: k1.ordinaryDividendsCents,
    royaltiesCents: k1.royaltiesCents,
    netCapitalGainCents: sumSafeCents([gain(k1.netShortTermCapitalGainCents), gain(k1.netLongTermCapitalGainCents)]),
    netSection1231GainCents: gain(k1.netSection1231GainCents),
    otherIncomeCents: gain(k1.otherIncomeLossCents),
    taxExemptIncomeCents: k1.taxExemptIncomeCents,
  };
}

function mergedLosses(record: SCorpBasisInput["losses"], current: Record<BasisLossCategory, number>) {
  return Object.fromEntries(
    BASIS_LOSS_CATEGORIES.map((category) => [
      category,
      {
        currentCents: sumSafeCents([record[category]?.currentCents ?? 0, current[category]]),
        carryoverCents: record[category]?.carryoverCents ?? 0,
      },
    ]),
  );
}

function mergeSCorp(record: SCorpBasisInput, k1: ScheduleK1Detail): SCorpBasisInput {
  const add = basisIncreases(k1);
  const increases = { ...record.increases };
  for (const field of SCORP_INCREASE_FIELDS) increases[field] = sumSafeCents([record.increases[field] ?? 0, add[field] ?? 0]);
  return {
    ...record,
    increases,
    distributionsCents: sumSafeCents([record.distributionsCents, k1.distributionsCents]),
    nondeductibleExpensesCents: sumSafeCents([record.nondeductibleExpensesCents, k1.nondeductibleExpensesCents]),
    losses: mergedLosses(record.losses, k1CurrentLosses(k1)),
  };
}

function mergePartnership(record: PartnershipBasisInput, k1: ScheduleK1Detail): PartnershipBasisInput {
  return {
    ...record,
    incomeCents: sumSafeCents([record.incomeCents, ...Object.values(basisIncreases(k1))]),
    distributionsCents: sumSafeCents([record.distributionsCents, k1.distributionsCents]),
    nondeductibleExpensesCents: sumSafeCents([record.nondeductibleExpensesCents, k1.nondeductibleExpensesCents]),
    losses: mergedLosses(record.losses, k1CurrentLosses(k1)),
  };
}

interface BasisTier {
  gross: number[];
  allowed: number[];
  tracked: boolean;
}

function basisTier(k1: ScheduleK1Detail, inputs: K1TierInputs): BasisTier {
  const current = k1CurrentLosses(k1);
  const untracked = {
    gross: BASIS_LOSS_CATEGORIES.map((c) => current[c]),
    allowed: BASIS_LOSS_CATEGORIES.map((c) => current[c]),
    tracked: false,
  };
  if (k1.form === "1120S") {
    const index = inputs.sCorpBases.findIndex((b) => b.k1Id === k1.id);
    const record = inputs.sCorpBases[index];
    if (!record) return untracked;
    const merged = mergeSCorp(record, k1);
    inputs.sCorpBases[index] = merged;
    const rows = calculateForm7203(merged).losses;
    return {
      gross: rows.map((r) => sumSafeCents([r.currentCents, r.carryoverInCents])),
      allowed: rows.map((r) => sumSafeCents([r.allowedFromStockCents, r.allowedFromDebtCents])),
      tracked: true,
    };
  }
  if (k1.form === "1065") {
    const index = inputs.partnershipBases.findIndex((b) => b.k1Id === k1.id);
    const record = inputs.partnershipBases[index];
    if (!record) return untracked;
    const merged = mergePartnership(record, k1);
    inputs.partnershipBases[index] = merged;
    const rows = calculatePartnershipBasis(merged).losses;
    return {
      gross: rows.map((r) => sumSafeCents([r.currentCents, r.carryoverInCents])),
      allowed: rows.map((r) => r.allowedFromStockCents),
      tracked: true,
    };
  }
  return untracked;
}

const ZERO_TIER_TOTALS: AtRiskTierTotals = { capitalCents: 0, section1231Cents: 0, ordinaryCents: 0, taxPreferenceCents: 0 };
const TIER3_K1_CATEGORIES: readonly BasisLossCategory[] = [
  "ordinaryBusiness",
  "netRentalRealEstate",
  "otherNetRental",
  "other",
  "section179",
  "investmentInterest",
  "otherDeductions",
];

function categoryAmount(afterBasis: readonly number[], category: BasisLossCategory): number {
  return sumSafeCents(
    zip(BASIS_LOSS_CATEGORIES.slice(), afterBasis)
      .filter(([c]) => c === category)
      .map(([, v]) => v),
  );
}

function k1Share(used: number, basisLoss: number, activityIncomeLoss: number, deductions = 0): number {
  const offset = Math.min(basisLoss, gain(activityIncomeLoss));
  const remaining = sumSafeCents([basisLoss, -offset]);
  const [share] = proRataShares(used, [remaining, loss(activityIncomeLoss), deductions]);
  return sumSafeCents([offset, share]);
}

function atRiskAllowed(afterBasis: readonly number[], income: number, record: AtRiskActivityInput) {
  const capLoss = categoryAmount(afterBasis, "netCapital");
  const s1231Loss = categoryAmount(afterBasis, "netSection1231");
  const tier3Weights = TIER3_K1_CATEGORIES.map((c) => categoryAmount(afterBasis, c));
  const tier3Total = sumSafeCents(tier3Weights);
  const prefLoss = categoryAmount(afterBasis, "section59e");
  const merged: AtRiskActivityInput = {
    ...record,
    ordinaryIncomeCents: sumSafeCents([record.ordinaryIncomeCents, -tier3Total]),
    dispositionGainLossCents: sumSafeCents([record.dispositionGainLossCents, -capLoss]),
    section1231LossCents: sumSafeCents([record.section1231LossCents, s1231Loss]),
    otherIncomeCents: sumSafeCents([record.otherIncomeCents, income]),
    taxPreferenceDeductionsCents: sumSafeCents([record.taxPreferenceDeductionsCents, prefLoss]),
  };
  const result = calculateForm6198(merged);
  const used = result.currentUsedByTier;
  const ordinary = k1Share(used.ordinaryCents, tier3Total, record.ordinaryIncomeCents, record.otherDeductionsCents);
  const capital = k1Share(used.capitalCents, capLoss, record.dispositionGainLossCents);
  const [section1231] = proRataShares(used.section1231Cents, [s1231Loss, record.section1231LossCents]);
  const [preference] = proRataShares(used.taxPreferenceCents, [prefLoss, record.taxPreferenceDeductionsCents]);
  const tier3Allowed = proRataShares(ordinary, tier3Weights);
  const allowed = zip(BASIS_LOSS_CATEGORIES.slice(), afterBasis).map(([category, amount]) => {
    if (category === "netCapital") return capital;
    if (category === "netSection1231") return section1231;
    if (category === "section59e") return preference;
    if (category === "charitable" || category === "foreignTaxes") return amount;
    return sumSafeCents(
      zip(TIER3_K1_CATEGORIES.slice(), tier3Allowed)
        .filter(([c]) => c === category)
        .map(([, v]) => v),
    );
  });
  const priorUsedByTier = result.priorUsedByTier;
  const priorUsed = sumSafeCents([
    priorUsedByTier.capitalCents,
    priorUsedByTier.section1231Cents,
    priorUsedByTier.ordinaryCents,
    priorUsedByTier.taxPreferenceCents,
  ]);
  return { merged, allowed, priorUsed, priorUsedByTier };
}

export function k1TierRows(k1s: readonly ScheduleK1Detail[], inputs: K1TierInputs): { rows: K1TierRow[]; warnings: EngineWarning[] } {
  const warnings: EngineWarning[] = [];
  const rows = k1s.map((k1): K1TierRow => {
    const basis = basisTier(k1, inputs);
    const index = inputs.atRiskActivities.findIndex((a) => a.k1Id === k1.id && k1.form !== "1041");
    const record = inputs.atRiskActivities[index];
    const atRisk = record ? atRiskAllowed(basis.allowed, k1ActivityIncome(k1), record) : undefined;
    if (atRisk) inputs.atRiskActivities[index] = atRisk.merged;
    const afterAtRisk = atRisk?.allowed ?? basis.allowed;
    return {
      id: k1.id,
      entityName: k1.entityName,
      form: k1.form,
      categories: zip(zip(BASIS_LOSS_CATEGORIES.slice(), basis.gross), zip(basis.allowed, afterAtRisk)).map(
        ([[category, grossCents], [afterBasisCents, afterAtRiskCents]]) => ({ category, grossCents, afterBasisCents, afterAtRiskCents }),
      ),
      basisTracked: basis.tracked,
      atRiskTracked: atRisk !== undefined,
      priorAtRiskUsedCents: atRisk?.priorUsed ?? 0,
      priorAtRiskUsedByTier: atRisk?.priorUsedByTier ?? ZERO_TIER_TOTALS,
    };
  });
  if (rows.some((row) => !row.basisTracked && row.form !== "1041" && row.categories.some((c) => c.grossCents > 0)))
    warnings.push({
      code: "PASS_THROUGH_K1_BASIS_UNTRACKED",
      message: "A K-1 reports losses but has no basis record (Form 7203 or partnership basis), so its losses were not limited by basis.",
    });
  return { rows, warnings };
}

type LegacyK1 = NonNullable<TaxReturnInput["k1s"]>[number];

interface K1Form4562Expansion {
  details: readonly ScheduleK1Detail[];
  routings: readonly { section179Cents: number; section179Passive: boolean }[];
  legacyOffset: number;
}

function routingForK1Index(index: number, expansion?: K1Form4562Expansion) {
  if (!expansion || index < expansion.legacyOffset) return undefined;
  return expansion.routings[index - expansion.legacyOffset];
}

function detailForK1Index(index: number, expansion?: K1Form4562Expansion): ScheduleK1Detail | undefined {
  if (!expansion || index < expansion.legacyOffset) return undefined;
  return expansion.details[index - expansion.legacyOffset];
}

export function k1Form4562Inputs(
  k1s: readonly LegacyK1[],
  expansion: K1Form4562Expansion | undefined,
  line: (cents: number) => number,
): { activeK1BusinessIncomeCents: number; k1Section179Cents: number[] } {
  const activeK1BusinessIncomeCents = sumSafeCents(k1s.flatMap((k1) => [line(k1.nonpassiveIncomeCents), -line(k1.nonpassiveLossCents)]));
  const k1Section179Cents = k1s.map((k1, index) => {
    const routing = routingForK1Index(index, expansion);
    return line(routing ? routing.section179Cents : k1.section179Cents);
  });
  return { activeK1BusinessIncomeCents, k1Section179Cents };
}

export function applyForm4562ToK1s(
  input: TaxReturnInput,
  expansion: K1Form4562Expansion | undefined,
  requestedByIndex: readonly number[],
  allowedByIndex: readonly number[] | undefined,
): { effectiveInput: TaxReturnInput; warnings: EngineWarning[] } {
  const k1s = input.k1s;
  if (!k1s || k1s.length === 0) return { effectiveInput: input, warnings: [] };
  const warnings: EngineWarning[] = [];
  let changed = false;
  let emitSeLossReview = false;
  const adjusted = k1s.map((k1, index) => {
    const routing = routingForK1Index(index, expansion);
    const detail = detailForK1Index(index, expansion);
    const requested = requestedByIndex[index] ?? 0;
    const allowed = allowedByIndex?.[index] ?? 0;
    const disallowed = sumSafeCents([requested, -allowed]);
    if (requested === 0 && k1.section179Cents === 0) return k1;
    changed = true;
    const isPassive = routing?.section179Passive === true;
    const passiveNet = isPassive ? sumSafeCents([k1.passiveIncomeCents, -k1.passiveLossCents, -allowed]) : 0;
    const reducesSe = detail !== undefined && detail.form === "1065" && !detail.limitedPartner && detail.selfEmploymentEarningsCents !== 0;
    const prevSe = k1.selfEmploymentEarningsCents ?? 0;
    const nextSe = reducesSe ? sumSafeCents([prevSe, -allowed]) : k1.selfEmploymentEarningsCents;
    if (reducesSe && prevSe >= 0 && (nextSe ?? 0) < 0) emitSeLossReview = true;
    const nextQbi = k1.qbi?.trade && disallowed > 0 ? { ...k1.qbi, qbiCents: sumSafeCents([k1.qbi.qbiCents, disallowed]) } : k1.qbi;
    return {
      ...k1,
      ...(isPassive && { passiveIncomeCents: Math.max(0, passiveNet), passiveLossCents: Math.max(0, -passiveNet) }),
      section179Cents: isPassive ? 0 : allowed,
      ...(nextSe !== undefined && { selfEmploymentEarningsCents: nextSe }),
      ...(nextQbi !== undefined && { qbi: nextQbi }),
    };
  });
  if (emitSeLossReview) {
    warnings.push({
      code: "PASS_THROUGH_K1_SE_LOSS_REVIEW",
      message:
        "A partnership K-1 reports a self-employment loss. Schedule SE uses it as reported; confirm that none of it is a loss suspended by basis or at-risk limits.",
    });
  }
  return { effectiveInput: changed ? { ...input, k1s: adjusted } : input, warnings };
}
