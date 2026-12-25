import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const halfUp = (num: number, den: number): number => Math.floor((2 * num + den) / (2 * den));

function w2(owner: "primary" | "spouse", dollars: number, state: string) {
  return { id: `w-${owner}-${dollars}-${state}`, owner, employer: "Employer", state, box1WagesCents: d(dollars), box2FedWithheldCents: 0 };
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.state.warnings.map((w) => w.code);
}

function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

const AR_2026_EDGES = [d(5_599), d(11_199), d(15_999), d(26_399)];
const AR_2026_RATES = [0, 20_000, 30_000, 34_000, 37_000];

function ar2026BracketOracleCents(taxableCents: number): number {
  if (taxableCents > d(94_700)) {
    if (taxableCents >= d(100_000)) return d(3_620) + 10 + halfUp((taxableCents - d(100_000)) * 37_000, 1_000_000);
    const bands = Math.ceil((taxableCents - d(94_700)) / d(100));
    const adj = Math.max(0, d(290) - (bands - 1) * d(10));
    return halfUp(taxableCents * 37_000, 1_000_000) - 7_990 - adj;
  }
  let lower = 0;
  let total = 0;
  for (const [idx, edge] of [...AR_2026_EDGES, Number.MAX_SAFE_INTEGER].entries()) {
    total += halfUp(Math.max(0, Math.min(taxableCents, edge) - lower) * AR_2026_RATES[idx]!, 1_000_000);
    lower = edge;
  }
  const upperAtEdge = halfUp((d(94_700) + 1) * 37_000, 1_000_000) - 7_990 - d(290);
  return Math.min(total, upperAtEdge);
}

const MN_M1M_ORACLE: Record<
  TaxYear,
  { altCap: Record<FilingStatus, number>; altThreshold: Record<FilingStatus, number>; simplifiedThreshold?: Record<FilingStatus, number> }
> = {
  2022: {
    altCap: { single: 4_260, hoh: 4_260, mfj: 5_450, mfs: 2_725 },
    altThreshold: { single: 64_670, hoh: 64_670, mfj: 82_770, mfs: 41_385 },
  },
  2023: {
    altCap: { single: 4_560, hoh: 4_560, mfj: 5_840, mfs: 2_920 },
    altThreshold: { single: 69_250, hoh: 69_250, mfj: 88_630, mfs: 44_315 },
    simplifiedThreshold: { single: 78_000, hoh: 78_000, mfj: 100_000, mfs: 50_000 },
  },
  2024: {
    altCap: { single: 4_560, hoh: 4_560, mfj: 5_840, mfs: 2_920 },
    altThreshold: { single: 69_250, hoh: 69_250, mfj: 88_630, mfs: 44_315 },
    simplifiedThreshold: { single: 82_190, hoh: 82_190, mfj: 105_380, mfs: 52_690 },
  },
  2025: {
    altCap: { single: 4_560, hoh: 4_560, mfj: 5_840, mfs: 2_920 },
    altThreshold: { single: 69_250, hoh: 69_250, mfj: 88_630, mfs: 44_315 },
    simplifiedThreshold: { single: 84_490, hoh: 84_490, mfj: 108_320, mfs: 54_160 },
  },
  2026: {
    altCap: { single: 4_560, hoh: 4_560, mfj: 5_840, mfs: 2_920 },
    altThreshold: { single: 69_250, hoh: 69_250, mfj: 88_630, mfs: 44_315 },
    simplifiedThreshold: { single: 86_410, hoh: 86_410, mfj: 110_780, mfs: 55_390 },
  },
};

function mnSocialSecurityOracleCents(
  year: TaxYear,
  status: FilingStatus,
  agiCents: number,
  ssGrossCents: number,
  ssTaxableCents: number,
): number {
  const row = MN_M1M_ORACLE[year];
  const provisional = agiCents - ssTaxableCents + Math.floor(ssGrossCents / 2);
  const altExcess = Math.max(0, provisional - d(row.altThreshold[status]));
  const altReduction = halfUp(altExcess * 20, 100);
  const alt = Math.min(ssTaxableCents, Math.max(0, d(row.altCap[status]) - altReduction));
  if (!row.simplifiedThreshold) return alt;
  const simpThreshold = d(row.simplifiedThreshold[status]);
  if (agiCents <= simpThreshold) return ssTaxableCents;
  const step = status === "mfs" ? d(2_000) : d(4_000);
  const steps = Math.min(10, Math.ceil((agiCents - simpThreshold) / step));
  const simplified = halfUp(ssTaxableCents * (100 - steps * 10), 100);
  return Math.max(simplified, alt);
}

