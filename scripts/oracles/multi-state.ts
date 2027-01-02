import { sumSafeCents } from "../../src/tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { CALCULATED_STATES, type FilingStateCode } from "../../src/tax/states/registry.js";
import { stateRichPolicyEngineDivergence } from "./divergences.js";
import { localResidentVectors } from "./multi-state-local.js";
import {
  type CitedMethod,
  type EngineDefect,
  inheritedRatioCitation,
  methodFor,
  type OracleMethod,
  REPORTED_ENGINE_DEFECTS,
  residentCreditMethodFor,
} from "./multi-state-methods.js";
import { pairedVectors, residentDraft } from "./multi-state-pairs.js";
import type { LocalTaxProfile, MultiStateFilingStatus, MultiStateProfile, MultiStateVector } from "./multi-state-vector.js";

export type { MultiStateVector } from "./multi-state-vector.js";

export const MULTI_STATE_TOLERANCE_DOLLARS = 1;

const FILING_STATUSES = ["single", "mfj"] as const;

const PROFILES = [
  { profile: "no_tax_home_commuter", wagesCents: 11_000_000, interestCents: 1_000_000, percent: 55, residency: "nonresident" },
  { profile: "high_earner_commuter", wagesCents: 40_000_000, interestCents: 5_000_000, percent: 25, residency: "nonresident" },
  { profile: "mid_year_mover", wagesCents: 11_000_000, interestCents: 1_000_000, percent: 60, residency: "part_year" },
  { profile: "high_earner_mover", wagesCents: 40_000_000, interestCents: 5_000_000, percent: 40, residency: "part_year" },
  { profile: "resident_two_work_states", wagesCents: 11_000_000, interestCents: 1_000_000, percent: 100, residency: "full_year" },
] as const;

const WORK_STATE_POOL: readonly FilingStateCode[] = ["NY", "GA", "MA"];
const WORK_STATE_PERCENTS = [20, 10] as const;

const RECIPROCITY: readonly { work: FilingStateCode; homes: readonly FilingStateCode[]; citation: string }[] = [
  { work: "KY", homes: ["IL", "IN", "MI", "OH", "WI", "WV"], citation: "103 KAR 17:140 exempts these residents' Kentucky wages" },
  { work: "WI", homes: ["IL", "IN", "KY", "MI"], citation: "Wisconsin DOR Publication 121 exempts these residents' Wisconsin wages" },
];

export interface MultiStateOracleCase {
  id: string;
  draft: TaxReturnInputDraft;
  state: FilingStateCode;
  source: number;
  ratio: number;
  method: OracleMethod;
  localProfile?: LocalTaxProfile;
}

export interface MultiStateOracleRow {
  id: string;
  resident: number;
  expected: number;
  creditIncome?: number;
}

export type MultiStateCategory = "match" | "inherited_baseline" | "scope_gap" | "reported_engine_defect" | "unexplained";

export interface MultiStateComparison {
  id: string;
  state: FilingStateCode;
  year: TaxReturnInputDraft["taxYear"];
  residency: StateResidency["residency"];
  profile: MultiStateProfile;
  filingStatus: MultiStateFilingStatus;
  category: MultiStateCategory;
  taxharness?: number;
  expected?: number;
  delta?: number;
  federalUnchanged: boolean;
  method: OracleMethod["kind"];
  citation: string;
  reason?: string;
}

const share = (cents: number, percent: number) => Math.round((cents * percent) / 100);
const toCents = (dollars: number) => Math.round(dollars * 100);

function profileVector(state: FilingStateCode, filingStatus: MultiStateFilingStatus, spec: (typeof PROFILES)[number]): MultiStateVector {
  const { profile, wagesCents, interestCents, percent, residency } = spec;
  const incomeCents = sumSafeCents([wagesCents, interestCents]);
  const sourceCents = share(incomeCents, percent);
  const base = residentDraft(state, filingStatus, wagesCents, interestCents);
  const common = {
    id: `${state}:${filingStatus}:${profile}`,
    state,
    residency,
    profile,
    filingStatus,
    residentDraft: base,
    sourceCents,
    incomeCents,
    exempt: false,
  };
  if (residency === "full_year") {
    const otherStates = WORK_STATE_POOL.filter((code) => code !== state)
      .slice(0, WORK_STATE_PERCENTS.length)
      .map((code, index) => ({
        state: code,
        sourceCents: share(incomeCents, WORK_STATE_PERCENTS[index] ?? 0),
        method: methodFor(code, "nonresident"),
      }));
    const entries: StateResidency[] = [
      { state, residency },
      ...otherStates.map((other) => ({ state: other.state, residency: "nonresident" as const, stateSourceIncomeCents: other.sourceCents })),
    ];
    return { ...common, method: residentCreditMethodFor(state), otherStates, draft: { ...base, partYearStates: entries } };
  }
  const idahoMonths = state === "ID" && residency === "part_year" ? (profile === "mid_year_mover" ? 6 : 4) : undefined;
  const entry: StateResidency = {
    state,
    residency,
    stateSourceIncomeCents: sourceCents,
    ...(idahoMonths === undefined ? {} : { residentMonths: idahoMonths }),
  };
  const home: StateResidency =
    residency === "nonresident"
      ? { state: "TX", residency: "full_year" }
      : { state: "TX", residency: "part_year", stateSourceIncomeCents: sumSafeCents([incomeCents, -sourceCents]) };
  const method = methodFor(state, residency);
  return {
    ...common,
    method:
      idahoMonths !== undefined && method.method.kind === "apportioned_income"
        ? { ...method, method: { ...method.method, creditRatio: idahoMonths / 12 } }
        : method,
    otherStates: [],
    draft: { ...base, ...(residency === "nonresident" ? { state: "TX" } : {}), partYearStates: [home, entry] },
  };
}

