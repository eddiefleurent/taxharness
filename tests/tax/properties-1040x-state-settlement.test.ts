import { describe, expect, it } from "vitest";
import { preflightAmendmentExport } from "../../src/export/f1040x-preflight.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment, statesMissingPaymentHistory } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const halfUpDollars = (cents: number): number => Number((BigInt(cents) + 50n) / 100n) * 100;

const interestReturn = (interestDollars: number, roundingMode: "cents" | "wholeDollar") =>
  TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "NC",
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: interestDollars * 100 }],
  });

describe("state amendment settlement", () => {
  it("settles a whole-dollar state return in whole dollars and a cents return exactly", () => {
    runProperty({
      name: "prior state payments follow the return's rounding",
      runs: 40,
      baseSeed: 0x1040_5001,
      generate: (rng) => ({
        paidCents: rng.cents(0, 3_000),
        overpaymentCents: rng.cents(0, 3_000),
        before: rng.int(20_000, 90_000),
        after: rng.int(20_000, 90_000),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ paidCents, overpaymentCents, before, after, roundingMode }) => {
        const corrected = interestReturn(after, roundingMode);
        const report = calculateAmendment(
          corrected,
          {
            original: interestReturn(before, roundingMode),
            previouslyAdjusted: false,
            paidCents: 0,
            overpaymentCents: 0,
            statePayments: { NC: { paidCents, overpaymentCents } },
            reason: "income",
            confirmed: true,
          },
          calculateReturn,
        );
        const settlement = report.states[0]?.settlement;
        if (!settlement) throw new Error("expected a North Carolina settlement");
        const shown = roundingMode === "wholeDollar" ? halfUpDollars : (cents: number) => cents;
        const taxCents = calculateReturn(corrected).state?.totalTaxCents ?? 0;
        const net = shown(paidCents) - shown(overpaymentCents) - taxCents;
        expect(settlement.priorPaidCents).toBe(shown(paidCents));
        expect(settlement.priorOverpaymentCents).toBe(shown(overpaymentCents));
        expect(settlement.additionalRefundCents - settlement.additionalOwedCents).toBe(net);
        expect(report.warnings.some((w) => w.includes("statePayments.NC"))).toBe(false);
      },
    });
  });

  it("warns when a changed state omits statePayments and stays quiet when supplied, unchanged, or no-income-tax", () => {
    runProperty({
      name: "omitted statePayments emits state-specific $0 assumption warning only for changed taxable/refund states",
      runs: 30,
      baseSeed: 0x1040_5002,
      generate: (rng) => {
        const state = rng.pick(["NC", "IL", "PA"] as const);
        const wagesDollars = rng.int(40_000, 90_000);
        const stateWithheldDollars = rng.int(3_500, 6_000);
        const addedInterestDollars = rng.int(500, 5_000);
        const roundingMode = rng.pick(["cents", "wholeDollar"] as const);
        return { state, wagesDollars, stateWithheldDollars, addedInterestDollars, roundingMode };
      },
      check: ({ state, wagesDollars, stateWithheldDollars, addedInterestDollars, roundingMode }) => {
        const make = (interestDollars: number, st: "NC" | "IL" | "PA" | "TX" = state) =>
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode,
            state: st,
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Employer",
                box1WagesCents: wagesDollars * 100,
                box2FedWithheldCents: 600_000,
                state: st,
                box16StateWagesCents: wagesDollars * 100,
                box17StateWithheldCents: stateWithheldDollars * 100,
              },
            ],
            ...(interestDollars > 0 ? { form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interestDollars * 100 }] } : {}),
          });
        const original = make(0);
        const corrected = make(addedInterestDollars);
        const origState = calculateReturn(original).state;
        const omitted = calculateAmendment(
          corrected,
          { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
          calculateReturn,
        );
        const missingWarning = omitted.warnings.find((w) => w.includes(state) && w.includes("statePayments"));
        expect(missingWarning ?? "").toContain(`Missing amendment.statePayments.${state}`);
        expect(missingWarning ?? "").toContain("$0 previously paid");
        expect(missingWarning ?? "").toContain("$0 previously refunded");
        expect(omitted.states[0]?.settlement?.priorPaidCents).toBe(0);
        expect(omitted.states[0]?.settlement?.priorOverpaymentCents).toBe(0);

        const supplied = calculateAmendment(
          corrected,
          {
            original,
            previouslyAdjusted: false,
            paidCents: 0,
            overpaymentCents: 0,
            statePayments: { [state]: { paidCents: origState.amountOwedCents, overpaymentCents: origState.refundCents } },
            reason: "income",
            confirmed: true,
          },
          calculateReturn,
        );
        expect(supplied.warnings.some((w) => w.includes("statePayments"))).toBe(false);
        const settled = supplied.states[0]?.settlement;
        const deltaTax = calculateReturn(corrected).state.totalTaxCents - origState.totalTaxCents;
        expect((settled?.additionalOwedCents ?? 0) - (settled?.additionalRefundCents ?? 0)).toBe(deltaTax);

        const unchanged = calculateAmendment(
          original,
          { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "other", confirmed: true },
          calculateReturn,
        );
        expect(unchanged.warnings.some((w) => w.includes("statePayments"))).toBe(false);

        const txOrig = make(0, "TX");
        const txCorr = make(addedInterestDollars, "TX");
        const noTax = calculateAmendment(
          txCorr,
          { original: txOrig, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
          calculateReturn,
        );
        expect(noTax.warnings.some((w) => w.includes("statePayments"))).toBe(false);
        expect(noTax.states[0]?.settlement).toBeNull();
        expect(noTax.states[0]?.changeKind).toBeUndefined();
      },
    });
  });

  it("computes one-sided settlements, advisory warnings, and preflight checks for added states across rounding modes", () => {
    runProperty({
      name: "added calculated state settles against zero baseline and passes packet preflight",
      runs: 30,
      baseSeed: 0x1040_5003,
      generate: (rng) => ({
        state: rng.pick(["CA", "NJ", "NC", "IL"] as const),
        wagesDollars: rng.int(45_000, 120_000),
        stateWithheldDollars: rng.int(1_500, 6_000),
        includePriorPayments: rng.bool(),
        paidCents: rng.cents(0, 1_500),
        overpaymentCents: rng.cents(0, 1_500),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ state, wagesDollars, stateWithheldDollars, includePriorPayments, paidCents, overpaymentCents, roundingMode }) => {
        const fedWithheldCents = Math.round(wagesDollars * 0.25) * 100;
        const original = AuditInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [
            { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesDollars * 100, box2FedWithheldCents: fedWithheldCents },
          ],
        });
        const corrected = AuditInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state,
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: wagesDollars * 100,
              box2FedWithheldCents: fedWithheldCents,
              state,
              box16StateWagesCents: wagesDollars * 100,
              box17StateWithheldCents: stateWithheldDollars * 100,
            },
          ],
        });
        const statePayments = includePriorPayments ? { [state]: { paidCents, overpaymentCents } } : undefined;
        const amendArgs = {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          ...(statePayments ? { statePayments } : {}),
          reason: "other" as const,
          confirmed: true as const,
        };
        const afterState = calculateReturn(corrected).state;
        const report = calculateAmendment(corrected, amendArgs, calculateReturn);
        const st = report.states.find((item) => item.code === state);
        if (!st?.settlement) throw new Error(`expected one-sided settlement for added ${state}`);
        const shown = roundingMode === "wholeDollar" ? halfUpDollars : (cents: number) => cents;
        const priorPaid = includePriorPayments ? shown(paidCents) : 0;
        const priorOver = includePriorPayments ? shown(overpaymentCents) : 0;
        const expectedNet = afterState.refundCents - afterState.amountOwedCents + priorPaid - priorOver;

        expect(st.changeKind).toBe("added");
        expect(st.changed).toBe(true);
        expect(st.missingPaymentHistory).toBe(false);
        expect(st.taxChangeCents).toBe(afterState.totalTaxCents);
        expect(st.netChangeCents).toBe(afterState.refundCents - afterState.amountOwedCents);
        expect(st.rows.length).toBeGreaterThan(0);
        for (const row of st.rows) {
          expect(row.originalCents).toBe(0);
          expect(row.changeCents).toBe(row.correctedCents);
        }
        expect(st.settlement.correctedTaxCents).toBe(afterState.totalTaxCents);
        expect(st.settlement.priorPaidCents).toBe(priorPaid);
        expect(st.settlement.priorOverpaymentCents).toBe(priorOver);
        expect(st.settlement.additionalRefundCents).toBe(Math.max(0, expectedNet));
        expect(st.settlement.additionalOwedCents).toBe(Math.max(0, -expectedNet));
        expect(report.warnings.some((w) => w.includes(`State ${state} was newly added`))).toBe(true);
        expect(report.warnings.some((w) => w.includes(`Missing amendment.statePayments.${state}`))).toBe(false);
        expect(statesMissingPaymentHistory(report, statePayments)).toEqual([]);

        if (roundingMode === "wholeDollar") {
          const preflight = preflightAmendmentExport(corrected, amendArgs, [], { mode: "packet" });
          expect(preflight.ok).toBe(true);
        }
      },
    });
  });

  it("blocks removed calculated states lacking statePayments and settles exact refund or repayment once supplied", () => {
    runProperty({
      name: "removed calculated state requires statePayments and settles against zero corrected tax",
      runs: 30,
      baseSeed: 0x1040_5004,
      generate: (rng) => ({
        state: rng.pick(["CA", "NJ", "NC", "IL"] as const),
        wagesDollars: rng.int(45_000, 120_000),
        stateWithheldDollars: rng.int(1_500, 6_000),
        paidCents: rng.cents(0, 3_000),
        overpaymentCents: rng.cents(0, 3_000),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ state, wagesDollars, stateWithheldDollars, paidCents, overpaymentCents, roundingMode }) => {
        const fedWithheldCents = Math.round(wagesDollars * 0.25) * 100;
        const original = AuditInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state,
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: wagesDollars * 100,
              box2FedWithheldCents: fedWithheldCents,
              state,
              box16StateWagesCents: wagesDollars * 100,
              box17StateWithheldCents: stateWithheldDollars * 100,
            },
          ],
        });
        const corrected = AuditInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [
            { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesDollars * 100, box2FedWithheldCents: fedWithheldCents },
          ],
        });
        const beforeState = calculateReturn(original).state;
        const omittedArgs = {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "other" as const,
          confirmed: true as const,
        };
        const omitted = calculateAmendment(corrected, omittedArgs, calculateReturn);
        const omittedSt = omitted.states.find((item) => item.code === state);
        expect(omittedSt?.changeKind).toBe("removed");
        expect(omittedSt?.changed).toBe(true);
        expect(omittedSt?.missingPaymentHistory).toBe(true);
        expect(omittedSt?.taxChangeCents).toBe(-beforeState.totalTaxCents);
        expect(omittedSt?.netChangeCents).toBe(beforeState.amountOwedCents - beforeState.refundCents);
        expect(omittedSt?.rows.length).toBeGreaterThan(0);
        for (const row of omittedSt?.rows ?? []) {
          expect(row.correctedCents).toBe(0);
          expect(row.originalCents + row.changeCents).toBe(0);
        }
        expect(omitted.warnings.some((w) => w.includes(`Missing amendment.statePayments.${state}`))).toBe(true);
        expect(omitted.warnings.some((w) => w.includes(`State ${state} was removed`))).toBe(true);
        expect(statesMissingPaymentHistory(omitted)).toEqual([state]);

        if (roundingMode === "wholeDollar") {
          const blocked = preflightAmendmentExport(corrected, omittedArgs, [], { mode: "packet" });
          expect(blocked.ok).toBe(false);
          if (!blocked.ok) {
            expect(blocked.error).toBe("missing_state_payments");
            if (blocked.error === "missing_state_payments") expect(blocked.missingStates).toEqual([state]);
          }
        }

        const suppliedArgs = { ...omittedArgs, statePayments: { [state]: { paidCents, overpaymentCents } } };
        const supplied = calculateAmendment(corrected, suppliedArgs, calculateReturn);
        const settled = supplied.states.find((item) => item.code === state)?.settlement;
        if (!settled) throw new Error(`expected settlement for removed ${state}`);
        const shown = roundingMode === "wholeDollar" ? halfUpDollars : (cents: number) => cents;
        const expectedNet = shown(paidCents) - shown(overpaymentCents);
        expect(settled.correctedTaxCents).toBe(0);
        expect(settled.correctedPaymentsCents).toBe(0);
        expect(settled.priorPaidCents).toBe(shown(paidCents));
        expect(settled.priorOverpaymentCents).toBe(shown(overpaymentCents));
        expect(settled.additionalRefundCents).toBe(Math.max(0, expectedNet));
        expect(settled.additionalOwedCents).toBe(Math.max(0, -expectedNet));
        expect(supplied.warnings.some((w) => w.includes(`Missing amendment.statePayments.${state}`))).toBe(false);
        expect(supplied.warnings.some((w) => w.includes(`State ${state} was removed`))).toBe(true);
        if (roundingMode === "wholeDollar") {
          expect(preflightAmendmentExport(corrected, suppliedArgs, [], { mode: "packet" }).ok).toBe(true);
        }
      },
    });
  });
});