describe("AR 2026 Status 4 split warning and Act 1 formula schedule", () => {
  it("property: emits AR_ADDITIONAL_CREDIT_2026_ESTIMATE and blocks readiness on MFJ Status 4 split returns when either spouse falls in the phaseout window", () => {
    runProperty({
      name: "ar-2026-status4-split-additional-credit-warning",
      runs: 24,
      baseSeed: 0x2026_a401,
      generate: (rng) => ({
        inWindowSpouse: rng.pick([29_000, 29_500, 30_000, 31_500]),
        highSpouse: rng.pick([55_000, 65_000, 80_000]),
        swap: rng.bool(),
      }),
      check: ({ inWindowSpouse, highSpouse, swap }) => {
        const primary = swap ? highSpouse : inWindowSpouse;
        const spouse = swap ? inWindowSpouse : highSpouse;
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          state: "AR",
          filingStatus: "mfj",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [w2("primary", primary, "AR"), w2("spouse", spouse, "AR")],
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.state.taxableIncomeCents).toBeGreaterThan(d(60_000));
        expect(warningCodes(result)).toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
        expect(evaluateExportGate(draft, result).ok).toBe(false);
      },
    });
  });

  it("does not emit AR_ADDITIONAL_CREDIT_2026_ESTIMATE on MFJ Status 4 split returns when both spouses are outside the phaseout window", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "AR",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", 20_000, "AR"), w2("spouse", 60_000, "AR")],
    };
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(warningCodes(result)).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
  });

  it("property: AR 2026 regular tax follows the published Act 1 3.7% formula schedule pending final AR1000F tables", () => {
    runProperty({
      name: "ar-2026-act1-formula-schedule",
      runs: 24,
      baseSeed: 0x2026_a402,
      generate: (rng) => ({ wages: rng.pick([35_000, 50_000, 77_470, 77_471, 97_170, 97_270, 102_470, 112_470]) }),
      check: ({ wages }) => {
        const result = calculateReturn({
          taxYear: 2026,
          state: "AR",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [w2("primary", wages, "AR")],
        });
        const taxableCents = d(wages - 2_470);
        expect(result.invariants).toEqual([]);
        expect(lineCents(result, "6")).toBe(ar2026BracketOracleCents(taxableCents));
        expect(warningCodes(result)).toContain("AR_TAX_TABLES_2026_ESTIMATE");
      },
    });
  });
});

describe("MN 2022-2026 alternative Social Security subtraction explicit year indexing", () => {
  it("property: matches official MN Schedule M1M Worksheet for Line 14 across 2022-2026 and all filing statuses", () => {
    runProperty({
      name: "mn-ss-alt-explicit-year-indexing",
      runs: 40,
      baseSeed: 0x2026_b501,
      generate: (rng) => ({
        year: rng.pick<TaxYear>([2022, 2023, 2024, 2025, 2026]),
        status: rng.pick<FilingStatus>(["single", "hoh", "mfj", "mfs"]),
        wages: rng.pick([45_000, 68_000, 88_000, 118_000]),
        ssBenefits: rng.pick([18_000, 30_000]),
      }),
      check: ({ year, status, wages, ssBenefits }) => {
        const result = calculateReturn({
          taxYear: year,
          state: "MN",
          filingStatus: status,
          roundingMode: "cents",
          w2s: [w2("primary", wages, "MN")],
          ssa1099s: [{ box5NetBenefitsCents: d(ssBenefits), recipient: "primary" }],
        });
        const expected = mnSocialSecurityOracleCents(
          year,
          status,
          result.federal.agiCents,
          d(ssBenefits),
          result.federal.socialSecurityTaxableCents ?? 0,
        );
        expect(result.invariants).toEqual([]);
        expect(lineCents(result, "3a")).toBe(expected);
      },
    });
  });
});