function reciprocityVectors(states: ReadonlySet<FilingStateCode>): MultiStateVector[] {
  const wagesCents = 11_000_000;
  const interestCents = 1_000_000;
  return RECIPROCITY.filter(({ work }) => states.has(work)).flatMap(({ work, homes, citation }) =>
    homes.map((home) => {
      const base = residentDraft(home, "single", wagesCents, interestCents, work);
      return {
        id: `${work}:single:reciprocal_commuter:${home}`,
        state: work,
        residency: "nonresident" as const,
        profile: "reciprocal_commuter" as const,
        filingStatus: "single" as const,
        residentDraft: base,
        sourceCents: wagesCents,
        incomeCents: sumSafeCents([wagesCents, interestCents]),
        method: { method: { kind: "resident" as const }, citation },
        otherStates: [],
        exempt: true,
        draft: {
          ...base,
          partYearStates: [
            { state: home, residency: "full_year" as const },
            { state: work, residency: "nonresident" as const, stateSourceIncomeCents: wagesCents },
          ],
        },
      };
    }),
  );
}

export function generateMultiStateVectors(states?: readonly FilingStateCode[]): MultiStateVector[] {
  const legacyStates = (states ?? CALCULATED_STATES).filter((state) => CALCULATED_STATES.includes(state));
  return [
    ...legacyStates.flatMap((state) => FILING_STATUSES.flatMap((status) => PROFILES.map((spec) => profileVector(state, status, spec)))),
    ...reciprocityVectors(new Set(legacyStates)),
    ...pairedVectors(states && new Set(states)),
    ...localResidentVectors(states && new Set(states)),
  ];
}

const otherCaseId = (vector: MultiStateVector, state: FilingStateCode) => `${vector.id}>${state}`;

export function oracleCasesFor(vector: MultiStateVector): MultiStateOracleCase[] {
  if (vector.exempt || vector.method.method.kind === "scope_gap") return [];
  const oracleCase = (id: string, state: FilingStateCode, sourceCents: number, { method }: CitedMethod): MultiStateOracleCase => ({
    id,
    state,
    method,
    draft: { ...vector.residentDraft, state },
    source: sourceCents / 100,
    ratio: sourceCents / vector.incomeCents,
    ...(vector.localProfile ? { localProfile: vector.localProfile } : {}),
  });
  return [
    oracleCase(vector.id, vector.state, vector.sourceCents, vector.method),
    ...vector.otherStates.map((other) => oracleCase(otherCaseId(vector, other.state), other.state, other.sourceCents, other.method)),
  ];
}

export interface TaxHarnessMultiState {
  stateNet?: number;
  residentNet?: number;
  federalUnchanged: boolean;
}

const netDollars = (state: { totalTaxCents: number; refundableCreditsCents?: number }) =>
  sumSafeCents([state.totalTaxCents, -(state.refundableCreditsCents ?? 0)]) / 100;

export function summarizeTaxHarness(
  state: FilingStateCode,
  multi: TaxCalculationResult,
  resident: TaxCalculationResult,
  localProfile?: LocalTaxProfile,
): TaxHarnessMultiState {
  const federalUnchanged = multi.federal.totalTaxCents === resident.federal.totalTaxCents;
  if (localProfile) {
    const localTaxCents = multi.state.status === "coming_soon" ? undefined : multi.state.localTaxCents;
    const credits =
      localProfile === "local_nyc"
        ? multi.state.lines.filter(({ line }) => ["69", "69a", "70", "70a"].includes(line)).map(({ amountCents }) => -amountCents)
        : [];
    return { ...(localTaxCents === undefined ? {} : { stateNet: sumSafeCents([localTaxCents, ...credits]) / 100 }), federalUnchanged };
  }
  const row = multi.stateReturns?.find((entry) => entry.code === state);
  return {
    ...(row ? { stateNet: netDollars(row) } : {}),
    ...(resident.state.status === "coming_soon" ? {} : { residentNet: netDollars(resident.state) }),
    federalUnchanged,
  };
}

