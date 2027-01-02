import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall, MCP_TOOLS } from "../../src/mcp/core/tools.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function textOf(args: Json): string {
  const result = dispatchToolCall("taxharness_template", args);
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== "text") throw new Error("expected a text block");
  return block.text;
}

const payload = (args: Json): Json => record(JSON.parse(textOf(args)));
const bytes = (value: unknown): number => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));

const ALL_FIELDS = (payload({ fields: ["*"] }).availableFields as string[]).slice();

function enumMembers(node: Json, defs: Json): unknown[] {
  if (typeof node.$ref === "string") return enumMembers(record(defs[node.$ref.replace("#/$defs/", "")]), defs);
  if (Array.isArray(node.anyOf)) return node.anyOf.flatMap((branch) => enumMembers(record(branch), defs));
  if (!Array.isArray(node.enum)) throw new Error("shared definition is not an enum");
  return node.enum;
}

function expand(value: unknown, defs: Json): unknown {
  if (Array.isArray(value)) return value.map((item) => expand(item, defs));
  if (typeof value !== "object" || value === null) return value;
  const node = record(value);
  const { $ref, ...rest } = node;
  const source = typeof $ref === "string" ? { ...rest, enum: enumMembers({ $ref }, defs) } : node;
  return Object.fromEntries(Object.entries(source).map(([key, child]) => [key, expand(child, defs)]));
}

function withoutImplied(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutImplied);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, child]) =>
          !(key === "minimum" && child === Number.MIN_SAFE_INTEGER) &&
          !(key === "maximum" && child === Number.MAX_SAFE_INTEGER) &&
          !(key === "additionalProperties" && child === false),
      )
      .map(([key, child]) => [key, withoutImplied(child)]),
  );
}

function asSets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asSets);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, key === "enum" && Array.isArray(child) ? [...child].sort() : asSets(child)]),
  );
}

function inlineEnums(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(inlineEnums);
  if (typeof value !== "object" || value === null) return [];
  const node = record(value);
  const own = Array.isArray(node.enum) && node.enum.includes("AK") && node.enum.includes("WY") ? [JSON.stringify(node.enum)] : [];
  return [...own, ...Object.values(node).flatMap(inlineEnums)];
}

function expectLossless(fields: string[]): void {
  const compact = payload({ fields, detail: "full" });
  const raw = payload({ fields, raw: true });
  expect(asSets(expand(compact.fieldSchemas, record(compact.$defs)))).toEqual(asSets(withoutImplied(raw.fieldSchemas)));
  expect(inlineEnums([compact.$defs ?? {}, compact.fieldSchemas]).length).toBeLessThanOrEqual(1);
}