describe("CA 2026 CalEITC and YCTC provisional tracking", () => {
  it("property: emits CA_CALEITC_YCTC_2026_ESTIMATE and blocks filing readiness on 2026 CA returns claiming CalEITC or YCTC", () => {
    runProperty({
      name: "ca-2026-caleitc-yctc-provisional-warning",
      runs: 20,
      baseSeed: 0x2026_c601,
      generate: (rng) =>
        rng.pick([
          { wages: 12_000, loss: 0, childAge: undefined },
          { wages: 25_000, loss: 0, childAge: 4 },
          { wages: 30_000, loss: 0, childAge: 3 },
          { wages: 20_000, loss: 20_000, childAge: 2 },
        ]),
      check: ({ wages, loss, childAge }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          state: "CA",
          filingStatus: childAge === undefined ? "single" : "hoh",
          roundingMode: "wholeDollar",
          w2s: [w2("primary", wages, "CA")],
          ...(loss > 0 ? { scheduleCNetProfitCents: -d(loss) } : {}),
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents:
              childAge === undefined
                ? []
                : [{ age: childAge, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(lineCents(result, "75") + lineCents(result, "76")).toBeGreaterThan(0);
        expect(warningCodes(result)).toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
        expect(evaluateExportGate(draft, result).ok).toBe(false);
      },
    });
  });

  it("does not emit CA_CALEITC_YCTC_2026_ESTIMATE on 2026 CA returns above CalEITC/YCTC limits or on 2025 returns", () => {
    const high2026 = calculateReturn({
      taxYear: 2026,
      state: "CA",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 80_000, "CA")],
      federalDependentCredits: { dependents: [] },
    });
    expect(high2026.invariants).toEqual([]);
    expect(lineCents(high2026, "75")).toBe(0);
    expect(lineCents(high2026, "76")).toBe(0);
    expect(warningCodes(high2026)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");

    const low2025 = calculateReturn({
      taxYear: 2025,
      state: "CA",
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 25_000, "CA")],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    expect(low2025.invariants).toEqual([]);
    expect(lineCents(low2025, "75") + lineCents(low2025, "76")).toBeGreaterThan(0);
    expect(warningCodes(low2025)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
  });

  it("emits CA_CALEITC_YCTC_2026_ESTIMATE on 2026 Form 540NR part-year returns claiming apportioned credits and omits it on nonresidents", () => {
    const partYear2026Draft: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "CA",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 12_000, "CA"), w2("primary", 6_000, "TX")],
      partYearStates: [
        { state: "CA", residency: "part_year", residentDays: 240, stateSourceIncomeCents: d(12_000) },
        { state: "TX", residency: "part_year", residentDays: 125, stateSourceIncomeCents: d(6_000) },
      ],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    };
    const partYearResult = calculateReturn(partYear2026Draft);
    expect(partYearResult.invariants).toEqual([]);
    const caPartYear = partYearResult.stateReturns?.find((entry) => entry.code === "CA");
    expect(caPartYear?.formName).toBe("Form 540NR");
    const partYearCodes = caPartYear?.warnings.map((w) => w.code) ?? [];
    expect(partYearCodes.filter((code) => code === "CA_CALEITC_YCTC_2026_ESTIMATE")).toHaveLength(1);
    const readiness = filingReadiness(partYear2026Draft, partYearResult);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.map((r) => r.code)).toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
    expect(evaluateExportGate(partYear2026Draft, partYearResult).ok).toBe(false);

    const nonresident2026 = calculateReturn({
      taxYear: 2026,
      state: "TX",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 12_000, "CA"), w2("primary", 6_000, "TX")],
      partYearStates: [
        { state: "TX", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: d(12_000) },
      ],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    });
    expect(nonresident2026.invariants).toEqual([]);
    const caNonresident = nonresident2026.stateReturns?.find((entry) => entry.code === "CA");
    expect(caNonresident?.formName).toBe("Form 540NR");
    expect(caNonresident?.warnings.map((w) => w.code)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
  });
});
