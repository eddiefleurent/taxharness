import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { FilingStateCode } from "../../src/tax/states/registry.js";
import { pairedCommuterMethods, pairedMoverMethodFor } from "./multi-state-methods.js";
import type { MultiStateFilingStatus, MultiStateProfile, MultiStateVector } from "./multi-state-vector.js";

const STATUSES: readonly MultiStateFilingStatus[] = ["single", "mfj", "hoh"];

interface StatePair {
  home: FilingStateCode;
  work: FilingStateCode;
  reciprocity?: string;
  reciprocalBothWays?: boolean;
}

const PAIRS: readonly StatePair[] = [
  {
    home: "PA",
    work: "NJ",
    reciprocity: "2025 NJ-1040NR instructions, Pennsylvania Residents; 2025 PA-40 instructions, Reciprocal Compensation",
    reciprocalBothWays: true,
  },
  {
    home: "VA",
    work: "MD",
    reciprocity: "2025 Maryland Form 505 instructions, Who Must File; 2025 Virginia Form 763 instructions, Reciprocal States",
    reciprocalBothWays: true,
  },
  { home: "VA", work: "DC", reciprocity: "D.C. Code § 1-206.02(a)(5), District prohibition on taxation of nonresidents" },
  { home: "MD", work: "DC", reciprocity: "D.C. Code § 1-206.02(a)(5), District prohibition on taxation of nonresidents" },
  {
    home: "IL",
    work: "WI",
    reciprocity: "2025 Illinois Schedule NR instructions, Step 3, Line 5; Wisconsin DOR Publication 121, §§ II–III",
    reciprocalBothWays: true,
  },
  {
    home: "IL",
    work: "MI",
    reciprocity: "2025 Illinois Schedule NR instructions, Step 3, Line 5; 2025 Michigan Schedule NR instructions, Reciprocal States",
    reciprocalBothWays: true,
  },
  {
    home: "IL",
    work: "KY",
    reciprocity: "2025 Illinois Schedule NR instructions, Step 3, Line 5; 103 KAR 17:140",
    reciprocalBothWays: true,
  },
  {
    home: "WI",
    work: "MI",
    reciprocity: "Wisconsin DOR Publication 121, §§ II–III; 2025 Michigan Schedule NR instructions, Reciprocal States",
    reciprocalBothWays: true,
  },
  { home: "WI", work: "KY", reciprocity: "Wisconsin DOR Publication 121, §§ II–III; 103 KAR 17:140", reciprocalBothWays: true },
  {
    home: "MI",
    work: "KY",
    reciprocity: "2025 Michigan Schedule NR instructions, Reciprocal States; 103 KAR 17:140",
    reciprocalBothWays: true,
  },
  { home: "NJ", work: "NY" },
  { home: "CT", work: "NY" },
  { home: "CA", work: "OR" },
  { home: "CA", work: "WA" },
  { home: "MA", work: "NH" },
  { home: "GA", work: "NC" },
  { home: "CO", work: "UT" },
];

export const PAIRED_STATES = PAIRS.flatMap(({ home, work }) => [home, work]);

const TOTAL_WAGES_CENTS = 12_000_000;
const HOME_WAGES_CENTS = 7_200_000;
const WORK_WAGES_CENTS = 4_800_000;

function wage(id: string, cents: number, state: FilingStateCode) {
  return { id, owner: "primary" as const, employer: "Synthetic Corp", box1WagesCents: cents, box2FedWithheldCents: 0, state };
}

export function residentDraft(
  state: FilingStateCode,
  filingStatus: MultiStateFilingStatus,
  wagesCents: number,
  interestCents: number,
  workState = state,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    state,
    filingStatus,
    roundingMode: "cents",
    primaryAge: 40,
    ...(filingStatus === "mfj" ? { spouseAge: 40 } : {}),
    federalDependentCredits: {
      dependents:
        filingStatus === "hoh" ? [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }] : [],
    },
    w2s: [wage("w2-p", wagesCents, workState)],
    form1099Ints: [{ id: "int-p", payer: "Synthetic Bank", owner: "primary", box1InterestCents: interestCents }],
  };
}

