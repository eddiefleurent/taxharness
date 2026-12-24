import { describe, expect, it } from "vitest";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { mapNativeW2s } from "../../src/pipeline/native-pdf/native-w2-records.js";
import { d } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { stateWithholdingCentsForScheduleA } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

function w2(
  wagesDollars: number,
  extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {},
): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id: extra.id ?? "w1",
    owner: extra.owner ?? "primary",
    employer: "Employer",
    state: "NY",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(wagesDollars),
    box17StateWithheldCents: 0,
    ...extra,
  };
}

function child(age: number) {
  return { age, qualifyingChildUnder17: age < 17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("NY IT-216 child and dependent care credit with employer benefits (W-2 box 10)", () => {
  it("2025 Worksheet 1 reduces both expenses and NY dollar cap and propagates to NYC Worksheet 2", () => {
    const caseA = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(13_000, { box10DependentCareBenefitsCents: d(400) })],
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(2), child(9)] },
    });
    expect(caseA.invariants).toEqual([]);
    expect(lineCents(caseA.state.lines, "64")).toBe(d(1_386));

    const caseB = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(13_000, { box10DependentCareBenefitsCents: d(400) })],
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(2), child(9)] },
      nyLocalResidency: { nycFullYearResident: true, nycUnder4CareExpensesCents: d(2_450) },
    });
    expect(caseB.invariants).toEqual([]);
    expect(lineCents(caseB.state.lines, "64")).toBe(d(2_023));

    const caseC = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
    });
    expect(caseC.invariants).toEqual([]);
    expect(lineCents(caseC.state.lines, "64")).toBe(0);

    const caseD = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(12_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(7)] },
    });
    expect(caseD.invariants).toEqual([]);
    expect(lineCents(caseD.state.lines, "64")).toBe(d(120));

    const threeChildren = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(12_000),
      dependentCareQualifyingPersons: 3,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(7), child(9)] },
    });
    expect(threeChildren.invariants).toEqual([]);
    expect(lineCents(threeChildren.state.lines, "64")).toBe(d(300));
  });

  it("property: 2022-2025 NY IT-216 matches Worksheet 1 oracle across qualifying counts, expenses, and box 10", () => {
    const nyCaps: Record<number, number> = { 1: 3_000, 2: 6_000, 3: 7_500, 4: 8_500, 5: 9_000 };
    runProperty({
      name: "NY 2022-2025 IT-216 Worksheet 1",
      runs: 35,
      baseSeed: 0x4e59_2160,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025] as const),
        persons: rng.int(1, 5),
        expensesDollars: rng.int(1_000, 12_000),
        box10Dollars: rng.int(0, 5_000),
      }),
      check: ({ taxYear, persons, expensesDollars, box10Dollars }) => {
        const res = calculateReturn({
          taxYear,
          filingStatus: "hoh",
          state: "NY",
          roundingMode: "wholeDollar",
          w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(6)) },
        });
        const excluded = Math.min(box10Dollars, expensesDollars, 5_000);
        const cap = nyCaps[persons] ?? 9_000;
        const limit = Math.max(0, Math.min(expensesDollars - excluded, cap - excluded));
        const expected = Math.round(Math.round(limit * 0.2) * 0.6);
        expect(lineCents(res.state.lines, "64")).toBe(d(expected));
      },
    });
  });

  it("2026 NY IT-216 reduces qualifying expenses by dependent care benefits without reducing the line 3 dollar cap", () => {
    const netBelowCap = calculateReturn({
      taxYear: 2026,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
    });
    expect(netBelowCap.invariants).toEqual([]);
    expect(lineCents(netBelowCap.state.lines, "64")).toBe(d(338));

    const netAboveCap = calculateReturn({
      taxYear: 2026,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
    });
    expect(netAboveCap.invariants).toEqual([]);
    expect(lineCents(netAboveCap.state.lines, "64")).toBe(d(1_013));

    const fullyCovered = calculateReturn({
      taxYear: 2026,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
    });
    expect(fullyCovered.invariants).toEqual([]);
    expect(lineCents(fullyCovered.state.lines, "64")).toBe(0);
  });

  it("property: 2026 NY IT-216 applies unreduced cap to out-of-pocket expenses net of excluded box 10", () => {
    runProperty({
      name: "NY 2026 IT-216 net expenses without cap reduction",
      runs: 30,
      baseSeed: 0x4e59_2026,
      generate: (rng) => ({ persons: rng.int(1, 3), expensesDollars: rng.int(1_000, 14_000), box10Dollars: rng.int(0, 7_500) }),
      check: ({ persons, expensesDollars, box10Dollars }) => {
        const res = calculateReturn({
          taxYear: 2026,
          filingStatus: "hoh",
          state: "NY",
          roundingMode: "wholeDollar",
          w2s: [w2(100_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const excluded = Math.min(box10Dollars, expensesDollars, 7_500);
        const cap = persons === 1 ? 3_000 : persons === 2 ? 6_000 : 7_500;
        const limit = Math.min(Math.max(0, expensesDollars - excluded), cap);
        const expected = Math.round((limit * 3_375) / 10_000);
        expect(lineCents(res.state.lines, "64")).toBe(d(expected));
      },
    });
  });
});

describe("NY W-2 local withholding deduplication and conflict handling", () => {
  it("counts equal dedicated and generic Box 19 amounts for the same locality once without warnings", () => {
    const nycDup = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(80_000, { box19NycWithheldCents: d(2_500), box19LocalWithheldCents: d(2_500), box20LocalityName: "New York City" })],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(nycDup.invariants).toEqual([]);
    expect(lineCents(nycDup.state.lines, "73")).toBe(d(2_500));
    expect(nycDup.warnings.some((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT")).toBe(false);

    const yonkersDup = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(80_000, { box19YonkersWithheldCents: d(800), box19LocalWithheldCents: d(800), box20LocalityName: "YON" })],
      nyLocalResidency: { yonkersFullYearResident: true },
    });
    expect(yonkersDup.invariants).toEqual([]);
    expect(lineCents(yonkersDup.state.lines, "74")).toBe(d(800));
    expect(yonkersDup.warnings.some((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT")).toBe(false);
  });

  it("still sums genuinely separate amounts across different W-2s or different localities on one W-2", () => {
    const separateLocalities = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(80_000, { id: "w1", box19NycWithheldCents: d(2_000), box19LocalWithheldCents: d(400), box20LocalityName: "Yonkers" })],
      nyLocalResidency: { nycFullYearResident: true, yonkersFullYearResident: true },
    });
    expect(lineCents(separateLocalities.state.lines, "73")).toBe(d(2_000));
    expect(lineCents(separateLocalities.state.lines, "74")).toBe(d(400));
    expect(separateLocalities.warnings.some((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT")).toBe(false);

    const twoW2s = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [
        w2(40_000, { id: "w1", box19NycWithheldCents: d(1_100) }),
        w2(40_000, { id: "w2", box19LocalWithheldCents: d(900), box20LocalityName: "NYC" }),
      ],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(lineCents(twoW2s.state.lines, "73")).toBe(d(2_000));
    expect(twoW2s.warnings.some((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT")).toBe(false);
  });

  it("uses the conservative smaller amount and emits an advisory warning when dedicated and generic fields disagree", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [w2(80_000, { box19YonkersWithheldCents: d(950), box19LocalWithheldCents: d(700), box20LocalityName: "Yonkers" })],
      nyLocalResidency: { yonkersFullYearResident: true },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(lineCents(result.state.lines, "74")).toBe(d(700));
    const conflict = result.warnings.find((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT");
    expect(conflict?.code).toBe("NY_W2_LOCAL_WITHHOLDING_CONFLICT");
    expect(conflict?.message).toContain("Yonkers");
    expect(conflict?.message).toContain("$700.00");
    expect(conflict?.message).toContain("$950.00");
    expect(filingReadiness(input, result).reasons.some((reason) => reason.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT")).toBe(false);
  });

  it("keeps the native PDF W-2 import path working for NYC, Yonkers, and mixed localities", () => {
    const imported = mapNativeW2s(
      {
        legibility: "clear",
        pageKind: "tax_form",
        taxYear: 2025,
        w2s: [
          {
            box1WagesCents: d(90_000),
            box2FedWithheldCents: d(12_000),
            states: [{ box15State: "NY", box16StateWagesCents: d(90_000), box17StateWithheldCents: d(4_500) }],
            locals: [
              { box18LocalWagesCents: d(60_000), box19LocalWithheldCents: d(1_800), box20LocalityName: "NYC" },
              { box18LocalWagesCents: d(30_000), box19LocalWithheldCents: d(450), box20LocalityName: "YON" },
            ],
          },
        ],
      },
      "p1",
      undefined,
      "single",
    );
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: imported,
      nyLocalResidency: { nycFullYearResident: true, yonkersFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    expect(lineCents(result.state.lines, "73")).toBe(d(1_800));
    expect(lineCents(result.state.lines, "74")).toBe(d(450));
    expect(result.warnings.some((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT")).toBe(false);
  });

  it("property: NY local withholding never double-counts a single W-2 and resolves conflicts conservatively", () => {
    runProperty({
      name: "NY W-2 local withholding dedupe and conflict",
      runs: 35,
      baseSeed: 0x4e59_1920,
      generate: (rng) => ({
        locality: rng.pick(["NYC", "New York", "New York City", "New_York_City", "YON", "Yonkers"] as const),
        dedicated: rng.int(100, 3_000),
        generic: rng.int(100, 3_000),
        secondW2: rng.int(0, 1_500),
        equalize: rng.bool(),
      }),
      check: ({ locality, dedicated, generic, secondW2, equalize }) => {
        const isNyc = locality.toUpperCase().startsWith("N");
        const genericVal = equalize ? dedicated : generic;
        const w1 = isNyc
          ? w2(50_000, {
              id: "w1",
              box19NycWithheldCents: d(dedicated),
              box19LocalWithheldCents: d(genericVal),
              box20LocalityName: locality,
            })
          : w2(50_000, {
              id: "w1",
              box19YonkersWithheldCents: d(dedicated),
              box19LocalWithheldCents: d(genericVal),
              box20LocalityName: locality,
            });
        const w2Second =
          secondW2 > 0
            ? [w2(20_000, { id: "w2", ...(isNyc ? { box19NycWithheldCents: d(secondW2) } : { box19YonkersWithheldCents: d(secondW2) }) })]
            : [];
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "NY",
          roundingMode: "wholeDollar",
          w2s: [w1, ...w2Second],
          nyLocalResidency: isNyc ? { nycFullYearResident: true } : { yonkersFullYearResident: true },
        });
        const expectedW1 = Math.min(dedicated, genericVal);
        const line = isNyc ? "73" : "74";
        expect(lineCents(res.state.lines, line)).toBe(d(expectedW1 + secondW2));
        expect(res.warnings.some((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT")).toBe(dedicated !== genericVal);
      },
    });
  });

  it("property: Schedule A SALT seeding and TXF W-2 export share the NY local withholding deduplication and conflict rule", () => {
    const txfLocalCents = (txf: string, code: 463 | 509): number => {
      const blocks = txf.split("^");
      let total = 0;
      for (const block of blocks) {
        const lines = block
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (!lines.includes(`N${code}`)) continue;
        const amt = lines.find((l) => l.startsWith("$"));
        if (amt) total += Math.round(Number(amt.slice(1)) * 100);
      }
      return total;
    };

    runProperty({
      name: "Schedule A and TXF share NY W-2 local withholding rule",
      runs: 40,
      baseSeed: 0x4e59_5a7f,
      generate: (rng) => ({
        locality: rng.pick(["NYC", "New York City", "Yonkers", "YON"] as const),
        dedicated: rng.int(100, 3_000),
        generic: rng.int(100, 3_000),
        equalize: rng.bool(),
        otherDedicated: rng.bool() ? rng.int(50, 500) : 0,
        owner: rng.pick(["primary", "spouse"] as const),
      }),
      check: ({ locality, dedicated, generic, equalize, otherDedicated, owner }) => {
        const isNyc = locality.toUpperCase().startsWith("N");
        const genericVal = equalize ? dedicated : generic;
        const w2Row = w2(60_000, {
          id: "w1",
          owner,
          box17StateWithheldCents: d(2_000),
          box19LocalWithheldCents: d(genericVal),
          box20LocalityName: locality,
          ...(isNyc
            ? { box19NycWithheldCents: d(dedicated), ...(otherDedicated > 0 ? { box19YonkersWithheldCents: d(otherDedicated) } : {}) }
            : { box19YonkersWithheldCents: d(dedicated), ...(otherDedicated > 0 ? { box19NycWithheldCents: d(otherDedicated) } : {}) }),
        });
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "NY",
          roundingMode: "wholeDollar",
          w2s: [w2Row],
          nyLocalResidency: { nycFullYearResident: true, yonkersFullYearResident: true },
        });
        const expectedLocalCents = d(Math.min(dedicated, genericVal) + otherDedicated);
        expect(stateWithholdingCentsForScheduleA(input, "mfj")).toBe(d(2_000) + expectedLocalCents);
        const txf = exportTxf(input);
        expect(txfLocalCents(txf, owner === "spouse" ? 509 : 463)).toBe(-expectedLocalCents);
        const res = calculateReturn(input);
        expect(lineCents(res.state.lines, "73") + lineCents(res.state.lines, "74")).toBe(expectedLocalCents);
      },
    });
  });
});
