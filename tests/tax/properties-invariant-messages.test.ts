import { describe, expect, it } from "vitest";
import { formatUsd } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("invariant messages render money as USD", () => {
  it("renders the five src/tax/invariants.ts messages without raw integer cents", () => {
    const divQualifiedCents = 950;
    const divOrdinaryCents = 125;
    const washSaleDisallowedCents = 1_234_500;
    const washSaleRealizedLossCents = 950;
    const cases: Array<{ code: string; input: TaxReturnInputDraft; expected: string | RegExp }> = [
      {
        code: "DIV_QUALIFIED_EXCEEDS_ORDINARY",
        input: {
          taxYear: 2025,
          form1099Divs: [
            {
              id: "div-qualified",
              payer: "Broker",
              box1aOrdinaryDividendsCents: divOrdinaryCents,
              box1bQualifiedDividendsCents: divQualifiedCents,
            },
          ],
        },
        expected: `1099-DIV (div-qualified): Box 1b qualified dividends (${formatUsd(divQualifiedCents)}) exceed Box 1a ordinary dividends (${formatUsd(divOrdinaryCents)}).`,
      },
      {
        code: "DIV_TREASURY_EXCEEDS_ORDINARY",
        input: {
          taxYear: 2025,
          form1099Divs: [{ id: "div-treasury", payer: "Broker", box1aOrdinaryDividendsCents: 123_450, usTreasuryDividendCents: 1_234_500 }],
        },
        expected: /US Treasury portion exceeds Box 1a ordinary dividends\./,
      },
      {
        code: "DIV_SECTION_199A_EXCEEDS_ORDINARY",
        input: {
          taxYear: 2025,
          form1099Divs: [{ id: "div-199a", payer: "Broker", box1aOrdinaryDividendsCents: 123_450, section199aDividendsCents: 1_234_500 }],
        },
        expected: /Box 5 Section 199A dividends exceed Box 1a ordinary dividends\./,
      },
      {
        code: "W2_FED_WITHHOLDING_EXCEEDS_WAGES",
        input: {
          taxYear: 2025,
          w2s: [{ id: "w2-fed", owner: "primary", employer: "Acme", box1WagesCents: 123_450, box2FedWithheldCents: 1_234_500 }],
        },
        expected: /Federal withholding exceeds Box 1 wages\./,
      },
      {
        code: "WASH_SALE_EXCEEDS_LOSS",
        input: {
          taxYear: 2025,
          capitalLots: [
            {
              id: "lot-wash",
              source: "1099-b",
              broker: "Broker",
              description: "XYZ",
              term: "short",
              proceedsCents: 100_000,
              costBasisCents: 100_950,
              washSaleDisallowedCents: washSaleDisallowedCents,
            },
          ],
        },
        expected: `Capital lot (lot-wash): Wash sale disallowed (${formatUsd(washSaleDisallowedCents)}) exceeds realized loss (${formatUsd(washSaleRealizedLossCents)}).`,
      },
    ];

    for (const { code, input, expected } of cases) {
      const result = calculateReturn(input);
      const message = result.invariants.find((item) => item.code === code)?.message ?? "";
      if (typeof expected === "string") {
        expect(message, code).toBe(expected);
      } else {
        expect(message, code).toMatch(expected);
      }
    }
  });
});
