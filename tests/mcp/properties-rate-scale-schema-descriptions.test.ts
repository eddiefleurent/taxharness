import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { handleMcpRequest, type JsonRpcSuccessResponse, type McpToolCallResult } from "../../src/mcp/core/server.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { RATIO_ABOVE_ONE_STATES } from "../../src/tax/core/schemas.js";

type Json = Record<string, unknown>;
type TemplateMode = "compact" | "full" | "raw";

const TEMPLATE_MODES: readonly TemplateMode[] = ["compact", "full", "raw"];

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function callTool(name: string, args: Json): Json {
  const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  if (!response || "error" in response) throw new Error(`Expected JSON-RPC success for ${name}`);
  const result = (response as JsonRpcSuccessResponse).result as McpToolCallResult;
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== "text") throw new Error("Expected a text content block");
  return record(JSON.parse(block.text));
}

function templatePayload(fields: readonly string[], mode: TemplateMode): Json {
  const args: Json = mode === "compact" ? { fields } : mode === "full" ? { fields, detail: "full" } : { fields, raw: true };
  return callTool("taxharness_template", args);
}

function walkSchema(root: unknown, steps: readonly string[]): Json {
  let cursor = record(root);
  for (const step of steps) {
    cursor = record(cursor[step]);
  }
  return cursor;
}

function fieldDescription(node: Json, label: string): string {
  const text = node.description;
  expect(typeof text, label).toBe("string");
  const value = String(text);
  expect(value.trim().length, label).toBeGreaterThan(0);
  return value;
}

const TARGET_FIELDS = [
  {
    root: "form8962",
    path: ["properties", "sharedPolicyAllocations", "items", "properties", "taxpayerAllocationBps"],
    pattern: /basis points.*10000/i,
  },
  { root: "scheduleH", path: ["properties", "stateUnemploymentCreditRateBps"], pattern: /basis points.*600/i },
  { root: "form2210", path: ["properties", "priorYearJointTaxAllocationRatio"], pattern: /0-1 decimal.*0\.5/i },
  {
    root: "form2210",
    path: ["properties", "penaltyTiming", "properties", "ratePeriods", "items", "properties", "annualRateBasisPoints"],
    pattern: /basis points.*10000/i,
  },
  { root: "nyLocalResidency", path: ["properties", "yonkersIncomePercentageBps"], pattern: /basis points.*5000/i },
  { root: "homeOffice", path: ["properties", "depreciationPercent"], pattern: /0-100/i },
  { root: "form8396", path: ["properties", "certificateCreditRatePercent"], pattern: /0-100.*20/i },
  { root: "form8396", path: ["properties", "ownershipSharePercent"], pattern: /0-100.*50/i },
  { root: "form6252", path: ["properties", "priorYearGrossProfitRatio"], pattern: /0-1 decimal.*0\.5/i },
  { root: "form6252", path: ["properties", "priorYearGrossProfitPercent"], pattern: /0-100.*50/i },
  { root: "form4562", path: ["properties", "assets", "items", "properties", "businessUsePercent"], pattern: /0-100.*100/i },
  {
    root: "scheduleCBusinesses",
    path: ["items", "properties", "phoneInternet", "properties", "phoneBusinessUsePercent"],
    pattern: /0-100/i,
  },
  {
    root: "scheduleCBusinesses",
    path: ["items", "properties", "phoneInternet", "properties", "internetBusinessUsePercent"],
    pattern: /0-100/i,
  },
  {
    root: "scheduleCBusinesses",
    path: ["items", "properties", "oilGas", "properties", "percentageDepletionRatePercent"],
    pattern: /0-25.*whole-percentage/i,
  },
  {
    root: "oilGasBreaks",
    path: ["properties", "properties", "items", "properties", "percentageDepletionRatePercent"],
    pattern: /0-25.*whole-percentage/i,
  },
  { root: "capitalLots", path: ["items", "properties", "qsbsExclusionPercent"], pattern: /whole-percentage.*50, 75, or 100/i },
  { root: "partYearStates", path: ["items", "properties", "apportionmentRatio"], pattern: /0\.\.1; >1 allowed/i },
] as const;

