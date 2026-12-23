import { isDomiciledInState } from "../core/index.js";
import { type LineMath, makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { Form8958StateWithholdingAllocation, TaxReturnInput } from "../core/schemas.js";
import { form1099StateWithholdingCents, w2StateAmounts } from "./state-withholding.js";
import type { FilingStateCode, StateFederalContext, StateReturnLine } from "./types.js";

export type CommunityPropertyIncomeTaxState = "AZ" | "CA" | "ID" | "LA" | "NM" | "WI";

export const COMMUNITY_PROPERTY_INCOME_TAX_STATES: ReadonlySet<FilingStateCode> = new Set(["AZ", "CA", "ID", "LA", "NM", "WI"]);

export function isCommunityPropertyIncomeTaxState(code: FilingStateCode): code is CommunityPropertyIncomeTaxState {
  return COMMUNITY_PROPERTY_INCOME_TAX_STATES.has(code);
}

interface CommunityPropertyStateMeta {
  readonly formName: string;
  readonly citation: string;
  readonly lineCode: string;
  readonly lineLabel: string;
}

export const COMMUNITY_PROPERTY_STATE_META: Readonly<Record<CommunityPropertyIncomeTaxState, CommunityPropertyStateMeta>> = {
  AZ: {
    formName: "Form 140",
    citation: "A.R.S. § 25-211; ADOR Pub. 200",
    lineCode: "CP",
    lineLabel: "Arizona community-property MFS allocated withholding (ADOR Pub. 200)",
  },
  CA: {
    formName: "Form 540",
    citation: "Cal. Fam. Code § 760; FTB Pub. 1031",
    lineCode: "CP",
    lineLabel: "California community-property MFS allocated withholding (FTB Pub. 1031)",
  },
  ID: {
    formName: "Form 40",
    citation: "Idaho Code § 32-906",
    lineCode: "CP",
    lineLabel: "Idaho community-property MFS allocated withholding (Form 40)",
  },
  LA: {
    formName: "IT-540",
    citation: "La. Civ. Code art. 2338",
    lineCode: "CP",
    lineLabel: "Louisiana community-property MFS allocated withholding (IT-540)",
  },
  NM: {
    formName: "Form PIT-1",
    citation: "NMSA 1978 § 40-3-8",
    lineCode: "CP",
    lineLabel: "New Mexico community-property MFS allocated withholding (Form PIT-1)",
  },
  WI: {
    formName: "Form 1",
    citation: "Wis. Stat. ch. 766; DOR Pub. 109",
    lineCode: "CP",
    lineLabel: "Wisconsin marital-property MFS allocated withholding (DOR Pub. 109)",
  },
};

export interface StateWithholdingReconciliation {
  readonly applies: boolean;
  readonly hasAllocation: boolean;
  readonly totalCents: number;
  readonly taxpayerCents: number;
  readonly spouseCents: number;
  readonly allocatedSumCents: number;
  readonly discrepancyCents: number;
  readonly balanced: boolean;
  readonly nonNegative: boolean;
  readonly reportedCents: number;
  readonly coversReported: boolean;
  readonly isComplete: boolean;
}

const EMPTY_RECONCILIATION: StateWithholdingReconciliation = {
  applies: true,
  hasAllocation: false,
  totalCents: 0,
  taxpayerCents: 0,
  spouseCents: 0,
  allocatedSumCents: 0,
  discrepancyCents: 0,
  balanced: false,
  nonNegative: true,
  reportedCents: 0,
  coversReported: false,
  isComplete: false,
};

function splitAllocation(allocation: Form8958StateWithholdingAllocation): {
  totalCents: number;
  taxpayerCents: number;
  spouseCents: number;
} {
  if ("ownershipItems" in allocation) {
    const items = allocation.ownershipItems;
    const totalByOwner = (owner: (typeof items)[number]["ownership"]) =>
      sumSafeCents(items.filter((item) => item.ownership === owner).map((item) => item.amountCents));
    const community = totalByOwner("community");
    const spouseHalf = Math.trunc(community / 2);
    const taxpayerCents = sumSafeCents([totalByOwner("taxpayer"), community, -spouseHalf]);
    const spouseCents = sumSafeCents([totalByOwner("spouse"), spouseHalf]);
    const totalCents = sumSafeCents(items.map((item) => item.amountCents));
    return { totalCents, taxpayerCents, spouseCents };
  }
  return { totalCents: allocation.totalCents, taxpayerCents: allocation.taxpayerCents, spouseCents: allocation.spouseCents };
}

function reconcileAllocation(
  reportedCents: number,
  allocation: Form8958StateWithholdingAllocation | undefined,
  federal?: Pick<StateFederalContext, "form8958">,
): StateWithholdingReconciliation {
  if (!allocation) {
    return { ...EMPTY_RECONCILIATION, reportedCents };
  }
  const { totalCents, taxpayerCents, spouseCents } = splitAllocation(allocation);
  const allocatedSumCents = sumSafeCents([taxpayerCents, spouseCents]);
  const discrepancyCents = sumSafeCents([allocatedSumCents, -totalCents]);
  const balanced = discrepancyCents === 0;
  const nonNegative = totalCents >= 0 && taxpayerCents >= 0 && spouseCents >= 0;
  const coversReported = totalCents >= reportedCents;
  const federalComplete = federal?.form8958?.isComplete === true;
  return {
    applies: true,
    hasAllocation: true,
    totalCents,
    taxpayerCents,
    spouseCents,
    allocatedSumCents,
    discrepancyCents,
    balanced,
    nonNegative,
    reportedCents,
    coversReported,
    isComplete: federalComplete && balanced && nonNegative && coversReported,
  };
}

export function reconcileStateCommunityWithholding(
  input: TaxReturnInput,
  code: FilingStateCode,
  federal?: Pick<StateFederalContext, "form8958">,
): StateWithholdingReconciliation {
  if (input.filingStatus !== "mfs" || !isCommunityPropertyIncomeTaxState(code) || !isDomiciledInState(input, code)) {
    return { ...EMPTY_RECONCILIATION, applies: false, balanced: true, coversReported: true };
  }
  const reportedCents = sumSafeCents([...w2StateAmounts(input, code), form1099StateWithholdingCents(input, code)]);
  return reconcileAllocation(reportedCents, input.form8958?.stateWithholding?.[code], federal);
}

export function reconcileStateCommunityEstimatedPayments(
  input: TaxReturnInput,
  code: FilingStateCode,
  federal?: Pick<StateFederalContext, "form8958">,
): StateWithholdingReconciliation {
  if (input.filingStatus !== "mfs" || !isCommunityPropertyIncomeTaxState(code) || !isDomiciledInState(input, code)) {
    return { ...EMPTY_RECONCILIATION, applies: false, balanced: true, coversReported: true };
  }
  const reportedCents = input.stateEstimatedPaymentsCents?.[code] ?? 0;
  const allocation = input.form8958?.stateEstimatedPayments?.[code];
  if (reportedCents === 0 && !allocation) {
    return { ...EMPTY_RECONCILIATION, applies: false, balanced: true, coversReported: true };
  }
  return reconcileAllocation(reportedCents, allocation, federal);
}

export function communityPropertyMfsStateLines(
  input: TaxReturnInput,
  code: CommunityPropertyIncomeTaxState,
  federal?: Pick<StateFederalContext, "form8958">,
  math?: Pick<LineMath, "line">,
): StateReturnLine[] {
  const rec = reconcileStateCommunityWithholding(input, code, federal);
  if (!rec.isComplete) return [];
  const line = math?.line ?? makeLineMath(input.roundingMode).line;
  const meta = COMMUNITY_PROPERTY_STATE_META[code];
  return [{ line: meta.lineCode, label: meta.lineLabel, amountCents: line(rec.taxpayerCents) }];
}
