import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

type TemplateMode = "compact" | "full" | "raw";

const TEMPLATE_MODES: readonly TemplateMode[] = ["compact", "full", "raw"];

function templateFields(fields: string[], mode: TemplateMode): Json {
  const args = mode === "compact" ? { fields } : mode === "full" ? { fields, detail: "full" } : { fields, raw: true };
  const result = dispatchToolCall("taxharness_template", args);
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== "text") throw new Error("expected a text block");
  return record(record(JSON.parse(block.text)).fieldSchemas);
}

function fieldDescription(node: unknown, label: string): string {
  const text = record(node).description;
  expect(typeof text, label).toBe("string");
  const value = String(text);
  expect(value.trim().length, label).toBeGreaterThan(0);
  return value;
}

const SIGNED_AMT_FIELDS = [
  "depreciationAdjustmentCents",
  "passiveActivitiesAdjustmentCents",
  "lossLimitationsAdjustmentCents",
  "otherAdjustmentsCents",
] as const;

const POSITIVE_AMT_PREFERENCE_FIELDS = ["depletionPreferenceCents", "intangibleDrillingCostsCents"] as const;

const BASE_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 60_000_000, box2FedWithheldCents: 0 }],
  isoBargainElementCents: 1_000_000,
};

describe("basis, Form 8606, and AMT inline schema descriptions", () => {
  it("documents wash-sale, basis adjustment, and adjustmentCents fields on capitalLots in default compact, full, and raw templates", () => {
    for (const mode of TEMPLATE_MODES) {
      const schemas = templateFields(["capitalLots"], mode);
      const lotProps = record(record(record(schemas.capitalLots).items).properties);

      const washDisallowed = fieldDescription(lotProps.washSaleDisallowedCents, `washSaleDisallowedCents(${mode})`);
      expect(washDisallowed).toMatch(/positive.*cents/i);
      expect(washDisallowed).toMatch(/code\s*W/i);
      expect(washDisallowed).toMatch(/disallowed|increases gain|reduces.*loss/i);

      const washBasis = fieldDescription(lotProps.washBasisAdjustmentCents, `washBasisAdjustmentCents(${mode})`);
      expect(washBasis).toMatch(/positive.*cents/i);
      expect(washBasis).toMatch(/code\s*B/i);
      expect(washBasis).toMatch(/increases basis|reduces gain/i);

      const basisReduction = fieldDescription(lotProps.basisReductionCents, `basisReductionCents(${mode})`);
      expect(basisReduction).toMatch(/positive.*cents/i);
      expect(basisReduction).toMatch(/code\s*B/i);
      expect(basisReduction).toMatch(/reduces basis/i);
      expect(basisReduction).toMatch(/increases (?:reported )?gain/i);
      expect(basisReduction).toMatch(/not for deferring .*section 1045/i);
      expect(basisReduction).toMatch(/code\s*R/i);
      expect(basisReduction).not.toMatch(/return of capital or section 1045 rollover/i);

      const adjustment = fieldDescription(lotProps.adjustmentCents, `adjustmentCents(${mode})`);
      expect(adjustment).toContain("Form 8949 column (g)");
      expect(adjustment).toContain("NEGATIVE increases basis");
      expect(adjustment).toContain("-1800000");
    }
  });

  it("documents Form 8606 Line 1, Line 2, and year-end IRA value accumulation semantics in default compact, full, and raw templates", () => {
    for (const mode of TEMPLATE_MODES) {
      const schemas = templateFields(["form8606", "spouseForm8606"], mode);
      for (const root of ["form8606", "spouseForm8606"]) {
        const props = record(record(schemas[root]).properties);

        const nondeductible = fieldDescription(props.nondeductibleBasisCents, `${root}.nondeductibleBasisCents(${mode})`);
        expect(nondeductible).toMatch(/line 1/i);
        expect(nondeductible).toMatch(/current-year/i);
        expect(nondeductible).toContain("priorBasisCents");
        expect(nondeductible).toMatch(/summed/i);

        const priorBasis = fieldDescription(props.priorBasisCents, `${root}.priorBasisCents(${mode})`);
        expect(priorBasis).toMatch(/line 2/i);
        expect(priorBasis).toMatch(/prior/i);
        expect(priorBasis).toContain("nondeductibleBasisCents");

        const yearEnd = fieldDescription(props.yearEndTraditionalIraValueCents, `${root}.yearEndTraditionalIraValueCents(${mode})`);
        expect(yearEnd).toMatch(/line 6/i);
        expect(yearEnd).toMatch(/dec 31|year-end/i);
        expect(yearEnd).toMatch(/cents/i);
      }
    }
  });

  it("documents AMTI sign semantics on all 7 amtPreferences fields in default compact, full, and raw templates", () => {
    for (const mode of TEMPLATE_MODES) {
      const schemas = templateFields(["amtPreferences"], mode);
      const props = record(record(schemas.amtPreferences).properties);

      for (const field of SIGNED_AMT_FIELDS) {
        const text = fieldDescription(props[field], `${field}(${mode})`);
        expect(text).toMatch(/signed.*cents/i);
        expect(text).toMatch(/positive increases AMTI/i);
        expect(text).toMatch(/negative decreases AMTI/i);
      }

      for (const field of POSITIVE_AMT_PREFERENCE_FIELDS) {
        const text = fieldDescription(props[field], `${field}(${mode})`);
        expect(text).toMatch(/positive.*cents/i);
        expect(text).toMatch(/positive increases AMTI/i);
      }

      const taxRefund = fieldDescription(props.taxRefundAdjustmentCents, `taxRefundAdjustmentCents(${mode})`);
      expect(taxRefund).toMatch(/positive.*cents/i);
      expect(taxRefund).toMatch(/subtracted from AMTI/i);
    }
  });

  it("keeps compact and full tools/list within byte budgets", () => {
    const fullBytes = Buffer.byteLength(JSON.stringify(compactToolDefinitions(resolveStdioTools(false))));
    const compactBytes = Buffer.byteLength(JSON.stringify(compactToolDefinitions(DISCOVERY_TOOLS)));
    expect(fullBytes).toBeLessThanOrEqual(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
  });

  it("matches documented basis, Form 8606 accumulation, and AMT sign directions in engine outputs", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.constantFrom(...SIGNED_AMT_FIELDS, ...POSITIVE_AMT_PREFERENCE_FIELDS),
        (amountA, amountB, amtField) => {
          const baseLot = {
            id: "lot-1",
            source: "1099-b" as const,
            broker: "Broker",
            description: "ACME",
            term: "short" as const,
            covered: true,
            proceedsCents: 1_000_000,
            costBasisCents: 2_000_000,
          };
          const baselineGain = calculateReturn({ ...BASE_RETURN, capitalLots: [baseLot] }).federal.scheduleD.netShortTermGainLossCents;
          const washDisallowedGain = calculateReturn({ ...BASE_RETURN, capitalLots: [{ ...baseLot, washSaleDisallowedCents: amountA }] })
            .federal.scheduleD.netShortTermGainLossCents;
          const washBasisGain = calculateReturn({ ...BASE_RETURN, capitalLots: [{ ...baseLot, washBasisAdjustmentCents: amountA }] })
            .federal.scheduleD.netShortTermGainLossCents;
          const basisReductionGain = calculateReturn({ ...BASE_RETURN, capitalLots: [{ ...baseLot, basisReductionCents: amountA }] })
            .federal.scheduleD.netShortTermGainLossCents;

          expect(washDisallowedGain).toBe(baselineGain + amountA);
          expect(washBasisGain).toBe(baselineGain - amountA);
          expect(basisReductionGain).toBe(baselineGain + amountA);

          const form8606Result = calculateReturn({
            ...BASE_RETURN,
            form8606: {
              nondeductibleBasisCents: amountA,
              priorBasisCents: amountB,
              yearEndTraditionalIraValueCents: 0,
              traditionalIraDistributionsCents: 0,
              rothConversionCents: 0,
            },
          }).federal.form8606;
          expect(form8606Result?.totalBasisCents).toBe(amountA + amountB);

          const baseAmti = calculateReturn(BASE_RETURN).federal.form6251?.amtiCents ?? 0;
          const addedAmti = calculateReturn({ ...BASE_RETURN, amtPreferences: { [amtField]: amountA } }).federal.form6251?.amtiCents ?? 0;
          const refundAmti =
            calculateReturn({ ...BASE_RETURN, amtPreferences: { taxRefundAdjustmentCents: amountA } }).federal.form6251?.amtiCents ?? 0;

          expect(addedAmti).toBe(baseAmti + amountA);
          expect(refundAmti).toBe(baseAmti - amountA);
        },
      ),
      { numRuns: 25 },
    );
  });
});
