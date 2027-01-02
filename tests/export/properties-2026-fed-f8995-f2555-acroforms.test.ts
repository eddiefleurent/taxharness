import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { PDFDocument, PDFName } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { compareAcroFormSchemas, extractAcroFormSchema } from "../../scripts/verify/check-2026-schema-parity.js";
import { FORM_2555_FIELDS, mapForm2555Fields } from "../../src/export/federal/f2555-fields.js";
import { FORM_8995_FIELDS, FORM_8995_MAX_TRADE_ROWS, mapForm8995Fields } from "../../src/export/federal/f8995-fields.js";
import { FORM_8995_2026_FIELDS, form89952026TradeRowFields, mapForm89952026Fields } from "../../src/export/federal/f8995-fields-2026.js";
import { FORM_8995A_FIELDS, mapForm8995AFields } from "../../src/export/federal/f8995a-fields.js";
import { FORM_8995A_2026_FIELDS, mapForm8995A2026Fields } from "../../src/export/federal/f8995a-fields-2026.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { applyFieldValuesToDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const DIR_2025 = join(process.cwd(), "assets", "forms", "2025");
const DIR_2026 = join(process.cwd(), "assets", "forms", "2026");
const FORM_KEYS = ["f8995", "f8995a", "f2555"] as const;
const HAS_PDFS = FORM_KEYS.every((k) => existsSync(join(DIR_2025, `${k}.pdf`)) && existsSync(join(DIR_2026, `${k}.pdf`)));

const d = (dollars: number) => dollars * 100;

async function extractText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: true, verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent();
    pages.push(content.items.map((it) => ("str" in it ? it.str : "")).join(" "));
  }
  return pages.join("\n").replace(/\s+/g, " ");
}

async function fillReadbackAndReconcile(
  year: 2025 | 2026,
  formKey: (typeof FORM_KEYS)[number],
  draft: TaxReturnInputDraft,
  mapper: (
    input: ReturnType<typeof TaxReturnInputSchema.parse>,
    result: ReturnType<typeof calculateReturn>,
  ) => ReturnType<typeof mapForm8995Fields>,
) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const mapped = mapper(input, result);
  expect(mapped.divergence).toBeUndefined();

  const dir = year === 2026 ? DIR_2026 : DIR_2025;
  const bytes = new Uint8Array(readFileSync(join(dir, `${formKey}.pdf`)));
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("XFA"));
  const applied = applyFieldValuesToDocument(doc, `${formKey}-${year}`, mapped, { strict: true });
  expect(applied.diagnostics, `${formKey} ${year} fill diagnostics`).toEqual([]);
  const saved = await doc.save();

  const reloaded = await PDFDocument.load(saved, { ignoreEncryption: true });
  const readback = readFormFieldValues(reloaded);
  for (const [name, expected] of Object.entries(mapped.text)) {
    expect(readback.text[name], `${formKey} ${year} text ${name}`).toBe(expected);
  }
  for (const [name, expected] of Object.entries(mapped.checkboxes)) {
    expect(readback.checkboxes[name] ?? false, `${formKey} ${year} checkbox ${name}`).toBe(expected);
  }
  const merged = mapped.continuations?.length ? { ...readback, continuations: mapped.continuations } : readback;
  const copies = mapped.extraCopies?.length ? [merged, ...mapped.extraCopies.map((copy) => copy.values)] : merged;
  const issues: ExportReconciliationIssue[] = [];
  reconcileSupportingForms(result, { [formKey]: copies }, issues, input);
  expect(
    issues.filter((issue) => !(issue.code === "missing_copy" && issue.field !== formKey)),
    `${formKey} ${year} strict reconciliation`,
  ).toEqual([]);

  return { mapped, readback, result, input };
}

function parseFieldDollars(text: string | undefined): number {
  if (!text || text.trim() === "") return 0;
  return Number(text.replaceAll(",", "").replaceAll("$", ""));
}

