import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function coReturn(filingStatus: FilingStatus, wagesDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  const cents = wagesDollars * 100;
  return {
    taxYear: 2025,
    filingStatus,
    state: "CO",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: cents,
        box2FedWithheldCents: 0,
        state: "CO",
        box16StateWagesCents: cents,
        box17StateWithheldCents: 0,
      },
    ],
    ...extra,
  };
}

describe("Colorado DR 0104AMT additions property suite", () => {
  it("property: Colorado DR 0104AMT matches statutory oracle with PTET, out-of-state muni, and PAB overlap", () => {
    const roundDollar = (cents: number) => Math.round(cents / 100) * 100;
    runProperty({
      name: "CO_AMT_MUNI_PTET_ADDITIONS",
      runs: 25,
      baseSeed: 0xc0_0104_25,
      generate: (rng) => {
        const muniAddback = rng.int(0, 60_000);
        return {
          status: rng.pick(["single", "mfj"] as const),
          wages: rng.int(120_000, 260_000),
          iso: rng.int(200_000, 350_000),
          ptetAddback: rng.int(0, 60_000),
          muniAddback,
          pabAddback: muniAddback > 0 ? rng.int(0, muniAddback) : 0,
        };
      },
      check: ({ status, wages, iso, ptetAddback, muniAddback, pabAddback }) => {
        const ptetCents = ptetAddback * 100;
        const muniCents = muniAddback * 100;
        const pabCents = pabAddback * 100;
        const res = calculateReturn(
          coReturn(status, wages, {
            isoBargainElementCents: iso * 100,
            ...(ptetCents > 0
              ? {
                  k1s: [
                    {
                      entityName: "Front Range Partners LLC",
                      entityType: "P",
                      nonpassiveIncomeCents: 0,
                      ptetElections: [{ state: "CO", entityPtetPaidCents: ptetCents, ownerCreditCents: 0 }],
                    },
                  ],
                }
              : {}),
            ...(muniCents > 0
              ? {
                  form1099Ints: [
                    {
                      id: "m-ny",
                      payer: "NY Muni",
                      state: "NY",
                      box1InterestCents: 0,
                      box8TaxExemptInterestCents: muniCents,
                      box9PrivateActivityBondInterestCents: pabCents,
                    },
                  ],
                }
              : {}),
          }),
        );
        const fedExcess = res.federal.form6251?.amtTaxableExcessCents ?? 0;
        const coAmti = Math.max(0, sumSafeCents([fedExcess, ptetCents, muniCents, -pabCents]));
        const expectedAmt = Math.max(0, sumSafeCents([roundDollar(coAmti * 0.0347), -roundDollar(res.state.taxableIncomeCents * 0.044)]));
        const actualAmt = res.state.lines.find((row) => row.line === "DR 0104AMT")?.amountCents ?? 0;
        expect(actualAmt).toBe(expectedAmt);
        expect(res.invariants).toEqual([]);
      },
    });
  });
});
