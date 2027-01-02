import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type LineDiffRow = {
  scope: string;
  form: string;
  line: string;
  beforeLine?: string;
  label: string;
  beforeCents: number;
  afterCents: number;
  deltaCents: number;
};

type DiffPayload = {
  taxYears: { before: number; after: number };
  federal: Array<{ field: string; beforeCents: number; afterCents: number; deltaCents: number }>;
  lines: LineDiffRow[];
};

function diffReturns(before: unknown, after: unknown, includeUnchanged = false): DiffPayload {
  const result: McpToolCallResult = dispatchReasoningTool("taxharness_diff_returns", {
    before: { input: before },
    after: { input: after },
    includeUnchanged,
  });
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as DiffPayload;
}

function form1040Row(lines: readonly LineDiffRow[], line: string, labelPattern?: RegExp): LineDiffRow | undefined {
  return lines.find(
    (row) => row.scope === "federal" && row.form === "Form 1040" && row.line === line && (!labelPattern || labelPattern.test(row.label)),
  );
}

type FederalResult = ReturnType<typeof calculateReturn>["federal"];

function independentScheduleOneACents(fed: FederalResult): number {
  const obbb = fed.obbbDeductions;
  if (!obbb) return fed.obbbDeductionsCents;
  return obbb.tipsDeductionCents + obbb.overtimeDeductionCents + obbb.autoLoanInterestDeductionCents + obbb.seniorDeductionCents;
}

function independentOtherPaymentsCents(fed: FederalResult): number {
  return (
    fed.excessSocialSecurityCreditCents +
    fed.netPremiumTaxCreditCents +
    (fed.irc1341?.schedule3Line13zCreditCents ?? 0) +
    fed.earnedIncomeCreditCents +
    fed.additionalChildTaxCreditCents +
    fed.educationRefundableCreditCents +
    (fed.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0)
  );
}

const ALL_YEARS = fc.constantFrom(2023, 2024, 2025, 2026);

const EXPECTED_FORM_1040_LINES: Record<
  2023 | 2024 | 2025 | 2026,
  { capitalGain: string; agi: string; deduction: string; qbi: string; scheduleOneA: string; totalTax: string; otherPayments: string }
> = {
  2023: { capitalGain: "7", agi: "11", deduction: "12", qbi: "13", scheduleOneA: "13b", totalTax: "24", otherPayments: "32" },
  2024: { capitalGain: "7", agi: "11", deduction: "12", qbi: "13", scheduleOneA: "13b", totalTax: "24", otherPayments: "32" },
  2025: { capitalGain: "7a", agi: "11a", deduction: "12e", qbi: "13a", scheduleOneA: "13b", totalTax: "24", otherPayments: "32" },
  2026: { capitalGain: "7a", agi: "11a", deduction: "12e", qbi: "13b", scheduleOneA: "13a", totalTax: "24c", otherPayments: "32c" },
};

const crossYearScenarioArb = fc.record({
  beforeYear: ALL_YEARS,
  afterYear: ALL_YEARS,
  filingStatus: fc.constantFrom("single", "mfj", "hoh", "mfs"),
  beforeWages: fc.integer({ min: 1_000_000, max: 15_000_000 }),
  afterWages: fc.integer({ min: 1_000_000, max: 15_000_000 }),
  beforeScheduleC: fc.integer({ min: 0, max: 4_000_000 }),
  afterScheduleC: fc.integer({ min: 0, max: 4_000_000 }),
  beforeCapGain: fc.integer({ min: 0, max: 2_000_000 }),
  afterCapGain: fc.integer({ min: 0, max: 2_000_000 }),
  beforeTips: fc.integer({ min: 0, max: 500_000 }),
  afterTips: fc.integer({ min: 0, max: 500_000 }),
  beforeExcessSs: fc.boolean(),
  afterExcessSs: fc.boolean(),
});

function buildInput(args: {
  taxYear: number;
  filingStatus: string;
  wages: number;
  scheduleC: number;
  capGain: number;
  tips: number;
  excessSs: boolean;
}) {
  const w2s = args.excessSs
    ? [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Employer 1",
          box1WagesCents: Math.floor(args.wages / 2),
          box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: 900_000,
        },
        {
          id: "w2-2",
          owner: "primary",
          employer: "Employer 2",
          box1WagesCents: args.wages - Math.floor(args.wages / 2),
          box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: 900_000,
        },
      ]
    : [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: args.wages, box2FedWithheldCents: 0 }];
  return {
    taxYear: args.taxYear,
    filingStatus: args.filingStatus,
    state: "none",
    roundingMode: "cents",
    federalDependentCredits: { dependents: [] },
    w2s,
    scheduleCNetProfitCents: args.scheduleC,
    capitalLots:
      args.capGain > 0
        ? [
            {
              id: "lot1",
              source: "1099-b",
              broker: "Broker",
              description: "Index Fund",
              dateAcquired: `${args.taxYear - 2}-01-15`,
              dateSold: `${args.taxYear}-06-15`,
              proceedsCents: 1_000_000 + args.capGain,
              costBasisCents: 1_000_000,
              term: "long",
              covered: true,
            },
          ]
        : [],
    obbbDeductions: args.tips > 0 && args.taxYear >= 2025 ? { qualifiedTipsCents: args.tips } : undefined,
  };
}