describe("taxharness_template compact field schemas", () => {
  it("preserves every property, constraint and enum value set of the raw schema", () => {
    for (let start = 0; start < ALL_FIELDS.length; start += 50) expectLossless(ALL_FIELDS.slice(start, start + 50));
    fc.assert(
      fc.property(fc.shuffledSubarray(ALL_FIELDS, { minLength: 1, maxLength: 12 }), (fields) => expectLossless(fields)),
      { numRuns: 60 },
    );
  });

  it("hoists the shared state enum into $defs when k1s and state are selected together", () => {
    for (const fields of [
      ["k1s", "state"],
      ["state", "k1s"],
    ]) {
      expectLossless(fields);
      const compact = payload({ fields });
      const defs = record(compact.$defs);
      expect(inlineEnums([compact.fieldSchemas]).length).toBe(0);
      expect(inlineEnums([defs]).length).toBe(1);
    }
  });

  it("omits safe-integer noise while keeping domain bounds in full detail", () => {
    const text = textOf({ fields: ["w2s", "scheduleCBusinesses", "seRetirement"], detail: "full" });
    expect(text).not.toContain(String(Number.MAX_SAFE_INTEGER));
    expect(text).not.toContain('"additionalProperties":false');
    expect(text).toContain('"minimum":0');
    expect(text).toContain('"maxLength":500');
    const compact = textOf({ fields: ["w2s", "scheduleCBusinesses", "seRetirement"] });
    expect(compact).not.toContain("W-2 records. Every amount is integer cents");
    expect(compact).not.toContain('"default":');
    expect(compact).toContain('"box1WagesCents":{"type":"integer"}');
  });

  it("shrinks multi-field responses", () => {
    const saved = (fields: string[]) => 1 - bytes(textOf({ fields })) / bytes(textOf({ fields, raw: true }));
    expect(saved(["form8958", "form2210", "scheduleK1s"])).toBeGreaterThanOrEqual(0.2);
    expect(saved(["w2s", "scheduleCBusinesses", "form1099Necs", "federalDependentCredits", "seRetirement"])).toBeGreaterThanOrEqual(0.08);
  });

  it("omits conventions when the field list resolves to no schemas", () => {
    const listed = payload({ fields: ["*"] });
    const raw = payload({ fields: ["*"], raw: true });
    expect(listed.conventions).toBeUndefined();
    expect(bytes(listed)).toBeLessThanOrEqual(bytes(raw));
    const unknown = payload({ fields: ["notARealField"] });
    expect(unknown.conventions).toBeUndefined();
  });

  it("returns unabridged JSON Schema when raw is true", () => {
    const raw = payload({ fields: ["w2s"], raw: true });
    expect(raw.$defs).toBeUndefined();
    expect(raw.conventions).toBeUndefined();
    const wages = record(record(record(record(raw.fieldSchemas).w2s).items).properties).box1WagesCents;
    expect(record(wages)).toMatchObject({ type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
    const invalid = dispatchToolCall("taxharness_template", { fields: ["w2s"], raw: "yes" });
    expect(invalid.isError).toBe(true);
    expect(JSON.stringify(invalid.content)).toContain("raw to be a boolean");
  });

  it("keeps tools/list within its byte budgets", () => {
    expect(bytes({ tools: compactToolDefinitions(DISCOVERY_TOOLS) })).toBeLessThanOrEqual(2_200);
    expect(bytes({ tools: compactToolDefinitions(MCP_TOOLS) })).toBeLessThanOrEqual(32 * 1024);
  });
});

describe("statutory input rules in template field schemas", () => {
  it("marks every obbbDeductions overtime input as premium half only, compact or raw", () => {
    const names = ["qualifiedOvertimeCents", "primaryQualifiedOvertimeCents", "spouseQualifiedOvertimeCents"] as const;
    fc.assert(
      fc.property(fc.constantFrom(...names), fc.boolean(), (name, raw) => {
        const schemas = record(payload({ fields: ["obbbDeductions"], raw }).fieldSchemas);
        const field = record(record(record(schemas.obbbDeductions).properties)[name]);
        expect(field.description).toMatch(/FLSA overtime premium half only/);
        expect(field.description).toMatch(/not gross overtime pay/);
      }),
    );
  });
});

function collectNodeLeaves(
  node: unknown,
  path: string,
  out: Map<string, { description?: string; pattern?: string }> = new Map(),
): Map<string, { description?: string; pattern?: string }> {
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) collectNodeLeaves(node[index], `${path}[${index}]`, out);
    return out;
  }
  if (typeof node !== "object" || node === null) return out;
  const rec = record(node);
  if (typeof rec.description === "string" || typeof rec.pattern === "string") {
    out.set(path, {
      ...(typeof rec.description === "string" ? { description: rec.description } : {}),
      ...(typeof rec.pattern === "string" ? { pattern: rec.pattern } : {}),
    });
  }
  for (const [key, value] of Object.entries(rec)) {
    if (key === "properties" && typeof value === "object" && value !== null) {
      for (const [prop, child] of Object.entries(record(value))) {
        collectNodeLeaves(child, path ? `${path}.${prop}` : prop, out);
      }
      continue;
    }
    if (key === "items") {
      collectNodeLeaves(value, `${path}[]`, out);
      continue;
    }
    if (key !== "description" && key !== "pattern") {
      collectNodeLeaves(value, `${path}.${key}`, out);
    }
  }
  return out;
}

