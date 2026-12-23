import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { diffNativePages, patchKeyOfDispute } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { buildPatchJudgePrompt, NATIVE_PDF_EXTRACT_SYSTEM_PROMPT } from "../../src/ai/native-pdf/native-pdf-prompts.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { crossfootBoxes } from "../../src/pipeline/crossfoot.js";
import { collectNativePageWarnings } from "../../src/pipeline/native-pdf/native-page-warnings.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { type Form1099Div, type Form1099Int, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { totalForeignPassiveIncomeCents } from "../../src/tax/foreign-tax-credit.js";
import { foreignTaxCapViolations } from "../../src/tax/guards.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";

function parseAndMapNativePage(raw: Record<string, unknown>) {
  const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...raw });
  const normalized = normalizePageToCents(parsed);
  const failures: string[] = [];
  const batches = nativePageRecords(normalized.page, "test-doc-0", undefined, "single", failures);
  const form1099Divs: Form1099Div[] = [];
  const form1099Ints: Form1099Int[] = [];
  for (const batch of batches) {
    if (batch.kind === "1099_div") form1099Divs.push(...batch.records);
    if (batch.kind === "1099_int") form1099Ints.push(...batch.records);
  }
  return { normalized, failures, form1099Divs, form1099Ints };
}

