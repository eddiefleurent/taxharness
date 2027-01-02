import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import {
  appliesPriorYearAndExtensionPayments,
  combinedExtraStatePaymentsCents,
  enteredStateEstimatedPaymentEntries,
  enteredStateEstimatedPayments,
  stateEstimatedPaymentsForState,
  stateScopeWarnings,
} from "../../src/tax/states/estimated-payments.js";
import {
  enumerateStateWithholding,
  form1099StateWithholdingCents,
  w2LocalWithholdingForState,
  w2StateAmounts,
} from "../../src/tax/states/state-withholding.js";

const cents = fc.integer({ min: 0, max: 100_000_000 });
const whole = makeLineMath("wholeDollar");
const rounded = (value: bigint) => Number(((value + 50n) / 100n) * 100n);

function returnInput(fields: Partial<TaxReturnInputDraft> = {}) {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", ...fields });
}

function wage(state: string, owner: "primary" | "spouse" = "primary") {
  return { id: owner, employer: "Example employer", owner, state, box1WagesCents: 100_000, box2FedWithheldCents: 0 };
}

describe("state estimated-payment ledger", () => {
  it("credits each CA and NY remittance once and rounds only the cross-footed line", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("CA", "NY"), cents, cents, cents, cents, (code, estimate, applied, extension, other) => {
        const input = {
          stateEstimatedPaymentsCents: { [code]: estimate, VA: other },
          statePriorYearAppliedCents: { [code]: applied, VA: other },
          stateExtensionPaymentsCents: { [code]: extension, VA: other },
        };
        const total = BigInt(estimate) + BigInt(applied) + BigInt(extension);
        expect(combinedExtraStatePaymentsCents(input, code)).toBe(Number(BigInt(applied) + BigInt(extension)));
        expect(enteredStateEstimatedPayments(input, code).cents).toBe(Number(total));
        expect(stateEstimatedPaymentsForState(input, code, whole)).toBe(rounded(total));
        expect(enteredStateEstimatedPayments(input, "VA").cents).toBe(other);
        expect(enteredStateEstimatedPaymentEntries(input, "none")).toEqual([]);
      }),
    );
  });

  it("distinguishes an explicit NC zero from an absent remittance, including provenance", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), (legacy) => {
        const input = { ncEstimatedPaymentsCents: legacy };
        expect(enteredStateEstimatedPayments(input, "NC")).toEqual({ cents: legacy, source: "input.ncEstimatedPaymentsCents" });
        expect(enteredStateEstimatedPayments({ ...input, stateEstimatedPaymentsCents: { NC: 0 } }, "NC")).toEqual({
          cents: 0,
          source: "input.stateEstimatedPaymentsCents",
        });
      }),
    );
  });

  it("uses the part-year roster for adjustment notices, not the default state", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), (amount) => {
        const input = returnInput({
          state: "CA",
          partYearStates: [{ state: "VA", residency: "full_year" }],
          statePriorYearAppliedCents: { CA: amount, VA: amount },
          stateUseTaxCents: { VA: amount },
        });
        expect(appliesPriorYearAndExtensionPayments(input, "CA")).toBe(false);
        expect(appliesPriorYearAndExtensionPayments(input, "VA")).toBe(true);
        expect(stateScopeWarnings(input)).toEqual([
          expect.objectContaining({
            code: "STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED",
            message: expect.stringContaining("CA is not part of this return"),
          }),
        ]);
      }),
    );
  });

  it("recognizes a primary W-2 reporting the omitted state regardless of its spelling", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("ca", " CA ", " Ca", "cA "), (state) => {
        const input = returnInput({ state: "CA", partYearStates: [{ state: "VA", residency: "full_year" }], w2s: [wage(state)] });
        expect(stateScopeWarnings(input)).toEqual([expect.objectContaining({ code: "STATE_NOT_IN_PART_YEAR_STATES" })]);
      }),
    );
  });

  it("rejects unsafe totals rather than returning an inexact remittance", () => {
    expect(() =>
      enteredStateEstimatedPayments(
        { stateEstimatedPaymentsCents: { CA: Number.MAX_SAFE_INTEGER }, stateExtensionPaymentsCents: { CA: 1 } },
        "CA",
      ),
    ).toThrow(RangeError);
    expect(enteredStateEstimatedPayments({}, "CA")).toEqual({ cents: 0, source: "input.stateEstimatedPaymentsCents" });
  });
});

describe("state withholding ledger", () => {
  it("partitions matched amounts by owner and form without including out-of-state rows", async () => {
    await fc.assert(
      fc.property(cents, cents, cents, cents, cents, (primary, spouse, interest, secondary, other) => {
        const input = returnInput({
          filingStatus: "mfj",
          w2s: [
            { ...wage(" ny "), box17StateWithheldCents: primary, additionalStates: [{ state: "CA", withheldCents: other }] },
            { ...wage("NY", "spouse"), box17StateWithheldCents: spouse },
          ],
          form1099Ints: [
            {
              id: "interest",
              payer: "Example bank",
              box1InterestCents: 10_000,
              state: "NY",
              box17StateWithholdingCents: interest,
              additionalStates: [
                { state: "CA", withheldCents: other },
                { state: " ny ", withheldCents: secondary },
              ],
            },
          ],
        });
        expect(w2StateAmounts(input, "NY", "primary")).toEqual([primary]);
        expect(w2StateAmounts(input, "NY", "spouse")).toEqual([spouse]);
        expect(form1099StateWithholdingCents(input, "NY")).toBe(Number(BigInt(interest) + BigInt(secondary)));
        expect(enumerateStateWithholding(input, " ny ").map(({ factKey }) => factKey)).toEqual(["w2.1", "w2.2", "int.1", "int.1.add.2"]);
        expect(w2StateAmounts({ ...input, qualifyingSurvivingSpouse: true }, "NY")).toEqual([primary]);
      }),
    );
  });

  it("rounds the sum of locality rows and never substitutes box 19 if locality rows report another state", async () => {
    await fc.assert(
      fc.property(cents, cents, cents, (box19, city, town) => {
        const input = returnInput({
          w2s: [
            {
              ...wage("NY"),
              box19LocalWithheldCents: box19,
              localWithholdingRows: [{ state: "CA", locality: "City", withheldCents: city }],
            },
            {
              ...wage("NY", "spouse"),
              box19LocalWithheldCents: box19,
              localWithholdingRows: [
                { state: " ny ", locality: "City", withheldCents: city },
                { state: "NY", locality: "Town", withheldCents: town },
              ],
            },
          ],
        });
        expect(w2LocalWithholdingForState(input, "NY", whole)).toBe(0);
        expect(w2LocalWithholdingForState({ ...input, filingStatus: "mfj" }, "NY", whole)).toBe(rounded(BigInt(city) + BigInt(town)));
      }),
    );
  });

  it("returns empty ledgers and rejects unsafe non-W-2 withholding cross-foots", () => {
    const empty = returnInput();
    expect(enumerateStateWithholding(empty, "NY")).toEqual([]);
    expect(form1099StateWithholdingCents(empty, "NY")).toBe(0);
    const input = returnInput({
      form1099Ints: [Number.MAX_SAFE_INTEGER, 1].map((amount, index) => ({
        id: String(index),
        payer: "Example bank",
        state: "NY",
        box1InterestCents: 100,
        box17StateWithholdingCents: amount,
      })),
    });
    expect(() => form1099StateWithholdingCents(input, "NY")).toThrow(RangeError);
  });
});
