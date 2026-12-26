import { form8949AdjustmentCents, form8949AdjustmentCode, form8949GainLossCents } from "./core/capital-adjustments.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { expectDefined, formatUsd, sumSafeCents } from "./core/money.js";
import type { CapitalLot, OpportunityZoneHolding, OpportunityZoneInput } from "./core/schemas.js";
import { dayNumber } from "./holding-period.js";

const QOF_WINDOW_DAYS = 180;
const QOF_EIN_PATTERN = /^\d{2}-\d{7}$/;
const QOF_PLACEHOLDER_EIN = "00-0000000";
const QOF_SEVEN_YEAR_CUTOFF_ISO = "2019-12-31";
const QOF_FIVE_YEAR_CUTOFF_ISO = "2021-12-31";
export const QOF_DESC_PATTERN = /\bqof\b|opportunity\s+fund/i;
const FORM_8997_SPECIAL_GAIN_CODE_PATTERN = /^[A-H]$/;

export interface OpportunityZoneRowResult {
  qofEin: string;
  dateAcquired?: string;
  description: string;
  code: string;
  shortTermDeferredGainCents: number;
  longTermDeferredGainCents: number;
}

export interface OpportunityZoneResult {
  beginningHoldings: OpportunityZoneRowResult[];
  currentYearDeferrals: OpportunityZoneRowResult[];
  inclusionEvents: OpportunityZoneRowResult[];
  endingHoldings: OpportunityZoneRowResult[];
  totalBeginningShortTermCents: number;
  totalBeginningLongTermCents: number;
  totalDeferredShortTermCents: number;
  totalDeferredLongTermCents: number;
  totalDeferredGainCents: number;
  totalInclusionShortTermCents: number;
  totalInclusionLongTermCents: number;
  mandatory2026InclusionShortTermCents: number;
  mandatory2026InclusionLongTermCents: number;
  scheduleDInclusionShortTermGainCents: number;
  scheduleDInclusionLongTermGainCents: number;
  totalEndingShortTermCents: number;
  totalEndingLongTermCents: number;
}

export interface OpportunityZoneEvaluation {
  lots: CapitalLot[];
  result?: OpportunityZoneResult;
  warnings: EngineWarning[];
}

function within180Days(dateSold: string | undefined, investmentDate: string | undefined): boolean {
  if (!dateSold || !investmentDate) return true;
  const soldDay = dayNumber(dateSold);
  const investDay = dayNumber(investmentDate);
  if (soldDay === undefined || investDay === undefined) return true;
  const delta = investDay - soldDay;
  return delta >= 0 && delta <= QOF_WINDOW_DAYS;
}

function validQofEin(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 && trimmed !== QOF_PLACEHOLDER_EIN && QOF_EIN_PATTERN.test(trimmed) ? trimmed : "";
}

function validQofInvestmentDate(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed.length === 0) return undefined;
  return dayNumber(trimmed) !== undefined ? trimmed : undefined;
}

function removeAdjustmentCode(codes: string, code: string): string {
  return [...codes].filter((entry) => entry !== code).join("");
}

function qofDeferralLot(lot: CapitalLot, deferredCents: number, qofEin: string, investmentDate: string | undefined): CapitalLot {
  return {
    id: `${lot.id}#qof-deferral`,
    source: lot.source,
    broker: lot.broker,
    description: qofEin,
    term: lot.term,
    covered: false,
    reportedOn1099B: false,
    ...(investmentDate !== undefined ? { dateAcquired: investmentDate } : {}),
    proceedsCents: 0,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    adjustmentCents: -deferredCents,
    adjustmentCode: "Z",
    ...(lot.owner !== undefined ? { owner: lot.owner } : {}),
  };
}

function validForm8997Code(raw: string | undefined, warnings: EngineWarning[]): string {
  const normalized = raw?.trim().toUpperCase() ?? "";
  if (normalized.length === 0) return "";
  if (FORM_8997_SPECIAL_GAIN_CODE_PATTERN.test(normalized)) return normalized;
  warnings.push({
    code: "QOF_INVALID_SPECIAL_GAIN_CODE",
    message: "Form 8997 Column (d) only accepts Special Gain Codes A through H (or blank); invalid code was omitted.",
  });
  return "";
}

