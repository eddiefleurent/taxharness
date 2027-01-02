import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import type { FilingStateCode } from "../../src/tax/states/registry.js";
import { pairedCommuterMethods, pairedMoverMethodFor } from "./multi-state-methods.js";
import type { MultiStateFilingStatus, MultiStateProfile, MultiStateVector } from "./multi-state-vector.js";

const STATUSES: readonly MultiStateFilingStatus[] = ["single", "mfj", "hoh"];
const YEARS = [2025, 2026] as const;

interface StatePair {
  home: FilingStateCode;
  work: FilingStateCode;
  reciprocity?: string;
  bothWays?: boolean;
}

const PAIRS: readonly StatePair[] = [
  {
    home: "PA",
    work: "NJ",
    reciprocity: "2025 NJ-1040NR instructions, Pennsylvania Residents; 2025 PA-40 instructions, Reciprocal Compensation",
    bothWays: true,
  },
  {
    home: "VA",
    work: "MD",
    reciprocity: "2025 Maryland Form 505 instructions, Who Must File; 2025 Virginia Form 763 instructions, Reciprocal States",
    bothWays: true,
  },
  { home: "VA", work: "DC", reciprocity: "D.C. Code § 1-206.02(a)(5), District prohibition on taxation of nonresidents" },
  { home: "MD", work: "DC", reciprocity: "D.C. Code § 1-206.02(a)(5), District prohibition on taxation of nonresidents" },
  {
    home: "IL",
    work: "WI",
    reciprocity: "2025 Illinois Schedule NR instructions, Step 3, Line 5; Wisconsin DOR Publication 121, §§ II–III",
    bothWays: true,
  },
  {
    home: "IL",
    work: "MI",
    reciprocity: "2025 Illinois Schedule NR instructions, Step 3, Line 5; 2025 Michigan Schedule NR instructions, Reciprocal States",
    bothWays: true,
  },
  { home: "IL", work: "KY", reciprocity: "2025 Illinois Schedule NR instructions, Step 3, Line 5; 103 KAR 17:140", bothWays: true },
  {
    home: "WI",
    work: "MI",
    reciprocity: "Wisconsin DOR Publication 121, §§ II–III; 2025 Michigan Schedule NR instructions, Reciprocal States",
    bothWays: true,
  },
  { home: "WI", work: "KY", reciprocity: "Wisconsin DOR Publication 121, §§ II–III; 103 KAR 17:140", bothWays: true },
  { home: "MI", work: "KY", reciprocity: "2025 Michigan Schedule NR instructions, Reciprocal States; 103 KAR 17:140", bothWays: true },
  { home: "NJ", work: "NY" },
  { home: "CT", work: "NY" },
  { home: "CA", work: "OR" },
  { home: "CA", work: "WA" },
  { home: "MA", work: "NH" },
  { home: "GA", work: "NC" },
  { home: "CO", work: "UT" },
  { home: "NY", work: "PA" },
  { home: "NY", work: "MA" },
  { home: "MA", work: "RI" },
  { home: "VA", work: "NC" },
  { home: "OR", work: "WA", bothWays: true },
  { home: "KS", work: "MO" },
  { home: "MN", work: "WI" },
  {
    home: "OH",
    work: "PA",
    reciprocity: "Ohio Rev. Code §§ 5747.01(A)(33), 5747.05(A)(2); Pennsylvania DOR, Determining Residency, reciprocal tax agreements",
    bothWays: true,
  },
  { home: "DE", work: "PA" },
  { home: "DE", work: "MD" },
];

export const PAIRED_STATES = PAIRS.flatMap(({ home, work }) => [home, work]);

const TOTAL_WAGES_CENTS = 12_000_000;
const HOME_WAGES_CENTS = 7_200_000;
const WORK_WAGES_CENTS = 4_800_000;

const DEPTH_PAIRS = new Set(["NJ>NY", "CA>OR", "PA>NJ", "VA>MD", "IL>WI", "MA>NH"]);
const DEPTH = {
  paired_investment_commuter: {
    additionalAgiCents: 4_000_000,
    inputs: {
      capitalLots: [
        {
          id: "shares",
          source: "1099-b",
          broker: "Synthetic broker",
          description: "Shares",
          term: "long",
          proceedsCents: 3_200_000,
          costBasisCents: 200_000,
        },
      ],
      form1099Divs: [
        { id: "dividend", payer: "Synthetic fund", box1aOrdinaryDividendsCents: 1_000_000, box1bQualifiedDividendsCents: 1_000_000 },
      ],
    },
  },
  paired_retirement_commuter: {
    additionalAgiCents: 4_000_000,
    inputs: {
      primaryAge: 67,
      form1099Rs: [
        { id: "pension", payer: "Synthetic pension", box1GrossDistributionCents: 2_300_000, box2aTaxableAmountCents: 2_300_000 },
      ],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000 }],
    },
  },
  paired_itemized_commuter: {
    additionalAgiCents: 0,
    inputs: {
      scheduleA: {
        stateAndLocalTaxesCents: 500_000,
        realEstateTaxesCents: 400_000,
        mortgageInterestCents: 1_200_000,
        mortgageAverageBalanceCents: 30_000_000,
        charitableCashCents: 700_000,
      },
    },
  },
} satisfies Record<string, { additionalAgiCents: number; inputs: Partial<TaxReturnInputDraft> }>;

