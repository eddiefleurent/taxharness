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
      },
    });
  });
});
