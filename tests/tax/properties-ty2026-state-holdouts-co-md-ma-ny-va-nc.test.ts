import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";
import { runProperty } from "../helpers/property-harness.js";
import { batchCW2, TY2026_BATCH_C_FIXTURES } from "./ty2026-state-holdouts-co-md-ma-ny-va-nc-fixtures.js";

function findStrippedKeys(raw: unknown, parsed: unknown, path = ""): string[] {
  if (raw === null || raw === undefined || typeof raw !== "object") return [];
  if (Array.isArray(raw)) {
    const parsedArr = Array.isArray(parsed) ? parsed : [];
    return raw.flatMap((entry, index) => findStrippedKeys(entry, parsedArr[index], `${path}[${index}]`));
  }
  const parsedObj = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  const stripped: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const nextPath = path ? `${path}.${key}` : key;
    if (parsedObj === null || !Object.hasOwn(parsedObj, key)) {
      stripped.push(nextPath);
    } else {
      stripped.push(...findStrippedKeys(value, parsedObj[key], nextPath));
    }
  }
  return stripped;
}

function resolvePath(result: ReturnType<typeof calculateReturnWithState>, path: string): unknown {
  const [section, ...rest] = path.split(".");
  let current: unknown = section === "federal" ? result.federal : section === "state" ? result.state : undefined;
  for (const key of rest) {
    if (current === null || typeof current !== "object") return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

describe("TY2026 official DOR holdout oracle (CO, MD, MA, NY, VA, NC)", () => {
  it("defines 18 unique TY2026 fixtures (3 per state) with .gov citations and zero stripped keys", () => {
    expect(TY2026_BATCH_C_FIXTURES.length).toBe(18);
    expect(new Set(TY2026_BATCH_C_FIXTURES.map((f) => f.id)).size).toBe(18);
    for (const state of ["CO", "MD", "MA", "NY", "VA", "NC"] as const) {
      expect(TY2026_BATCH_C_FIXTURES.filter((f) => f.state === state).length).toBe(3);
    }
    const stripped: string[] = [];
    for (const fixture of TY2026_BATCH_C_FIXTURES) {
      expect(fixture.sourceCitation).toMatch(/https:\/\/[^ ]+\.gov\//);
      expect(fixture.sourceCitation).toContain("2026");
      expect(fixture.derivation.length).toBeGreaterThan(40);
      expect(fixture.input.taxYear).toBe(2026);
      const parsed = TaxReturnInputSchema.parse(fixture.input);
      const dropped = findStrippedKeys(fixture.input, parsed);
      if (dropped.length > 0) stripped.push(`${fixture.id}: ${dropped.join(", ")}`);
    }
    expect(stripped).toEqual([]);
  });

  for (const fixture of TY2026_BATCH_C_FIXTURES) {
    it(`matches ${fixture.id} exactly`, () => {
      const parsed = TaxReturnInputSchema.parse(fixture.input);
      const result = calculateReturnWithState(parsed, resolveSyncStateModule);
      expect(result.invariants).toEqual([]);
      expect(result.state.code).toBe(fixture.state);
      for (const [path, expectedCents] of Object.entries(fixture.expected)) {
        expect(resolvePath(result, path), `${fixture.id} ${path}`).toBe(expectedCents);
      }
      for (const [line, expectedCents] of Object.entries(fixture.expectedLines ?? {})) {
        const actual = result.state.lines.find((row) => row.line === line)?.amountCents;
        expect(actual, `${fixture.id} line ${line}`).toBe(expectedCents);
      }
    });
  }

  it("enforces TY2026 statutory rate and threshold invariants across random incomes", () => {
    runProperty({
      name: "TY2026_BATCH_C_STATUTORY_ORACLES",
      runs: 20,
      baseSeed: 0x2026_c001,
      generate: (rng) => ({ wages: rng.int(40_000, 140_000) }),
      check: ({ wages }) => {
        const co = calculateReturnWithState(
          TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus: "single",
            state: "CO",
            roundingMode: "wholeDollar",
            w2s: [batchCW2("w", "CO", wages, 0)],
          }),
          resolveSyncStateModule,
        );
        expect(co.state.totalTaxCents).toBe(Math.round((wages - 16_100) * 0.044) * 100);

        const nc2026 = calculateReturnWithState(
          TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus: "single",
            state: "NC",
            roundingMode: "wholeDollar",
            w2s: [batchCW2("w", "NC", wages, 0)],
          }),
          resolveSyncStateModule,
        );
        const nc2025 = calculateReturnWithState(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "NC",
            roundingMode: "wholeDollar",
            w2s: [batchCW2("w", "NC", wages, 0)],
          }),
          resolveSyncStateModule,
        );
        expect(nc2026.state.totalTaxCents).toBe(Math.round((wages - 12_750) * 0.0399) * 100);
        expect(nc2026.state.totalTaxCents).toBeLessThan(nc2025.state.totalTaxCents);

        const ny2026 = calculateReturnWithState(
          TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus: "single",
            state: "NY",
            roundingMode: "wholeDollar",
            w2s: [batchCW2("w", "NY", wages, 0)],
          }),
          resolveSyncStateModule,
        );
        const ny2025 = calculateReturnWithState(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "NY",
            roundingMode: "wholeDollar",
            w2s: [batchCW2("w", "NY", wages, 0)],
          }),
          resolveSyncStateModule,
        );
        expect(ny2026.state.totalTaxCents).toBeLessThan(ny2025.state.totalTaxCents);
      },
    });
  });
});
