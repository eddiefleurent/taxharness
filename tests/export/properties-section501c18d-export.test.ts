import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { officialFormsTest } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;

function parseDollars(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[$,\s]/g, "");
  const negative = cleaned.startsWith("(") && cleaned.endsWith(")");
  const body = negative ? cleaned.slice(1, -1) : cleaned;
  return Math.round(Number(body) * 100) * (negative ? -1 : 1);
}

function bumpRow(sheet: ReturnType<typeof buildFilingTransferSheet>, form: string, line: string) {
  return sheet.map((row) => (row.form === form && row.line === line ? { ...row, amountCents: row.amountCents + 1 } : row));
}

describe("Schedule 1 line 24f section 501(c)(18)(D) export", () => {
  it("strictly round-trips W-2 Box 12 code H through Schedule 1 PDF fields, reconciliation, and the transfer sheet", () => {
    runProperty({
      name: "section-501c18d-schedule1-export-roundtrip",
      runs: 60,
      baseSeed: 0x501c_18de,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wagesCents: d(rng.int(25_000, 140_000)),
        codeH: d(rng.int(1, 12_000)),
        otherAdjustmentsCents: rng.bool(0.35) ? d(rng.int(1, 1_000)) : 0,
      }),
      check: (g) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: g.roundingMode,
          state: "none",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: g.wagesCents,
              box2FedWithheldCents: 0,
              box12: [{ code: "H", amountCents: g.codeH }],
            },
          ],
          adjustmentsToIncomeCents: g.otherAdjustmentsCents,
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const deduction = result.federal.section501c18dCents;
        const rawLimit = Math.min(g.codeH, d(7_000), g.wagesCents / 4);
        const expectedDeduction = g.roundingMode === "wholeDollar" ? Math.floor((rawLimit + 50) / 100) * 100 : rawLimit;
        expect(result.invariants).toEqual([]);
        expect(deduction).toBe(expectedDeduction);
        const s1 = mapSchedule1Fields(input, result);
        expect(s1.divergence).toBeUndefined();
        expect(parseDollars(s1.text[SCHEDULE_1_FIELDS.line24fSection501c18d])).toBe(deduction);
        expect(parseDollars(s1.text[SCHEDULE_1_FIELDS.line25TotalOtherAdjustments])).toBe(deduction + g.otherAdjustmentsCents);
        expect(parseDollars(s1.text[SCHEDULE_1_FIELDS.line26Adjustments])).toBe(result.federal.adjustmentsCents);
        const clean: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(result, { f1040s1: s1 }, clean, input);
        expect(clean).toEqual([]);
        const bad: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(
          result,
          { f1040s1: { ...s1, text: { ...s1.text, [SCHEDULE_1_FIELDS.line24fSection501c18d]: "999,999,999.99" } } },
          bad,
          input,
        );
        expect(bad).toContainEqual({ scope: "supporting", code: "line_mismatch", field: SCHEDULE_1_FIELDS.line24fSection501c18d });
        const sheet = buildFilingTransferSheet(result);
        const row = sheet.find((line) => line.form === "Form 1040" && line.line === "Sch 1 L24f");
        expect(row?.amountCents).toBe(deduction);
        expect(typeof row?.label).toBe("string");
        expect(row?.label.includes("501(c)(18)(D)")).toBe(true);
        expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();
        expect(() => reconcileTransferSheet(result, bumpRow(sheet, "Form 1040", "Sch 1 L24f"))).toThrow();
      },
    });
  });

  it("reduces Schedule 1 line 24f for Code H excess instead of adding Code D to Form 1040 line 1h", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      primaryAge: 40,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: d(60_000),
          box2FedWithheldCents: 0,
          box12: [
            { code: "D", amountCents: d(20_000) },
            { code: "H", amountCents: d(5_000) },
          ],
        },
      ],
    };
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const federal = result.federal;
    expect(result.invariants).toEqual([]);
    expect(federal.electiveDeferrals?.primary?.section501c18dExcessCents).toBe(d(1_500));
    expect(federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
    expect(federal.section501c18dCents).toBe(d(3_500));
    expect(federal.schedule1Line24fCents).toBe(d(3_500));
    expect(federal.wagesCents).toBe(d(60_000));
    expect(federal.agiCents).toBe(d(56_500));
    const warning = result.warnings.find((entry) => entry.code === "EXCESS_402G_SECTION501C18D_ONLY");
    expect(warning?.message).toContain("combined W-2 Box 12 §402(g) elective deferrals ($25,000.00)");
    expect(warning?.message).toContain("IRC §402(g) limit ($23,500.00) by $1,500.00");
    expect(warning?.message).not.toContain("section 501(c)(18)(D) elective deferrals ($5,000.00) exceed");
    const f1040 = mapForm1040Fields(input, result);
    expect(f1040.text[FORM_1040_FIELDS.line1hOtherEarnedIncome]).toBeUndefined();
    expect(f1040.text[FORM_1040_FIELDS.line1hOtherEarnedIncomeType]).toBeUndefined();
    expect(parseDollars(f1040.text[FORM_1040_FIELDS.line1zTotalWages])).toBe(d(60_000));
    expect(parseDollars(f1040.text[FORM_1040_FIELDS.line10Adjustments])).toBe(d(3_500));
    expect(parseDollars(f1040.text[FORM_1040_FIELDS.line11aAgi])).toBe(d(56_500));
  });

  it("balances printed Form 1040 wages, adjustments, and AGI for half-dollar Code H amounts", () => {
    runProperty({
      name: "section-501c18d-half-dollar-1040-balance",
      runs: 120,
      baseSeed: 0x501c_18df,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wagesCents: d(rng.int(25_000, 140_000)),
        codeHCents: rng.cents(1, 12_000, true),
      }),
      check: (g) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: g.roundingMode,
          state: "none",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: g.wagesCents,
              box2FedWithheldCents: 0,
              box12: [{ code: "H", amountCents: g.codeHCents }],
            },
          ],
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const f1040 = mapForm1040Fields(input, result);
        const s1 = mapSchedule1Fields(input, result);
        const printed1z = parseDollars(f1040.text[FORM_1040_FIELDS.line1zTotalWages]);
        const printed10 = parseDollars(f1040.text[FORM_1040_FIELDS.line10Adjustments]);
        const printed11a = parseDollars(f1040.text[FORM_1040_FIELDS.line11aAgi]);
        const printed24f = parseDollars(s1.text[SCHEDULE_1_FIELDS.line24fSection501c18d]);
        expect(result.invariants).toEqual([]);
        expect(printed10).toBe(printed24f);
        expect(printed1z - printed10).toBe(printed11a);
        expect(printed11a).toBe(parseDollars(f1040.text[FORM_1040_FIELDS.line11bAgiPage2]));
        expect(printed10).toBe(result.federal.adjustmentsCents);
        expect(printed11a).toBe(result.federal.agiCents);
      },
    });
  });

  officialFormsTest(2025, 2026)("maps the real 2025 and 2026 Schedule 1 f2_21 AcroForm field for line 24f", async () => {
    expect(SCHEDULE_1_FIELDS.line24fSection501c18d).toBe("topmostSubform[0].Page2[0].f2_21[0]");
    for (const year of [2025, 2026] as const) {
      const pdf = await PDFDocument.load(readFileSync(resolve(process.cwd(), `assets/forms/${year}/f1040s1.pdf`)));
      const field = pdf.getForm().getTextField(SCHEDULE_1_FIELDS.line24fSection501c18d);
      expect(field.getName()).toBe(SCHEDULE_1_FIELDS.line24fSection501c18d);
    }
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: d(60_000),
          box2FedWithheldCents: d(5_000),
          box12: [{ code: "H", amountCents: d(47) }],
        },
      ],
    };
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, {
      f1040: readFileSync(resolve(process.cwd(), "assets/forms/2025/f1040.pdf")),
      f1040s1: readFileSync(resolve(process.cwd(), "assets/forms/2025/f1040s1.pdf")),
    });
    expect(filled.attachedForms.includes("f1040s1")).toBe(true);
    expect(filled.warnings.filter((w) => w.includes("unknown field"))).toEqual([]);
  });
});
