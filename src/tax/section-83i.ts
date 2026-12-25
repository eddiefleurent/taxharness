import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd } from "./core/money.js";
import type { CapitalLot, EquityCompFact, EquityCompPlan } from "./core/schemas.js";
import { dayNumber, parseDate } from "./holding-period.js";

const W2_MEMO_PLANS: readonly EquityCompPlan[] = ["rsu", "espp", "iso", "nso", "83i"];
const SECTION_83I_ELECTION_WINDOW_DAYS = 30;
export const EQUITY_PLAN_LABEL: Record<EquityCompPlan, string> = { rsu: "RSU", espp: "ESPP", iso: "ISO", nso: "NSO", "83i": "IRC 83(i)" };

function equityAcquiredDate(factDate: string | undefined, lotDate: string | undefined): string | undefined {
  return dayNumber(factDate) === undefined ? lotDate : factDate;
}

function section83iElectionTimely(electionDate: string | undefined, acquiredDate: string | undefined): boolean | undefined {
  if (electionDate === undefined) return undefined;
  const electionDay = dayNumber(electionDate);
  const acquiredDay = dayNumber(acquiredDate);
  if (electionDay === undefined || acquiredDay === undefined) return false;
  const delta = electionDay - acquiredDay;
  return delta >= 0 && delta <= SECTION_83I_ELECTION_WINDOW_DAYS;
}

const yearOf = (value: string | undefined): number | undefined => (value ? parseDate(value)?.year : undefined);

function section83iInclusionRecordApplies(electionDate: string | undefined, acquiredDate: string | undefined): boolean {
  return dayNumber(acquiredDate) === undefined || section83iElectionTimely(electionDate, acquiredDate) !== false;
}

export function equityIncomeThisYear(fact: EquityCompFact, lot: CapitalLot): boolean {
  if (fact.plan === "espp" || fact.plan === "iso") return true;
  const acquiredDate = equityAcquiredDate(fact.acquiredDate, lot.dateAcquired);
  if (fact.plan === "83i" && section83iInclusionRecordApplies(fact.section83iElectionDate, acquiredDate)) {
    const inclusionYear = yearOf(fact.section83iInclusionDate);
    if (inclusionYear !== undefined) return inclusionYear === yearOf(lot.dateSold);
  }
  const acquired = yearOf(acquiredDate);
  return acquired === undefined || acquired === yearOf(lot.dateSold);
}

export function section83iW2Warnings(
  box12GGCents: number,
  box12HHCents: number,
  equityCompFacts: readonly EquityCompFact[],
  lotAcquiredDateById?: ReadonlyMap<string, string | undefined>,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (box12HHCents > 0) {
    warnings.push({
      code: "SECTION_83I_DEFERRED_INCOME_TRACKING",
      message: `W-2 Box 12 code HH reports ${formatUsd(box12HHCents)} of aggregate deferred income under IRC 83(i) at year-end. Track the 5-year deferral deadline and inclusion events for these qualified equity grants.`,
      target: { section: "review-group-w2s" },
    });
  }
  if (box12GGCents > 0 && !equityCompFacts.some((fact) => fact.plan === "83i")) {
    warnings.push({
      code: "SECTION_83I_BOX12_GG_INCLUDED",
      message: `W-2 Box 12 code GG reports ${formatUsd(box12GGCents)} of IRC 83(i) qualified equity grant income included in W-2 Box 1 wages. Add an IRC 83(i) equity-comp fact if any of these shares were sold to avoid double-taxing basis.`,
      target: { section: "review-group-capitalLots" },
    });
  }
  for (const fact of equityCompFacts) {
    if (fact.plan !== "83i" || fact.section83iElectionDate === undefined) continue;
    const acquiredDate = equityAcquiredDate(fact.acquiredDate, lotAcquiredDateById?.get(fact.lotId));
    if (section83iElectionTimely(fact.section83iElectionDate, acquiredDate) !== false) continue;
    const electionDay = dayNumber(fact.section83iElectionDate);
    const acquiredDay = dayNumber(acquiredDate);
    const detail =
      electionDay === undefined
        ? `has an invalid section83iElectionDate ("${fact.section83iElectionDate}")`
        : acquiredDay === undefined
          ? "has no readable acquisition date, so the election window cannot be verified"
          : electionDay < acquiredDay
            ? `has section83iElectionDate (${fact.section83iElectionDate}) before acquiredDate (${acquiredDate})`
            : `has section83iElectionDate (${fact.section83iElectionDate}) more than ${SECTION_83I_ELECTION_WINDOW_DAYS} days after acquiredDate (${acquiredDate})`;
    warnings.push({
      code: "SECTION_83I_ELECTION_WINDOW_EXCEEDED",
      message: `IRC 83(i) lot ${fact.lotId} ${detail}. Under IRC section 83(i)(4)(A), the deferral election must be filed within 30 days after the shares are first transferable or no longer subject to substantial risk of forfeiture.`,
      target: { section: "review-group-capitalLots" },
    });
  }
  return warnings;
}

export function equityCompShortfallWarnings(w2ShortfallCents: Record<EquityCompPlan, number>): EngineWarning[] {
  return W2_MEMO_PLANS.filter((plan) => w2ShortfallCents[plan] > 0).map((plan) => ({
    code: "EQUITY_COMP_W2_INCOME_UNCONFIRMED",
    message: `${EQUITY_PLAN_LABEL[plan]} ordinary income of ${formatUsd(w2ShortfallCents[plan])} for sold shares is not matched by W-2 Box 12 Code ${plan === "83i" ? "GG" : "V"} or a Box 14 memo. Confirm it is in W-2 Box 1 wages, or report it as wages.`,
    target: { section: "review-group-capitalLots" },
  }));
}