describe("cross-year return-diff line canonicalization", () => {
  it("pairs 2025 and 2026 QBI, Schedule 1-A, and Total tax without fabricated swaps or splits", () => {
    const base = {
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: 2_000_000,
      obbbDeductions: { primaryAge65OrOlder: true },
    };
    const before = { ...base, taxYear: 2025 };
    const after = { ...base, taxYear: 2026 };
    const result = diffReturns(before, after);

    expect(form1040Row(result.lines, "13a")).toBeUndefined();
    expect(form1040Row(result.lines, "13b")).toBeUndefined();
    expect(form1040Row(result.lines, "24")).toBeUndefined();

    const totalTaxRow = form1040Row(result.lines, "24c");
    expect(totalTaxRow).toEqual(
      expect.objectContaining({
        scope: "federal",
        form: "Form 1040",
        line: "24c",
        beforeLine: "24",
        beforeCents: 903_358,
        afterCents: 874_358,
        deltaCents: -29_000,
      }),
    );

    const allLines = diffReturns(before, after, true).lines;
    const sched1a = form1040Row(allLines, "13a");
    const qbi = form1040Row(allLines, "13b");
    expect(sched1a?.beforeLine).toBe("13b");
    expect(sched1a?.deltaCents).toBe(0);
    expect(qbi?.beforeLine).toBe("13a");
    expect(qbi?.deltaCents).toBe(0);
  });

  it("matches independent calculateReturn field differences across 2023-2026 Form 1040 renumbered lines", () => {
    fc.assert(
      fc.property(crossYearScenarioArb, (s) => {
        const beforeRaw = buildInput({
          taxYear: s.beforeYear,
          filingStatus: s.filingStatus,
          wages: s.beforeWages,
          scheduleC: s.beforeScheduleC,
          capGain: s.beforeCapGain,
          tips: s.beforeTips,
          excessSs: s.beforeExcessSs,
        });
        const afterRaw = buildInput({
          taxYear: s.afterYear,
          filingStatus: s.filingStatus,
          wages: s.afterWages,
          scheduleC: s.afterScheduleC,
          capGain: s.afterCapGain,
          tips: s.afterTips,
          excessSs: s.afterExcessSs,
        });

        const beforeFed = calculateReturn(TaxReturnInputSchema.parse(beforeRaw)).federal;
        const afterFed = calculateReturn(TaxReturnInputSchema.parse(afterRaw)).federal;
        const beforeLabels = EXPECTED_FORM_1040_LINES[s.beforeYear];
        const afterLabels = EXPECTED_FORM_1040_LINES[s.afterYear];

        const changed = diffReturns(beforeRaw, afterRaw, false);
        const all = diffReturns(beforeRaw, afterRaw, true);

        const checks: Array<{
          beforeLine: string;
          afterLine: string;
          beforeCents: number;
          afterCents: number;
          alwaysEmitted: boolean;
          labelPattern?: RegExp;
        }> = [
          {
            beforeLine: beforeLabels.capitalGain,
            afterLine: afterLabels.capitalGain,
            beforeCents: beforeFed.scheduleD.allowableCapitalGainLossCents,
            afterCents: afterFed.scheduleD.allowableCapitalGainLossCents,
            alwaysEmitted: true,
          },
          {
            beforeLine: beforeLabels.agi,
            afterLine: afterLabels.agi,
            beforeCents: beforeFed.agiCents,
            afterCents: afterFed.agiCents,
            alwaysEmitted: true,
          },
          {
            beforeLine: beforeLabels.deduction,
            afterLine: afterLabels.deduction,
            beforeCents: beforeFed.deductionCents,
            afterCents: afterFed.deductionCents,
            alwaysEmitted: true,
          },
          {
            beforeLine: beforeLabels.qbi,
            afterLine: afterLabels.qbi,
            beforeCents: beforeFed.qbiDeductionCents,
            afterCents: afterFed.qbiDeductionCents,
            alwaysEmitted: false,
            labelPattern: /qualified business income/i,
          },
          {
            beforeLine: beforeLabels.scheduleOneA,
            afterLine: afterLabels.scheduleOneA,
            beforeCents: independentScheduleOneACents(beforeFed),
            afterCents: independentScheduleOneACents(afterFed),
            alwaysEmitted: false,
            labelPattern: /schedule 1-a/i,
          },
          {
            beforeLine: beforeLabels.totalTax,
            afterLine: afterLabels.totalTax,
            beforeCents: beforeFed.totalTaxCents,
            afterCents: afterFed.totalTaxCents,
            alwaysEmitted: true,
          },
          {
            beforeLine: beforeLabels.otherPayments,
            afterLine: afterLabels.otherPayments,
            beforeCents: independentOtherPaymentsCents(beforeFed),
            afterCents: independentOtherPaymentsCents(afterFed),
            alwaysEmitted: false,
          },
        ];

        for (const check of checks) {
          const expectedDelta = check.afterCents - check.beforeCents;
          const beforePresent = check.alwaysEmitted || check.beforeCents !== 0;
          const afterPresent = check.alwaysEmitted || check.afterCents !== 0;
          if (!beforePresent && !afterPresent) continue;
          const expectedLine = afterPresent ? check.afterLine : check.beforeLine;
          const allRow = form1040Row(all.lines, expectedLine, check.labelPattern);
          const changedRow = form1040Row(changed.lines, expectedLine, check.labelPattern);
          expect(allRow?.beforeCents).toBe(check.beforeCents);
          expect(allRow?.afterCents).toBe(check.afterCents);
          expect(allRow?.deltaCents).toBe(expectedDelta);
          if (beforePresent && afterPresent && check.beforeLine !== check.afterLine) {
            expect(allRow?.beforeLine).toBe(check.beforeLine);
          } else {
            expect(allRow?.beforeLine).toBeUndefined();
          }
          if (expectedDelta === 0) {
            expect(changedRow).toBeUndefined();
          } else {
            expect(changedRow?.deltaCents).toBe(expectedDelta);
          }
        }

        if (s.beforeYear === s.afterYear) {
          for (const row of all.lines) {
            expect("beforeLine" in row).toBe(false);
          }
        }
      }),
      { numRuns: 40 },
    );
  });

  it("pairs 1-to-1 renumbered Schedule 2 and Form 8962 lines without merging ambiguous Schedule 2 splits", () => {
    const base = {
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: 25_000_000,
          box2FedWithheldCents: 0,
          box5MedicareWagesCents: 25_000_000,
          box12: [{ code: "A", amountCents: 25_000 }],
        },
      ],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 4_000_000 }],
      scheduleCNetProfitCents: 1_000_000,
      form8962: {
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 120_000 },
      },
    };
    const diff25to26 = diffReturns({ ...base, taxYear: 2025 }, { ...base, taxYear: 2026 }, true);
    const findRow = (form: string, line: string) =>
      diff25to26.lines.find((row) => row.scope === "federal" && row.form === form && row.line === line);

    const niit = findRow("Schedule 2", "6");
    expect(niit?.beforeLine).toBe("12");
    expect(niit?.deltaCents).toBe(0);

    const uncollected = findRow("Schedule 2", "17c");
    expect(uncollected?.beforeLine).toBe("13");
    expect(uncollected?.deltaCents).toBe(0);

    const f8962 = findRow("Form 8962", "27");
    expect(f8962?.beforeLine).toBe("29");
    expect(f8962?.deltaCents).toBe(0);

    const addlMedWage2026 = findRow("Schedule 2", "17b");
    expect(addlMedWage2026?.beforeLine).toBeUndefined();
    expect(addlMedWage2026?.beforeCents).toBe(0);
    expect(addlMedWage2026?.afterCents).toBeGreaterThan(0);

    const diff23to24 = diffReturns({ ...base, taxYear: 2023 }, { ...base, taxYear: 2024 }, true);
    const aptc24 = diff23to24.lines.find((row) => row.scope === "federal" && row.form === "Schedule 2" && row.line === "1a");
    expect(aptc24?.beforeLine).toBe("2");
    expect(aptc24?.deltaCents).toBe(0);
  });

  it("preserves cross-year antisymmetry across 2023-2026 and swaps beforeLine and line", () => {
    fc.assert(
      fc.property(crossYearScenarioArb, (s) => {
        const a = buildInput({
          taxYear: s.beforeYear,
          filingStatus: s.filingStatus,
          wages: s.beforeWages,
          scheduleC: s.beforeScheduleC,
          capGain: s.beforeCapGain,
          tips: s.beforeTips,
          excessSs: s.beforeExcessSs,
        });
        const b = buildInput({
          taxYear: s.afterYear,
          filingStatus: s.filingStatus,
          wages: s.afterWages,
          scheduleC: s.afterScheduleC,
          capGain: s.afterCapGain,
          tips: s.afterTips,
          excessSs: s.afterExcessSs,
        });
        const forward = diffReturns(a, b);
        const backward = diffReturns(b, a);
        const forwardKey = (row: LineDiffRow) =>
          row.beforeLine !== undefined
            ? `${row.scope}|${row.form}|${row.beforeLine}->${row.line}`
            : `${row.scope}|${row.form}|${row.line}|${row.label}`;
        const backwardKey = (row: LineDiffRow) =>
          row.beforeLine !== undefined
            ? `${row.scope}|${row.form}|${row.line}->${row.beforeLine}`
            : `${row.scope}|${row.form}|${row.line}|${row.label}`;
        const forwardMap = new Map(forward.lines.map((row) => [forwardKey(row), row.deltaCents]));
        const backwardMap = new Map(backward.lines.map((row) => [backwardKey(row), row.deltaCents === 0 ? 0 : -row.deltaCents]));
        expect(backwardMap).toEqual(forwardMap);
      }),
      { numRuns: 30 },
    );
  });
});