describe("native PDF and tax engine support for 1099-DIV Box 2d and 1099-INT Box 6", () => {
  it("normalizes Box 2d and Box 6, omits blank optional fields, and flags negative values", () => {
    const clean = parseAndMapNativePage({
      form1099Divs: [
        {
          payerOrEmployerName: "Brokerage One",
          box1aOrdinaryDividends: "1,000.00",
          box2aCapitalGainDistributions: "50,000.00",
          box2dCollectiblesGain: "50,000.00",
        },
      ],
      form1099Ints: [{ payerOrEmployerName: "Bank One", box1Interest: "2,500.00", box6ForeignTaxPaid: "250.00" }],
    });
    expect(clean.normalized.issues).toEqual([]);
    expect(clean.failures).toEqual([]);
    expect(clean.form1099Divs[0]?.box2dCollectiblesGainCents).toBe(5_000_000);
    expect(clean.form1099Ints[0]?.box6ForeignTaxPaidCents).toBe(25_000);

    const blank = parseAndMapNativePage({
      form1099Divs: [{ payerOrEmployerName: "Brokerage Two", box1aOrdinaryDividends: "100.00" }],
      form1099Ints: [{ payerOrEmployerName: "Bank Two", box1Interest: "100.00" }],
    });
    expect(blank.normalized.issues).toEqual([]);
    expect(blank.failures).toEqual([]);
    expect("box2dCollectiblesGainCents" in (blank.form1099Divs[0] ?? {})).toBe(false);
    expect("box6ForeignTaxPaidCents" in (blank.form1099Ints[0] ?? {})).toBe(false);

    const negative = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        form1099Divs: [{ payerOrEmployerName: "Brokerage", box2aCapitalGainDistributions: "100.00", box2dCollectiblesGain: "-10.00" }],
        form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "100.00", box6ForeignTaxPaid: "-5.00" }],
      }),
    );
    expect(negative.issues).toContainEqual({ path: "form1099Divs[0].box2dCollectiblesGain", reason: "unexpected_negative" });
    expect(negative.issues).toContainEqual({ path: "form1099Ints[0].box6ForeignTaxPaid", reason: "unexpected_negative" });
  });

  it("triggers dual-pass disputes and includes Box 2d and Box 6 in prompts and PATCH_KEY_SCHEMAS", () => {
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).toContain("box2dCollectiblesGain");
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).toContain("box6ForeignTaxPaid");

    const divA = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        form1099Divs: [{ payerOrEmployerName: "Broker", box2aCapitalGainDistributions: "50000.00", box2dCollectiblesGain: "50000.00" }],
      }),
    ).page;
    const divB = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        form1099Divs: [{ payerOrEmployerName: "Broker", box2aCapitalGainDistributions: "50000.00", box2dCollectiblesGain: "40000.00" }],
      }),
    ).page;
    const divDiffs = diffNativePages(divA, divB);
    expect(divDiffs).toEqual(["form1099Divs (printed amounts)"]);
    expect(patchKeyOfDispute(divDiffs[0] ?? "")).toBe("form1099Divs");

    const divPatchPrompt = buildPatchJudgePrompt({
      taxYear: 2025,
      pageNumber: 1,
      totalPages: 1,
      candidateA: JSON.stringify(divA),
      candidateB: JSON.stringify(divB),
      flaggedKeys: ["form1099Divs"],
      diffFields: divDiffs,
    });
    expect(divPatchPrompt).toContain("box2dCollectiblesGain");

    const intA = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "1000.00", box6ForeignTaxPaid: "250.00" }],
      }),
    ).page;
    const intB = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "1000.00" }],
      }),
    ).page;
    const intDiffs = diffNativePages(intA, intB);
    expect(intDiffs).toEqual(["form1099Ints (printed amounts)"]);
    expect(patchKeyOfDispute(intDiffs[0] ?? "")).toBe("form1099Ints");

    const intPatchPrompt = buildPatchJudgePrompt({
      taxYear: 2025,
      pageNumber: 1,
      totalPages: 1,
      candidateA: JSON.stringify(intA),
      candidateB: JSON.stringify(intB),
      flaggedKeys: ["form1099Ints"],
      diffFields: intDiffs,
    });
    expect(intPatchPrompt).toContain("box6ForeignTaxPaid");
  });

  it("matches structured TXF federal tax to the cent for $50,000 Box 2d collectibles gain and $250 Box 6 foreign tax", () => {
    const native = parseAndMapNativePage({
      form1099Divs: [
        {
          payerOrEmployerName: "Brokerage",
          box1aOrdinaryDividends: "0.00",
          box2aCapitalGainDistributions: "50000.00",
          box2dCollectiblesGain: "50000.00",
        },
      ],
      form1099Ints: [{ payerOrEmployerName: "Intl Bank", box1Interest: "1000.00", box6ForeignTaxPaid: "250.00" }],
    });
    expect(native.normalized.issues).toEqual([]);
    expect(native.failures).toEqual([]);
    expect(native.form1099Divs[0]?.box2dCollectiblesGainCents).toBe(5_000_000);
    expect(native.form1099Ints[0]?.box6ForeignTaxPaidCents).toBe(25_000);

    const txf = txfFile([
      txfRecord(488, ["$50000.00", "PBrokerage"], "S"),
      txfRecord(644, ["$50000.00", "PBrokerage"], "S"),
      txfRecord(287, ["$1000.00", "PIntl Bank"], "S"),
      txfRecord(641, ["$250.00", "PIntl Bank"], "S"),
    ]);
    const txfParsed = parseTxf(txf);
    expect(txfParsed.form1099Divs[0]?.box2dCollectiblesGainCents).toBe(5_000_000);
    expect(txfParsed.form1099Ints[0]?.box6ForeignTaxPaidCents).toBe(25_000);

    const baseReturn = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Employer", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
    };

    const divOnlyNative = calculateReturn({ ...baseReturn, form1099Divs: native.form1099Divs });
    const divOnlyTxf = calculateReturn({ ...baseReturn, form1099Divs: txfParsed.form1099Divs });
    const withoutBox2d = calculateReturn({
      ...baseReturn,
      form1099Divs: native.form1099Divs.map(({ box2dCollectiblesGainCents: _omitted, ...rest }) => rest),
    });
    expect(divOnlyNative.federal.totalTaxCents).toBe(divOnlyTxf.federal.totalTaxCents);
    expect(divOnlyNative.federal.totalTaxCents - withoutBox2d.federal.totalTaxCents).toBe(650_000);

    const withoutBox6 = calculateReturn({
      ...baseReturn,
      form1099Divs: native.form1099Divs,
      form1099Ints: native.form1099Ints.map(({ box6ForeignTaxPaidCents: _omitted, ...rest }) => rest),
    });
    expect(withoutBox6.federal.totalTaxCents).toBe(8_622_275);

    const combinedNative = calculateReturn({ ...baseReturn, form1099Divs: native.form1099Divs, form1099Ints: native.form1099Ints });
    const combinedTxf = calculateReturn({ ...baseReturn, form1099Divs: txfParsed.form1099Divs, form1099Ints: txfParsed.form1099Ints });
    expect(combinedNative.federal.foreignTaxCreditCents).toBe(25_000);
    expect(combinedNative.federal.foreignTaxCreditCents).toBe(combinedTxf.federal.foreignTaxCreditCents);
    expect(combinedNative.federal.totalTaxCents).toBe(8_597_275);
    expect(combinedNative.federal.totalTaxCents).toBe(combinedTxf.federal.totalTaxCents);
  });

  it("property: Box 2b, Box 2d, and their sum each warn exactly when they exceed Box 2a", () => {
    runProperty({
      name: "crossfoot-box2d-against-box2a",
      runs: 80,
      baseSeed: 0x2d06_2025,
      generate: (rng) => ({
        hasBox2a: rng.bool(0.85),
        box2a: rng.int(0, 10_000) * 100,
        box2b: rng.bool(0.5) ? rng.int(0, 6_000) * 100 : undefined,
        box2d: rng.bool(0.85) ? rng.int(0, 10_000) * 100 : undefined,
      }),
      check: (c) => {
        const box2a = c.hasBox2a ? c.box2a : undefined;
        const page = {
          pageKind: "tax_form" as const,
          taxYear: 2025,
          legibility: "clear" as const,
          form1099Divs: [
            {
              ...(box2a !== undefined ? { box2aCapitalGainDistributionsCents: box2a } : {}),
              ...(c.box2b !== undefined ? { box2bUnrecap1250GainCents: c.box2b } : {}),
              ...(c.box2d !== undefined ? { box2dCollectiblesGainCents: c.box2d } : {}),
            },
          ],
        };
        const findings = crossfootBoxes(page);
        const warnings = collectNativePageWarnings(page, 2025);
        const box2dVal = c.box2d ?? 0;
        const box2bVal = c.box2b ?? 0;
        const shouldWarn = box2dVal > 0 && (box2a === undefined || box2dVal > box2a || (box2bVal > 0 && box2bVal + box2dVal > box2a));

        expect(findings.length > 0).toBe(shouldWarn);
        if (shouldWarn) {
          expect(findings).toHaveLength(1);
          expect(findings[0]?.path).toBe("form1099Divs[0]");
          expect(warnings).toContainEqual(expect.objectContaining({ code: "box_total_mismatch", path: "form1099Divs[0]" }));
        } else {
          expect(warnings.filter((w) => w.path === "form1099Divs[0]")).toEqual([]);
        }
        const box2bWarnings = warnings.filter((w) => /unrecaptured section 1250 gain exceeds capital gain distributions/.test(w.message));
        expect(box2bWarnings).toHaveLength(box2bVal > (box2a ?? 0) ? 1 : 0);
        expect(warnings).toHaveLength(findings.length + box2bWarnings.length);
      },
    });
  });

  it("property: 1099-INT Box 6 aggregates into foreignTaxCreditCents and enforces Form 1116 direct-credit cap", () => {
    runProperty({
      name: "box6-foreign-tax-credit-and-cap-guard",
      runs: 60,
      baseSeed: 0x6011_1625,
      generate: (rng) => ({
        filingStatus: rng.bool(0.5) ? ("single" as const) : ("mfj" as const),
        divBox7: rng.bool(0.5) ? rng.int(0, 450) * 100 : 0,
        intBox6: rng.int(0, 700) * 100,
        spouseIntBox6: rng.bool(0.4) ? rng.int(100, 500) * 100 : 0,
      }),
      check: (c) => {
        const capCents = c.filingStatus === "mfj" ? 60_000 : 30_000;
        const includedSpouse = c.filingStatus === "mfj";
        const expectedPaidCents = c.divBox7 + c.intBox6 + (includedSpouse ? c.spouseIntBox6 : 0);

        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: c.filingStatus,
          w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          form1099Divs:
            c.divBox7 > 0
              ? [{ id: "d1", payer: "Fund", owner: "primary", box1aOrdinaryDividendsCents: 500_000, box7ForeignTaxPaidCents: c.divBox7 }]
              : [],
          form1099Ints: [
            ...(c.intBox6 > 0
              ? [{ id: "i1", payer: "Bank", owner: "primary" as const, box1InterestCents: 200_000, box6ForeignTaxPaidCents: c.intBox6 }]
              : []),
            ...(c.spouseIntBox6 > 0
              ? [
                  {
                    id: "i2",
                    payer: "Spouse Bank",
                    owner: "spouse" as const,
                    box1InterestCents: 100_000,
                    box6ForeignTaxPaidCents: c.spouseIntBox6,
                  },
                ]
              : []),
          ],
        });

        const result = calculateReturn(input);
        expect(result.federal.foreignTaxCreditCents).toBe(Math.min(expectedPaidCents, capCents));

        const violations = foreignTaxCapViolations(input);
        if (expectedPaidCents > capCents) {
          expect(violations).toHaveLength(1);
          expect(violations[0]?.code).toBe("FTC_FORM_1116_REQUIRED");
          if (c.divBox7 > 0) {
            expect(violations[0]?.target).toEqual({ group: "form1099Divs", index: 0, field: "box7ForeignTaxPaidCents" });
          } else {
            expect(violations[0]?.target).toEqual({ group: "form1099Ints", index: 0, field: "box6ForeignTaxPaidCents" });
          }
        } else {
          expect(violations).toEqual([]);
        }
      },
    });
  });

  it("requires top-level foreignPassiveIncomeCents when 1099-INT Box 6 combines with 1099-DIV Box 7 over the direct-credit cap", () => {
    const incomplete = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d1",
          payer: "Fund",
          owner: "primary",
          box1aOrdinaryDividendsCents: 500_000,
          box7ForeignTaxPaidCents: 20_000,
          foreignPassiveIncomeCents: 400_000,
        },
      ],
      form1099Ints: [{ id: "i1", payer: "Bank", owner: "primary", box1InterestCents: 300_000, box6ForeignTaxPaidCents: 25_000 }],
    });
    expect(totalForeignPassiveIncomeCents(incomplete)).toBeUndefined();
    expect(foreignTaxCapViolations(incomplete)).toHaveLength(1);
    expect(calculateReturn(incomplete).federal.foreignTaxCreditCents).toBe(30_000);

    const complete = TaxReturnInputSchema.parse({ ...incomplete, foreignPassiveIncomeCents: 300_000 });
    expect(totalForeignPassiveIncomeCents(complete)).toBe(700_000);
    expect(foreignTaxCapViolations(complete)).toEqual([]);
    expect(calculateReturn(complete).federal.foreignTaxCreditCents).toBe(45_000);
  });
});
