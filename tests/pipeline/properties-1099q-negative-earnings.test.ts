import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ExtractedForm1099QSchema,
  FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING,
  NativePageExtractionSchema,
  normalizePageToCents,
  toEngine1099Q,
  toEngineRecords,
} from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { mapNativeInfoReturns } from "../../src/pipeline/native-pdf/native-info-return-records.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { Form1099QSchema } from "../../src/tax/core/schemas-form-1099q.js";
import { calculateReturn } from "../../src/tax/engine.js";

const BASE_ENVELOPE = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" } as const;

const W2_BASE = {
  id: "w2-1",
  owner: "primary" as const,
  employer: "Acme Corp",
  box1WagesCents: 6_000_000,
  box2FedWithheldCents: 800_000,
  box3SsWagesCents: 6_000_000,
  socialSecurityTaxWithheldCents: 372_000,
  box5MedicareWagesCents: 6_000_000,
  box6MedicareWithheldCents: 87_000,
  state: "",
  box16StateWagesCents: 0,
  box17StateWithheldCents: 0,
};

function formatDollars(cents: number, style: "minus" | "parens" | "trailing" | "unicode" = "minus"): string {
  const abs = Math.abs(cents);
  const body = `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  if (cents >= 0) return body;
  if (style === "parens") return `($${body})`;
  if (style === "trailing") return `${body}-`;
  if (style === "unicode") return `\u2212${body}`;
  return `-${body}`;
}

function readStructuredDraft(payload: unknown): {
  form1099Qs: Array<{ box1GrossDistributionCents: number; box2EarningsCents: number; box3BasisCents: number }>;
  findings: Array<{ code?: string; path?: string }>;
} {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("Expected object structuredContent");
  }
  const record = payload as Record<string, unknown>;
  const findings = Array.isArray(record.findings) ? (record.findings as Array<{ code?: string; path?: string }>) : [];
  const draft = record.draft as Record<string, unknown> | undefined;
  const form1099Qs = Array.isArray(draft?.form1099Qs)
    ? (draft.form1099Qs as Array<{ box1GrossDistributionCents: number; box2EarningsCents: number; box3BasisCents: number }>)
    : [];
  return { form1099Qs, findings };
}

describe("Form 1099-Q negative Box 2 earnings", () => {
  it("accepts signed integer cents across normalization, extraction, schema validation, and MCP submission", async () => {
    const rawPage = NativePageExtractionSchema.parse({
      ...BASE_ENVELOPE,
      form1099Qs: [
        {
          payerOrEmployerName: "State 529 Plan",
          box1GrossDistribution: "1000.00",
          box2Earnings: "-200.00",
          box3Basis: "1200.00",
          box5AccountType: "529",
        },
      ],
    });
    const normalized = normalizePageToCents(rawPage);
    expect(normalized.issues).toEqual([]);
    expect(normalized.page.form1099Qs?.[0]?.box2EarningsCents).toBe(-20_000);

    const extracted = ExtractedForm1099QSchema.parse({
      id: "q-loss",
      owner: "primary",
      payerName: "State 529 Plan",
      box1GrossDistributionCents: 100_000,
      box2EarningsCents: -20_000,
      box3BasisCents: 120_000,
      accountType: "529",
    });
    expect(extracted.box2EarningsCents).toBe(-20_000);

    const engine = Form1099QSchema.parse(toEngine1099Q(extracted));
    expect(engine.box2EarningsCents).toBe(-20_000);

    const failures: string[] = [];
    const mapped = mapNativeInfoReturns(normalized.page, "native-loss", undefined, failures);
    expect(failures).toEqual([]);
    expect(mapped[0]?.kind).toBe("1099_q");
    if (mapped[0]?.kind === "1099_q") {
      expect(mapped[0].records[0]?.box2EarningsCents).toBe(-20_000);
    }

    const mcpNative = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [
        {
          form1099Qs: [
            {
              payerOrEmployerName: "State 529 Plan",
              box1GrossDistribution: "1000.00",
              box2Earnings: "($200.00)",
              box3Basis: "1200.00",
              box5AccountType: "529",
            },
          ],
        },
      ],
    });
    expect(mcpNative.isError).toBeUndefined();
    const nativeResult = readStructuredDraft(mcpNative.structuredContent);
    expect(nativeResult.findings).toEqual([]);
    expect(nativeResult.form1099Qs).toHaveLength(1);
    expect(nativeResult.form1099Qs[0]?.box2EarningsCents).toBe(-20_000);

    const mcpEngine = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [
        {
          form1099Qs: [
            {
              id: "q-engine-loss",
              owner: "primary",
              payerName: "State 529 Plan",
              box1GrossDistributionCents: 100_000,
              box2EarningsCents: -20_000,
              box3BasisCents: 120_000,
              accountType: "529",
            },
          ],
        },
      ],
    });
    expect(mcpEngine.isError).toBeUndefined();
    const engineResult = readStructuredDraft(mcpEngine.structuredContent);
    expect(engineResult.findings).toEqual([]);
    expect(engineResult.form1099Qs).toHaveLength(1);
    expect(engineResult.form1099Qs[0]?.box2EarningsCents).toBe(-20_000);
  });

  it("still rejects negative Box 1 gross distribution and Box 3 basis", () => {
    const normalized = normalizePageToCents(
      NativePageExtractionSchema.parse({
        ...BASE_ENVELOPE,
        form1099Qs: [
          {
            payerOrEmployerName: "State 529 Plan",
            box1GrossDistribution: "-100.00",
            box2Earnings: "-200.00",
            box3Basis: "-50.00",
            box5AccountType: "529",
          },
        ],
      }),
    );
    expect(normalized.issues).toEqual([
      { path: "form1099Qs[0].box1GrossDistribution", reason: "unexpected_negative" },
      { path: "form1099Qs[0].box3Basis", reason: "unexpected_negative" },
    ]);
    expect(Form1099QSchema.safeParse({ box1GrossDistributionCents: -1, box2EarningsCents: -100, box3BasisCents: 0 }).success).toBe(false);
    expect(Form1099QSchema.safeParse({ box1GrossDistributionCents: 100, box2EarningsCents: -100, box3BasisCents: -1 }).success).toBe(false);
  });

  it("normalizes signed -0.00 Box 2 earnings to positive zero", () => {
    const normalized = normalizePageToCents(
      NativePageExtractionSchema.parse({
        ...BASE_ENVELOPE,
        form1099Qs: [
          { payerOrEmployerName: "State 529 Plan", box1GrossDistribution: "500.00", box2Earnings: "-0.00", box3Basis: "500.00" },
        ],
      }),
    );
    expect(normalized.issues).toEqual([]);
    expect(Object.is(normalized.page.form1099Qs?.[0]?.box2EarningsCents, 0)).toBe(true);
  });

  it("property: negative, zero, and positive Box 2 earnings preserve values and match independent tax oracles", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.oneof(fc.integer({ min: -5_000_000, max: -1 }), fc.constant(0), fc.integer({ min: 1, max: 5_000_000 })),
        fc.constantFrom("minus" as const, "parens" as const, "trailing" as const, "unicode" as const),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        (extraBasisCents, earningsCents, style, roundingMode) => {
          const basisCents = earningsCents < 0 ? extraBasisCents - earningsCents : extraBasisCents;
          const grossCents = basisCents + earningsCents;
          const modeBaseline = calculateReturn(
            TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode, w2s: [W2_BASE] }),
          );
          const normalized = normalizePageToCents(
            NativePageExtractionSchema.parse({
              ...BASE_ENVELOPE,
              form1099Qs: [
                {
                  payerOrEmployerName: "State 529 Plan",
                  box1GrossDistribution: formatDollars(grossCents),
                  box2Earnings: formatDollars(earningsCents, style),
                  box3Basis: formatDollars(basisCents),
                  box5AccountType: "529",
                },
              ],
            }),
          );
          expect(normalized.issues).toEqual([]);
          const row = normalized.page.form1099Qs?.[0];
          expect(row?.box2EarningsCents).toBe(earningsCents);

          const extracted = ExtractedForm1099QSchema.parse({
            id: "q-prop",
            owner: "primary",
            payerName: "State 529 Plan",
            box1GrossDistributionCents: row?.box1GrossDistributionCents ?? null,
            box2EarningsCents: row?.box2EarningsCents ?? null,
            box3BasisCents: row?.box3BasisCents ?? null,
            accountType: "529",
          });
          const warnings: string[] = [];
          const converted = toEngineRecords({ kind: "1099_q", records: [extracted] }, warnings);
          expect(converted.kind).toBe("1099_q");
          const shouldWarnReview = grossCents > 0 || earningsCents > 0;
          expect(warnings.includes(FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING)).toBe(shouldWarnReview);

          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode,
            w2s: [W2_BASE],
            form1099Qs: converted.kind === "1099_q" ? converted.records : [],
          });
          const result = calculateReturn(input);
          const q = result.federal.form1099Q;
          if (!q) throw new Error("Expected federal.form1099Q result");

          const roundExpected = (c: number): number => {
            if (roundingMode === "cents") return c;
            const mag = Math.floor((Math.abs(c) + 50) / 100) * 100;
            return c < 0 && mag > 0 ? -mag : mag;
          };
          const expectedGross = roundExpected(grossCents);
          const expectedEarnings = roundExpected(earningsCents);
          const expectedBasis = roundExpected(basisCents);

          expect(q.forms[0]?.grossDistributionCents).toBe(expectedGross);
          expect(q.forms[0]?.earningsCents).toBe(expectedEarnings);
          expect(q.forms[0]?.basisCents).toBe(expectedBasis);
          expect(result.warnings.map((w) => w.code)).not.toContain("FORM_1099Q_BOX_SUM_MISMATCH");

          if (expectedEarnings <= 0 || expectedGross === 0) {
            expect(q.totalTaxableEarningsCents).toBe(0);
            expect(q.totalAdditionalTaxCents).toBe(0);
            expect(result.federal.agiCents).toBe(modeBaseline.federal.agiCents);
            expect(result.federal.totalTaxCents).toBe(modeBaseline.federal.totalTaxCents);
          } else {
            expect(q.totalTaxableEarningsCents).toBe(expectedEarnings);
            expect(result.federal.agiCents).toBe(modeBaseline.federal.agiCents + expectedEarnings);
            const expectedPenalty =
              roundingMode === "wholeDollar"
                ? Math.floor((Math.floor(expectedEarnings / 10) + 50) / 100) * 100
                : Math.floor((expectedEarnings + 5) / 10);
            expect(q.totalAdditionalTaxCents).toBe(expectedPenalty);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("warns FORM_1099Q_BOX_SUM_MISMATCH for negative earnings when Box 2 + Box 3 differs from Box 1", () => {
    const mismatch = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        w2s: [W2_BASE],
        form1099Qs: [{ box1GrossDistributionCents: 100_000, box2EarningsCents: -20_000, box3BasisCents: 100_000 }],
      }),
    );
    expect(mismatch.warnings.map((w) => w.code)).toContain("FORM_1099Q_BOX_SUM_MISMATCH");
  });
});