const REQUIRED_PITFALL_PATHS = [
  ".employerDependentCareBenefitsCents",
  ".federalDependentCredits.specialSituations",
  ".filingStatus",
  ".foreignPassiveIncomeCents",
  ".foreignQualifiedDividendsAndLtcgCents",
  ".form1098Es",
  ".form1099Divs[].foreignPassiveIncomeCents",
  ".form1099Divs[].foreignQualifiedDividendsAndLtcgCents",
  ".form1099Ints[].box1InterestCents",
  ".form1099Ints[].box3UsTreasuryInterestCents",
  ".form1099Rs[].rolloverCents",
  ".form1099Rs[].isRothConversion",
  ".form8606.rothConversionCents",
  ".isoBargainElementCents",
  ".mdExemptCapitalGainsCents",
  ".partYearStates",
  ".qualifyingSurvivingSpouse",
  ".scheduleA.stateAndLocalTaxesCents",
  ".scheduleA.mortgageAverageBalanceCents",
  ".scheduleA.mortgagePreDec2017AverageBalanceCents",
  ".scheduleA.mortgagePostDec2017AverageBalanceCents",
  ".spouseForm8606.rothConversionCents",
  ".studentLoanInterest",
  ".studentLoanInterest.interestPaidCents",
  ".w2s[].box10DependentCareBenefitsCents",
  ".w2s[].qualifiedOvertimeCents",
] as const;