type DepthProfile = keyof typeof DEPTH;

const DEPTH_PROFILES: readonly DepthProfile[] = ["paired_investment_commuter", "paired_retirement_commuter", "paired_itemized_commuter"];

function wage(id: string, cents: number, state: FilingStateCode) {
  return { id, owner: "primary" as const, employer: "Synthetic Corp", box1WagesCents: cents, box2FedWithheldCents: 0, state };
}

export function residentDraft(
  state: FilingStateCode,
  filingStatus: MultiStateFilingStatus,
  wagesCents: number,
  interestCents: number,
  workState = state,
  taxYear: TaxYear = 2025,
): TaxReturnInputDraft {
  return {
    taxYear,
    state,
    filingStatus,
    roundingMode: "cents",
    primaryAge: 40,
    ...(filingStatus === "mfj" ? { spouseAge: 40 } : {}),
    federalDependentCredits: {
      ...(filingStatus === "hoh" ? { primaryTin: "work_ssn" as const, specialSituations: false } : {}),
      dependents:
        filingStatus === "hoh" ? [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }] : [],
    },
    w2s: [wage("w2-p", wagesCents, workState)],
    form1099Ints: [{ id: "int-p", payer: "Synthetic Bank", owner: "primary", box1InterestCents: interestCents }],
  };
}

function baseFor(
  home: FilingStateCode,
  work: FilingStateCode,
  filingStatus: MultiStateFilingStatus,
  taxYear: TaxYear,
): TaxReturnInputDraft {
  const { form1099Ints: _interest, ...base } = residentDraft(home, filingStatus, TOTAL_WAGES_CENTS, 0, home, taxYear);
  return { ...base, w2s: [wage("w2-home", HOME_WAGES_CENTS, home), wage("w2-work", WORK_WAGES_CENTS, work)] };
}

function commuters(
  { home, work, reciprocity }: StatePair,
  filingStatus: MultiStateFilingStatus,
  year: TaxYear,
  depth?: DepthProfile,
): MultiStateVector[] {
  const extra = depth === undefined ? undefined : DEPTH[depth];
  const base = { ...baseFor(home, work, filingStatus, year), ...extra?.inputs };
  const incomeCents = TOTAL_WAGES_CENTS + (extra?.additionalAgiCents ?? 0);
  const profile: MultiStateProfile = depth ?? (reciprocity ? "paired_reciprocal_commuter" : "paired_commuter");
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
      id: `${year}:${home}:${filingStatus}:${profile}:${home}>${work}:home`,
      state: home,
      residency: "full_year",
      profile,
      filingStatus,
      draft,
      residentDraft: base,
      sourceCents: incomeCents,
      incomeCents,
      method: methods.home,
      otherStates: methods.credit === "home" ? [{ state: work, sourceCents: WORK_WAGES_CENTS, method: methods.work }] : [],
      exempt: false,
    },
    {
      id: `${year}:${work}:${filingStatus}:${profile}:${home}>${work}:work`,
      state: work,
      residency: "nonresident",
      profile,
      filingStatus,
      draft,
      residentDraft: { ...base, state: work },
      sourceCents: WORK_WAGES_CENTS,
      incomeCents,
      method: methods.work,
      otherStates: methods.credit === "work" ? [{ state: home, sourceCents: incomeCents, method: methods.home }] : [],
      ...(methods.credit === "work" ? { reverseCredit: true } : {}),
      exempt: Boolean(reciprocity),
    },
  ];
}

function movers({ home, work }: StatePair, filingStatus: MultiStateFilingStatus, year: TaxYear): MultiStateVector[] {
  const base = baseFor(home, work, filingStatus, year);
  const draft: TaxReturnInputDraft = {
    ...base,
    partYearStates: [
      {
        state: home,
        residency: "part_year",
        stateSourceIncomeCents: HOME_WAGES_CENTS,
        startDate: `${year}-01-01`,
        endDate: `${year}-06-30`,
      },
      {
        state: work,
        residency: "part_year",
        stateSourceIncomeCents: WORK_WAGES_CENTS,
        startDate: `${year}-07-01`,
        endDate: `${year}-12-31`,
      },
    ],
  };
  return (draft.partYearStates ?? []).map(({ state, stateSourceIncomeCents }) => ({
    id: `${year}:${state}:${filingStatus}:paired_mover:${home}>${work}`,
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
  return YEARS.flatMap((year) =>
    PAIRS.flatMap((pair) => [
      ...STATUSES.flatMap((filingStatus) => [
        ...commuters(pair, filingStatus, year),
        ...(pair.bothWays ? commuters({ ...pair, home: pair.work, work: pair.home }, filingStatus, year) : []),
        ...movers(pair, filingStatus, year),
      ]),
      ...(DEPTH_PAIRS.has(`${pair.home}>${pair.work}`)
        ? DEPTH_PROFILES.flatMap((profile) => commuters(pair, "single", year, profile))
        : []),
    ]),
  ).filter(({ state }) => !states || states.has(state));
}
