import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { roundLineCents } from "../helpers/properties-multistate-other-state-credit-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

describe("state-specific other-state credit limits", () => {
  it("applies Wisconsin Schedule OS's four-state exception to the resident proration cap", () => {
    runProperty({
      name: "WI allows eligible net tax paid up to remaining Wisconsin liability",
      runs: 32,
      baseSeed: 0x57494f53,
      generate: (rng) => ({
        work: rng.pick(["IA", "IL", "MI", "MN"] as const),
        paid: rng.int(160_000, 270_000),
        mode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ work, paid, mode }) => {
        const getCredit = (otherState: FilingStateCode) =>
          calculateReturn({
            taxYear: 2026,
            filingStatus: "single",
            roundingMode: mode,
            state: "WI",
            w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "WI", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
            scheduleEOrdinaryIncomeCents: 2_500_000,
            partYearStates: [
              { state: "WI", residency: "full_year" },
              {
                state: otherState,
                residency: "nonresident",
                stateSourceIncomeCents: 2_500_000,
                doubleTaxedIncomeCents: 2_500_000,
                actualOtherStateTaxPaidCents: paid,
              },
            ],
          }).stateReturns!.find((row) => row.code === "WI")!;
        expect(getCredit(work).otherStateTaxCreditCents).toBe(roundLineCents(paid, mode));
        expect(getCredit("NY").otherStateTaxCreditCents).toBeLessThan(roundLineCents(paid, mode));
      },
    });
  });

  it("uses Virginia taxable income on Schedule OSC instead of federal AGI", () => {
    runProperty({
      name: "VA caps a resident's credit at the attributable Virginia tax or actual payment",
      runs: 32,
      baseSeed: 0x56414f53,
      generate: (rng) => ({
        paid: rng.int(100_000, 370_000),
        withheld: rng.int(0, 500_000),
        anchor: rng.pick([
          [4_516_000, 246_750],
          [100, 494],
        ] as const),
      }),
      check: ({ paid, withheld, anchor: [income, cap] }) => {
        const creditFor = (work: "NY" | "DC") =>
          calculateReturn({
            taxYear: 2026,
            filingStatus: "single",
            roundingMode: "cents",
            state: "VA",
            w2s: [
              {
                id: "w",
                owner: "primary",
                employer: "Synthetic",
                state: work,
                box1WagesCents: 10_000_000,
                box2FedWithheldCents: 0,
                box17StateWithheldCents: withheld,
              },
            ],
            partYearStates: [
              { state: "VA", residency: "full_year" },
              {
                state: work,
                residency: "nonresident",
                stateSourceIncomeCents: 5_000_000,
                doubleTaxedIncomeCents: income,
                actualOtherStateTaxPaidCents: paid,
              },
            ],
          }).stateReturns!.find((row) => row.code === "VA")!.otherStateTaxCreditCents;
        expect(creditFor("NY")).toBe(Math.min(paid, cap));
        expect(creditFor("DC")).toBe(0);
      },
    });
  });

  it("uses Pennsylvania Schedule G-L's 3.07% cap on mutually taxable income", () => {
    runProperty({
      name: "PA credits out-of-state tax up to $30.70 per $1,000 of mutually taxable income",
      runs: 24,
      baseSeed: 0x5041474c,
      generate: (rng) => ({ thousands: rng.int(1, 40), paid: rng.int(1_000, 150_000) }),
      check: ({ thousands, paid }) => {
        const income = thousands * 100_000;
        const result = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          roundingMode: "cents",
          state: "PA",
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          form1099Divs: [{ id: "div", payer: "Synthetic", box1aOrdinaryDividendsCents: 2_000_000, usTreasuryDividendCents: 2_000_000 }],
          partYearStates: [
            { state: "PA", residency: "full_year" },
            {
              state: "NY",
              residency: "nonresident",
              stateSourceIncomeCents: income,
              doubleTaxedIncomeCents: income,
              actualOtherStateTaxPaidCents: paid,
            },
          ],
        });
        expect(result.stateReturns!.find((row) => row.code === "PA")?.otherStateTaxCreditCents).toBe(Math.min(paid, thousands * 3_070));
      },
    });
  });
});
