import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const TAXABLE_CODES = ["IRC125S/NYC_125_TAXABLE", "IRC125/NYC_125_TAXABLE", "ny 125/NYC_125_TAXABLE", "ny 414"] as const;
const EXCLUDED_CODES = ["IRC125/NYC_125_NOT_TAXABLE", "NYC_125_NONTAXABLE", "125", "IRC125"] as const;

function nyInput(box14Items: { code: string; amountCents: number }[], box14NyPretaxCents?: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "E",
        box1WagesCents: d(50_000),
        box2FedWithheldCents: 0,
        box14Items,
        ...(box14NyPretaxCents !== undefined ? { box14NyPretaxCents } : {}),
      },
    ],
  };
}

function nyLine(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? -1;
}

function hasGeneric125Warning(result: ReturnType<typeof calculateReturn>): boolean {
  return [...result.warnings, ...result.state.warnings].some((warning) => warning.code === "NY_BOX14_GENERIC_125_REVIEW");
}

type Row = Record<string, unknown>;

function nativeW2PretaxCents(code: string, amount: string): number {
  const wire: Row = {
    payerOrEmployerName: "Employer",
    employeeName: "Madison M Gray",
    box1Wages: "50000.00",
    box2FedWithheld: "4000.00",
    box14Items: [{ code, amount }],
  };
  const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", w2s: [wire] });
  const { page } = normalizePageToCents(parsed);
  const batches = nativePageRecords(page, "native-ny-box14", undefined);
  const batch = batches.find((candidate) => candidate.kind === "w2");
  const records = (batch?.records ?? []) as Array<Record<string, unknown>>;
  const record = records[0];
  return (record?.box14NyPretaxCents as number | undefined) ?? 0;
}

describe("New York W-2 Box 14 pretax additions", () => {
  it("adds composite taxable Box 14 codes to NY AGI at $0 cost from stored box14Items", () => {
    for (const code of TAXABLE_CODES) {
      const result = calculateReturn(nyInput([{ code, amountCents: d(10_000) }], 0));
      expect(nyLine(result, "33")).toBe(d(60_000));
      expect(hasGeneric125Warning(result)).toBe(false);
    }
  });

  it("excludes NOT_TAXABLE composites and generic 125 codes, warning only for generic 125", () => {
    for (const code of EXCLUDED_CODES) {
      const result = calculateReturn(nyInput([{ code, amountCents: d(10_000) }], 0));
      expect(nyLine(result, "33")).toBe(d(50_000));
    }
    for (const code of ["125", "IRC125"]) {
      const result = calculateReturn(nyInput([{ code, amountCents: d(10_000) }], 0));
      expect(hasGeneric125Warning(result)).toBe(true);
    }
    for (const code of ["IRC125/NYC_125_NOT_TAXABLE", "NYC_125_NONTAXABLE"]) {
      const result = calculateReturn(nyInput([{ code, amountCents: d(10_000) }], 0));
      expect(hasGeneric125Warning(result)).toBe(false);
    }
  });

  it("falls back to box14NyPretaxCents only when box14Items are absent and never double-counts", () => {
    expect(nyLine(calculateReturn(nyInput([], d(10_000))), "33")).toBe(d(60_000));
    expect(nyLine(calculateReturn(nyInput([{ code: "IRC125/NYC_125_TAXABLE", amountCents: d(10_000) }], d(10_000))), "33")).toBe(d(60_000));
    expect(nyLine(calculateReturn(nyInput([{ code: "IRC125", amountCents: d(10_000) }], d(10_000))), "33")).toBe(d(50_000));
  });

  it("maps composite, excluded, and generic codes identically in native W-2 records", () => {
    for (const code of TAXABLE_CODES) expect(nativeW2PretaxCents(code, "10000.00")).toBe(d(10_000));
    for (const code of EXCLUDED_CODES) expect(nativeW2PretaxCents(code, "10000.00")).toBe(0);
  });

  it("adds an amount exactly when the generated Box 14 code is a taxable composite", () => {
    const allCodes = [...TAXABLE_CODES, ...EXCLUDED_CODES];
    runProperty({
      name: "NY Box14 composite classification",
      runs: 60,
      baseSeed: 0x4e59_0014,
      generate: (rng) => ({ code: rng.pick([...allCodes]), amountDollars: rng.int(1, 20_000) }),
      check: ({ code, amountDollars }) => {
        const result = calculateReturn(nyInput([{ code, amountCents: d(amountDollars) }]));
        const expectedAgi = (TAXABLE_CODES as readonly string[]).includes(code) ? d(50_000) + d(amountDollars) : d(50_000);
        expect(nyLine(result, "33")).toBe(expectedAgi);
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
