import { describe, expect, it } from "vitest";
import { compareOracles, normalizeTaxHarness } from "../../scripts/oracles/compare.js";
import { TAXSIM_STATE_CODES } from "../../scripts/taxsim/mapper.js";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const twoKids = {
  dependents: [
    { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const },
    { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const },
  ],
  primaryTin: "work_ssn" as const,
  specialSituations: false,
};

function lowIncomeFamilyDraft(
  state: NonNullable<TaxReturnInputDraft["state"]>,
  filingStatus: FilingStatus,
  options?: { qss?: boolean; primaryWagesCents?: number; spouseWagesCents?: number; careCents?: number },
): TaxReturnInputDraft {
  const joint = filingStatus === "mfj" && !options?.qss;
  return {
    taxYear: 2025,
    state,
    filingStatus,
    ...(options?.qss ? { qualifyingSurvivingSpouse: true } : {}),
    w2s: [
      { id: "p", owner: "primary", employer: "Co", box1WagesCents: options?.primaryWagesCents ?? d(28_000), box2FedWithheldCents: 0 },
      ...(joint
        ? [
            {
              id: "s",
              owner: "spouse" as const,
              employer: "Co",
              box1WagesCents: options?.spouseWagesCents ?? d(12_000),
              box2FedWithheldCents: 0,
            },
          ]
        : []),
    ],
    federalDependentCredits: { ...twoKids, ...(joint ? { spouseTin: "work_ssn" as const } : {}) },
    dependentCareExpensesCents: options?.careCents ?? d(4_000),
    dependentCareQualifyingPersons: 2,
    earnedIncomeCredit: {
      qualifyingChildrenCount: 2,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
    },
  };
}

describe("2025 low-income family state tax fixes", () => {
  it("OK: computes 5% Oklahoma EITC from statutory 2020 federal EITC parameters (68 O.S. § 2357.43)", () => {
    const single = calculateReturn(lowIncomeFamilyDraft("OK", "single"));
    const mfj = calculateReturn(lowIncomeFamilyDraft("OK", "mfj"));
    const singleEitc = single.state.lines.find((line) => line.line === "13")?.amountCents ?? 0;
    const mfjEitc = mfj.state.lines.find((line) => line.line === "13")?.amountCents ?? 0;
    expect(singleEitc).toBe(20_471);
    expect(mfjEitc).toBe(14_037);
    expect(single.invariants).toEqual([]);
    expect(mfj.invariants).toEqual([]);
  });

  it("NM: grants refundable Child Day Care Credit (NMSA 1978 § 7-2-18.1) with MFS halving and federal CDCC offset", () => {
    const mfs = calculateReturn(lowIncomeFamilyDraft("NM", "mfs"));
    const hoh = calculateReturn(lowIncomeFamilyDraft("NM", "hoh"));
    const qss = calculateReturn(lowIncomeFamilyDraft("NM", "mfj", { qss: true }));
    const mfjHigh = calculateReturn(lowIncomeFamilyDraft("NM", "mfj"));
    expect(mfs.state.totalTaxCents - (mfs.state.refundableCreditsCents ?? 0)).toBe(-63_700);
    expect(hoh.state.totalTaxCents - (hoh.state.refundableCreditsCents ?? 0)).toBe(-302_768);
    expect(qss.state.totalTaxCents - (qss.state.refundableCreditsCents ?? 0)).toBe(-346_518);
    expect(mfs.state.warnings.some((w) => w.code === "NM_CHILD_DAY_CARE_PIT_CG_REVIEW")).toBe(true);
    expect(mfjHigh.state.warnings.some((w) => w.code === "NM_CHILD_DAY_CARE_PIT_CG_REVIEW")).toBe(false);
    expect(mfs.invariants).toEqual([]);
  });

  it("AR: applies pre-cap Form AR2441 CDCC, Status 4 per-spouse Additional Credit, and Low Income Table net-AGI check", () => {
    const mfj = calculateReturn(lowIncomeFamilyDraft("AR", "mfj"));
    const hoh = calculateReturn(lowIncomeFamilyDraft("AR", "hoh"));
    const qss = calculateReturn(lowIncomeFamilyDraft("AR", "mfj", { qss: true }));
    expect(mfj.state.totalTaxCents).toBe(24_800);
    expect(hoh.state.totalTaxCents).toBe(13_900);
    expect(qss.state.totalTaxCents).toBe(13_900);
    expect(mfj.invariants).toEqual([]);
  });

  it("ME: uses allowed federal CDCC (Schedule 3 Line 2) and statutory 36 M.R.S. § 5213-A STFC base and phaseout", () => {
    const single = calculateReturn(lowIncomeFamilyDraft("ME", "single"));
    const hoh = calculateReturn(lowIncomeFamilyDraft("ME", "hoh"));
    const qss = calculateReturn(lowIncomeFamilyDraft("ME", "mfj", { qss: true }));
    const lineCents = (result: ReturnType<typeof calculateReturn>, line: string) =>
      result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
    expect(lineCents(single, "25c")).toBe(9_500);
    expect(lineCents(hoh, "25c")).toBe(25_000);
    expect(lineCents(qss, "25c")).toBe(28_000);
    expect(lineCents(hoh, "25b")).toBe(10_938);
    expect(lineCents(qss, "25b")).toBe(0);
    expect(single.invariants).toEqual([]);
  });

  it("MD: applies Form 502 Line 9 dependent care subtraction when eligible for Form 2441 and disallows for non-separated MFS", () => {
    const qss = calculateReturn(lowIncomeFamilyDraft("MD", "mfj", { qss: true }));
    const mfs = calculateReturn(lowIncomeFamilyDraft("MD", "mfs"));
    expect(qss.state.taxableIncomeCents).toBe(d(7_700));
    expect(qss.state.totalTaxCents - (qss.state.refundableCreditsCents ?? 0)).toBe(-246_372);
    expect(mfs.state.taxableIncomeCents).toBe(d(15_050));
    expect(qss.invariants).toEqual([]);
  });

  it("MA: maps federal Qualifying Surviving Spouse to Single ($4,400 exemption) per M.G.L. ch. 62 § 3(B)(b)(1A)", () => {
    const qss = calculateReturn(lowIncomeFamilyDraft("MA", "mfj", { qss: true }));
    expect(qss.state.taxableIncomeCents).toBe(d(19_600));
    expect(qss.state.totalTaxCents - (qss.state.refundableCreditsCents ?? 0)).toBe(-236_908);
    expect(qss.invariants).toEqual([]);
  });

  it("UT: counts full-year resident W-2 wages with blank Box 15 state toward Utah 20% nonrefundable EITC", () => {
    const single = calculateReturn(lowIncomeFamilyDraft("UT", "single"));
    expect(single.state.totalTaxCents).toBe(0);
    expect(single.state.lines.find((line) => line.line === "4b")?.amountCents).toBeGreaterThan(0);
    expect(single.invariants).toEqual([]);
  });

  it("VA: allows Schedule ADJ child care expense deduction for QSS with $0 federal tax and disallows for non-separated MFS", () => {
    const qss = calculateReturn(lowIncomeFamilyDraft("VA", "mfj", { qss: true }));
    const mfs = calculateReturn(lowIncomeFamilyDraft("VA", "mfs"));
    expect(qss.state.taxableIncomeCents).toBe(d(12_460));
    expect(qss.state.totalTaxCents - (qss.state.refundableCreditsCents ?? 0)).toBe(-74_154);
    expect(mfs.state.taxableIncomeCents).toBe(d(16_460));
    expect(qss.invariants).toEqual([]);
  });

  it("WV: excludes the extra surviving spouse personal exemption from FTC family size under W. Va. Code § 11-21-22a(b)", () => {
    const qss = calculateReturn(lowIncomeFamilyDraft("WV", "mfj", { qss: true }));
    expect(qss.state.taxableIncomeCents).toBe(d(20_000));
    expect(qss.state.totalTaxCents).toBe(25_900);
    expect(qss.invariants).toEqual([]);
  });
});