describe("rate, percentage, and ratio scale guidance in template and schemas", () => {
  it("documents *Cents, *Micros, *Bps, *BasisPoints, *Percent, and *Ratio in the template units banner", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TEMPLATE_MODES),
        fc.shuffledSubarray(["form8962", "scheduleH", "form2210", "nyLocalResidency", "homeOffice", "form8396", "form6252", "form4562"], {
          minLength: 1,
          maxLength: 4,
        }),
        (mode, fields) => {
          const payload = templatePayload(fields, mode);
          const units = String(payload.units ?? "");
          expect(units).toContain("*Cents");
          expect(units).toContain("*Micros");
          expect(units).toContain("*Bps");
          expect(units).toContain("*BasisPoints");
          expect(units).toContain("*Percent");
          expect(units).toContain("*Ratio");
          expect(units).toMatch(/1%\s*=\s*100/);
          expect(units).toMatch(/100%\s*=\s*10000/);
          expect(units).toMatch(/20%\s*=\s*20/);
          expect(units).toMatch(/50%\s*=\s*0\.5/);
        },
      ),
      { numRuns: 18 },
    );
  });

  it("keeps apportionmentRatio above-1 guidance and avoids restricting all ratios to 0-1 in default compact template", () => {
    fc.assert(
      fc.property(fc.constantFrom(...TEMPLATE_MODES), (mode) => {
        const payload = templatePayload(["partYearStates"], mode);
        const units = String(payload.units ?? "");
        expect(units).not.toMatch(/\*Ratio fields are 0-1/i);
        expect(units).toMatch(/\*Ratio fields are decimal fractions \(50% = 0\.5\)/);
        expect(units).toMatch(/exceptions.*apportionmentRatio.*exceed 1/i);
        const ratio = walkSchema(record(payload.fieldSchemas).partYearStates, ["items", "properties", "apportionmentRatio"]);
        const description = fieldDescription(ratio, `partYearStates.apportionmentRatio(${mode})`);
        expect(description).toMatch(/>1 allowed/i);
        const mentionedStates = [...new Set(description.match(/\b[A-Z]{2}\b/g) ?? [])].sort();
        expect(mentionedStates).toEqual([...RATIO_ABOVE_ONE_STATES].sort());
      }),
      { numRuns: 6 },
    );
  });

  it("exposes non-empty scale descriptions on every targeted rate, percentage, and ratio field across compact, full, and raw modes", () => {
    for (const mode of TEMPLATE_MODES) {
      const roots = [...new Set(TARGET_FIELDS.map((entry) => entry.root))];
      const fieldSchemas = record(templatePayload(roots, mode).fieldSchemas);
      for (const entry of TARGET_FIELDS) {
        const node = walkSchema(fieldSchemas[entry.root], entry.path);
        const description = fieldDescription(node, `${entry.root}.${entry.path.join(".")}(${mode})`);
        expect(description, `${entry.root}.${entry.path.join(".")}(${mode})`).toMatch(entry.pattern);
      }
    }
  });

  it("keeps tools/list payloads within compact (2,200 B) and full (30,000 B) byte budgets", () => {
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(resolveStdioTools(false)) }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(fullBytes).toBeLessThanOrEqual(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
  });

  it("accepts legitimate small rates and allocations in taxharness_validate with zero heuristic scale warnings", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 99 }),
        fc.integer({ min: 1, max: 99 }),
        fc.integer({ min: 1, max: 99 }),
        (smallBps, smallPercentHundredths, smallRatioThousandths) => {
          const smallPercent = smallPercentHundredths / 100;
          const smallRatio = smallRatioThousandths / 1000;
          const input = {
            taxYear: 2025,
            filingStatus: "single",
            state: "NY",
            roundingMode: "wholeDollar",
            w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
            homeOffice: { method: "regular", squareFeet: 100, totalHomeSquareFeet: 1_000, depreciationPercent: smallPercent },
            form8962: { familySize: 1, sharedPolicyAllocations: [{ month: 1, taxpayerAllocationBps: smallBps }] },
            scheduleH: {
              cashWagesCents: 500_000,
              federalIncomeTaxWithheldCents: 0,
              socialSecurityMedicareWithheldCents: 0,
              stateUnemploymentCreditRateBps: smallBps,
            },
            form8396: {
              mortgageInterestPaidCents: 500_000,
              certificateCreditRatePercent: smallPercent,
              ownershipSharePercent: smallPercent,
            },
            form6252: {
              sellingPriceCents: 10_000_000,
              paymentsReceivedCurrentYearCents: 1_000_000,
              isYearOfSale: false,
              priorYearGrossProfitRatio: smallRatio,
            },
            form4562: { assets: [{ costBasisCents: 200_000, businessUsePercent: smallPercent, recoveryPeriodYears: 5 }] },
            form2210: {
              priorYearTaxCents: 1_000_000,
              priorYearJointTaxAllocationRatio: smallRatio,
              penaltyTiming: {
                estimatedPayments: [{ date: "2025-04-15", amountCents: 250_000 }],
                ratePeriods: [{ startDate: "2025-01-01", annualRateBasisPoints: smallBps }],
                asOfDate: "2026-04-15",
              },
            },
            nyLocalResidency: { yonkersPartYearResident: true, yonkersIncomePercentageBps: smallBps },
          };
          const validated = callTool("taxharness_validate", { input });
          expect(validated.ok).toBe(true);
          expect(validated.hints).toEqual([]);
        },
      ),
      { numRuns: 15 },
    );
  });
});
