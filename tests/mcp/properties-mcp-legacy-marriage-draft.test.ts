import { describe, expect, it } from "vitest";
import { findUnknownKeys } from "../../src/mcp/core/input-diagnostics.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

type LegacyMagi = { taxpayerPreMarriageMagiCents?: number; spousePreMarriageMagiCents?: number };

const draft = (taxYear: TaxYear, legacy: LegacyMagi): TaxReturnInputDraft => ({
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

const IGNORED = "FORM_8962_PRE_MARRIAGE_MAGI_IGNORED";

const withoutNotice = (input: TaxReturnInputDraft) => {
  const result = calculateReturn(input);
  const kept = (warnings: typeof result.warnings) => warnings.filter((warning) => warning.code !== IGNORED);
  return {
    ...result,
    warnings: kept(result.warnings),
    warningSources: { ...result.warningSources, federal: kept(result.warningSources?.federal ?? []) },
  };
};

describe("saved Form 8962 marriage drafts with the retired pre-marriage MAGI fields", () => {
  it("are accepted by taxharness_calculate, change no figure, and are reported as ignored", async () => {
    for (const taxYear of TAX_YEARS) {
      const response = await calculate(draft(taxYear, {}));
      expect(response).not.toHaveProperty("result.isError");
      expect(JSON.stringify(response)).toContain("excessAptcRepaymentCents");
      expect(JSON.stringify(response)).not.toContain(IGNORED);
    }
    const saved: { taxYear: TaxYear; legacy: LegacyMagi }[] = [];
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
        expect(withoutNotice(draft(taxYear, legacy))).toEqual(calculateReturn(draft(taxYear, {})));
        saved.push({ taxYear, legacy });
      },
    });
    for (const { taxYear, legacy } of saved) {
      const response = await calculate(draft(taxYear, legacy));
      expect(response).not.toHaveProperty("result.isError");
      expect(JSON.stringify(response)).toContain(IGNORED);
    }
  });
});