function expectedDollars(vector: MultiStateVector, rows: ReadonlyMap<string, MultiStateOracleRow>): number | undefined {
  if (vector.exempt) return 0;
  const row = rows.get(vector.id);
  if (!row) return undefined;
  if (vector.localProfile) return row.expected;
  if (vector.residency !== "full_year" && !vector.reverseCredit) return row.expected;
  let credits = 0;
  const method = vector.method.method;
  const creditRate = method.kind === "resident" ? method.creditRateByYear?.[vector.draft.taxYear] : undefined;
  const creditShare = (sourceCents: number, creditIncome?: number) => {
    const denominator = creditIncome === undefined ? vector.incomeCents : toCents(creditIncome);
    return denominator > 0 ? Math.min(1, sourceCents / denominator) : 0;
  };
  for (const other of vector.otherStates) {
    const otherRow = rows.get(otherCaseId(vector, other.state));
    if (!otherRow) return undefined;
    if (vector.reverseCredit) {
      credits += Math.min(row.expected, otherRow.expected * creditShare(vector.sourceCents, otherRow.creditIncome));
    } else if (method.kind === "resident" && method.refundableExcessOtherStateTax) {
      credits += otherRow.expected;
    } else {
      const limit =
        creditRate === undefined ? row.expected * creditShare(other.sourceCents, row.creditIncome) : (other.sourceCents / 100) * creditRate;
      credits += Math.min(otherRow.expected, limit);
    }
  }
  return (vector.reverseCredit ? row.expected : row.resident) - (creditRate === undefined ? credits : Math.min(row.expected, credits));
}

const within = (delta: number) => Math.abs(delta) <= MULTI_STATE_TOLERANCE_DOLLARS;

export function classifyMultiState(
  vector: MultiStateVector,
  taxharness: TaxHarnessMultiState,
  rows: ReadonlyMap<string, MultiStateOracleRow>,
  defects: readonly EngineDefect[] = REPORTED_ENGINE_DEFECTS,
): MultiStateComparison {
  const { id, state, residency, profile, filingStatus } = vector;
  const { method, citation } = vector.method;
  const identity = {
    id,
    state,
    year: vector.draft.taxYear,
    residency,
    profile,
    filingStatus,
    method: method.kind,
    citation,
    federalUnchanged: taxharness.federalUnchanged,
  };
  if (method.kind === "scope_gap") {
    return {
      ...identity,
      category: "scope_gap",
      reason: method.reason,
      ...(taxharness.stateNet === undefined ? {} : { taxharness: taxharness.stateNet }),
    };
  }
  const expected = expectedDollars(vector, rows);
  if (expected === undefined) {
    if (method.kind === "resident" && method.scopeGapReason) {
      return {
        ...identity,
        category: "scope_gap",
        reason: method.scopeGapReason,
        ...(taxharness.stateNet === undefined ? {} : { taxharness: taxharness.stateNet }),
      };
    }
    throw new Error(`Missing PolicyEngine result for ${id}`);
  }
  if (taxharness.stateNet === undefined)
    return {
      ...identity,
      category: method.kind === "local_tax" && method.scopeGapReason ? "scope_gap" : "unexplained",
      expected,
      reason:
        method.kind === "local_tax"
          ? (method.scopeGapReason ?? "TaxHarness returned no local tax result")
          : "TaxHarness returned no state result",
    };

  const delta = (toCents(taxharness.stateNet) - toCents(expected)) / 100;
  const amounts = { ...identity, taxharness: taxharness.stateNet, expected: toCents(expected) / 100, delta };
  if (within(delta)) return { ...amounts, category: "match" };
  if (vector.localProfile) return { ...amounts, category: "unexplained" };

  const resident = rows.get(id)?.resident;
  const baselineDelta = taxharness.residentNet === undefined || resident === undefined ? 0 : taxharness.residentNet - resident;
  const baselineReason = stateRichPolicyEngineDivergence({
    stratum: { state, filingStatus, taxYear: vector.draft.taxYear, profile },
    taxharness: taxharness.stateNet,
    externalOracle: expected,
    externalDelta: delta,
    tolerance: MULTI_STATE_TOLERANCE_DOLLARS,
  });
  if (baselineReason) return { ...amounts, category: "inherited_baseline", reason: baselineReason };
  if (within(delta - (baselineDelta * vector.sourceCents) / vector.incomeCents)) {
    return { ...amounts, category: "inherited_baseline", reason: inheritedRatioCitation(state, residency) };
  }
  const defect = defects.find((entry) => entry.state === state && entry.residencies.some((value) => value === residency));
  if (defect) return { ...amounts, category: "reported_engine_defect", reason: `${defect.summary} (${defect.citation})` };
  if (method.kind === "resident" && method.scopeGapReason) {
    return { ...amounts, category: "scope_gap", reason: method.scopeGapReason };
  }
  return { ...amounts, category: "unexplained" };
}
