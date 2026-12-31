import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { planLaAlArUtIdHiNeAmendment } from "../../src/export/amendments/state-amendment-la-al-ar-ut-id-hi-ne-maps.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

interface CentsCase {
  agiCents: number;
  muniCents: number;
  mortgageCents: number;
  withheldCents: number;
  estimatedCents: number;
  treasuryCents?: number;
  stateRefundCents?: number;
  roundingMode?: "cents" | "wholeDollar";
}

function build(c: CentsCase, muniCents: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "UT",
    roundingMode: c.roundingMode ?? "cents",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Example Payroll LLC",
        box1WagesCents: c.agiCents,
        box2FedWithheldCents: 500_000,
        state: "UT",
        box16StateWagesCents: c.agiCents,
        box17StateWithheldCents: c.withheldCents,
      },
    ],
    form1099Ints: [
      { id: "m1", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniCents, bondIssuerState: "NY" },
      { id: "t1", payer: "US Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: c.treasuryCents ?? 0 },
    ],
    form1099Gs: [{ id: "g1", box2StateLocalRefundCents: c.stateRefundCents ?? 0 }],
    priorYearItemizedDeductions: true,
    priorYearSaltPaidCents: 900_000,
    priorYearSaltCapCents: 1_000_000,
    priorYearItemizedExcessOverStandardCents: 900_000,
    scheduleA: { mortgageInterestCents: c.mortgageCents },
    stateEstimatedPaymentsCents: { UT: c.estimatedCents },
  });
}

function amend(c: CentsCase) {
  const original = build(c, 0);
  const corrected = build(c, c.muniCents);
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const report = calculateAmendment(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { UT: { paidCents: 0, overpaymentCents: 0 } },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const stateReport = report.states.find((item) => item.code === "UT");
  if (!stateReport) throw Error("missing UT state report");
  const entry = planLaAlArUtIdHiNeAmendment({
    code: "UT",
    input: corrected,
    beforeState: before.state,
    before,
    afterState: after.state,
    after,
    stateReport,
    report,
    amendInput: { isAmended: true, priorPaidCents: 0, priorOverpaymentCents: 0, explanation: report.explanation },
  })?.[0];
  if (!entry) throw Error("missing UT amended entry");
  return entry;
}

const printedDollars = (cents: number): number => Math.floor((cents + 50) / 100);

function reconciledLines(c: CentsCase) {
  const entry = amend(c);
  expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
  const line = (n: number): number => Number(entry.values.text[`40 Line ${n}`] ?? "0");
  return { entry, line };
}

const noOtherIncome = { muniCents: 0, mortgageCents: 0, withheldCents: 0, estimatedCents: 0 };

describe("Utah amended TC-40 printed-line reconciliation", () => {
  it("accepts a one-dollar footing gap from independently rounded addends", () => {
    const { line } = reconciledLines({ ...noOtherIncome, agiCents: 5_000_049, muniCents: 100_049 });
    expect([line(4), line(5), line(6)]).toEqual([50_000, 1_000, 51_001]);
  });

  it("accepts sub-dollar additions beside half-dollar subtractions", () => {
    const { line } = reconciledLines({
      ...noOtherIncome,
      agiCents: 4_979_949,
      muniCents: 49,
      treasuryCents: 10_050,
      stateRefundCents: 10_050,
    });
    expect([line(4), line(5), line(6)]).toEqual([50_000, 0, 50_001]);
    expect([line(7), line(8), line(9)]).toEqual([101, 101, 49_800]);
  });

  it("keeps the taxpayer credit on exact cents so a 47-cent tax prints as zero", () => {
    const { line } = reconciledLines({ ...noOtherIncome, agiCents: 2_271_145, mortgageCents: 1_800_049 });
    expect([line(27), line(32)]).toEqual([0, 0]);
  });

  it("prints the same balance due on Lines 39 and 41", () => {
    const { line } = reconciledLines({ ...noOtherIncome, agiCents: 5_000_000, withheldCents: 10_049, estimatedCents: 10_049 });
    expect([line(39), line(41)]).toEqual([1_517, 1_517]);
  });

  it("rejects a footing gap above one dollar and any gap in wholeDollar mode", () => {
    const tampered = (roundingMode: "cents" | "wholeDollar", drift: number) => {
      const { entry, line } = reconciledLines({ ...noOtherIncome, agiCents: 5_000_000, roundingMode });
      const text = { ...entry.values.text, "40 Line 6": String(line(6) + drift) };
      return verifyReconciliation({ ...entry, reconcileFields: [] }, { ...entry.values, text });
    };
    expect(tampered("cents", 1)).toBeUndefined();
    expect(tampered("cents", 2)).toContain("Line 6 = Line 4 + Line 5");
    expect(tampered("wholeDollar", 1)).toContain("Line 6 = Line 4 + Line 5");
  });

  it("reconciles any fractional-cent amounts, footing exactly in wholeDollar mode", () => {
    const cents = (min: number, max: number) => fc.integer({ min, max });
    fc.assert(
      fc.property(
        fc.record({
          agiCents: cents(5_000_000, 9_000_000),
          muniCents: cents(0, 400_000),
          mortgageCents: cents(1_800_000, 2_500_000),
          withheldCents: cents(0, 500_000),
          estimatedCents: cents(0, 90_000),
          roundingMode: fc.constantFrom<"cents" | "wholeDollar">("cents", "wholeDollar"),
        }),
        (c) => {
          const { line } = reconciledLines(c);
          const slack = c.roundingMode === "cents" ? 1 : 0;
          expect(line(4)).toBe(printedDollars(c.agiCents));
          expect(line(5)).toBe(printedDollars(c.muniCents));
          expect(Math.abs(line(6) - line(4) - line(5))).toBeLessThanOrEqual(slack);
          expect(Math.abs(line(13) - line(11) - line(12))).toBeLessThanOrEqual(slack);
          expect(Math.abs(line(38) - line(33) - line(34) - line(35))).toBeLessThanOrEqual(slack);
        },
      ),
      { numRuns: 60 },
    );
  });
});
