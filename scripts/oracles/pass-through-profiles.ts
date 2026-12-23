import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { OracleStratum } from "./compare.js";

export const PASS_THROUGH_PROFILES = [
  "w2_control",
  "partnership_below",
  "s_corp_below",
  "partnership_and_s_corp",
  "general_partner_se",
  "wage_limit_phase_in",
  "ubia_limit_above",
  "no_wages_above",
  "sstb_phase_in",
  "sstb_eliminated",
  "schedule_c_wage_limit",
  "schedule_c_sstb",
] as const;

export type PassThroughProfile = (typeof PASS_THROUGH_PROFILES)[number];

export const PASS_THROUGH_YEARS = [2024, 2025, 2026] as const;
export type PassThroughYear = (typeof PASS_THROUGH_YEARS)[number];

export const PASS_THROUGH_FILING_STATUSES = ["single", "mfj", "mfs", "hoh", "qss"] as const;
export type PassThroughFilingStatus = (typeof PASS_THROUGH_FILING_STATUSES)[number];

export interface PassThroughVector {
  taxsimid: number;
  draft: TaxReturnInputDraft;
  stratum: OracleStratum & { filingStatus: PassThroughFilingStatus; taxYear: PassThroughYear; profile: PassThroughProfile };
}

type K1 = NonNullable<TaxReturnInputDraft["scheduleK1s"]>[number];

const d = (dollars: number) => dollars * 100;

function k1(id: string, form: "1065" | "1120S", ordinary: number, extra: Partial<K1> = {}): K1 {
  return {
    id,
    entityName: `Synthetic ${id}`,
    form,
    limitedPartner: form === "1065",
    materialParticipation: true,
    ordinaryBusinessCents: d(ordinary),
    qbiIncomeCents: d(ordinary),
    ...extra,
  };
}

function buildDraft(taxYear: PassThroughYear, status: PassThroughFilingStatus, profile: PassThroughProfile): TaxReturnInputDraft {
  const joint = status === "mfj";
  const withDependent = status === "hoh" || status === "qss";
  const grossInPhaseIn = joint ? 460_000 : 240_000;
  const grossAbovePhaseIn = joint ? 690_000 : 340_000;
  const base: TaxReturnInputDraft = {
    taxYear,
    state: "none",
    filingStatus: status === "qss" ? "mfj" : status,
    ...(status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
    ...(withDependent
      ? {
          federalDependentCredits: {
            dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
            primaryTin: "work_ssn" as const,
            specialSituations: false,
          },
        }
      : {}),
  };
  const wages = (dollars: number) => ({
    w2s: [
      {
        id: "w2",
        owner: "primary" as const,
        employer: "Synthetic Corp",
        box1WagesCents: d(dollars),
        box2FedWithheldCents: 0,
        box3SsWagesCents: d(dollars),
        box5MedicareWagesCents: d(dollars),
      },
    ],
  });
  const withK1 = (gross: number, ordinary: number, extra: Partial<K1>, form: "1065" | "1120S" = "1065") => ({
    ...base,
    ...wages(gross - ordinary),
    scheduleK1s: [k1("entity", form, ordinary, extra)],
  });
  const withScheduleC = (profit: number, extra: Partial<TaxReturnInputDraft>) => ({
    ...base,
    ...wages(grossInPhaseIn + (status === "qss" && taxYear === 2026 ? 10_000 : 0) - profit),
    scheduleCNetProfitCents: d(profit),
    ...extra,
  });

  switch (profile) {
    case "w2_control":
      return { ...base, ...wages(joint ? 180_000 : 95_000) };
    case "partnership_below":
      return withK1(110_000, 60_000, {});
    case "s_corp_below":
      return withK1(110_000, 60_000, {}, "1120S");
    case "partnership_and_s_corp":
      return {
        ...base,
        ...wages(40_000),
        scheduleK1s: [k1("partnership", "1065", 35_000), k1("s-corp", "1120S", 25_000, { owner: joint ? "spouse" : "primary" })],
      };
    case "general_partner_se":
      return withK1(120_000, 80_000, { limitedPartner: false, selfEmploymentEarningsCents: d(80_000) });
    case "wage_limit_phase_in":
      return withK1(grossInPhaseIn, 150_000, { qbiW2WagesCents: d(30_000) });
    case "ubia_limit_above":
      return withK1(grossAbovePhaseIn, 200_000, { qbiW2WagesCents: d(10_000), qbiUbiaCents: d(600_000) }, "1120S");
    case "no_wages_above":
      return withK1(grossAbovePhaseIn, 150_000, {});
    case "sstb_phase_in":
      return withK1(grossInPhaseIn, 150_000, { qbiIsSstb: true, qbiW2WagesCents: d(40_000) });
    case "sstb_eliminated":
      return withK1(grossAbovePhaseIn, 150_000, { qbiIsSstb: true, qbiW2WagesCents: d(80_000) }, "1120S");
    case "schedule_c_wage_limit":
      return withScheduleC(150_000, { qbiW2WagesCents: d(20_000), qbiUbiaCents: d(100_000) });
    case "schedule_c_sstb":
      return withScheduleC(150_000, { qbiIsSstb: true, qbiW2WagesCents: d(50_000) });
  }
}

export function generatePassThroughVectors(): PassThroughVector[] {
  return PASS_THROUGH_YEARS.flatMap((taxYear) =>
    PASS_THROUGH_FILING_STATUSES.flatMap((filingStatus) => PASS_THROUGH_PROFILES.map((profile) => ({ taxYear, filingStatus, profile }))),
  ).map((cell, index) => ({
    taxsimid: index + 1,
    draft: buildDraft(cell.taxYear, cell.filingStatus, cell.profile),
    stratum: { ...cell, state: "none" },
  }));
}
