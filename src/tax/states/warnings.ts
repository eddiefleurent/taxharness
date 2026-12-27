import type { EngineWarning } from "../core/engine-warning.js";
import { isDomiciledInState, isW2Jurisdiction } from "../core/index.js";
import { formatUsd, sumSafeCents } from "../core/money.js";
import { originalW2Index } from "../core/params.js";
import type { TaxReturnInput } from "../core/schemas.js";
import {
  COMMUNITY_PROPERTY_STATE_META,
  isCommunityPropertyIncomeTaxState,
  reconcileStateCommunityEstimatedPayments,
  reconcileStateCommunityWithholding,
  type StateWithholdingReconciliation,
} from "./community-property.js";
import { hasWageReciprocity } from "./other-state-credit-warnings.js";
import { ALL_FILING_STATES, NO_INCOME_TAX_STATES } from "./registry.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

function uncreditedW2StateWithholdingWarnings(input: TaxReturnInput): EngineWarning[] {
  const isUncredited = (w: TaxReturnInput["w2s"][number]) => !isW2Jurisdiction(w.state) && w.box17StateWithheldCents > 0;
  const uncredited = input.w2s.filter(isUncredited);
  const first = uncredited[0];
  if (!first) return [];
  const cents = sumSafeCents(uncredited.map((w) => w.box17StateWithheldCents));
  return [
    {
      code: "W2_STATE_WITHHOLDING_WITHOUT_STATE",
      message: `${uncredited.length} W-2 with Box 17 state withholding has a missing or invalid Box 15 state (${formatUsd(cents)} not credited). Enter the state code to credit it.`,
      target: { group: "w2s", index: originalW2Index(first, input.w2s.indexOf(first)), field: "state" },
    },
  ];
}

function w2StateRows(w2: TaxReturnInput["w2s"][number]): { state: string; withheldCents: number }[] {
  const localRows = w2.localWithholdingRows ?? [];
  const primaryWithheldCents = sumSafeCents([
    w2.box17StateWithheldCents,
    localRows.length > 0 ? 0 : (w2.box19LocalWithheldCents ?? 0),
    w2.unallocatedLocalWithheldCents ?? 0,
    w2.box19NycWithheldCents ?? 0,
    w2.box19YonkersWithheldCents ?? 0,
  ]);
  return [{ state: w2.state, withheldCents: primaryWithheldCents }, ...(w2.additionalStates ?? []), ...localRows].map((row) => ({
    state: row.state.trim().toUpperCase(),
    withheldCents: row.withheldCents,
  }));
}

function isExemptWorkState(state: string, residence: FilingStateCode): boolean {
  const work = ALL_FILING_STATES.find((code) => code === state);
  return work !== undefined && (NO_INCOME_TAX_STATES.includes(work) || hasWageReciprocity(residence, work));
}

export function crossStateW2Warnings(input: TaxReturnInput): EngineWarning[] {
  const residence = input.state;
  if (residence === "none") return [];
  const foreign = [
    ...new Set(
      input.w2s
        .flatMap(w2StateRows)
        .filter(({ state }) => state !== "" && state !== residence)
        .filter(({ state, withheldCents }) => withheldCents > 0 || !isExemptWorkState(state, residence))
        .map(({ state: code }) => (/^[A-Z]{2}$/.test(code) ? code : "non-residence state")),
    ),
  ].sort();
  const uncredited = uncreditedW2StateWithholdingWarnings(input);
  if (foreign.length === 0) return uncredited;
  return [
    {
      code: "STATE_W2_STATE_MISMATCH",
      message: `W-2 Box 15 state (${foreign.join(", ")}) differs from the residence state ${input.state}. If you lived or worked there, list each state in partYearStates so its nonresident or part-year return is calculated.`,
    },
    ...uncredited,
  ];
}

function incompleteAllocationDetail(
  rec: StateWithholdingReconciliation,
  fieldPath: string,
  noun: string,
  reportedLabel: string,
  federal?: StateFederalContext,
): string {
  if (federal?.form8958?.isComplete !== true) return "complete federal Form 8958 allocations and confirm spouse allocation";
  if (!rec.hasAllocation) return `enter ${fieldPath} so taxpayer and spouse ${noun} shares sum to total ${noun}`;
  if (!rec.nonNegative) return `ensure ${fieldPath} total, taxpayer, and spouse amounts are non-negative`;
  if (!rec.balanced) return `balance ${fieldPath} so taxpayer plus spouse shares equal total ${noun} in exact cents`;
  return `${fieldPath} total (${formatUsd(rec.totalCents)}) must include the ${formatUsd(rec.reportedCents)} of ${reportedLabel}`;
}

export function communityPropertyMfsWarnings(input: TaxReturnInput, code: FilingStateCode, federal?: StateFederalContext): EngineWarning[] {
  if (input.filingStatus !== "mfs" || !isCommunityPropertyIncomeTaxState(code) || !isDomiciledInState(input, code)) return [];
  const meta = COMMUNITY_PROPERTY_STATE_META[code];
  const rec = reconcileStateCommunityWithholding(input, code, federal);
  const estRec = reconcileStateCommunityEstimatedPayments(input, code, federal);
  if (rec.isComplete && (!estRec.applies || estRec.isComplete)) {
    return [
      {
        code: "STATE_COMMUNITY_PROPERTY_MFS_ATTACH",
        message: `${code} (${meta.formName}, ${meta.citation}) community-property MFS allocation is applied. Attach your community-property allocation worksheet/Form 8958 and confirm both spouses report matching allocated income and state withholding.`,
      },
    ];
  }
  const detail = !rec.isComplete
    ? incompleteAllocationDetail(
        rec,
        `form8958.stateWithholding.${code}`,
        "state withholding",
        `${code} withholding reported on your W-2/1099 forms`,
        federal,
      )
    : incompleteAllocationDetail(
        estRec,
        `form8958.stateEstimatedPayments.${code}`,
        "state estimated payments",
        `${code} estimated payments reported on your return`,
        federal,
      );
  return [
    {
      code: "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED",
      message: `${code} (${meta.formName}, ${meta.citation}) is a community-property state; Married Filing Separately income and state withholding splitting is incomplete (${detail}) before filing.`,
    },
  ];
}

export function collectStateWarnings(input: TaxReturnInput): EngineWarning[] {
  return crossStateW2Warnings(input);
}
