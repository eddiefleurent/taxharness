import { describe, expect, it } from "vitest";
import { calculateForm8863, type Form8863Input } from "../../src/tax/core/form-8863.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

interface Scenario {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  input: Form8863Input;
  agiCents: number;
  taxLimitCents: number;
}

const COVERED_STATUSES: readonly FilingStatus[] = FILING_STATUSES.filter((s) => s !== "mfs");

function run(s: Pick<Scenario, "taxYear" | "filingStatus" | "roundingMode" | "input">, agiCents: number, taxLimitCents: number) {
  return calculateForm8863(s.input, taxParamsFor(s.taxYear, s.filingStatus), agiCents, taxLimitCents, makeLineMath(s.roundingMode));
}

function genInput(rng: SeededRng): Form8863Input {
  const count = rng.int(1, 5);
  return {
    underAge24KiddieTaxIneligible: rng.bool(0.3),
    students: Array.from({ length: count }, (_, i) => ({
      id: `student-${i}`,
      creditType: rng.pick(["aotc", "llc"] as const),
      qualifiedExpensesCents: rng.pick([0, rng.int(0, 300_000), rng.cents(0, 6_000), rng.cents(0, 40_000)]),
      meetsAotcEligibility: rng.bool(0.8),
    })),
  };
}

function genAgi(rng: SeededRng, status: FilingStatus): number {
  const start = status === "mfj" ? 16_000_000 : 8_000_000;
  const width = status === "mfj" ? 2_000_000 : 1_000_000;
  return rng.pick([
    rng.int(-500_000, start),
    start,
    rng.int(start, start + width),
    start + width,
    rng.int(start + width, start + 3 * width),
  ]);
}

function genScenario(rng: SeededRng, statuses: readonly FilingStatus[] = COVERED_STATUSES): Scenario {
  const filingStatus = rng.pick(statuses);
  return {
    taxYear: rng.pick(TAX_YEARS),
    filingStatus,
    roundingMode: rng.pick(ROUNDING_MODES),
    input: genInput(rng),
    agiCents: genAgi(rng, filingStatus),
    taxLimitCents: rng.pick([-10_000, 0, rng.int(1, 100_000), rng.int(100_000, 2_000_000), 50_000_000]),
  };
}

