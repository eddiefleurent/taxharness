import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MD_502X_FIELDS, MD_502X_ROWS } from "../../src/export/amendments/state-amendment-md-map.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

type RoundingMode = "wholeDollar" | "cents";

interface Md502XInputParams {
  roundingMode: RoundingMode;
  wagesCents: number;
  k1OrdinaryCents: number;
  muniInterestCents: number;
  ptetCents: number;
  withheldCents: number;
  estimatedCents: number;
  scheduleCCents?: number;
}

const parseDollars = (text: Record<string, string>, field: string): number => Number((text[field] ?? "0").trim());
const roundDollars = (cents: number): number => Math.sign(cents) * Math.round(Math.abs(cents) / 100);

function buildMdInput(p: Md502XInputParams) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "MD",
    mdCounty: "Montgomery",
    roundingMode: p.roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Bay Tech LLC",
        state: "MD",
        box1WagesCents: p.wagesCents,
        box2FedWithheldCents: 1_200_000,
        box16StateWagesCents: p.wagesCents,
        box17StateWithheldCents: p.withheldCents,
      },
    ],
    form1099Ints:
      p.muniInterestCents > 0
        ? [
            {
              id: "i1",
              payer: "Out-of-State Muni Fund",
              box1InterestCents: 0,
              box8TaxExemptInterestCents: p.muniInterestCents,
              taxExemptInterestState: "CA",
            },
          ]
        : [],
    k1s:
      p.k1OrdinaryCents > 0 || p.ptetCents > 0
        ? [
            {
              id: "k1",
              owner: "primary",
              entityName: "Chesapeake Pass-Through Inc",
              entityType: "S",
              ordinaryBusinessIncomeCents: p.k1OrdinaryCents,
              ...(p.ptetCents > 0
                ? { ptetElections: [{ state: "MD", entityPtetPaidCents: p.ptetCents, ownerCreditCents: p.ptetCents }] }
                : {}),
            },
          ]
        : [],
    scheduleCNetProfitCents: p.scheduleCCents ?? 0,
    stateEstimatedPaymentsCents: p.estimatedCents > 0 ? { MD: p.estimatedCents } : {},
  });
}

