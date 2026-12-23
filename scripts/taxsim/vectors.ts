import { type FilingStatus, type StateCode, StateCodeSchema, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { generateOracleReturn } from "../../tests/helpers/oracle-generator.js";
import { SeededRng } from "../../tests/helpers/property-harness.js";
import { TAXSIM_LIVE_YEARS, TAXSIM_STATE_CODES } from "./mapper.js";
import { type ExtendedObbbProfile, makeExtendedObbbDraft } from "./vectors-extended.js";

export type TaxsimVectorProfile =
  | "standard"
  | "ltcg"
  | "high_income"
  | "low_income"
  | "hoh_dependent"
  | "mfj_dependents"
  | "qbi_schedule_c"
  | "mfs_qbi_cliff"
  | "ltcg_2025_2026"
  | ExtendedObbbProfile;

export interface TaxsimVector {
  taxsimid: number;
  stratum: { filingStatus: FilingStatus; taxYear: TaxYear; state: string; profile: TaxsimVectorProfile };
  draft: TaxReturnInputDraft;
}

export const DEFAULT_TAXSIM_SWEEP_COUNT = 459;
export const DEFAULT_EXTENDED_ORACLE_COUNT = 300;

const STATE_POOL = Object.keys(TAXSIM_STATE_CODES).map((code) => StateCodeSchema.parse(code));
const TAXSIM_FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs"];
const ALL_FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const EXTENDED_OBBB_PROFILES: ReadonlySet<string> = new Set<ExtendedObbbProfile>([
  "schedule_a_obbb",
  "schedule_1a_obbb",
  "amt_2025_2026",
  "form_2441_obbb",
  "form_8962_obbb",
  "eic_hsa_ira_5695",
]);

function isExtendedObbbProfile(profile: TaxsimVectorProfile): profile is ExtendedObbbProfile {
  return EXTENDED_OBBB_PROFILES.has(profile);
}

interface CycleSpec {
  profile: TaxsimVectorProfile;
  filingStatus?: FilingStatus;
  taxYear?: TaxYear;
}

const CYCLE_SPECS: readonly CycleSpec[] = [
  { profile: "standard" },
  { profile: "standard" },
  { profile: "standard" },
  { profile: "hoh_dependent", filingStatus: "hoh", taxYear: 2023 },
  { profile: "ltcg", filingStatus: "single", taxYear: 2022 },
  { profile: "high_income", filingStatus: "single", taxYear: 2022 },
  { profile: "low_income", filingStatus: "single", taxYear: 2022 },
  { profile: "mfj_dependents", filingStatus: "mfj", taxYear: 2023 },
  { profile: "qbi_schedule_c" },
];

const EXTENDED_CYCLE_SPECS: readonly CycleSpec[] = [
  { profile: "mfs_qbi_cliff", filingStatus: "mfs", taxYear: 2026 },
  { profile: "ltcg_2025_2026", taxYear: 2025 },
  { profile: "ltcg_2025_2026", taxYear: 2026 },
  { profile: "schedule_a_obbb", taxYear: 2025 },
  { profile: "schedule_a_obbb", taxYear: 2026 },
  { profile: "schedule_1a_obbb", taxYear: 2025 },
  { profile: "schedule_1a_obbb", taxYear: 2026 },
  { profile: "amt_2025_2026", taxYear: 2025 },
  { profile: "amt_2025_2026", taxYear: 2026 },
  { profile: "form_2441_obbb", taxYear: 2025 },
  { profile: "form_2441_obbb", taxYear: 2026 },
  { profile: "form_8962_obbb", taxYear: 2025 },
  { profile: "form_8962_obbb", taxYear: 2026 },
  { profile: "eic_hsa_ira_5695", taxYear: 2025 },
  { profile: "eic_hsa_ira_5695", taxYear: 2026 },
];

function qualifyingDependents(count: number) {
  return Array.from({ length: count }, () => ({
    qualifyingChildUnder17: false,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
}

function makeEdgeDraft(
  rng: SeededRng,
  profile: Exclude<TaxsimVectorProfile, "standard">,
  filingStatus: FilingStatus,
  taxYear: TaxYear,
  state: StateCode,
  index: number,
): TaxReturnInputDraft {
  if (isExtendedObbbProfile(profile)) {
    return makeExtendedObbbDraft(rng, profile, filingStatus, taxYear, state, index);
  }
  const joint = filingStatus === "mfj";
  const deps = profile === "hoh_dependent" ? 1 : profile === "mfj_dependents" ? 2 : 0;
  const highLtcgBand = profile === "ltcg_2025_2026" && index % 2 === 1;
  const wagesCents =
    profile === "high_income"
      ? rng.cents(1_100_000, 1_450_000, false)
      : profile === "low_income"
        ? rng.cents(11_000, 21_000, false)
        : profile === "qbi_schedule_c"
          ? rng.cents(25_000, 85_000, false)
          : profile === "mfs_qbi_cliff"
            ? rng.cents(48_000, 72_000, false)
            : profile === "ltcg_2025_2026"
              ? highLtcgBand
                ? rng.cents(290_000, 580_000, false)
                : rng.cents(30_000, 85_000, false)
              : profile === "ltcg"
                ? rng.cents(65_000, 130_000, false)
                : rng.cents(75_000, 160_000, false);
  const scheduleCNetProfitCents =
    profile === "qbi_schedule_c" ? rng.cents(18_000, 85_000, false) : profile === "mfs_qbi_cliff" ? rng.cents(170_000, 195_000, false) : 0;
  const ltcgCents =
    profile === "ltcg" ? rng.cents(40_000, 120_000, false) : profile === "ltcg_2025_2026" ? rng.cents(50_000, 140_000, false) : 0;
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state,
    w2s: [
      {
        id: `w2-edge-${rng.digits(4)}`,
        owner: "primary",
        employer: `Synthetic ${rng.digits(3)} LLC`,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box3SsWagesCents: scheduleCNetProfitCents > 0 ? wagesCents : 0,
        box5MedicareWagesCents: wagesCents,
        box6MedicareWithheldCents: Math.floor((wagesCents * 145 + 5000) / 10000),
        state,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 0,
      },
    ],
    ...(scheduleCNetProfitCents > 0 ? { scheduleCOwner: "primary" as const, scheduleCNetProfitCents } : {}),
    form1099Ints: [],
    form1099Divs: [],
    capitalLots:
      ltcgCents > 0
        ? [
            {
              id: `lot-ltcg-${rng.digits(4)}`,
              source: "1099-b",
              broker: "Synthetic Broker",
              description: `VTI-${rng.digits(3)}`,
              term: "long",
              covered: true,
              dateAcquired: "2020-01-15",
              dateSold: `${taxYear}-06-15`,
              proceedsCents: ltcgCents + 1_000_000,
              costBasisCents: 1_000_000,
              washSaleDisallowedCents: 0,
            },
          ]
        : [],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: joint ? "work_ssn" : undefined,
      specialSituations: false,
      dependents: qualifyingDependents(deps),
    },
  };
}

function normalizeForTaxsim(draft: TaxReturnInputDraft): TaxReturnInputDraft {
  const joint = draft.filingStatus === "mfj";
  return {
    ...draft,
    w2s: (draft.w2s ?? []).map((w2) => ({ ...w2, owner: joint ? w2.owner : "primary" })),
    scheduleCNetProfitCents: 0,
    scheduleCOwner: "primary",
    scheduleEOrdinaryIncomeCents: Math.max(0, draft.scheduleEOrdinaryIncomeCents ?? 0),
    itemizedDeductionsCents: 0,
    adjustmentsToIncomeCents: 0,
    form1099Ints: (draft.form1099Ints ?? []).map((int) => ({
      ...int,
      box2EarlyWithdrawalPenaltyCents: undefined,
      box3UsTreasuryInterestCents: 0,
    })),
    form1099Divs: (draft.form1099Divs ?? []).map((div) => ({
      ...div,
      box7ForeignTaxPaidCents: 0,
      section199aDividendsCents: 0,
      usTreasuryDividendCents: 0,
    })),
    qbiIsSstb: false,
    qbiW2WagesCents: 0,
    qbiUbiaCents: 0,
    priorQbiLossCarryforwardCents: 0,
  };
}

function pick<T>(pool: readonly T[], at: number): T {
  const value = pool[at % pool.length];
  if (value === undefined) throw new Error("cannot pick from an empty pool");
  return value;
}

function buildVectors(seed: number, count: number, specs: readonly CycleSpec[], interleaveSpecs = false): TaxsimVector[] {
  return Array.from({ length: count }, (_, index) => {
    const state = pick(STATE_POOL, index);
    const cycle = Math.floor(index / STATE_POOL.length);
    const spec = interleaveSpecs ? pick(specs, index) : pick(specs, cycle);
    const taxYear = spec.taxYear ?? pick(TAXSIM_LIVE_YEARS, index + cycle);
    const statusPool =
      spec.profile === "ltcg_2025_2026" || EXTENDED_OBBB_PROFILES.has(spec.profile) ? ALL_FILING_STATUSES : TAXSIM_FILING_STATUSES;
    const filingStatus = spec.filingStatus ?? pick(statusPool, interleaveSpecs ? Math.floor(index / specs.length) : index + cycle);
    const rng = new SeededRng((seed + index) >>> 0);
    const draft =
      spec.profile === "standard"
        ? normalizeForTaxsim(generateOracleReturn(rng, { filingStatus, taxYear, state, maxDependents: 0 }))
        : makeEdgeDraft(rng, spec.profile, filingStatus, taxYear, state, index);
    return { taxsimid: index + 1, stratum: { filingStatus, taxYear, state, profile: spec.profile }, draft };
  });
}

export function generateTaxsimVectors(seed: number, count: number, options?: { includeExtended?: boolean }): TaxsimVector[] {
  const specs = options?.includeExtended ? [...CYCLE_SPECS, ...EXTENDED_CYCLE_SPECS] : CYCLE_SPECS;
  return buildVectors(seed, count, specs);
}

export function generateExtendedOracleVectors(seed: number, count = DEFAULT_EXTENDED_ORACLE_COUNT): TaxsimVector[] {
  return buildVectors(seed, count, EXTENDED_CYCLE_SPECS, true);
}
