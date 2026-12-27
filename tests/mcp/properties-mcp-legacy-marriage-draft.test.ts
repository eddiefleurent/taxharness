import { describe, expect, it } from "vitest";
import { findUnknownKeys } from "../../src/mcp/core/input-diagnostics.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const draft = (taxYear: number, legacy: Record<string, unknown>) => ({
  taxYear,
  filingStatus: "mfj",
  state: "none",
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic employer", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
  form8962: {
    familySize: 2,
    months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: 60_000, slcspCents: 50_000, aptcCents: 40_000 })),
    alternativeMarriageYear: { marriageMonth: 7, taxpayerPreMarriageFamilySize: 1, spousePreMarriageFamilySize: 1, ...legacy },
  },
});

const calculate = (input: unknown) =>
  handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "taxharness_calculate", arguments: { input } } });

describe("saved Form 8962 marriage drafts with the retired pre-marriage MAGI fields", () => {
  it("are accepted by taxharness_calculate and give the same answer whatever those fields hold", async () => {
    const current = new Map<number, unknown>();
    for (const taxYear of TAX_YEARS) {
      const response = await calculate(draft(taxYear, {}));
      expect(response).not.toHaveProperty("result.isError");
      expect(JSON.stringify(response)).toContain("excessAptcRepaymentCents");
      current.set(taxYear, response);
    }
    const saved: { taxYear: number; legacy: Record<string, unknown> }[] = [];
    runProperty({
      name: "mcp-legacy-pre-marriage-magi-known-keys",
      runs: 20,
      baseSeed: 0x8962_0461,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        legacy: { taxpayerPreMarriageMagiCents: rng.int(0, 20_000_000), spousePreMarriageMagiCents: rng.int(0, 20_000_000) },
      }),
      check: ({ taxYear, legacy }) => {
        expect(findUnknownKeys(draft(taxYear, legacy))).toEqual([]);
        saved.push({ taxYear, legacy });
      },
    });
    for (const { taxYear, legacy } of saved) expect(await calculate(draft(taxYear, legacy))).toEqual(current.get(taxYear));
  });
});
