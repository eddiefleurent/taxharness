import { FILING_STATUS_LABELS } from "../../tax/core/filing-status-labels.js";
import type { StateCode, TaxYear } from "../../tax/core/schemas.js";
import {
  isStateFilingStatusFiledGolden,
  isStateFilingStatusVerified,
  PROVISIONAL_2026_PARAMS,
  type ProvisionalParamEntry,
  type StateVerificationFilingStatus,
  stateName,
  stateSupport,
  stateVerification,
  unconfirmedProvisionalParamsFor,
} from "../../tax/states/client.js";

const SPECIFIC: Partial<Record<StateCode, string[]>> = {
  OR: ["Oregon local taxes need further verification."],
  IN: ["Indiana county income tax is not included."],
  OH: ["Ohio municipal and school-district income taxes are not included."],
  NY: ["Some New York local taxes need further verification."],
  MD: ["Some Maryland local taxes need further verification."],
  PA: ["Pennsylvania local taxes and overlapping-jurisdiction credit worksheets need review."],
  WI: ["Wisconsin other-state credit uses Form 1 line 7 income; part-year sources need review."],
  VA: ["Virginia border-state credit needs a W-2 state match; reverse credits need review."],
};

function verificationStatusLabel(status: StateVerificationFilingStatus): string {
  return status === "qss" ? "Qualifying surviving spouse" : FILING_STATUS_LABELS[status];
}

function verificationCaveats(state: StateCode, filingStatus?: StateVerificationFilingStatus): string[] {
  if (state === "none") return [];
  const name = stateName(state);
  const record = stateVerification(state);
  const caveats: string[] = [];

  if (record.tier === "booklet_holdout") {
    caveats.push(`${name} calculations lack filed-return backing (verified against official state booklet examples only).`);
  } else if (record.tier === "unverified") {
    caveats.push(`${name} calculations lack filed-return backing and official booklet verification.`);
  }

  if (filingStatus !== undefined) {
    const label = verificationStatusLabel(filingStatus);
    if (isStateFilingStatusFiledGolden(state, filingStatus)) {
      caveats.push(`${label} calculations for ${name} are backed by filed-return regression tests.`);
    } else if (isStateFilingStatusVerified(state, filingStatus)) {
      caveats.push(`${label} calculations for ${name} are verified against official state booklet examples.`);
    } else {
      caveats.push(`${label} calculations for ${name} are not yet verified against a ${name} booklet example or filed return.`);
    }
  }

  return caveats;
}

export function stateCaveats(
  state: StateCode,
  year: TaxYear,
  filingStatus?: StateVerificationFilingStatus,
  provisionalParams: Readonly<Record<string, ProvisionalParamEntry>> = PROVISIONAL_2026_PARAMS,
): string[] {
  if (stateSupport(state) !== "calculated") return [];
  const provisionalCaveats = unconfirmedProvisionalParamsFor(state, year, provisionalParams).map((entry) => entry.message);
  return [
    "State calculations are estimates; filed head-of-household and married-filing-separately returns have not been verified.",
    "Other-state tax credit worksheets and ordering may require review.",
    ...verificationCaveats(state, filingStatus),
    ...(SPECIFIC[state] ?? []),
    ...provisionalCaveats,
  ];
}