function subtractInclusionEventsFromHoldings(
  holdings: readonly OpportunityZoneRowResult[],
  inclusions: readonly OpportunityZoneRowResult[],
): OpportunityZoneRowResult[] {
  if (inclusions.length === 0) return [...holdings];
  const remaining = holdings.map((row) => ({ ...row }));
  for (const inc of inclusions) {
    let remSt = inc.shortTermDeferredGainCents;
    let remLt = inc.longTermDeferredGainCents;
    const incEin = inc.qofEin.trim();
    const applyPass = (matchEin: boolean) => {
      for (const row of remaining) {
        if (remSt <= 0 && remLt <= 0) break;
        if (matchEin && (incEin.length === 0 || row.qofEin.trim() !== incEin)) continue;
        if (remSt > 0 && row.shortTermDeferredGainCents > 0) {
          const take = Math.min(row.shortTermDeferredGainCents, remSt);
          row.shortTermDeferredGainCents = sumSafeCents([row.shortTermDeferredGainCents, -take]);
          remSt = sumSafeCents([remSt, -take]);
        }
        if (remLt > 0 && row.longTermDeferredGainCents > 0) {
          const take = Math.min(row.longTermDeferredGainCents, remLt);
          row.longTermDeferredGainCents = sumSafeCents([row.longTermDeferredGainCents, -take]);
          remLt = sumSafeCents([remLt, -take]);
        }
      }
    };
    applyPass(true);
    applyPass(false);
  }
  return remaining.filter((row) => row.shortTermDeferredGainCents > 0 || row.longTermDeferredGainCents > 0);
}

function mapHolding(entry: OpportunityZoneHolding, math: LineMath, warnings: EngineWarning[]): OpportunityZoneRowResult {
  return {
    qofEin: entry.qofEin.trim(),
    ...(entry.dateAcquired && { dateAcquired: entry.dateAcquired }),
    description: entry.description?.trim() || "Qualified Opportunity Fund",
    code: validForm8997Code(entry.code, warnings),
    shortTermDeferredGainCents: math.line(entry.shortTermDeferredGainCents),
    longTermDeferredGainCents: math.line(entry.longTermDeferredGainCents),
  };
}

function qofStepUpNetCents(cents: number, dateAcquired: string | undefined, math: LineMath): number {
  const acqDay = cents > 0 && dateAcquired ? dayNumber(dateAcquired) : undefined;
  if (acqDay === undefined) return cents;
  if (acqDay <= expectDefined(dayNumber(QOF_SEVEN_YEAR_CUTOFF_ISO))) return math.applyRationalRate(cents, 85n, 100n);
  if (acqDay <= expectDefined(dayNumber(QOF_FIVE_YEAR_CUTOFF_ISO))) return math.applyRationalRate(cents, 90n, 100n);
  return cents;
}

function computeMandatory2026Inclusion(
  holdings: readonly OpportunityZoneRowResult[],
  explicitShortCents: number,
  explicitLongCents: number,
  math: LineMath,
): { shortTermCents: number; longTermCents: number } {
  let remainingExplicitShort = explicitShortCents;
  let remainingExplicitLong = explicitLongCents;
  let shortTermCents = 0;
  let longTermCents = 0;
  for (const row of holdings) {
    const netShort = qofStepUpNetCents(row.shortTermDeferredGainCents, row.dateAcquired, math);
    const coverShort = Math.min(netShort, remainingExplicitShort);
    remainingExplicitShort = sumSafeCents([remainingExplicitShort, -coverShort]);
    shortTermCents = sumSafeCents([shortTermCents, Math.max(0, sumSafeCents([netShort, -coverShort]))]);
    const netLong = qofStepUpNetCents(row.longTermDeferredGainCents, row.dateAcquired, math);
    const coverLong = Math.min(netLong, remainingExplicitLong);
    remainingExplicitLong = sumSafeCents([remainingExplicitLong, -coverLong]);
    longTermCents = sumSafeCents([longTermCents, Math.max(0, sumSafeCents([netLong, -coverLong]))]);
  }
  return { shortTermCents, longTermCents };
}