describe("Form 8863 education credits", () => {
  it("never exceeds the statutory per-student and per-return caps", () => {
    runProperty({
      name: "form-8863-caps",
      runs: 400,
      baseSeed: 0x8863_0001,
      generate: (rng) => genScenario(rng),
      check: (s) => {
        const { result } = run(s, s.agiCents, s.taxLimitCents);
        const eligible = result.eligibleAotcStudentCount;
        expect(result.phasedOutAotcCents).toBeLessThanOrEqual(eligible * 250_000);
        expect(result.refundableAotcCents).toBeLessThanOrEqual(eligible * 100_000);
        expect(result.phasedOutLlcCents).toBeLessThanOrEqual(200_000);
        expect(result.llcQualifiedExpensesCents).toBeLessThanOrEqual(1_000_000);
        for (const student of result.students) {
          expect(student.tentativeAotcCents).toBeLessThanOrEqual(250_000);
        }
      },
    });
  });

  it("conserves the AOTC split and bounds the nonrefundable credit by the tax limit", () => {
    runProperty({
      name: "form-8863-conservation",
      runs: 400,
      baseSeed: 0x8863_0002,
      generate: (rng) => genScenario(rng, FILING_STATUSES),
      check: (s) => {
        const { result } = run(s, s.agiCents, s.taxLimitCents);
        expect(result.nonrefundableCreditCents).toBeLessThanOrEqual(Math.max(0, s.taxLimitCents));
        expect(result.nonrefundableCreditCents).toBeGreaterThanOrEqual(0);
        expect(result.nonrefundableCreditCents).toBeLessThanOrEqual(result.tentativeNonrefundableCents);
        expect(result.refundableAotcCents + result.nonrefundableAotcTentativeCents).toBe(result.phasedOutAotcCents);
        expect(result.nonrefundableAotcTentativeCents).toBeGreaterThanOrEqual(0);
        if (s.taxLimitCents >= result.tentativeNonrefundableCents) {
          expect(result.nonrefundableCreditCents).toBe(result.tentativeNonrefundableCents);
        }
      },
    });
  });

  it("is monotonically non-increasing in AGI and zero at or above the phaseout end", () => {
    runProperty({
      name: "form-8863-agi-monotonicity",
      runs: 400,
      baseSeed: 0x8863_0003,
      generate: (rng) => ({ scenario: genScenario(rng), otherAgi: rng.int(-500_000, 22_000_000) }),
      check: ({ scenario, otherAgi }) => {
        const lowAgi = Math.min(scenario.agiCents, otherAgi);
        const highAgi = Math.max(scenario.agiCents, otherAgi);
        const low = run(scenario, lowAgi, scenario.taxLimitCents);
        const high = run(scenario, highAgi, scenario.taxLimitCents);
        expect(high.result.phasedOutAotcCents).toBeLessThanOrEqual(low.result.phasedOutAotcCents);
        expect(high.result.phasedOutLlcCents).toBeLessThanOrEqual(low.result.phasedOutLlcCents);
        const end = high.result.phaseoutEndCents;
        const atEnd = run(scenario, end, scenario.taxLimitCents).result;
        const beyond = run(scenario, end + Math.abs(scenario.agiCents), scenario.taxLimitCents).result;
        for (const r of [atEnd, beyond]) {
          expect(r.phasedOutAotcCents).toBe(0);
          expect(r.phasedOutLlcCents).toBe(0);
          expect(r.refundableAotcCents).toBe(0);
          expect(r.nonrefundableCreditCents).toBe(0);
        }
      },
    });
  });

  it("grants the full tentative credit at or below the phaseout start", () => {
    runProperty({
      name: "form-8863-below-phaseout",
      runs: 300,
      baseSeed: 0x8863_0004,
      generate: (rng) => ({ scenario: genScenario(rng), drop: rng.int(0, 5_000_000) }),
      check: ({ scenario, drop }) => {
        const start = run(scenario, 0, 0).result.phaseoutStartCents;
        const { result } = run(scenario, start - drop, scenario.taxLimitCents);
        expect(result.phasedOutAotcCents).toBe(result.tentativeAotcCents);
        expect(result.phasedOutLlcCents).toBe(result.tentativeLlcCents);
      },
    });
  });

  it("denies every education credit to married filing separately and warns", () => {
    runProperty({
      name: "form-8863-mfs",
      runs: 300,
      baseSeed: 0x8863_0005,
      generate: (rng) => genScenario(rng, ["mfs"]),
      check: (s) => {
        const { result, warnings } = run(s, s.agiCents, s.taxLimitCents);
        expect(result.refundableAotcCents).toBe(0);
        expect(result.nonrefundableCreditCents).toBe(0);
        expect(result.phasedOutAotcCents).toBe(0);
        expect(result.phasedOutLlcCents).toBe(0);
        expect(result.filingStatusEligible).toBe(false);
        expect(warnings.map((w) => w.code)).toContain("FORM_8863_MFS_INELIGIBLE");
      },
    });
  });

  it("moves the whole AOTC to the nonrefundable side for kiddie-tax students", () => {
    runProperty({
      name: "form-8863-kiddie-tax",
      runs: 300,
      baseSeed: 0x8863_0006,
      generate: (rng) => genScenario(rng),
      check: (s) => {
        const kiddie = { ...s, input: { ...s.input, underAge24KiddieTaxIneligible: true } };
        const normal = { ...s, input: { ...s.input, underAge24KiddieTaxIneligible: false } };
        const k = run(kiddie, s.agiCents, s.taxLimitCents).result;
        const n = run(normal, s.agiCents, s.taxLimitCents).result;
        expect(k.refundableAotcCents).toBe(0);
        expect(k.nonrefundableAotcTentativeCents).toBe(k.phasedOutAotcCents);
        expect(k.phasedOutAotcCents).toBe(n.phasedOutAotcCents);
        expect(k.tentativeNonrefundableCents).toBe(n.tentativeNonrefundableCents + n.refundableAotcCents);
      },
    });
  });

  it("flags only AOTC students who fail the eligibility test and zeroes their credit", () => {
    runProperty({
      name: "form-8863-student-ineligible",
      runs: 300,
      baseSeed: 0x8863_0007,
      generate: (rng) => genScenario(rng),
      check: (s) => {
        const { result, warnings } = run(s, 0, s.taxLimitCents);
        const flagged = warnings.filter((w) => w.code === "FORM_8863_AOTC_STUDENT_INELIGIBLE").length;
        const expected = s.input.students.filter((st) => st.creditType === "aotc" && !st.meetsAotcEligibility);
        expect(flagged).toBe(expected.length);
        for (const student of result.students) {
          if (student.creditType === "llc" || !student.aotcEligible) expect(student.tentativeAotcCents).toBe(0);
        }
      },
    });
  });

  it.each([
    ["single", 4_000_00, 8_500_000, 125_000, 50_000],
    ["mfj", 4_000_00, 17_000_000, 125_000, 50_000],
    ["hoh", 4_000_00, 9_000_000, 0, 0],
    ["single", 2_000_00, 8_000_000, 200_000, 80_000],
  ] as const)("matches the published %s AOTC worked example at %i expenses and %i AGI", (status, expenses, agi, phased, refundable) => {
    const { result } = calculateForm8863(
      {
        students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: expenses, meetsAotcEligibility: true }],
        underAge24KiddieTaxIneligible: false,
      },
      taxParamsFor(2025, status),
      agi,
      1_000_000,
      makeLineMath("cents"),
    );
    expect(result.phasedOutAotcCents).toBe(phased);
    expect(result.refundableAotcCents).toBe(refundable);
  });

  it("pools LLC expenses across students and caps them at ten thousand dollars", () => {
    const { result } = calculateForm8863(
      {
        students: [
          { id: "a", creditType: "llc", qualifiedExpensesCents: 700_000, meetsAotcEligibility: true },
          { id: "b", creditType: "llc", qualifiedExpensesCents: 700_000, meetsAotcEligibility: true },
        ],
        underAge24KiddieTaxIneligible: false,
      },
      taxParamsFor(2025, "single"),
      5_000_000,
      10_000_000,
      makeLineMath("cents"),
    );
    expect(result.llcQualifiedExpensesCents).toBe(1_000_000);
    expect(result.phasedOutLlcCents).toBe(200_000);
    expect(result.nonrefundableCreditCents).toBe(200_000);
  });

  it("names every incomplete claimed student index and missing field without leaking PII", () => {
    const aotcComplete = {
      name: "Jordan Secret",
      ssn: "111-22-3333",
      institution: "Secret State U",
      address: "99 Private Way",
      ein: "12-3456789",
      noSecondInstitution: true,
      received1098T: true,
      prior1098TBox7: false,
      fourPriorYears: false,
      halfTime: true,
      completedFourYears: false,
      felony: false,
    };
    const fieldNames = Object.keys(aotcComplete) as Array<keyof typeof aotcComplete>;
    const messageFor = (students: NonNullable<TaxReturnInputDraft["form8863"]>["students"]) => {
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        form8863: { underAge24KiddieTaxIneligible: false, students },
      };
      return filingReadiness(input, calculateReturn(input)).reasons.find((r) => r.code === "FORM_8863_DETAILS_INCOMPLETE")?.message;
    };

    runProperty({
      name: "form-8863-missing-fields-one-round",
      runs: 60,
      baseSeed: 0x8863_0009,
      generate: (rng) => ({ omitted: fieldNames.filter(() => rng.bool(0.45)), includeUnclaimed: rng.bool() }),
      check: ({ omitted, includeUnclaimed }) => {
        const partial = Object.fromEntries(
          Object.entries(aotcComplete).filter(([key]) => !omitted.includes(key as keyof typeof aotcComplete)),
        );
        const claimedIndex = includeUnclaimed ? 1 : 0;
        const students: NonNullable<TaxReturnInputDraft["form8863"]>["students"] = [
          ...(includeUnclaimed
            ? [{ id: "unclaimed", creditType: "aotc" as const, qualifiedExpensesCents: 0, meetsAotcEligibility: true }]
            : []),
          { id: "target", creditType: "aotc", qualifiedExpensesCents: 400_000, meetsAotcEligibility: true, details: partial },
        ];
        const msg = messageFor(students);
        if (omitted.length === 0) {
          expect(msg).toBeUndefined();
          return;
        }
        expect(typeof msg).toBe("string");
        expect(msg).toContain(`form8863.students[${claimedIndex}]: missing `);
        if (includeUnclaimed) expect(msg).not.toContain("form8863.students[0]:");
        for (const field of omitted) expect(msg).toContain(`details.${field}`);
        for (const secret of ["Jordan Secret", "111-22-3333", "Secret State U", "99 Private Way", "12-3456789"]) {
          expect(msg).not.toContain(secret);
        }
        const fixed = { ...partial, ...Object.fromEntries(omitted.map((field) => [field, aotcComplete[field]])) };
        const fixedStudents = students.map((student, idx) => (idx === claimedIndex ? { ...student, details: fixed } : student));
        expect(messageFor(fixedStudents)).toBeUndefined();
      },
    });

    const llcMsg = messageFor([
      {
        id: "llc-1",
        creditType: "llc",
        qualifiedExpensesCents: 500_000,
        meetsAotcEligibility: true,
        details: { ...aotcComplete, received1098T: false, prior1098TBox7: false, ein: undefined },
      },
    ]);
    expect(llcMsg).toContain("form8863.students[0]: missing creditType");
  });
});