function baseFor(home: FilingStateCode, work: FilingStateCode, filingStatus: MultiStateFilingStatus): TaxReturnInputDraft {
  const { form1099Ints: _interest, ...base } = residentDraft(home, filingStatus, TOTAL_WAGES_CENTS, 0);
  return { ...base, w2s: [wage("w2-home", HOME_WAGES_CENTS, home), wage("w2-work", WORK_WAGES_CENTS, work)] };
}

function commuters({ home, work, reciprocity }: StatePair, filingStatus: MultiStateFilingStatus): MultiStateVector[] {
  const base = baseFor(home, work, filingStatus);
  const profile: MultiStateProfile = reciprocity ? "paired_reciprocal_commuter" : "paired_commuter";
  const draft: TaxReturnInputDraft = {
    ...base,
    partYearStates: [
      { state: home, residency: "full_year" },
      { state: work, residency: "nonresident", stateSourceIncomeCents: WORK_WAGES_CENTS },
    ],
  };
  const methods = pairedCommuterMethods(home, work, reciprocity);
  return [
    {
      id: `${home}:${filingStatus}:${profile}:${home}>${work}:home`,
      state: home,
      residency: "full_year",
      profile,
      filingStatus,
      draft,
      residentDraft: base,
      sourceCents: TOTAL_WAGES_CENTS,
      incomeCents: TOTAL_WAGES_CENTS,
      method: methods.home,
      otherStates: methods.credit === "home" ? [{ state: work, sourceCents: WORK_WAGES_CENTS, method: methods.work }] : [],
      exempt: false,
    },
    {
      id: `${work}:${filingStatus}:${profile}:${home}>${work}:work`,
      state: work,
      residency: "nonresident",
      profile,
      filingStatus,
      draft,
      residentDraft: { ...base, state: work },
      sourceCents: WORK_WAGES_CENTS,
      incomeCents: TOTAL_WAGES_CENTS,
      method: methods.work,
      otherStates: methods.credit === "work" ? [{ state: home, sourceCents: TOTAL_WAGES_CENTS, method: methods.home }] : [],
      ...(methods.credit === "work" ? { reverseCredit: true } : {}),
      exempt: Boolean(reciprocity),
    },
  ];
}

function movers({ home, work }: StatePair, filingStatus: MultiStateFilingStatus): MultiStateVector[] {
  const base = baseFor(home, work, filingStatus);
  const draft: TaxReturnInputDraft = {
    ...base,
    partYearStates: [
      { state: home, residency: "part_year", stateSourceIncomeCents: HOME_WAGES_CENTS, startDate: "2025-01-01", endDate: "2025-06-30" },
      { state: work, residency: "part_year", stateSourceIncomeCents: WORK_WAGES_CENTS, startDate: "2025-07-01", endDate: "2025-12-31" },
    ],
  };
  return (draft.partYearStates ?? []).map(({ state, stateSourceIncomeCents }) => ({
    id: `${state}:${filingStatus}:paired_mover:${home}>${work}`,
    state,
    residency: "part_year",
    profile: "paired_mover",
    filingStatus,
    draft,
    residentDraft: { ...base, state },
    sourceCents: stateSourceIncomeCents ?? 0,
    incomeCents: TOTAL_WAGES_CENTS,
    method: pairedMoverMethodFor(state, state === home ? 181 : 184),
    otherStates: [],
    exempt: false,
  }));
}

export function pairedVectors(states?: ReadonlySet<FilingStateCode>): MultiStateVector[] {
  return PAIRS.flatMap((pair) =>
    STATUSES.flatMap((filingStatus) => [
      ...commuters(pair, filingStatus),
      ...(pair.reciprocalBothWays ? commuters({ ...pair, home: pair.work, work: pair.home }, filingStatus) : []),
      ...movers(pair, filingStatus),
    ]),
  ).filter(({ state }) => !states || states.has(state));
}
