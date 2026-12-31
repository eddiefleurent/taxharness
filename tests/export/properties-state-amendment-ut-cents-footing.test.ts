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
}

function build(c: CentsCase, muniCents: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "UT",
    roundingMode: "cents",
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
    form1099Ints: [{ id: "m1", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniCents, bondIssuerState: "NY" }],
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

function expectFootedLines(c: CentsCase) {
  const entry = amend(c);
  const line = (n: number): number => Number(entry.values.text[`40 Line ${n}`] ?? "0");
  expect(line(4)).toBe(printedDollars(c.agiCents));
  expect(line(5)).toBe(printedDollars(c.muniCents));
  expect(line(6)).toBe(line(4) + line(5));
  expect(line(13)).toBe(line(11) + line(12));
  expect(line(15)).toBe(Math.max(0, line(13) - line(14)));
  expect(line(38)).toBe(printedDollars(c.withheldCents) + printedDollars(c.estimatedCents));
  expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
}

describe("Utah amended TC-40 whole-dollar footing in default cents mode", () => {
  it("foots printed totals when fractional-cent addends would round differently together", () => {
    expectFootedLines({
      agiCents: 5_000_049,
      muniCents: 100_049,
      mortgageCents: 2_000_049,
      withheldCents: 300_049,
      estimatedCents: 40_049,
    });
  });

  it("foots printed totals for any fractional-cent amounts", async () => {
    const cents = (min: number, max: number) => fc.integer({ min, max });
    await fc.assert(
      fc.property(
        fc.record({
          agiCents: cents(5_000_000, 9_000_000),
          muniCents: cents(100_000, 400_000),
          mortgageCents: cents(1_800_000, 2_500_000),
          withheldCents: cents(100_000, 500_000),
          estimatedCents: cents(0, 90_000),
        }),
        expectFootedLines,
      ),
      { numRuns: 40 },
    );
  });
});
