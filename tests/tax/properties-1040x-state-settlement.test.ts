import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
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
      },
    });
  });
});
