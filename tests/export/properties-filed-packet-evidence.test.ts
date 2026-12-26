import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { containsUnmaskedTin } from "../../src/redaction/tax-ids.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  comparablePacketLines,
  confirmedPacketLines,
  DeferredWashLotExtractSchema,
  FiledLineEvidenceSchema,
  FiledPacketDraftSchema,
  FiledPacketSchema,
  PriorYearCarryoverExtractSchema,
  secondOpinion,
} from "../../src/tax/index.js";

const digit = fc.integer({ min: 0, max: 9 }).map(String);
const digits = (n: number) => fc.array(digit, { minLength: n, maxLength: n }).map((d) => d.join(""));
const word = fc.stringMatching(/^[A-Za-z]{1,10}$/);
const ssnLike = fc
  .tuple(digits(3), digits(2), digits(4), fc.constantFrom("-", " ", "", ".", " - "))
  .map(([a, b, c, sep]) => `${a}${sep}${b}${sep}${c}`);
const einLike = fc.tuple(digits(2), digits(7), fc.constantFrom("-", ".", " - ")).map(([a, b, sep]) => `${a}${sep}${b}`);
const evidence = (printedLabel: string) => ({ page: 1, printedLabel, legibility: "clear" });

describe("filed line evidence", () => {
  it("rejects every label the redaction detector flags as an unmasked taxpayer ID", () => {
    fc.assert(
      fc.property(word, fc.oneof(ssnLike, einLike), word, (before, tin, after) => {
        const label = `${before} ${tin} ${after}`;
        expect(containsUnmaskedTin(label)).toBe(true);
        expect(FiledLineEvidenceSchema.safeParse(evidence(label)).success).toBe(false);
        const draft = { lines: [{ form: "Schedule B", line: "4", amountCents: 1, evidence: evidence(label) }], warnings: [] };
        expect(FiledPacketDraftSchema.safeParse(draft).success).toBe(false);
        expect(FiledPacketDraftSchema.safeParse({ lines: [], warnings: [label] }).success).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it("keeps ordinary printed labels and their page evidence unchanged", () => {
    const label = fc
      .array(fc.oneof(word, fc.integer({ min: 0, max: 9999 }).map(String)), { minLength: 1, maxLength: 6 })
      .map((parts) => parts.join(" x "));
    fc.assert(
      fc.property(label, fc.integer({ min: 1, max: 500 }), fc.constantFrom("clear", "degraded"), (printedLabel, page, legibility) => {
        if (printedLabel.length > 160 || containsUnmaskedTin(printedLabel)) return;
        const parsed = FiledLineEvidenceSchema.parse({ page, printedLabel, legibility, sourceKind: "local_mcp" });
        expect(parsed).toEqual({ page, printedLabel, legibility, sourceKind: "local_mcp" });
      }),
    );
  });

  it("rejects pages, labels and legibility values outside the contract", () => {
    for (const bad of [
      { page: 0, printedLabel: "Line 7", legibility: "clear" },
      { page: 501, printedLabel: "Line 7", legibility: "clear" },
      { page: 1.5, printedLabel: "Line 7", legibility: "clear" },
      { page: 1, printedLabel: "   ", legibility: "clear" },
      { page: 1, printedLabel: "x".repeat(161), legibility: "clear" },
      { page: 1, printedLabel: "Line 7", legibility: "illegible" },
      { page: 1, printedLabel: "Line 7", legibility: "clear", amountCents: 5 },
    ])
      expect(FiledLineEvidenceSchema.safeParse(bad).success).toBe(false);
  });
});

const carryoverField = {
  shortTermLossCarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  longTermLossCarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  passiveLossCarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  nolPre2018CarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  nolPost2017CarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  amtCreditCarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  qbiLossCarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  qbiSstbLossCarryforwardCents: fc.integer({ min: 0, max: 1e12 }),
  primaryIraBasisCents: fc.integer({ min: 0, max: 1e12 }),
  spouseIraBasisCents: fc.integer({ min: 0, max: 1e12 }),
};

describe("prior-year carryover extract", () => {
  it("never fills an omitted carryover with zero", () => {
    fc.assert(
      fc.property(fc.record(carryoverField, { requiredKeys: [] }), fc.option(fc.integer({ min: -1e10, max: 1e10 })), (fields, agi) => {
        const extract = agi === null ? fields : { ...fields, safeHarbor: { priorYearAgiCents: agi } };
        const parsed = PriorYearCarryoverExtractSchema.parse(extract);
        expect(Object.keys(parsed).sort()).toEqual(Object.keys(extract).sort());
        expect(parsed).toEqual(extract);
        if (agi !== null) expect(Object.keys(parsed.safeHarbor ?? {})).toEqual(["priorYearAgiCents"]);
        const draft = FiledPacketDraftSchema.parse({ lines: [], warnings: [], carryovers: extract });
        expect(draft.carryovers).toEqual(extract);
        expect(draft.lines).toEqual([]);
        expect(draft.confirmed).toBe(false);
      }),
    );
  });

  it("accepts only non-negative safe integer cents and rejects coercible look-alikes", () => {
    const bad = fc.oneof(
      fc.double({ noInteger: true, noNaN: true }),
      fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, -1),
      fc.integer({ min: 1, max: 1e9 }).map(String),
      fc.integer({ max: -1 }),
    );
    fc.assert(
      fc.property(fc.constantFrom(...Object.keys(carryoverField)), bad, (key, value) => {
        expect(PriorYearCarryoverExtractSchema.safeParse({ [key]: value }).success).toBe(false);
      }),
    );
    expect(PriorYearCarryoverExtractSchema.safeParse({ safeHarbor: { priorYearAgiCents: -5 } }).success).toBe(true);
    expect(PriorYearCarryoverExtractSchema.safeParse({ safeHarbor: { priorYearTaxCents: -5 } }).success).toBe(false);
    expect(PriorYearCarryoverExtractSchema.safeParse({ unknownCarryCents: 5 }).success).toBe(false);
  });

  it("requires dated wash lots and dated credit and charity vintages", () => {
    const lot = {
      acquisitionId: "buy",
      lossLotId: "loss",
      securityKey: "XYZ",
      microShares: 1_000_000,
      basisAdjustmentCents: 500,
      tackedAcquiredDate: "2024-03-01",
    };
    expect(DeferredWashLotExtractSchema.parse(lot)).toEqual(lot);
    expect(DeferredWashLotExtractSchema.safeParse({ ...lot, tackedAcquiredDate: "03/01/2024" }).success).toBe(false);
    expect(DeferredWashLotExtractSchema.safeParse({ ...lot, microShares: 0 }).success).toBe(false);
    const vintage = { basket: "passive", originYear: 2020, amountCents: 1 };
    expect(PriorYearCarryoverExtractSchema.safeParse({ foreignTaxCreditVintages: [vintage] }).success).toBe(true);
    expect(PriorYearCarryoverExtractSchema.safeParse({ foreignTaxCreditVintages: [{ ...vintage, originYear: undefined }] }).success).toBe(
      false,
    );
    expect(PriorYearCarryoverExtractSchema.safeParse({ charitableVintages: [{ kind: "cash", amountCents: 1 }] }).success).toBe(false);
  });
});

function household(interestCents: number) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "cents",
    form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: interestCents }],
  });
}