describe("pitfall warnings and compact regex patterns in default compact mode", () => {
  it("retains every raw pattern constraint including leap-year calendar validation for ISO date fields", () => {
    const rawLeaves = new Map<string, { description?: string; pattern?: string }>();
    const compactLeaves = new Map<string, { description?: string; pattern?: string }>();
    const fullLeaves = new Map<string, { description?: string; pattern?: string }>();
    for (let start = 0; start < ALL_FIELDS.length; start += 50) {
      const batch = ALL_FIELDS.slice(start, start + 50);
      collectNodeLeaves(payload({ fields: batch, raw: true }).fieldSchemas, "", rawLeaves);
      collectNodeLeaves(payload({ fields: batch }).fieldSchemas, "", compactLeaves);
      collectNodeLeaves(payload({ fields: batch, detail: "full" }).fieldSchemas, "", fullLeaves);
    }

    const patternPaths = [...rawLeaves.entries()].filter(([, leaf]) => typeof leaf.pattern === "string");
    expect(patternPaths.length).toBeGreaterThanOrEqual(16);

    const baseInput = {
      taxYear: 2025,
      filingStatus: "single" as const,
      state: "none" as const,
      roundingMode: "wholeDollar" as const,
      federalDependentCredits: { dependents: [] },
    };

    const normalizationProbes = new Map<string, { sample: string; accepts: (value: string) => boolean }>([
      [
        ".obbbDeductions.qualifyingVehicleVin",
        {
          sample: "  1ftfw1e50mfa00001  ",
          accepts: (vin) => TaxReturnInputSchema.safeParse({ ...baseInput, obbbDeductions: { qualifyingVehicleVin: vin } }).success,
        },
      ],
      [
        ".capitalLots[].adjustmentCode",
        {
          sample: "  w, b  ",
          accepts: (code) =>
            TaxReturnInputSchema.safeParse({
              ...baseInput,
              capitalLots: [
                {
                  id: "lot-1",
                  source: "1099-b",
                  broker: "Broker",
                  description: "Lot",
                  term: "short",
                  proceedsCents: 1000,
                  costBasisCents: 1000,
                  adjustmentCode: code,
                },
              ],
            }).success,
        },
      ],
    ]);

    fc.assert(
      fc.property(fc.constantFrom(...patternPaths), ([path, rawLeaf]) => {
        const rawPattern = rawLeaf.pattern as string;
        const compactPattern = compactLeaves.get(path)?.pattern;
        const fullPattern = fullLeaves.get(path)?.pattern;
        expect(fullPattern, `${path} full pattern`).toBe(rawPattern);
        expect(compactPattern, `${path} compact pattern`).toBeTypeOf("string");
        if (compactPattern !== rawPattern) {
          const probe = normalizationProbes.get(path);
          if (!probe) throw new Error(`${path} differs from raw pattern without schema normalization proof`);
          expect(probe.accepts(probe.sample), `${path} schema accepts normalized sample`).toBe(true);
          expect(new RegExp(rawPattern).test(probe.sample), `${path} raw pattern rejects normalized sample`).toBe(false);
          expect(new RegExp(compactPattern as string).test(probe.sample), `${path} compact pattern accepts normalized sample`).toBe(true);
        }
      }),
      { numRuns: patternPaths.length * 2 },
    );

    const datePatternPaths = patternPaths.filter(([, leaf]) => leaf.pattern?.includes("-02-29"));
    expect(datePatternPaths.length).toBeGreaterThanOrEqual(8);
    const dateSamples = [
      "2024-02-29",
      "2000-02-29",
      "2025-01-15",
      "2025-02-29",
      "1900-02-29",
      "2025-02-30",
      "2025-04-31",
      "2025-13-01",
      "2025-00-10",
    ];
    const datePatternOf = (fields: string[], extract: (schemas: Json) => unknown): RegExp => {
      const node = record(extract(record(payload({ fields }).fieldSchemas)));
      expect(typeof node.pattern).toBe("string");
      return new RegExp(node.pattern as string);
    };
    const distributionDateRe = datePatternOf(["form1099Rs[].distributionDate"], (s) => s["form1099Rs.distributionDate"]);
    const asOfDateRe = datePatternOf(["form2210.penaltyTiming.asOfDate"], (s) => s["form2210.penaltyTiming.asOfDate"]);
    fc.assert(
      fc.property(fc.constantFrom(...dateSamples), (date) => {
        const parsed = TaxReturnInputSchema.safeParse({
          ...baseInput,
          form1099Rs: [
            { id: "r-1", payer: "Plan", box1GrossDistributionCents: 1000, box2aTaxableAmountCents: 1000, distributionDate: date },
          ],
        });
        expect(distributionDateRe.test(date), `distributionDate ${date}`).toBe(parsed.success);
        expect(asOfDateRe.test(date), `asOfDate ${date}`).toBe(parsed.success);
      }),
      { numRuns: dateSamples.length * 2 },
    );
    expect(distributionDateRe.test("2024-02-29")).toBe(true);
    expect(distributionDateRe.test("2025-02-29")).toBe(false);
    expect(asOfDateRe.test("2024-02-29")).toBe(true);
    expect(asOfDateRe.test("2025-02-29")).toBe(false);
  });

  it("matches TaxReturnInputSchema acceptance on lowercase and padded normalized fields while keeping strict fields strict", () => {
    const baseInput = {
      taxYear: 2025,
      filingStatus: "single" as const,
      state: "none" as const,
      roundingMode: "wholeDollar" as const,
      federalDependentCredits: { dependents: [] },
    };
    const patternAt = (fields: string[], key: string): RegExp => {
      const node = record(record(payload({ fields }).fieldSchemas)[key]);
      expect(typeof node.pattern).toBe("string");
      return new RegExp(node.pattern as string);
    };

    const vinReNested = patternAt(["obbbDeductions.qualifyingVehicleVin"], "obbbDeductions.qualifyingVehicleVin");
    const vinReTop = new RegExp(
      String(
        record(record(record(record(payload({ fields: ["obbbDeductions"] }).fieldSchemas).obbbDeductions).properties).qualifyingVehicleVin)
          .pattern,
      ),
    );
    const vinSamples = [
      "1FTFW1E50MFA00001",
      "1ftfw1e50mfa00001",
      "  1ftfw1e50mfa00001  ",
      "1FTFW1E50MFA0000",
      "1FTFW1E50MFA000012",
      "1FTFW1E50MFA0000!",
      "",
      "   ",
    ];
    fc.assert(
      fc.property(fc.constantFrom(...vinSamples), (vin) => {
        const parsed = TaxReturnInputSchema.safeParse({ ...baseInput, obbbDeductions: { qualifyingVehicleVin: vin } });
        expect(vinReNested.test(vin), `nested VIN ${JSON.stringify(vin)}`).toBe(parsed.success);
        expect(vinReTop.test(vin), `top-level VIN ${JSON.stringify(vin)}`).toBe(parsed.success);
      }),
      { numRuns: vinSamples.length * 2 },
    );

    const codeReNested = patternAt(["capitalLots[0].adjustmentCode"], "capitalLots.adjustmentCode");
    const codeReTop = new RegExp(
      String(
        record(
          record(record(record(record(payload({ fields: ["capitalLots"] }).fieldSchemas).capitalLots).items).properties).adjustmentCode,
        ).pattern,
      ),
    );
    const codeSamples = ["B", "BW", "w,b", "  w, b  ", "w , b, d", "b,b", "123", "", " , ", "B,", ",B", "B-W"];
    fc.assert(
      fc.property(fc.constantFrom(...codeSamples), (code) => {
        const parsed = TaxReturnInputSchema.safeParse({
          ...baseInput,
          capitalLots: [
            {
              id: "lot-1",
              source: "1099-b",
              broker: "Broker",
              description: "Lot",
              term: "short",
              proceedsCents: 1000,
              costBasisCents: 1000,
              adjustmentCode: code,
            },
          ],
        });
        expect(codeReNested.test(code), `nested adjustmentCode ${JSON.stringify(code)}`).toBe(parsed.success);
        expect(codeReTop.test(code), `top-level adjustmentCode ${JSON.stringify(code)}`).toBe(parsed.success);
      }),
      { numRuns: codeSamples.length * 2 },
    );

    const countryRe = patternAt(["foreignAssets.assets[].countryCode"], "foreignAssets.assets.countryCode");
    for (const countryCode of ["US", "CA", "us", " US ", "USA", "1A"]) {
      const parsed = TaxReturnInputSchema.safeParse({
        ...baseInput,
        foreignAssets: { assets: [{ id: "fa-1", countryCode, maxValueCents: 1000 }] },
      });
      expect(countryRe.test(countryCode), `countryCode ${JSON.stringify(countryCode)}`).toBe(parsed.success);
    }

    const vinGen = fc
      .string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"), minLength: 17, maxLength: 17 })
      .chain((core) =>
        fc.tuple(fc.constantFrom("", " ", "  \t"), fc.constant(core), fc.constantFrom("", " ", "\t ")).map(([l, c, r]) => `${l}${c}${r}`),
      );
    fc.assert(
      fc.property(vinGen, (vin) => {
        const parsed = TaxReturnInputSchema.safeParse({ ...baseInput, obbbDeductions: { qualifyingVehicleVin: vin } });
        expect(vinReTop.test(vin)).toBe(parsed.success);
      }),
      { numRuns: 40 },
    );

    const codeGen = fc
      .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"), { minLength: 1, maxLength: 4 })
      .chain((letters) =>
        fc
          .tuple(
            fc.constantFrom("", " ", "  "),
            fc.array(fc.constantFrom("", ",", " ", ", ", " , "), { minLength: letters.length - 1, maxLength: letters.length - 1 }),
            fc.constantFrom("", " ", "  "),
          )
          .map(([l, seps, r]) => `${l}${letters.map((ch, i) => (i === 0 ? ch : `${seps[i - 1]}${ch}`)).join("")}${r}`),
      );
    fc.assert(
      fc.property(codeGen, (code) => {
        const parsed = TaxReturnInputSchema.safeParse({
          ...baseInput,
          capitalLots: [
            {
              id: "lot-1",
              source: "1099-b",
              broker: "Broker",
              description: "Lot",
              term: "short",
              proceedsCents: 1000,
              costBasisCents: 1000,
              adjustmentCode: code,
            },
          ],
        });
        expect(codeReTop.test(code)).toBe(parsed.success);
      }),
      { numRuns: 40 },
    );
  });

  it("retains every raw pitfall warning description while stripping generic boilerplate in default compact mode", () => {
    const rawLeaves = new Map<string, { description?: string; pattern?: string }>();
    const compactLeaves = new Map<string, { description?: string; pattern?: string }>();
    const fullLeaves = new Map<string, { description?: string; pattern?: string }>();
    for (let start = 0; start < ALL_FIELDS.length; start += 50) {
      const batch = ALL_FIELDS.slice(start, start + 50);
      collectNodeLeaves(payload({ fields: batch, raw: true }).fieldSchemas, "", rawLeaves);
      collectNodeLeaves(payload({ fields: batch }).fieldSchemas, "", compactLeaves);
      collectNodeLeaves(payload({ fields: batch, detail: "full" }).fieldSchemas, "", fullLeaves);
    }

    fc.assert(
      fc.property(fc.constantFrom(...REQUIRED_PITFALL_PATHS), (path) => {
        const rawDescription = rawLeaves.get(path)?.description;
        expect(rawDescription, `${path} raw warning`).toBeTypeOf("string");
        expect(compactLeaves.get(path)?.description, `${path} compact warning`).toBe(rawDescription);
        expect(fullLeaves.get(path)?.description, `${path} full warning`).toBe(rawDescription);
      }),
      { numRuns: REQUIRED_PITFALL_PATHS.length * 2 },
    );

    expect(compactLeaves.get(".mdExemptCapitalGainsCents")?.description).toMatch(/excluded from the 2% capital gains surtax/i);

    for (const boilerplatePath of [".w2s", ".form1099Ints", ".form1099Divs", ".hsa"]) {
      expect(rawLeaves.get(boilerplatePath)?.description).toBeTypeOf("string");
      expect(compactLeaves.get(boilerplatePath)?.description).toBeUndefined();
    }
  });
});