function runMd502XAmendment(
  originalParams: Md502XInputParams,
  correctedParams: Md502XInputParams,
  priorPaidCents: number,
  priorOverpaymentCents: number,
) {
  const original = buildMdInput(originalParams);
  const corrected = buildMdInput(correctedParams);
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const report = calculateAmendment(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { MD: { paidCents: priorPaidCents, overpaymentCents: priorOverpaymentCents } },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const stateReport = report.states.find((s) => s.code === "MD");
  if (!stateReport?.settlement) throw new Error("missing MD state amendment settlement");
  const entries = planStateAmendmentEntries({
    code: "MD",
    input: corrected,
    beforeState: before.state,
    before,
    afterState: after.state,
    after,
    stateReport,
    report,
    amendInput: {
      isAmended: true,
      priorPaidCents: stateReport.settlement.priorPaidCents,
      priorOverpaymentCents: stateReport.settlement.priorOverpaymentCents,
      explanation: report.explanation,
    },
  });
  const entry = entries?.[0];
  if (!entry) throw new Error("missing md_502x entry");
  return { before, after, stateReport, entry };
}

describe("Maryland Form 502X additions, PTET Line 15c, and line-sum verification", () => {
  it("reports $4,800 additions, $89,800 total income/MD AGI, and $800 Line 15c PTET on the TY2025 reproduction", () => {
    const { entry } = runMd502XAmendment(
      {
        roundingMode: "wholeDollar",
        wagesCents: 7_500_000,
        k1OrdinaryCents: 500_000,
        muniInterestCents: 400_000,
        ptetCents: 80_000,
        withheldCents: 300_000,
        estimatedCents: 0,
      },
      {
        roundingMode: "wholeDollar",
        wagesCents: 8_500_000,
        k1OrdinaryCents: 500_000,
        muniInterestCents: 400_000,
        ptetCents: 80_000,
        withheldCents: 300_000,
        estimatedCents: 0,
      },
      0,
      0,
    );
    const t = entry.values.text;
    expect(entry.templateKey).toBe("md_502x");
    expect(entry.reconcileLineSums?.length ?? 0).toBeGreaterThan(0);
    expect(parseDollars(t, MD_502X_ROWS.federalAgi[2])).toBe(85_000);
    expect(parseDollars(t, MD_502X_ROWS.additions[2])).toBe(4_800);
    expect(parseDollars(t, MD_502X_ROWS.totalIncome[2])).toBe(89_800);
    expect(parseDollars(t, MD_502X_ROWS.subtractions[2])).toBe(0);
    expect(parseDollars(t, MD_502X_ROWS.mdAgi[2])).toBe(89_800);
    expect(parseDollars(t, MD_502X_ROWS.passThroughPayments[2])).toBe(800);
    expect(parseDollars(t, MD_502X_ROWS.refundableCredits[2])).toBe(0);
    expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
  });

  it("foots Columns A/B/C, additions, PTET Line 15c, payments, and settlement in both wholeDollar and cents modes", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<RoundingMode>("wholeDollar", "cents"),
        fc.integer({ min: 0, max: 1_500_099 }),
        fc.integer({ min: 0, max: 1_500_099 }),
        fc.integer({ min: 0, max: 500_099 }),
        fc.integer({ min: 0, max: 500_099 }),
        fc.integer({ min: 0, max: 500_099 }),
        fc.integer({ min: 0, max: 300_099 }),
        fc.integer({ min: 0, max: 200_099 }),
        fc.integer({ min: 0, max: 200_099 }),
        (roundingMode, origMuniRaw, corrMuniRaw, origPtetRaw, corrPtetRaw, withheldRaw, estimatedRaw, priorPaidRaw, priorOverpayRaw) => {
          const snap = (cents: number) => (roundingMode === "wholeDollar" ? Math.floor(cents / 100) * 100 : cents);
          const origMuni = snap(origMuniRaw);
          const corrMuni = snap(corrMuniRaw);
          const origPtet = snap(origPtetRaw);
          const corrPtet = snap(corrPtetRaw);
          const withheld = snap(withheldRaw);
          const estimated = snap(estimatedRaw);
          const priorPaid = snap(priorPaidRaw);
          const priorOverpay = snap(priorOverpayRaw);

          const { entry, stateReport } = runMd502XAmendment(
            {
              roundingMode,
              wagesCents: roundingMode === "wholeDollar" ? 7_500_000 : 7_500_049,
              k1OrdinaryCents: 500_000,
              muniInterestCents: origMuni,
              ptetCents: origPtet,
              withheldCents: withheld,
              estimatedCents: estimated,
            },
            {
              roundingMode,
              wagesCents: roundingMode === "wholeDollar" ? 8_000_000 : 8_000_049,
              k1OrdinaryCents: 500_000,
              muniInterestCents: corrMuni,
              ptetCents: corrPtet,
              withheldCents: withheld,
              estimatedCents: estimated,
            },
            priorPaid,
            priorOverpay,
          );

          const t = entry.values.text;
          const R = MD_502X_ROWS;
          const F = MD_502X_FIELDS;

          for (const [fa, fb, fcField] of Object.values(R)) {
            expect(parseDollars(t, fa) + parseDollars(t, fb)).toBe(parseDollars(t, fcField));
          }

          for (const idx of [0, 2] as const) {
            const l1 = parseDollars(t, R.federalAgi[idx]);
            const l2 = parseDollars(t, R.additions[idx]);
            const l3 = parseDollars(t, R.totalIncome[idx]);
            const l4 = parseDollars(t, R.subtractions[idx]);
            const l5 = parseDollars(t, R.mdAgi[idx]);
            const l6 = parseDollars(t, R.deduction[idx]);
            const l7 = parseDollars(t, R.netIncome[idx]);
            expect(l1 + l2).toBe(l3);
            expect(Math.max(0, l3 - l4)).toBe(l5);
            expect(Math.max(0, l5 - l6)).toBe(l7);
          }

          if (roundingMode === "wholeDollar") {
            expect(parseDollars(t, R.additions[0])).toBe((origMuni + origPtet) / 100);
            expect(parseDollars(t, R.additions[2])).toBe((corrMuni + corrPtet) / 100);
            expect(parseDollars(t, R.passThroughPayments[0])).toBe(origPtet / 100);
            expect(parseDollars(t, R.passThroughPayments[2])).toBe(corrPtet / 100);
            expect(parseDollars(t, R.refundableCredits[2])).toBe(0);
          } else {
            expect(Math.abs(parseDollars(t, R.additions[2]) - roundDollars(corrMuni + corrPtet))).toBeLessThanOrEqual(1);
            expect(Math.abs(parseDollars(t, R.passThroughPayments[2]) - roundDollars(corrPtet))).toBeLessThanOrEqual(1);
            expect(parseDollars(t, R.refundableCredits[2])).toBe(0);
          }

          const line14 = parseDollars(t, R.totalWithContributions[2]);
          const line21 = parseDollars(t, R.totalPayments[2]);
          const sumPayments =
            parseDollars(t, R.withholding[2]) +
            parseDollars(t, R.estimatedPayments[2]) +
            parseDollars(t, R.nonresidentWithholding[2]) +
            parseDollars(t, R.refundableEitc[2]) +
            parseDollars(t, R.passThroughPayments[2]) +
            parseDollars(t, R.refundableCredits[2]);
          expect(line21).toBe(sumPayments);

          const line22 = parseDollars(t, F.balanceDue);
          const line23 = parseDollars(t, F.overpayment);
          const line24 = parseDollars(t, F.priorPaid);
          const line25 = parseDollars(t, F.priorOverpayment);
          const line26 = parseDollars(t, F.refund);
          const line27 = parseDollars(t, F.additionalDue);
          const totalDue = parseDollars(t, F.totalAmountDue);
          expect(line22).toBe(Math.max(0, line14 - line21));
          expect(line23).toBe(Math.max(0, line21 - line14));
          expect(line26 * line27).toBe(0);
          expect(line26 - line27).toBe(line23 - line22 + line24 - line25);
          expect(totalDue).toBe(line27);

          if (roundingMode === "wholeDollar" && stateReport.settlement) {
            const oracleNet = Math.round((stateReport.settlement.additionalRefundCents - stateReport.settlement.additionalOwedCents) / 100);
            expect(line26 - line27).toBe(oracleNet);
          }

          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
        },
      ),
      { numRuns: 40 },
    );
  });

  it("prints Line 21 as the rounded combined payments, not the sum of separately rounded payments", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 300_099 }),
        fc.integer({ min: 0, max: 200_099 }),
        fc.integer({ min: 0, max: 200_099 }),
        (withheldCents, estimatedCents, ptetCents) => {
          const params: Md502XInputParams = {
            roundingMode: "cents",
            wagesCents: 7_500_000,
            k1OrdinaryCents: 500_000,
            muniInterestCents: 0,
            ptetCents,
            withheldCents,
            estimatedCents,
          };
          const { entry } = runMd502XAmendment(params, { ...params, wagesCents: 8_000_000 }, 0, 0);
          const t = entry.values.text;
          const R = MD_502X_ROWS;
          const components = [
            [R.withholding, withheldCents],
            [R.estimatedPayments, estimatedCents],
            [R.passThroughPayments, ptetCents],
          ] as const;

          for (const idx of [0, 2] as const) {
            expect(parseDollars(t, R.totalPayments[idx])).toBe(roundDollars(withheldCents + estimatedCents + ptetCents));
            let printedSum = 0;
            for (const [row, cents] of components) {
              const printed = parseDollars(t, row[idx]);
              printedSum += printed;
              expect(Math.abs(printed * 100 - cents)).toBeLessThan(100);
              if (cents === 0) expect(printed).toBe(0);
            }
            expect(printedSum).toBe(parseDollars(t, R.totalPayments[idx]));
          }
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
        },
      ),
      { numRuns: 30 },
    );
  });

  it("rounds Line 15 withholding independently of PTET so $1,200.49 + $800.49 prints $1,200 and $2,001", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }), (withheldCents, ptetCents) => {
        const withheld = 120_000 + withheldCents;
        const ptet = 80_000 + ptetCents;
        const params: Md502XInputParams = {
          roundingMode: "cents",
          wagesCents: 7_500_000,
          k1OrdinaryCents: 500_000,
          muniInterestCents: 0,
          ptetCents: ptet,
          withheldCents: withheld,
          estimatedCents: 0,
        };
        const { entry } = runMd502XAmendment(params, { ...params, wagesCents: 8_000_000 }, 0, 0);
        const t = entry.values.text;
        const R = MD_502X_ROWS;
        expect(parseDollars(t, R.withholding[2])).toBe(roundDollars(withheld));
        expect(parseDollars(t, R.totalPayments[2])).toBe(roundDollars(withheld + ptet));
        expect(parseDollars(t, R.withholding[2]) + parseDollars(t, R.passThroughPayments[2])).toBe(parseDollars(t, R.totalPayments[2]));
        if (withheldCents === 49 && ptetCents === 49) {
          expect(parseDollars(t, R.withholding[2])).toBe(1_200);
          expect(parseDollars(t, R.totalPayments[2])).toBe(2_001);
        }
        expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
      }),
      { numRuns: 30 },
    );
  });

  it("floors original Maryland AGI at $0 after a business loss so Column B shows only the true increase", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<RoundingMode>("wholeDollar", "cents"),
        fc.integer({ min: 100, max: 50_000 }),
        fc.integer({ min: 6_000_000, max: 12_000_000 }),
        (roundingMode, lossDollars, correctedWagesCents) => {
          const params: Md502XInputParams = {
            roundingMode,
            wagesCents: 0,
            k1OrdinaryCents: 0,
            muniInterestCents: 0,
            ptetCents: 0,
            withheldCents: 0,
            estimatedCents: 0,
            scheduleCCents: -lossDollars * 100,
          };
          const { entry } = runMd502XAmendment(params, { ...params, wagesCents: correctedWagesCents }, 0, 0);
          const t = entry.values.text;
          const R = MD_502X_ROWS;

          expect(parseDollars(t, R.federalAgi[0])).toBe(-lossDollars);
          expect(parseDollars(t, R.subtractions[0])).toBe(0);
          expect(parseDollars(t, R.mdAgi[0])).toBe(0);
          expect(parseDollars(t, R.mdAgi[1])).toBe(parseDollars(t, R.mdAgi[2]));
          expect(parseDollars(t, R.mdAgi[2])).toBeGreaterThan(0);
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
        },
      ),
      { numRuns: 20 },
    );
  });

  it("rejects $1 drift on every checked income, payment, and settlement field via verifyReconciliation line-sum checks", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 5_000 }),
        fc.integer({ min: 100, max: 3_000 }),
        fc.integer({ min: 500, max: 4_000 }),
        fc.integer({ min: 0, max: 1_500 }),
        fc.integer({ min: 0, max: 1_000 }),
        (muniDollars, ptetDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          const { entry } = runMd502XAmendment(
            {
              roundingMode: "wholeDollar",
              wagesCents: 7_500_000,
              k1OrdinaryCents: 500_000,
              muniInterestCents: muniDollars * 100,
              ptetCents: ptetDollars * 100,
              withheldCents: withheldDollars * 100,
              estimatedCents: 50_000,
            },
            {
              roundingMode: "wholeDollar",
              wagesCents: 8_000_000,
              k1OrdinaryCents: 500_000,
              muniInterestCents: (muniDollars + 500) * 100,
              ptetCents: (ptetDollars + 200) * 100,
              withheldCents: withheldDollars * 100,
              estimatedCents: 50_000,
            },
            priorPaidDollars * 100,
            priorOverpayDollars * 100,
          );
          const lineSumOnly = { ...entry, reconcileFields: [], reconcileCheckboxes: [], reconcileRadios: [] };
          expect(verifyReconciliation(lineSumOnly, entry.values)).toBeUndefined();

          const R = MD_502X_ROWS;
          const F = MD_502X_FIELDS;
          const tamperedFields = [
            R.federalAgi[0],
            R.additions[0],
            R.totalIncome[0],
            R.subtractions[0],
            R.mdAgi[0],
            R.deduction[0],
            R.netIncome[0],
            R.federalAgi[2],
            R.additions[2],
            R.totalIncome[2],
            R.subtractions[2],
            R.mdAgi[2],
            R.deduction[2],
            R.netIncome[2],
            R.totalWithContributions[2],
            R.withholding[2],
            R.estimatedPayments[2],
            R.nonresidentWithholding[2],
            R.refundableEitc[2],
            R.passThroughPayments[2],
            R.refundableCredits[2],
            R.totalPayments[2],
            F.balanceDue,
            F.overpayment,
            F.priorPaid,
            F.priorOverpayment,
            F.refund,
            F.additionalDue,
            F.totalAmountDue,
          ];

          for (const field of tamperedFields) {
            const drifted = {
              ...entry.values,
              text: { ...entry.values.text, [field]: String(parseDollars(entry.values.text, field) + 1) },
            };
            expect(verifyReconciliation(lineSumOnly, drifted), `tampered ${field}`).toMatch(/line-sum check/);
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});