describe("PolicyEngine divergence classification for low_income_family and OR", () => {
  it("classifies OR WFHDC MFS, MS individual CDCC, and OR tax-table rounding while keeping genuine errors unclassified", () => {
    const orMfsDraft = lowIncomeFamilyDraft("OR", "mfs");
    const msSingleDraft = lowIncomeFamilyDraft("MS", "single");
    const orCode = TAXSIM_STATE_CODES.OR ?? 38;
    const msCode = TAXSIM_STATE_CODES.MS ?? 25;
    const report = compareOracles(
      [
        {
          taxsimid: 1,
          year: 2025,
          state: orCode,
          stratum: { state: "OR", filingStatus: "mfs", taxYear: 2025, profile: "low_income_family" },
          taxharness: normalizeTaxHarness(calculateReturn(orMfsDraft)),
        },
        {
          taxsimid: 2,
          year: 2025,
          state: msCode,
          stratum: { state: "MS", filingStatus: "single", taxYear: 2025, profile: "low_income_family" },
          taxharness: normalizeTaxHarness(calculateReturn(msSingleDraft)),
        },
        {
          taxsimid: 3,
          year: 2025,
          state: orCode,
          stratum: { state: "OR", filingStatus: "single", taxYear: 2025, profile: "standard_w2" },
          taxharness: normalizeTaxHarness(calculateReturn({ ...orMfsDraft, filingStatus: "single" })),
        },
      ],
      [
        { taxsimid: 1, year: 2025, state: orCode, fiitax: -3_168.5, siitax: -1_676.06, eitc: 0 },
        { taxsimid: 2, year: 2025, state: msCode, fiitax: -9_572.71, siitax: 14.8, eitc: 6_172.71 },
        { taxsimid: 3, year: 2025, state: orCode, fiitax: -9_572.71, siitax: 9_999, eitc: 6_172.71 },
      ],
    );
    const sii = (id: number) => report.comparisons.find((row) => row.taxsimid === id && row.field === "siitax");
    expect(sii(1)?.category).toBe("known_scope_gap");
    expect(sii(1)?.reason).toContain("OR-WFHDC");
    expect(sii(2)?.category).toBe("known_scope_gap");
    expect(sii(2)?.reason).toContain("ms_cdcc");
    expect(sii(3)?.category).toBeUndefined();
    expect(sii(3)?.withinTolerance).toBe(false);
  });
});
