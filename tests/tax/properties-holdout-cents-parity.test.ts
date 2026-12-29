import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const holdoutParityFixtureSchema = z.object({
  id: z.string().min(1),
  taxYear: z.union([z.literal(2022), z.literal(2023), z.literal(2024), z.literal(2025), z.literal(2026)]),
  input: TaxReturnInputSchema,
  expected: z.record(z.string().min(1), z.number().int().safe()),
});

type HoldoutParityFixture = z.infer<typeof holdoutParityFixtureSchema>;

const MAX_OVERALL_ROUNDING_DELTA_CENTS = 600;
const MAX_STATE_NON_TAXABLE_INCOME_DELTA_CENTS = 150;

function collectHoldoutJsonPaths(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const fullPath = join(directory, entry.name);
      return entry.isDirectory() ? collectHoldoutJsonPaths(fullPath) : entry.isFile() && entry.name.endsWith(".json") ? [fullPath] : [];
    })
    .sort();
}

function readExpectedField(result: ReturnType<typeof calculateReturn>, path: string): unknown {
  const parts = path.split(".");
  const section = parts[0];
  let cursor: unknown;
  let offset = 1;
  if (section === "stateReturns") {
    cursor = result.stateReturns?.find((entry) => entry.code === parts[1]);
    offset = 2;
  } else if (section === "federal" || section === "state") {
    cursor = Reflect.get(result, section);
  } else if (section && result.state.code.toLowerCase() === section) {
    cursor = result.state;
  } else if (section) {
    cursor = Reflect.get(result, section);
  }
  for (let i = offset; i < parts.length; i += 1) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = Reflect.get(cursor, parts[i]!);
  }
  return cursor;
}

const fixturePaths = collectHoldoutJsonPaths(join(process.cwd(), "tests/fixtures/holdout"));
const fixtures: HoldoutParityFixture[] = fixturePaths.flatMap((file) =>
  z
    .array(holdoutParityFixtureSchema)
    .min(1)
    .parse(JSON.parse(readFileSync(file, "utf8"))),
);

describe("holdout cents vs wholeDollar rounding parity", () => {
  it("loads checked-in publication holdout fixtures across all supported tax years", () => {
    const years = [...new Set(fixtures.map((item) => item.taxYear))].sort((a, b) => a - b);
    expect(fixtures.length).toBeGreaterThanOrEqual(180);
    expect(years).toEqual([2022, 2023, 2024, 2025, 2026]);
  });

  it("maintains zero invariants, deterministic integer cents, and bounded divergence across all fixtures", () => {
    const failures: string[] = [];

    for (const fixture of fixtures) {
      const wholeResult = calculateReturn({ ...fixture.input, roundingMode: "wholeDollar" });
      const centsFirst = calculateReturn({ ...fixture.input, roundingMode: "cents" });
      const centsSecond = calculateReturn({ ...fixture.input, roundingMode: "cents" });

      if (wholeResult.federal.roundingMode !== "wholeDollar") {
        failures.push(`${fixture.id}: wholeDollar run reported roundingMode=${wholeResult.federal.roundingMode}`);
      }
      if (centsFirst.federal.roundingMode !== "cents") {
        failures.push(`${fixture.id}: cents run reported roundingMode=${centsFirst.federal.roundingMode}`);
      }
      if (wholeResult.invariants.length > 0) {
        failures.push(`${fixture.id}: wholeDollar invariants=${JSON.stringify(wholeResult.invariants)}`);
      }
      if (centsFirst.invariants.length > 0) {
        failures.push(`${fixture.id}: cents invariants=${JSON.stringify(centsFirst.invariants)}`);
      }
      if (centsSecond.invariants.length > 0) {
        failures.push(`${fixture.id}: repeated cents invariants=${JSON.stringify(centsSecond.invariants)}`);
      }

      for (const path of Object.keys(fixture.expected)) {
        const wholeValue = readExpectedField(wholeResult, path);
        const centsValue = readExpectedField(centsFirst, path);
        const repeatValue = readExpectedField(centsSecond, path);

        if (typeof wholeValue !== "number" || !Number.isSafeInteger(wholeValue)) {
          failures.push(`${fixture.id} ${path}: wholeDollar value not safe integer (${String(wholeValue)})`);
          continue;
        }
        if (typeof centsValue !== "number" || !Number.isSafeInteger(centsValue)) {
          failures.push(`${fixture.id} ${path}: cents value not safe integer (${String(centsValue)})`);
          continue;
        }
        if (centsValue !== repeatValue) {
          failures.push(`${fixture.id} ${path}: non-deterministic cents output (${centsValue} vs ${String(repeatValue)})`);
        }
        if (wholeValue % 100 !== 0) {
          failures.push(`${fixture.id} ${path}: wholeDollar value not dollar-aligned (${wholeValue})`);
        }

        const delta = Math.abs(centsValue - wholeValue);
        const isStateField = !path.startsWith("federal.");
        const fieldBound =
          isStateField && !path.endsWith(".taxableIncomeCents")
            ? MAX_STATE_NON_TAXABLE_INCOME_DELTA_CENTS
            : MAX_OVERALL_ROUNDING_DELTA_CENTS;

        if (delta > fieldBound) {
          failures.push(
            `${fixture.id} ${path}: rounding delta ${delta} exceeds bound ${fieldBound} (whole=${wholeValue}, cents=${centsValue})`,
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it("reproduces the IRS $50 tax-table bracket bound explicitly on federal-tax-deducting state fixtures", () => {
    const orFixture = fixtures.find((item) => item.id === "or-or40-2025");
    if (!orFixture) throw new Error("missing holdout fixture or-or40-2025");
    const whole = calculateReturn({ ...orFixture.input, roundingMode: "wholeDollar" });
    const cents = calculateReturn({ ...orFixture.input, roundingMode: "cents" });

    expect(whole.federal.taxableIncomeCents).toBe(cents.federal.taxableIncomeCents);
    expect(Math.abs(cents.federal.incomeTaxCents - whole.federal.incomeTaxCents)).toBeLessThanOrEqual(MAX_OVERALL_ROUNDING_DELTA_CENTS);
    expect(cents.state.taxableIncomeCents - whole.state.taxableIncomeCents).toBe(
      whole.federal.incomeTaxCents - cents.federal.incomeTaxCents,
    );
  });
});