describe.skipIf(!HAS_PDFS)("TY2026 federal Form 8995, 8995-A, and 2555 AcroForms", () => {
  it("confirms 2026 revision text and exact AcroForm schema diffs vs 2025", async () => {
    const f8995Bytes26 = new Uint8Array(readFileSync(join(DIR_2026, "f8995.pdf")));
    const f8995aBytes26 = new Uint8Array(readFileSync(join(DIR_2026, "f8995a.pdf")));
    const f2555Bytes26 = new Uint8Array(readFileSync(join(DIR_2026, "f2555.pdf")));

    const [t8995, t8995a, t2555] = await Promise.all([extractText(f8995Bytes26), extractText(f8995aBytes26), extractText(f2555Bytes26)]);
    expect(t8995).toContain("Form 8995 (2026)");
    expect(t8995).toContain("Minimum deduction for active qualified business income");
    expect(t8995).toContain("$201,750");
    expect(t8995a).toContain("Form 8995-A (2026)");
    expect(t8995a).toContain("Minimum deduction for active qualified business income");
    expect(t8995a).toContain("$75,000");
    expect(t2555).toContain("Form 2555 (2026)");
    expect(t2555).toContain("$132,900");
    expect(t2555).toContain("$21,264");

    const s8995_25 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2025, "f8995.pdf"))));
    const s8995_26 = await extractAcroFormSchema(f8995Bytes26);
    expect(s8995_25.size).toBe(33);
    expect(s8995_26.size).toBe(36);
    expect(s8995_26.get(FORM_8995_2026_FIELDS.line2TotalQbi)).toBe("PDFTextField");
    expect(s8995_26.get(FORM_8995_2026_FIELDS.line6ReitDividends)).toBe("PDFTextField");
    expect(s8995_26.get(FORM_8995_2026_FIELDS.line16MinimumQbiDeduction)).toBe("PDFTextField");
    expect(s8995_26.get(FORM_8995_2026_FIELDS.line17QbiDeduction)).toBe("PDFTextField");
    expect(s8995_26.get(FORM_8995_2026_FIELDS.line18QbiLossCarryforwardOut)).toBe("PDFTextField");
    expect(s8995_26.get(FORM_8995_2026_FIELDS.line19ReitLossCarryforwardOut)).toBe("PDFTextField");
    expect(s8995_26.get(FORM_8995_2026_FIELDS.line20EsbtCheckbox)).toBe("PDFCheckBox");
    for (let i = 0; i < FORM_8995_MAX_TRADE_ROWS; i++) {
      const row = form89952026TradeRowFields(i);
      expect(s8995_26.get(row.name)).toBe("PDFTextField");
      expect(s8995_26.get(row.qbi)).toBe("PDFTextField");
    }

    const s8995a_25 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2025, "f8995a.pdf"))));
    const s8995a_26 = await extractAcroFormSchema(f8995aBytes26);
    const diff8995a = compareAcroFormSchemas(s8995a_25, s8995a_26);
    expect(diff8995a.removed).toEqual([]);
    expect(diff8995a.typeChanged).toEqual([]);
    expect(diff8995a.added).toEqual([
      FORM_8995A_2026_FIELDS.line43EsbtCheckbox,
      FORM_8995A_2026_FIELDS.line41TotalQbiDeduction,
      FORM_8995A_2026_FIELDS.line42ReitLossCarryforwardOut,
    ]);

    const s2555_25 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2025, "f2555.pdf"))));
    const s2555_26 = await extractAcroFormSchema(f2555Bytes26);
    expect(compareAcroFormSchemas(s2555_25, s2555_26).hasDrift).toBe(false);
    expect(s2555_26.size).toBe(160);
  });

  it("fills and reconciles 2026 Form 8995 with regular QBI, 6-trade overflow, and $400 minimum deduction", async () => {
    const minDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(50_000), box2FedWithheldCents: d(1_000) }],
      qbiTrades: [
        { id: "t1", name: "Trade 1", qbiCents: d(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "t2", name: "Trade 2", qbiCents: d(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
    };
    const minOut = await fillReadbackAndReconcile(2026, "f8995", minDraft, mapForm89952026Fields);
    expect(minOut.mapped.manualSteps.map((s) => s.code)).not.toContain("FORM_8995_QBI_MINIMUM_2026");
    expect(minOut.readback.text[FORM_8995_2026_FIELDS.line15QbiBeforeMinimum]).toBe(formatIrsDollarString(d(240), "wholeDollar"));
    expect(minOut.readback.text[FORM_8995_2026_FIELDS.line16MinimumQbiDeduction]).toBe(formatIrsDollarString(d(400), "wholeDollar"));
    expect(minOut.readback.text[FORM_8995_2026_FIELDS.line17QbiDeduction]).toBe(formatIrsDollarString(d(400), "wholeDollar"));

    const overflowDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(40_000), box2FedWithheldCents: d(4_000) }],
      qbiTrades: Array.from({ length: 6 }, (_, i) => ({
        id: `t-${i}`,
        name: `Trade ${i + 1}`,
        qbiCents: d(2_000 + i * 500),
        w2WagesCents: 0,
        ubiaCents: 0,
        isSstb: false,
        materialParticipation: true,
      })),
    };
    const overflowOut = await fillReadbackAndReconcile(2026, "f8995", overflowDraft, mapForm89952026Fields);
    expect(overflowOut.readback.text[form89952026TradeRowFields(0).name]).toBe("Trade 1");
    expect(overflowOut.readback.text[form89952026TradeRowFields(4).name]).toContain("Additional trades or businesses (2)");
    expect(overflowOut.mapped.continuations).toHaveLength(1);

    const draft2025: TaxReturnInputDraft = { ...overflowDraft, taxYear: 2025 };
    const out2025 = await fillReadbackAndReconcile(2025, "f8995", draft2025, mapForm8995Fields);
    expect(out2025.readback.text[FORM_8995_FIELDS.line15QbiDeduction]).toBe(
      formatIrsDollarString(out2025.result.federal.qbiDeductionCents, "wholeDollar"),
    );
  });

  it("satisfies max(line 15, line 16) === line 17 === qbiDeductionCents on 2026 Form 8995", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 120_000 }),
        fc.integer({ min: 0, max: 60_000 }),
        fc.boolean(),
        fc.constantFrom("wholeDollar" as const, "cents" as const),
        (qbiDollars, w2Dollars, materialParticipation, roundingMode) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus: "single",
            state: "none",
            roundingMode,
            w2s:
              w2Dollars > 0 ? [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(w2Dollars), box2FedWithheldCents: 0 }] : [],
            qbiTrades: [
              { id: "t1", name: "Main", qbiCents: d(qbiDollars), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation },
            ],
          });
          const result = calculateReturn(input);
          if (result.federal.qbiAboveThreshold || result.federal.qbiDeductionCents === 0) return;
          const mapped = mapForm89952026Fields(input, result);
          expect(mapped.divergence).toBeUndefined();
          const line15 = parseFieldDollars(mapped.text[FORM_8995_2026_FIELDS.line15QbiBeforeMinimum]);
          const line16 = parseFieldDollars(mapped.text[FORM_8995_2026_FIELDS.line16MinimumQbiDeduction]);
          const line17 = parseFieldDollars(mapped.text[FORM_8995_2026_FIELDS.line17QbiDeduction]);
          expect(Math.max(line15, line16)).toBeCloseTo(line17, 2);
          const issues: ExportReconciliationIssue[] = [];
          reconcileSupportingForms(result, { f8995: mapped }, issues, input);
          expect(issues).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("fills, reconciles, and rejects tampering on 2026 Form 8995-A including $400 minimum deduction", async () => {
    const minDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: d(300_000),
          box2FedWithheldCents: d(90_000),
          box3SsWagesCents: d(184_500),
        },
      ],
      qbiTrades: [
        { id: "t1", name: "Active Trade", qbiCents: d(1_500), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
      scheduleEOrdinaryIncomeCents: d(1_500),
    };
    const minOut = await fillReadbackAndReconcile(2026, "f8995a", minDraft, mapForm8995A2026Fields);
    expect(minOut.mapped.manualSteps.map((s) => s.code)).not.toContain("FORM_8995A_QBI_MINIMUM_2026");
    expect(minOut.readback.text[FORM_8995A_2026_FIELDS.line39QbiBeforeMinimum]).toBe(formatIrsDollarString(0, "wholeDollar"));
    expect(minOut.readback.text[FORM_8995A_2026_FIELDS.line40MinimumQbiDeduction]).toBe(formatIrsDollarString(d(400), "wholeDollar"));
    expect(minOut.readback.text[FORM_8995A_2026_FIELDS.line41TotalQbiDeduction]).toBe(formatIrsDollarString(d(400), "wholeDollar"));

    const tampered = { ...minOut.readback, text: { ...minOut.readback.text, [FORM_8995A_2026_FIELDS.line41TotalQbiDeduction]: "500" } };
    const tamperedIssues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(minOut.result, { f8995a: tampered }, tamperedIssues, minOut.input);
    expect(tamperedIssues.some((issue) => issue.field === FORM_8995A_2026_FIELDS.line41TotalQbiDeduction)).toBe(true);

    const regularDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      scheduleEOrdinaryIncomeCents: d(350_000),
      qbiTrades: [{ name: "Ops LLC", qbiCents: d(350_000), w2WagesCents: d(150_000), ubiaCents: 0, isSstb: false }],
    };
    await fillReadbackAndReconcile(2026, "f8995a", regularDraft, mapForm8995A2026Fields);

    const draft2025: TaxReturnInputDraft = { ...regularDraft, taxYear: 2025 };
    const out2025 = await fillReadbackAndReconcile(2025, "f8995a", draft2025, mapForm8995AFields);
    expect(out2025.readback.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBe(
      formatIrsDollarString(out2025.result.federal.qbiDeductionCents, "wholeDollar"),
    );
  });

  it("fills and reconciles 2026 Form 2555 with $132,900 exclusion limit, housing exclusion, and spouse copy", async () => {
    const draft2026: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [
        { id: "w1", owner: "primary", employer: "Global Co", box1WagesCents: d(180_000), box2FedWithheldCents: d(15_000) },
        { id: "w2", owner: "spouse", employer: "Global Co", box1WagesCents: d(110_000), box2FedWithheldCents: d(8_000) },
      ],
      foreignEarnedIncome: [
        {
          owner: "primary",
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignEarnedWagesCents: d(180_000),
          housingExpensesCents: d(35_000),
          electHousingExclusion: true,
        },
        {
          owner: "spouse",
          qualifyingTest: "physical_presence",
          qualifyingDays: 330,
          physicalPresenceFullDays: 330,
          foreignEarnedWagesCents: d(110_000),
          electHousingExclusion: false,
        },
      ],
    };
    const out2026 = await fillReadbackAndReconcile(2026, "f2555", draft2026, mapForm2555Fields);
    expect(out2026.readback.text[FORM_2555_FIELDS.line32BaseHousingAmount]).toBe("21,264");
    expect(out2026.readback.text[FORM_2555_FIELDS.line37MaximumExclusion]).toBe("132,900");
    expect(out2026.mapped.extraCopies).toHaveLength(1);

    const draft2025: TaxReturnInputDraft = { ...draft2026, taxYear: 2025 };
    const out2025 = await fillReadbackAndReconcile(2025, "f2555", draft2025, mapForm2555Fields);
    expect(out2025.readback.text[FORM_2555_FIELDS.line37MaximumExclusion]).toBe("130,000");
  });

  it("reconciles 2026 Form 8995 across multi-business rounding, SSTB carryforwards, Form 4952 elections, and K-1 SE tax", async () => {
    const rounding13Draft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(40_000), box2FedWithheldCents: d(2_000) }],
      qbiTrades: [
        { id: "t1", name: "Trade A", qbiCents: d(13), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "t2", name: "Trade B", qbiCents: d(13), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
    };
    const out13 = await fillReadbackAndReconcile(2026, "f8995", rounding13Draft, mapForm89952026Fields);
    expect(out13.readback.text[FORM_8995_2026_FIELDS.line15QbiBeforeMinimum]).toBe("6");
    expect(out13.readback.text[FORM_8995_2026_FIELDS.line17QbiDeduction]).toBe("6");

    const rounding2002Draft: TaxReturnInputDraft = {
      ...rounding13Draft,
      qbiTrades: [
        { id: "t1", name: "Trade A", qbiCents: d(2_002), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "t2", name: "Trade B", qbiCents: d(2_002), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
    };
    const out2002 = await fillReadbackAndReconcile(2026, "f8995", rounding2002Draft, mapForm89952026Fields);
    expect(out2002.readback.text[FORM_8995_2026_FIELDS.line15QbiBeforeMinimum]).toBe("800");
    expect(out2002.readback.text[FORM_8995_2026_FIELDS.line16MinimumQbiDeduction]).toBe("400");
    expect(out2002.readback.text[FORM_8995_2026_FIELDS.line17QbiDeduction]).toBe("800");

    const sstbRegularDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(50_000), box2FedWithheldCents: d(3_000) }],
      scheduleCNetProfitCents: d(5_400),
      qbiIsSstb: false,
      qbiMaterialParticipation: true,
      priorQbiLossCarryforwardCents: d(1_000),
      priorQbiSstbLossCarryforwardCents: d(1_000),
    };
    const sstbRegularOut = await fillReadbackAndReconcile(2026, "f8995", sstbRegularDraft, mapForm89952026Fields);
    expect(sstbRegularOut.result.federal.qbiSstbLossCarryforwardOutCents).toBe(d(1_000));
    expect(sstbRegularOut.readback.text[FORM_8995_2026_FIELDS.line18QbiLossCarryforwardOut]).toBe("1,000");

    const sstbMinDraft: TaxReturnInputDraft = {
      ...sstbRegularDraft,
      scheduleCNetProfitCents: d(1_650),
      priorQbiLossCarryforwardCents: d(600),
      priorQbiSstbLossCarryforwardCents: d(600),
    };
    const sstbMinOut = await fillReadbackAndReconcile(2026, "f8995", sstbMinDraft, mapForm89952026Fields);
    expect(sstbMinOut.readback.text[FORM_8995_2026_FIELDS.line16MinimumQbiDeduction]).toBe("400");
    expect(sstbMinOut.readback.text[FORM_8995_2026_FIELDS.line17QbiDeduction]).toBe("400");
    expect(sstbMinOut.readback.text[FORM_8995_2026_FIELDS.line18QbiLossCarryforwardOut]).toBe("600");

    const form4952ItemizedDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      scheduleEOrdinaryIncomeCents: d(50_000),
      qbiTrades: [
        { id: "t1", name: "Ops", qbiCents: d(50_000), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
      form1099Divs: [
        { id: "d1", payer: "Broker", owner: "primary", box1aOrdinaryDividendsCents: d(20_000), box1bQualifiedDividendsCents: d(20_000) },
      ],
      scheduleA: { mortgageInterestCents: d(10_000), investmentInterest: { expensesCents: d(20_000), electionCents: d(20_000) } },
    };
    const f4952ItemOut = await fillReadbackAndReconcile(2026, "f8995", form4952ItemizedDraft, mapForm89952026Fields);
    expect(f4952ItemOut.result.federal.deductionUsed).toBe("itemized");
    expect(f4952ItemOut.readback.text[FORM_8995_2026_FIELDS.line12NetCapitalGain] ?? "").toBe("");
    expect(f4952ItemOut.readback.text[FORM_8995_2026_FIELDS.line15QbiBeforeMinimum]).toBe("8,000");
    expect(f4952ItemOut.readback.text[FORM_8995_2026_FIELDS.line17QbiDeduction]).toBe("8,000");

    const form4952StandardDraft: TaxReturnInputDraft = {
      ...form4952ItemizedDraft,
      scheduleA: { investmentInterest: { expensesCents: d(5_000), electionCents: d(5_000) } },
    };
    const f4952StdOut = await fillReadbackAndReconcile(2026, "f8995", form4952StandardDraft, mapForm89952026Fields);
    expect(f4952StdOut.result.federal.deductionUsed).toBe("standard");
    expect(f4952StdOut.readback.text[FORM_8995_2026_FIELDS.line12NetCapitalGain]).toBe("20,000");

    const k1SeDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(40_000), box2FedWithheldCents: d(3_000) }],
      scheduleCNetProfitCents: d(30_000),
      qbiMaterialParticipation: true,
      k1s: [{ id: "k1", entityName: "GP Partners", entityType: "P", owner: "primary", selfEmploymentEarningsCents: d(20_000) }],
    };
    const k1SeOut = await fillReadbackAndReconcile(2026, "f8995", k1SeDraft, mapForm89952026Fields);
    expect(k1SeOut.result.federal.qbiTrades).toBeUndefined();
    expect(k1SeOut.result.federal.deductibleHalfSeTaxCents).toBeGreaterThan(0);
    expect(parseFieldDollars(k1SeOut.readback.text[FORM_8995_2026_FIELDS.line2TotalQbi])).toBeGreaterThan(
      (k1SeOut.result.federal.scheduleCNetProfitCents - k1SeOut.result.federal.deductibleHalfSeTaxCents) / 100,
    );
  });

  it("reconciles multi-business 2026 Form 8995 rounding across arbitrary whole-dollar and cent QBI inputs", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 25_000 }), { minLength: 2, maxLength: 4 }),
        fc.constantFrom("wholeDollar" as const, "cents" as const),
        (qbiAmounts, roundingMode) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus: "single",
            state: "none",
            roundingMode,
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(60_000), box2FedWithheldCents: 0 }],
            qbiTrades: qbiAmounts.map((amt, i) => ({
              id: `t-${i}`,
              name: `Trade ${i + 1}`,
              qbiCents: roundingMode === "wholeDollar" ? d(amt) : amt * 100 + ((i * 37) % 100),
              w2WagesCents: 0,
              ubiaCents: 0,
              isSstb: false,
              materialParticipation: true,
            })),
          });
          const result = calculateReturn(input);
          if (result.federal.qbiAboveThreshold || result.federal.qbiDeductionCents === 0) return;
          const mapped = mapForm89952026Fields(input, result);
          expect(mapped.divergence).toBeUndefined();
          const line15 = parseFieldDollars(mapped.text[FORM_8995_2026_FIELDS.line15QbiBeforeMinimum]);
          const line16 = parseFieldDollars(mapped.text[FORM_8995_2026_FIELDS.line16MinimumQbiDeduction]);
          const line17 = parseFieldDollars(mapped.text[FORM_8995_2026_FIELDS.line17QbiDeduction]);
          expect(Math.max(line15, line16)).toBeCloseTo(line17, 2);
          const issues: ExportReconciliationIssue[] = [];
          reconcileSupportingForms(result, { f8995: mapped }, issues, input);
          expect(issues).toEqual([]);
        },
      ),
      { numRuns: 40 },
    );
  });
});
