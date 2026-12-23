import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

interface ParsedWireRecord {
  type: string;
  code: number;
  line: number;
  amounts: string[];
  payer: string;
}

function parseWireRecords(txf: string): ParsedWireRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const records: ParsedWireRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let type = "";
    let code = 0;
    let line = 0;
    let payer = "";
    const amounts: string[] = [];
    for (const raw of trimmed.split("\r\n")) {
      if (raw.startsWith("T")) type = raw.slice(1);
      else if (raw.startsWith("N")) code = Number(raw.slice(1));
      else if (raw.startsWith("L")) line = Number(raw.slice(1));
      else if (raw.startsWith("$")) amounts.push(raw.slice(1));
      else if (raw.startsWith("P")) payer = raw.slice(1);
    }
    records.push({ type, code, line, amounts, payer });
  }
  return records;
}

function oracleFormatCents(cents: number): string {
  const abs = BigInt(Math.abs(cents));
  const dollars = abs / 100n;
  const rem = String(abs % 100n).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${dollars}.${rem}`;
}

function issueCodes(run: () => void): string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ExportReconciliationError) return error.issues.map((issue) => issue.code);
    throw error;
  }
  return [];
}

describe("TXF export and filing plan for 1099-INT Box 6 and 1099-DIV Boxes 2b/2d", () => {
  it("property: emits N641 (negative), N645 (positive), and N644 (positive) across 2022-2026 and round-trips cleanly", () => {
    runProperty({
      name: "TXF 1099-INT box 6 and 1099-DIV boxes 2b/2d export and round-trip",
      runs: 100,
      baseSeed: 0x6410_2b2d,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const intInterest = rng.cents(0, 50_000);
        const intForeignTax = rng.cents(1, 5_000);
        const divOrd = rng.cents(0, 50_000);
        const divCapDist = rng.cents(0, 20_000);
        const unrecap1250 = rng.cents(1, 10_000);
        const collectibles28 = rng.cents(1, 10_000);
        return {
          taxYear,
          intInterest,
          intForeignTax,
          divOrd,
          divCapDist: Math.max(divCapDist, unrecap1250 + collectibles28),
          unrecap1250,
          collectibles28,
        };
      },
      check: ({ taxYear, intInterest, intForeignTax, divOrd, divCapDist, unrecap1250, collectibles28 }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          form1099Ints: [
            { id: "int-foreign", payer: "Global Bank", box1InterestCents: intInterest, box6ForeignTaxPaidCents: intForeignTax },
          ],
          form1099Divs: [
            {
              id: "div-gains",
              payer: "Specialty Fund",
              box1aOrdinaryDividendsCents: divOrd,
              box2aCapitalGainDistCents: divCapDist,
              box2bUnrecap1250GainCents: unrecap1250,
              box2dCollectiblesGainCents: collectibles28,
            },
          ],
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseWireRecords(txf);

        expect(records.filter((r) => r.code === 641)).toEqual([
          { type: "S", code: 641, line: 1, amounts: [oracleFormatCents(-intForeignTax)], payer: "Global Bank" },
        ]);
        expect(records.filter((r) => r.code === 645)).toEqual([
          { type: "S", code: 645, line: 1, amounts: [oracleFormatCents(unrecap1250)], payer: "Specialty Fund" },
        ]);
        expect(records.filter((r) => r.code === 644)).toEqual([
          { type: "S", code: 644, line: 1, amounts: [oracleFormatCents(collectibles28)], payer: "Specialty Fund" },
        ]);

        const parsed = parseTxf(txf, { exportVerification: true });
        expect(parsed.warnings).toEqual([]);
        expect(parsed.form1099Ints).toMatchObject([{ payer: "Global Bank", box6ForeignTaxPaidCents: intForeignTax }]);
        expect(parsed.form1099Divs).toMatchObject([
          { payer: "Specialty Fund", box2bUnrecap1250GainCents: unrecap1250, box2dCollectiblesGainCents: collectibles28 },
        ]);

        const plan = buildFilingPlan(input, result);
        const interestSection = plan.sections.find((s) => s.id === "interest");
        expect(interestSection?.present).toBe(true);
        expect(interestSection?.items).toContainEqual({
          label: "1099-INT #1 Box 6 Foreign tax paid",
          amountCents: intForeignTax,
          amountUsd: (intForeignTax / 100).toLocaleString("en-US", { style: "currency", currency: "USD" }),
        });
      },
    });
  });

  it("property: omits N641, N645, N644 and filing-plan Box 6 when zero or undefined", () => {
    runProperty({
      name: "TXF omission of zero or undefined 1099-INT box 6 and 1099-DIV boxes 2b/2d",
      runs: 60,
      baseSeed: 0x6410_0000,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        intBox6: rng.pick([undefined, 0] as const),
        divBox2b: rng.pick([undefined, 0] as const),
        divBox2d: rng.pick([undefined, 0] as const),
        intBox1: rng.cents(0, 10_000),
        divBox1a: rng.cents(0, 10_000),
      }),
      check: ({ taxYear, intBox6, divBox2b, divBox2d, intBox1, divBox1a }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          form1099Ints: [{ id: "i", payer: "Plain Bank", box1InterestCents: intBox1, box6ForeignTaxPaidCents: intBox6 }],
          form1099Divs: [
            {
              id: "d",
              payer: "Plain Fund",
              box1aOrdinaryDividendsCents: divBox1a,
              box2bUnrecap1250GainCents: divBox2b,
              box2dCollectiblesGainCents: divBox2d,
            },
          ],
        });
        const result = calculateReturn(input);
        const records = parseWireRecords(exportTxf(input, result));
        expect(records.filter((r) => r.code === 641 || r.code === 645 || r.code === 644)).toEqual([]);

        const plan = buildFilingPlan(input, result);
        const interestSection = plan.sections.find((s) => s.id === "interest");
        expect(interestSection?.items.some((item) => item.label.includes("Box 6"))).toBe(false);

        const coverage = describeTxfCoverage(input, result);
        expect(coverage.categories.includes("form_1099_int")).toBe(intBox1 !== 0);
        expect(coverage.categories.includes("form_1099_div")).toBe(divBox1a !== 0);
      },
    });
  });

  it("property: respects spouse attribution for N641, N645, N644 and filing-plan Box 6", () => {
    runProperty({
      name: "spouse attribution for 1099-INT box 6 and 1099-DIV boxes 2b/2d",
      runs: 40,
      baseSeed: 0x6410_5a00,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
        intForeignTax: rng.cents(1, 2_500),
        unrecap1250: rng.cents(1, 5_000),
        collectibles28: rng.cents(1, 5_000),
      }),
      check: ({ taxYear, filingStatus, intForeignTax, unrecap1250, collectibles28 }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          form1099Ints: [{ id: "si", owner: "spouse", payer: "Spouse Bank", box1InterestCents: 0, box6ForeignTaxPaidCents: intForeignTax }],
          form1099Divs: [
            {
              id: "sd",
              owner: "spouse",
              payer: "Spouse Fund",
              box1aOrdinaryDividendsCents: 0,
              box2aCapitalGainDistCents: unrecap1250 + collectibles28,
              box2bUnrecap1250GainCents: unrecap1250,
              box2dCollectiblesGainCents: collectibles28,
            },
          ],
        });
        const result = calculateReturn(input);
        const includeSpouse = filingStatus === "mfj";
        const records = parseWireRecords(exportTxf(input, result));
        expect(records.filter((r) => r.code === 641)).toHaveLength(includeSpouse ? 1 : 0);
        expect(records.filter((r) => r.code === 645)).toHaveLength(includeSpouse ? 1 : 0);
        expect(records.filter((r) => r.code === 644)).toHaveLength(includeSpouse ? 1 : 0);

        const coverage = describeTxfCoverage(input, result);
        expect(coverage.categories.includes("form_1099_int")).toBe(includeSpouse);
        expect(coverage.categories.includes("form_1099_div")).toBe(includeSpouse);

        const plan = buildFilingPlan(input, result);
        const interestSection = plan.sections.find((s) => s.id === "interest");
        expect(interestSection?.items.some((item) => item.label.includes("Box 6 Foreign tax paid"))).toBe(includeSpouse);
      },
    });
  });

  it("property: reconciliation rejects a one-cent change or a dropped N641, N645, or N644 record", () => {
    runProperty({
      name: "TXF reconciliation detects tampered 1099-INT box 6 and 1099-DIV boxes 2b/2d",
      runs: 40,
      baseSeed: 0x6410_bad0,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        foreignTax: rng.cents(1, 2_500),
        unrecap1250: rng.cents(1, 5_000),
        collectibles28: rng.cents(1, 5_000),
      }),
      check: ({ taxYear, foreignTax, unrecap1250, collectibles28 }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 0, box6ForeignTaxPaidCents: foreignTax }],
          form1099Divs: [
            {
              id: "d",
              payer: "Fund",
              box1aOrdinaryDividendsCents: 0,
              box2aCapitalGainDistCents: unrecap1250 + collectibles28,
              box2bUnrecap1250GainCents: unrecap1250,
              box2dCollectiblesGainCents: collectibles28,
            },
          ],
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const cases = [
          { code: 641, issue: "int_foreign_tax_paid_mismatch", cents: -foreignTax },
          { code: 645, issue: "unrecap_1250_gain_mismatch", cents: unrecap1250 },
          { code: 644, issue: "collectibles_gain_mismatch", cents: collectibles28 },
        ];
        for (const { code, issue, cents } of cases) {
          const head = `TS\r\nN${code}\r\nL1\r\n`;
          const shifted = txf.replace(`${head}$${oracleFormatCents(cents)}\r\n`, `${head}$${oracleFormatCents(cents + 1)}\r\n`);
          const payer = code === 641 ? "Bank" : "Fund";
          const dropped = txf.replace(`${head}$${oracleFormatCents(cents)}\r\nP${payer}\r\n^`, "");
          expect(shifted).not.toBe(txf);
          expect(dropped).not.toBe(txf);
          expect(issueCodes(() => reconcileTxfExport(input, result, shifted))).toEqual([issue]);
          expect(issueCodes(() => reconcileTxfExport(input, result, dropped))).toEqual([issue]);
        }
      },
    });
  });
});
