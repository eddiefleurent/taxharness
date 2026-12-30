import * as fc from "fast-check";
import { expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";

const base = { taxYear: 2025, filingStatus: "single", state: "none" };

it("compares filed 3a independently of ordinary dividends", () => {
  return fc.assert(
    fc.property(fc.integer({ min: 0, max: 500_000 }), (qualified) => {
      const input = {
        ...base,
        form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: 600_000, box1bQualifiedDividendsCents: qualified }],
      };
      for (const [delta, status] of [
        [0, "match"],
        [100, "rounding"],
        [101, "mismatch"],
      ] as const) {
        const result = dispatchCrossCheck({ input, filedLines: { "3a": qualified + delta } });
        expect(result.structuredContent).toMatchObject({
          matched: delta <= 100,
          rows: expect.arrayContaining([
            expect.objectContaining({ line: "3a", taxHarnessCents: qualified, filedCents: qualified + delta, status }),
          ]),
        });
      }
    }),
    { numRuns: 10 },
  );
});

it("counts a broker loss once alongside any additional replacement loss", () => {
  const holding = { broker: "Broker", description: "ACME", symbol: "ACME", quantity: 1 };
  const sale = {
    ...holding,
    owner: "primary",
    source: "1099-b",
    accountId: "A",
    term: "long",
    dateAcquired: "2024-01-10",
    dateSold: "2025-03-10",
    proceedsCents: 100_000,
  };
  for (const additional of [0, 5000]) {
    const input = {
      ...base,
      capitalLots: [
        { ...sale, id: "reported", costBasisCents: 227_000, washSaleDisallowedCents: 127_000 },
        ...(additional ? [{ ...sale, id: "other", costBasisCents: 105_000 }] : []),
      ],
      capitalAcquisitions: [{ ...holding, id: "buy", accountId: "B", dateAcquired: "2025-03-12" }],
    };
    expect(dispatchInvestorTool("taxharness_inspect_wash_sales", { input }).structuredContent).toMatchObject({
      brokerReportedDisallowedCents: 127_000,
      appliedDisallowedCents: additional,
      totalDisallowedCents: additional ? 132_000 : 127_000,
    });
  }
});

it("counts a code W adjustment as a broker disallowance exactly once", () => {
  fc.assert(
    fc.property(fc.constantFrom(undefined, 0, 127_000), (washSaleDisallowedCents) => {
      const lot = {
        id: "coded",
        owner: "primary",
        source: "1099-b",
        broker: "Broker",
        description: "ACME",
        term: "long",
        dateAcquired: "2024-01-10",
        dateSold: "2025-03-10",
        proceedsCents: 100_000,
        costBasisCents: 227_000,
        adjustmentCode: "W",
        adjustmentCents: 127_000,
        ...(washSaleDisallowedCents === undefined ? {} : { washSaleDisallowedCents }),
      };
      const result = dispatchInvestorTool("taxharness_inspect_wash_sales", { input: { ...base, capitalLots: [lot] } });
      expect(result.structuredContent).toMatchObject({
        brokerReportedDisallowedCents: 127_000,
        totalDisallowedCents: 127_000,
        brokerReportedWashSales: { lotCount: 1, totalDisallowedCents: 127_000 },
      });
    }),
  );
});