function matchedForm8949QofGainCents(
  lots: readonly CapitalLot[],
  qofEins: ReadonlySet<string>,
  math: LineMath,
): { shortTermCents: number; longTermCents: number } {
  let shortTermCents = 0;
  let longTermCents = 0;
  for (const lot of lots) {
    if (lot.id.endsWith("#qof-deferral")) continue;
    if ((lot.qofDeferredGainCents ?? 0) > 0 || form8949AdjustmentCode(lot).includes("Z")) continue;
    const lotEin = lot.qofEin?.trim() ?? "";
    const matchesEin =
      (lotEin.length > 0 && qofEins.has(lotEin)) || [...qofEins].some((ein) => ein.length > 0 && lot.description.includes(ein));
    if (!matchesEin && !QOF_DESC_PATTERN.test(lot.description)) continue;
    const gainCents = math.line(form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot)));
    if (gainCents <= 0) continue;
    if (lot.term === "short") {
      shortTermCents = sumSafeCents([shortTermCents, gainCents]);
    } else {
      longTermCents = sumSafeCents([longTermCents, gainCents]);
    }
  }
  return { shortTermCents, longTermCents };
}

export function applyOpportunityZones(
  lots: readonly CapitalLot[],
  ozInput: OpportunityZoneInput | undefined,
  math: LineMath,
  taxYear?: number,
): OpportunityZoneEvaluation {
  const hasLotQof = lots.some((lot) => (lot.qofDeferredGainCents ?? 0) > 0 || form8949AdjustmentCode(lot).includes("Z"));
  const hasExplicitOz =
    ozInput !== undefined &&
    (ozInput.beginningHoldings.length > 0 ||
      ozInput.currentYearDeferrals.length > 0 ||
      ozInput.inclusionEvents.length > 0 ||
      ozInput.endingHoldings.length > 0);

  if (!hasLotQof && !hasExplicitOz) {
    return { lots: [...lots], result: undefined, warnings: [] };
  }

  const adjustedLots: CapitalLot[] = [];
  const lotDeferralRows: OpportunityZoneRowResult[] = [];
  const warnings: EngineWarning[] = [];

  const addDeferral = (lot: CapitalLot, deferredCents: number, qofEin: string, investmentDate: string | undefined): void => {
    const missingEin = qofEin.length === 0;
    const missingDate = investmentDate === undefined;
    if (missingEin || missingDate) {
      const missingFields = [missingEin ? "QOF EIN" : "", missingDate ? "QOF investment date" : ""].filter((entry) => entry.length > 0);
      warnings.push({
        code: "QOF_DEFERRAL_DETAILS_INCOMPLETE",
        message: `IRC 1400Z-2 QOF deferral for ${lot.description}: missing valid ${missingFields.join(" and ")}. The Form 8949 code Z row leaves missing fields blank; enter a valid QOF EIN and investment date before filing.`,
        target: { section: "review-group-capitalLots" },
      });
    }
    adjustedLots.push(qofDeferralLot(lot, deferredCents, qofEin, investmentDate));
    lotDeferralRows.push({
      qofEin,
      ...(investmentDate !== undefined && { dateAcquired: investmentDate }),
      description: lot.description,
      code: "",
      shortTermDeferredGainCents: lot.term === "short" ? deferredCents : 0,
      longTermDeferredGainCents: lot.term === "long" ? deferredCents : 0,
    });
  };

  for (const sourceLot of lots) {
    const existingCode = form8949AdjustmentCode(sourceLot);
    const hasZCode = existingCode.includes("Z");
    const inferred = existingCode === "Z" ? Math.max(0, -(sourceLot.adjustmentCents ?? 0)) : 0;
    const explicit = sourceLot.qofDeferredGainCents ?? 0;
    const requestedDeferral = explicit > 0 ? explicit : inferred;
    if (requestedDeferral <= 0) {
      if (hasZCode && existingCode.length > 1) {
        warnings.push({
          code: "QOF_COMBINED_ADJUSTMENT_CODE_REVIEW",
          message: `Capital lot ${sourceLot.description} has combined Form 8949 adjustment code ${existingCode} with a single combined adjustment amount. Separate the QOF deferral (code Z) from the non-QOF adjustment onto separate Form 8949 rows before filing; the combined amount was left unchanged.`,
          target: { section: "review-group-capitalLots" },
        });
      }
      adjustedLots.push(sourceLot);
      continue;
    }

    const lot = { ...sourceLot };
    if (hasZCode) {
      const remainingCodes = removeAdjustmentCode(existingCode, "Z");
      if (remainingCodes.length === 0) {
        delete lot.adjustmentCode;
        delete lot.adjustmentCents;
      } else {
        lot.adjustmentCode = remainingCodes;
        if (lot.adjustmentCents !== undefined) {
          lot.adjustmentCents = sumSafeCents([lot.adjustmentCents, requestedDeferral]);
        }
      }
    }
    const inWindow = within180Days(lot.dateSold, lot.qofInvestmentDate);
    if (!inWindow) {
      warnings.push({
        code: "QOF_180_DAY_WINDOW_EXCEEDED",
        message: `IRC 1400Z-2 QOF deferral for ${lot.description}: investment date must be within 180 days of sale date; deferral was not applied.`,
      });
      adjustedLots.push(lot);
      continue;
    }

    const existingAdjCents = form8949AdjustmentCents(lot);
    const realizedGainCents = form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, existingAdjCents);
    const qofEin = validQofEin(lot.qofEin);
    const investmentDate = validQofInvestmentDate(lot.qofInvestmentDate);

    const deferredCents = realizedGainCents > 0 ? Math.min(realizedGainCents, math.line(requestedDeferral)) : 0;
    adjustedLots.push(lot);
    if (deferredCents > 0) {
      addDeferral(lot, deferredCents, qofEin, investmentDate);
    }
  }

  const beginningHoldings = (ozInput?.beginningHoldings ?? []).map((entry) => mapHolding(entry, math, warnings));
  const explicitDeferrals = (ozInput?.currentYearDeferrals ?? []).map((entry) => mapHolding(entry, math, warnings));
  const currentYearDeferrals = [...lotDeferralRows, ...explicitDeferrals];
  const inclusionEvents = (ozInput?.inclusionEvents ?? []).map((entry) => mapHolding(entry, math, warnings));
  const explicitEnding = (ozInput?.endingHoldings ?? []).map((entry) => mapHolding(entry, math, warnings));
  const endingHoldings =
    explicitEnding.length > 0
      ? explicitEnding
      : subtractInclusionEventsFromHoldings([...beginningHoldings, ...currentYearDeferrals], inclusionEvents);

  if (beginningHoldings.length === 0 && currentYearDeferrals.length === 0 && inclusionEvents.length === 0 && endingHoldings.length === 0) {
    return { lots: adjustedLots, result: undefined, warnings };
  }

  const totalBeginningShortTermCents = sumSafeCents(beginningHoldings.map((r) => r.shortTermDeferredGainCents));
  const totalBeginningLongTermCents = sumSafeCents(beginningHoldings.map((r) => r.longTermDeferredGainCents));
  const totalDeferredShortTermCents = sumSafeCents(currentYearDeferrals.map((r) => r.shortTermDeferredGainCents));
  const totalDeferredLongTermCents = sumSafeCents(currentYearDeferrals.map((r) => r.longTermDeferredGainCents));
  const totalDeferredGainCents = sumSafeCents([totalDeferredShortTermCents, totalDeferredLongTermCents]);
  const totalInclusionShortTermCents = sumSafeCents(inclusionEvents.map((r) => r.shortTermDeferredGainCents));
  const totalInclusionLongTermCents = sumSafeCents(inclusionEvents.map((r) => r.longTermDeferredGainCents));
  const mandatory2026 =
    taxYear === 2026
      ? computeMandatory2026Inclusion(
          [...beginningHoldings, ...currentYearDeferrals],
          totalInclusionShortTermCents,
          totalInclusionLongTermCents,
          math,
        )
      : { shortTermCents: 0, longTermCents: 0 };
  const qofEins = new Set(
    [...beginningHoldings, ...currentYearDeferrals, ...inclusionEvents].map((row) => row.qofEin.trim()).filter((ein) => ein.length > 0),
  );
  const matched8949 = matchedForm8949QofGainCents(adjustedLots, qofEins, math);
  const grossInclusionShortCents = sumSafeCents([totalInclusionShortTermCents, mandatory2026.shortTermCents]);
  const grossInclusionLongCents = sumSafeCents([totalInclusionLongTermCents, mandatory2026.longTermCents]);
  const scheduleDInclusionShortTermGainCents = Math.max(0, sumSafeCents([grossInclusionShortCents, -matched8949.shortTermCents]));
  const scheduleDInclusionLongTermGainCents = Math.max(0, sumSafeCents([grossInclusionLongCents, -matched8949.longTermCents]));
  const totalEndingShortTermCents = sumSafeCents(endingHoldings.map((r) => r.shortTermDeferredGainCents));
  const totalEndingLongTermCents = sumSafeCents(endingHoldings.map((r) => r.longTermDeferredGainCents));

  warnings.push({
    code: "FORM_8997_QOF_STATEMENT",
    message: `Attach Form 8997 for Qualified Opportunity Fund (IRC 1400Z-2) holdings and ${formatUsd(totalDeferredGainCents)} of current-year deferred capital gain (Form 8949 code Z).`,
  });

  const totalInclusionCents = sumSafeCents([totalInclusionShortTermCents, totalInclusionLongTermCents]);
  if (totalInclusionCents > 0) {
    const addedToScheduleDCents = sumSafeCents([scheduleDInclusionShortTermGainCents, scheduleDInclusionLongTermGainCents]);
    warnings.push({
      code: "QOF_INCLUSION_REPORT_ON_8949",
      message:
        addedToScheduleDCents > 0
          ? `Form 8997 Part III lists ${formatUsd(totalInclusionCents)} of previously deferred QOF gain included in income this year (${formatUsd(addedToScheduleDCents)} added to Schedule D). Confirm Form 8949 reconciliation and that no duplicate capital lot was entered.`
          : `Form 8997 Part III lists ${formatUsd(totalInclusionCents)} of previously deferred QOF gain matched to existing Form 8949 capital lots. Confirm Form 8949 and Schedule D reconciliation before filing.`,
    });
  }

  return {
    lots: adjustedLots,
    result: {
      beginningHoldings,
      currentYearDeferrals,
      inclusionEvents,
      endingHoldings,
      totalBeginningShortTermCents,
      totalBeginningLongTermCents,
      totalDeferredShortTermCents,
      totalDeferredLongTermCents,
      totalDeferredGainCents,
      totalInclusionShortTermCents,
      totalInclusionLongTermCents,
      mandatory2026InclusionShortTermCents: mandatory2026.shortTermCents,
      mandatory2026InclusionLongTermCents: mandatory2026.longTermCents,
      scheduleDInclusionShortTermGainCents,
      scheduleDInclusionLongTermGainCents,
      totalEndingShortTermCents,
      totalEndingLongTermCents,
    },
    warnings,
  };
}

export function opportunityZoneDeadlineWarnings(result: OpportunityZoneResult | undefined, taxYear: number): EngineWarning[] {
  if (!result || taxYear !== 2026) return [];
  const remainingCents = sumSafeCents([
    result.totalBeginningShortTermCents,
    result.totalBeginningLongTermCents,
    result.totalDeferredGainCents,
  ]);
  if (remainingCents <= 0) return [];
  return [
    {
      code: "QOF_DECEMBER_31_2026_INCLUSION",
      message: `IRC 1400Z-2(b)(1)(B) includes all remaining deferred QOF gain in income on December 31, 2026. Report the ${formatUsd(remainingCents)} of beginning and current-year deferred gain (less any basis step-up) as a 2026 Form 8949 inclusion and Form 8997 Part III event.`,
    },
  ];
}