describe("evidence passthrough into Second Opinion", () => {
  it("carries each line's evidence to its row without changing any comparison", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.array(fc.integer({ min: -1000, max: 1000 }), { minLength: 1, maxLength: 8 }),
        (interest, deltas) => {
          const input = household(interest);
          const result = calculateReturn(input);
          const projected = comparablePacketLines(input, result);
          const lines = deltas.map((delta, i) => {
            const base = projected[i % projected.length];
            if (!base) throw new Error("no projected line");
            return { ...base, amountCents: base.amountCents + delta };
          });
          const withEvidence = lines.map((row, i) => ({
            ...row,
            evidence: { page: i + 1, printedLabel: `Line ${row.line}`, legibility: "clear" },
          }));
          const plain = secondOpinion(input, result, FiledPacketSchema.parse({ taxYear: 2025, lines }), calculateReturn);
          const cited = secondOpinion(input, result, FiledPacketSchema.parse({ taxYear: 2025, lines: withEvidence }), calculateReturn);
          expect(cited.coverage).toBe("supplied_lines_only");
          expect(cited.rows.map(({ evidence: _e, ...row }) => row)).toEqual(plain.rows);
          expect({ ...cited, rows: [] }).toEqual({ ...plain, rows: [] });
          for (const row of cited.rows) expect(row.evidence).toEqual(withEvidence[row.index]?.evidence);
          expect(plain.rows.every((row) => !("evidence" in row))).toBe(true);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("refuses unconfirmed or empty drafts before any comparison", () => {
    const line = { form: "Schedule B", line: "4", amountCents: 100, evidence: evidence("Taxable interest") };
    expect(confirmedPacketLines(FiledPacketDraftSchema.parse({ lines: [line], warnings: [] })).ok).toBe(false);
    expect(confirmedPacketLines(FiledPacketDraftSchema.parse({ confirmed: true, lines: [], warnings: [] })).ok).toBe(false);
    const ready = confirmedPacketLines(FiledPacketDraftSchema.parse({ confirmed: true, taxYear: 2025, lines: [line], warnings: [] }));
    expect(ready).toEqual({ ok: true, taxYear: 2025, lines: [line] });
    expect(FiledPacketDraftSchema.safeParse({ lines: [{ ...line, evidence: undefined }], warnings: [] }).success).toBe(false);
    expect(FiledPacketDraftSchema.safeParse({ lines: [{ ...line, form: "State" }], warnings: [] }).success).toBe(false);
  });
});
