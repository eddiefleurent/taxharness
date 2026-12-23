import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { auditTemplateBytes, auditTemplateFile, discoverPinnedTemplates } from "../../scripts/verify/audit-pdf-visuals.js";
import {
  BOUNDARY_DOLLAR_SAMPLE,
  classifyLogicalKeyBoundarySample,
  detectBlankRequiredFields,
  detectBoundaryOverflow,
  detectDegenerateWidgets,
  detectTextOverflow,
  detectWidgetOverlaps,
  effectiveFontSize,
  intersectionRatio,
  normalizeRect,
  type TextMeasure,
  type VisualDefect,
  type WidgetSnapshot,
} from "../../scripts/verify/audit-pdf-visuals-checks.js";
import { extractWidgets } from "../../scripts/verify/audit-pdf-visuals-extract.js";
import { fillSampleReturn } from "../../scripts/verify/audit-pdf-visuals-fill.js";
import {
  collectLeaves,
  collectMapperSharedFieldEntries,
  collectMapperSharedFieldEntriesWithFailures,
  detectSharedFieldCollisions,
  inferTemplateKey,
  mappedFieldsByTemplate,
  type SharedFieldEntry,
} from "../../scripts/verify/audit-pdf-visuals-mappers.js";
import {
  AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
} from "../../src/export/acroform-manifest.js";
import { mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import { fillSingleTemplate } from "../../src/export/pdf/pdf-merge.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { assertPinnedTemplatesAudit, findBudgetExceedances, MAPPED_WARNING_BUDGET } from "../helpers/pdf-visual-integrity-audit.js";

interface SyntheticFieldSpec {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  value?: string;
  fontSize?: number;
}

async function helveticaMeasure(): Promise<TextMeasure> {
  const doc = await PDFDocument.create();
  const font = await doc.embedStandardFont(StandardFonts.Helvetica);
  return (text, size) => font.widthOfTextAtSize(text, size);
}

async function buildSyntheticWidgets(specs: readonly SyntheticFieldSpec[]): Promise<{ widgets: WidgetSnapshot[]; measure: TextMeasure }> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  for (const spec of specs) {
    const field = form.createTextField(spec.name);
    field.addToPage(page, { x: spec.x, y: spec.y, width: spec.width, height: spec.height });
    if (spec.width === 0 || spec.height === 0) {
      const widget = field.acroField.getWidgets()[0]!;
      widget.dict.set(PDFName.of("Rect"), doc.context.obj([spec.x, spec.y, spec.x + spec.width, spec.y + spec.height]));
    }
    if (spec.fontSize !== undefined) field.setFontSize(spec.fontSize);
    if (spec.value !== undefined) field.setText(spec.value);
  }
  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved, { ignoreEncryption: true });
  return { widgets: extractWidgets(reloaded, "synthetic"), measure: await helveticaMeasure() };
}

function fatalOf(defects: readonly VisualDefect[]): VisualDefect[] {
  return defects.filter((item) => item.severity === "fatal");
}

function snapshotOf(widgets: readonly WidgetSnapshot[], fieldName: string): WidgetSnapshot {
  const found = widgets.find((widget) => widget.fieldName === fieldName);
  if (!found) throw new Error(`missing synthetic widget ${fieldName}`);
  return found;
}

describe("pdf visual integrity mutants", () => {
  it("detects overlapping populated widgets on the same page", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "amount_left", x: 40, y: 700, width: 100, height: 20, value: "111" },
      { name: "amount_right", x: 80, y: 700, width: 100, height: 20, value: "222" },
    ]);
    const defects = detectWidgetOverlaps(widgets);
    expect(fatalOf(defects).map((item) => item.kind)).toEqual(["widget_overlap"]);
    expect(defects[0]?.fieldName).toContain("amount_left");
    expect(defects[0]?.fieldName).toContain("amount_right");
  });

  it("warns rather than fails on a modest overlap between adjacent digit boxes", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "digit_box_1", x: 40, y: 700, width: 20, height: 20, value: "1" },
      { name: "digit_box_2", x: 54, y: 700, width: 20, height: 20, value: "2" },
    ]);
    const defects = detectWidgetOverlaps(widgets);
    expect(defects).toHaveLength(1);
    expect(defects[0]?.severity).toBe("warning");
    expect(fatalOf(defects)).toEqual([]);
  });

  it("fails fatally on a 99% overlap between two distinct populated mapped fields", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "stacked_cell_a", x: 40, y: 700, width: 100, height: 20, value: "1" },
      { name: "stacked_cell_b", x: 41, y: 700, width: 100, height: 20, value: "2" },
    ]);
    const defects = detectWidgetOverlaps(widgets);
    expect(defects).toHaveLength(1);
    expect(defects[0]?.severity).toBe("fatal");
    expect(defects[0]?.kind).toBe("widget_overlap");
  });

  it("fails fatally on identical rects between two distinct populated mapped fields", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "same_rect_a", x: 40, y: 700, width: 100, height: 20, value: "111" },
      { name: "same_rect_b", x: 40, y: 700, width: 100, height: 20, value: "222" },
    ]);
    const defects = detectWidgetOverlaps(widgets);
    expect(fatalOf(defects).map((item) => item.kind)).toEqual(["widget_overlap"]);
  });

  it("warns rather than fails on identical rects when either field is unmapped", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "template_quirk_a", x: 40, y: 700, width: 100, height: 20, value: "1" },
      { name: "template_quirk_b", x: 40, y: 700, width: 100, height: 20, value: "222" },
    ]);
    const unmapped = widgets.map((widget) => ({ ...widget, mapped: widget.fieldName === "template_quirk_a" ? false : widget.mapped }));
    const defects = detectWidgetOverlaps(unmapped);
    expect(defects).toHaveLength(1);
    expect(defects[0]?.severity).toBe("warning");
  });

  it("accepts separated populated widgets and same-name sibling widgets", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "amount_left", x: 40, y: 700, width: 100, height: 20, value: "111" },
      { name: "amount_right", x: 200, y: 700, width: 100, height: 20, value: "222" },
    ]);
    expect(detectWidgetOverlaps(widgets)).toEqual([]);
    const overlapping = widgets.map((widget) => ({ ...widget, page: 0, populated: true }));
    const a = overlapping[0]!;
    const b = { ...a };
    expect(detectWidgetOverlaps([a, b])).toEqual([]);
  });

  it("detects text that overflows its widget even at the minimum font size", async () => {
    const { widgets, measure } = await buildSyntheticWidgets([
      { name: "narrow_amount", x: 40, y: 700, width: 20, height: 14, value: "9,999,999", fontSize: 10 },
    ]);
    const defects = detectTextOverflow(widgets, measure);
    expect(fatalOf(defects).map((item) => item.kind)).toEqual(["text_overflow"]);
    expect(defects[0]?.fieldName).toBe("narrow_amount");
  });

  it("accepts a boundary amount that fits its widget at the declared font size", async () => {
    const { widgets, measure } = await buildSyntheticWidgets([
      { name: "wide_amount", x: 40, y: 700, width: 120, height: 14, value: "9,999,999", fontSize: 10 },
      { name: "wide_name", x: 40, y: 660, width: 220, height: 14, value: "Alexander Maximilian Richardson-Wellington", fontSize: 10 },
    ]);
    expect(detectTextOverflow(widgets, measure)).toEqual([]);
    expect(fatalOf(detectTextOverflow(widgets, measure))).toEqual([]);
  });

  it("reports shrink-to-fit overflow as a warning when the text fits at the minimum size", async () => {
    const { widgets, measure } = await buildSyntheticWidgets([
      { name: "tight_amount", x: 40, y: 700, width: 40, height: 14, value: "9,999,999", fontSize: 12 },
    ]);
    const defects = detectTextOverflow(widgets, measure);
    expect(defects).toHaveLength(1);
    expect(defects[0]?.severity).toBe("warning");
    expect(defects[0]?.kind).toBe("text_overflow");
  });

  it("detects a degenerate zero-width populated widget", async () => {
    const { widgets } = await buildSyntheticWidgets([{ name: "hidden_amount", x: 40, y: 700, width: 0, height: 20, value: "111" }]);
    const defects = detectDegenerateWidgets(widgets);
    expect(fatalOf(defects).map((item) => item.kind)).toEqual(["degenerate_rect"]);
    expect(defects[0]?.fieldName).toBe("hidden_amount");
  });

  it("detects a degenerate zero-height populated widget and warns on unpopulated degenerate widgets", async () => {
    const populated = await buildSyntheticWidgets([{ name: "flat_amount", x: 40, y: 700, width: 80, height: 0, value: "111" }]);
    expect(fatalOf(detectDegenerateWidgets(populated.widgets))).toHaveLength(1);
    const empty = await buildSyntheticWidgets([{ name: "flat_empty", x: 40, y: 700, width: 0, height: 20 }]);
    const defects = detectDegenerateWidgets(empty.widgets);
    expect(defects).toHaveLength(1);
    expect(defects[0]?.severity).toBe("warning");
  });

  it("detects two logical keys writing conflicting values to one shared field", async () => {
    const { widgets } = await buildSyntheticWidgets([{ name: "shared_amount", x: 40, y: 700, width: 120, height: 14, value: "111" }]);
    expect(snapshotOf(widgets, "shared_amount").value).toBe("111");
    const entries: SharedFieldEntry[] = [
      { template: "synthetic", logicalKey: "line40TaxableIncome", fieldName: "shared_amount", value: "111" },
      { template: "synthetic", logicalKey: "line55Withholding", fieldName: "shared_amount", value: "222" },
    ];
    const defects = detectSharedFieldCollisions(entries);
    expect(fatalOf(defects).map((item) => item.kind)).toEqual(["shared_field_collision"]);
    expect(defects[0]?.detail).toContain("line40TaxableIncome");
    expect(defects[0]?.detail).toContain("line55Withholding");
  });

  it("accepts two logical keys agreeing on one shared field value", async () => {
    const entries: SharedFieldEntry[] = [
      { template: "synthetic", logicalKey: "line40TaxableIncome", fieldName: "shared_amount", value: "111" },
      { template: "synthetic", logicalKey: "line55Withholding", fieldName: "shared_amount", value: "111" },
      { template: "other-template", logicalKey: "line40TaxableIncome", fieldName: "shared_amount", value: "999" },
    ];
    expect(detectSharedFieldCollisions(entries)).toEqual([]);
  });

  it("detects a blank required summary field after a save and reload round-trip", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "total_income_summary", x: 40, y: 700, width: 120, height: 14, value: "9,999,999" },
      { name: "total_tax_summary", x: 40, y: 660, width: 120, height: 14 },
    ]);
    const values = new Map(widgets.filter((widget) => widget.kind === "text").map((widget) => [widget.fieldName, widget.value]));
    const defects = detectBlankRequiredFields("synthetic", ["total_income_summary", "total_tax_summary", "missing_summary"], values);
    expect(
      fatalOf(defects)
        .map((item) => item.fieldName)
        .sort(),
    ).toEqual(["missing_summary", "total_tax_summary"]);
    expect(defects.every((item) => item.kind === "blank_required")).toBe(true);
  });

  it("accepts required summary fields that survive the round-trip", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "total_income_summary", x: 40, y: 700, width: 120, height: 14, value: "9,999,999" },
      { name: "total_tax_summary", x: 40, y: 660, width: 120, height: 14, value: "0" },
    ]);
    const values = new Map(widgets.filter((widget) => widget.kind === "text").map((widget) => [widget.fieldName, widget.value]));
    expect(detectBlankRequiredFields("synthetic", ["total_income_summary", "total_tax_summary"], values)).toEqual([]);
  });

  it("keeps the clean synthetic document free of every fatal detector", async () => {
    const { widgets, measure } = await buildSyntheticWidgets([
      { name: "amount_a", x: 40, y: 700, width: 120, height: 14, value: "9,999,999" },
      { name: "amount_b", x: 40, y: 660, width: 120, height: 14, value: "-1,234" },
      { name: "amount_c", x: 40, y: 620, width: 120, height: 14, value: "0" },
    ]);
    expect(fatalOf(detectWidgetOverlaps(widgets))).toEqual([]);
    expect(fatalOf(detectTextOverflow(widgets, measure))).toEqual([]);
    expect(fatalOf(detectDegenerateWidgets(widgets))).toEqual([]);
    expect(widgets.every((widget) => widget.page === 0)).toBe(true);
    expect(widgets.map((widget) => widget.value)).toEqual(["9,999,999", "-1,234", "0"]);
  });

  it("normalizes inverted rects instead of calling them degenerate", () => {
    const rect = normalizeRect(100, 700, 80, -16);
    expect(rect).toEqual({ x1: 100, y1: 684, x2: 180, y2: 700, width: 80, height: 16 });
  });

  it("keeps intersection ratio symmetric and bounded for arbitrary rects", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 1, max: 300 }),
        fc.integer({ min: 1, max: 300 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 1, max: 300 }),
        fc.integer({ min: 1, max: 300 }),
        (ax, ay, aw, ah, bx, by, bw, bh) => {
          const a = normalizeRect(ax, ay, aw, ah);
          const b = normalizeRect(bx, by, bw, bh);
          const ratio = intersectionRatio(a, b);
          expect(ratio).toBe(intersectionRatio(b, a));
          expect(ratio).toBeGreaterThanOrEqual(0);
          expect(ratio).toBeLessThanOrEqual(1);
          if (ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay) {
            expect(ratio).toBe(0);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("production text-fit alignment", () => {
  it("treats 0 Tf auto-size as the production default font size", async () => {
    const { widgets } = await buildSyntheticWidgets([
      { name: "autosize_amount", x: 40, y: 700, width: 30, height: 14, value: "9,999,999" },
    ]);
    const auto = { ...snapshotOf(widgets, "autosize_amount"), fontSize: 0 };
    expect(effectiveFontSize(auto)).toBe(8);
    const { measure } = await buildSyntheticWidgets([]);
    const defects = detectTextOverflow([auto], measure);
    expect(defects).toHaveLength(1);
    expect(defects[0]?.severity).toBe("warning");
  });

  it("reports boundary overflow for narrow mapped fields instead of skipping them", async () => {
    const { widgets, measure } = await buildSyntheticWidgets([
      { name: "narrow_mapped_amount", x: 40, y: 700, width: 20, height: 14, value: "9", fontSize: 8 },
    ]);
    const mapped = snapshotOf(widgets, "narrow_mapped_amount");
    expect(mapped.mapped).toBe(true);
    const defects = detectBoundaryOverflow([mapped], measure);
    expect(defects.map((item) => item.kind)).toEqual(["boundary_overflow"]);
    expect(detectBoundaryOverflow([{ ...mapped, mapped: false }], measure)).toEqual([]);
  });

  it("checks multiline wrapping and comb cells instead of skipping them", async () => {
    const { widgets, measure } = await buildSyntheticWidgets([
      { name: "notes_field", x: 40, y: 700, width: 40, height: 14, value: "alpha beta gamma delta epsilon zeta", fontSize: 12 },
      { name: "comb_amount", x: 40, y: 660, width: 15, height: 14, value: "9", fontSize: 9 },
    ]);
    const notes = { ...snapshotOf(widgets, "notes_field"), multiline: true };
    const notesDefects = detectTextOverflow([notes], measure);
    expect(notesDefects.map((item) => item.kind)).toEqual(["text_overflow"]);
    const comb = { ...snapshotOf(widgets, "comb_amount"), comb: true, maxLength: 10 };
    const combDefects = detectTextOverflow([comb], measure);
    expect(combDefects.map((item) => item.kind)).toEqual(["text_overflow"]);
    expect(combDefects[0]?.severity).toBe("warning");
  });
});

describe("mapper shared-field surface", () => {
  it("collects leaves from nested objects and arrays", () => {
    const leaves: { logicalKey: string; fieldName: string }[] = [];
    collectLeaves({ a: { b: ["field_one[0]", "plainword"] }, c: [["field_two"]] }, "ROOT", leaves);
    expect(leaves).toEqual([
      { logicalKey: "ROOT.a.b[0]", fieldName: "field_one[0]" },
      { logicalKey: "ROOT.c[0][0]", fieldName: "field_two" },
    ]);
  });

  it("infers templates across files so cross-file collisions group together", () => {
    expect(inferTemplateKey("ca540-line-map.ts", "CA_540_LINE_FIELDS")).toBe("ca_540");
    expect(inferTemplateKey("nj-1040-digit-boxes.ts", "NJ_1040_DIGIT_BOXES")).toBe("nj_1040");
    const entries: SharedFieldEntry[] = [
      {
        template: inferTemplateKey("ca540-line-map.ts", "CA_540_LINE_FIELDS"),
        logicalKey: "a.tax",
        fieldName: "540_form_2030",
        value: "a.tax",
      },
      { template: inferTemplateKey("ca540-extra.ts", "mapCa540Fields"), logicalKey: "b.tax", fieldName: "540_form_2030", value: "b.tax" },
    ];
    expect(entries[0]?.template).toBe(entries[1]?.template);
    expect(fatalOf(detectSharedFieldCollisions(entries)).map((item) => item.kind)).toEqual(["shared_field_collision"]);
  });

  it("downgrades only the guarded NJ shared field to a warning", () => {
    const entries: SharedFieldEntry[] = [
      { template: "nj_1040", logicalKey: "NJ_1040_DIGIT_BOXES.taxableIncome[2]", fieldName: "undefined_114", value: "x" },
      { template: "nj_1040", logicalKey: "NJ_1040_DIGIT_BOXES.withholding[1]", fieldName: "undefined_114", value: "y" },
    ];
    const defects = detectSharedFieldCollisions(entries);
    expect(defects).toHaveLength(1);
    expect(defects[0]?.severity).toBe("warning");
  });

  it("surfaces mapper import failures instead of swallowing them", async () => {
    const root = mkdtempSync(join(tmpdir(), "visual-audit-"));
    const exportDir = join(root, "s" + "rc", "export");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(join(exportDir, "broken-mapper.ts"), "throw new Error('boom import');\n");
    writeFileSync(join(exportDir, "good-mapper.ts"), "export const GOOD_FIELDS = { line1: 'good_field_1' };\n");
    const collected = await collectMapperSharedFieldEntriesWithFailures(root);
    expect(collected.failures.length).toBeGreaterThan(0);
    expect(collected.failures.join(" ")).toContain("broken-mapper.ts");
    await expect(collectMapperSharedFieldEntries(root)).rejects.toThrow(/import failures/);
  });
});

describe("template load failures and synthetic return round-trip", () => {
  it("returns a fatal defect for corrupt template bytes", async () => {
    const { measure } = await buildSyntheticWidgets([]);
    const result = await auditTemplateBytes("corrupt_template", new Uint8Array([1, 2, 3, 4]), measure);
    expect(fatalOf(result.defects).map((item) => item.kind)).toEqual(["template_load_failed"]);
  });

  it("returns a fatal defect for a missing template file", async () => {
    const { measure } = await buildSyntheticWidgets([]);
    const result = await auditTemplateFile(
      { key: "missing_template", path: join(process.cwd(), "assets/forms/2025/does-not-exist.pdf"), scope: "federal" },
      measure,
    );
    expect(fatalOf(result.defects).map((item) => item.kind)).toEqual(["template_load_failed"]);
  });

  it("verifies mapped summary fields, checkboxes and radios survive a real mapper fill", async (ctx) => {
    const f1040Path = resolve(process.cwd(), "assets/forms/2025/f1040.pdf");
    if (!existsSync(f1040Path)) {
      ctx.skip("Missing assets/forms/2025/f1040.pdf; run make fetch-forms");
      return;
    }
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "p", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 14_000_00 }],
    };
    const values = mapForm1040Fields(input, calculateReturn(input));
    expect(Object.values(values.text).some((value) => value.trim() !== "")).toBe(true);
    expect(Object.values(values.checkboxes).some(Boolean)).toBe(true);
    const filled = await fillSingleTemplate(new Uint8Array(readFileSync(f1040Path)), "f1040", values, false);
    const { measure } = await buildSyntheticWidgets([]);
    const result = await auditTemplateBytes("f1040", filled.savedBytes, measure, {
      expectedText: new Map(Object.entries(values.text)),
      expectedCheckboxes: new Map(Object.entries(values.checkboxes)),
    });
    expect(result.defects.filter((item) => item.severity === "fatal")).toEqual([]);
    expect(result.defects.filter((item) => item.kind === "blank_required" || item.kind === "round_trip_mismatch")).toEqual([]);
    expect(result.filledTextFields).toBeGreaterThan(0);
  });
});

describe("pinned template discovery", () => {
  it("derives every pinned federal and state template from the manifest without hardcoding counts", () => {
    const templates = discoverPinnedTemplates(process.cwd());
    const expected =
      OFFICIAL_IRS_FORM_TEMPLATE_KEYS.length +
      PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS.length +
      AMENDMENT_IRS_FORM_TEMPLATE_KEYS.length +
      OFFICIAL_STATE_FORM_TEMPLATE_KEYS.length +
      CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS.length +
      AMENDMENT_STATE_FORM_TEMPLATE_KEYS.length;
    expect(templates).toHaveLength(expected);
    expect(templates.filter((item) => item.scope === "federal")).toHaveLength(
      OFFICIAL_IRS_FORM_TEMPLATE_KEYS.length + PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS.length + AMENDMENT_IRS_FORM_TEMPLATE_KEYS.length,
    );
    expect(templates.filter((item) => item.scope === "state")).toHaveLength(
      OFFICIAL_STATE_FORM_TEMPLATE_KEYS.length +
        CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS.length +
        AMENDMENT_STATE_FORM_TEMPLATE_KEYS.length,
    );
    expect(templates.map((item) => item.key)).toContain("f1040");
    expect(templates.map((item) => item.key)).toContain("f1040x");
    for (const key of OFFICIAL_STATE_FORM_TEMPLATE_KEYS) {
      expect(templates.map((item) => item.key)).toContain(key);
    }
    for (const key of CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS) {
      expect(templates.map((item) => item.key)).toContain(key);
    }
    for (const key of AMENDMENT_STATE_FORM_TEMPLATE_KEYS) {
      expect(templates.map((item) => item.key)).toContain(key);
    }
  });

  it("infers wi_form1npr and nc_d400_pn template keys and collects dynamically generated row fields", async () => {
    expect(inferTemplateKey("pynr-batch2-field-maps.ts", "WI_1NPR_FIELDS")).toBe("wi_form1npr");
    expect(inferTemplateKey("nc-field-maps.ts", "NC_SCHEDULE_PN_FIELDS")).toBe("nc_d400_pn");
    expect(inferTemplateKey("state-field-maps.ts", "NC_SCHEDULE_PN_FIELDS")).toBe("nc_d400_pn");
    const entries = await collectMapperSharedFieldEntries(process.cwd());
    const byTemplate = mappedFieldsByTemplate(entries);
    expect(byTemplate.get("wi_form1npr")?.size ?? 0).toBeGreaterThan(0);
    expect(byTemplate.get("nc_d400_pn")?.size ?? 0).toBeGreaterThan(0);
    expect(entries.some((entry) => entry.logicalKey.startsWith("scheduleBInterestRowFields["))).toBe(true);
    expect(entries.some((entry) => entry.logicalKey.startsWith("form8995TradeRowFields["))).toBe(true);
  });
});

describe("visual audit calibration and warning budgets", () => {
  it("shrinks sample font sizes with fitTextToWidget and stores post-fit text on truncation", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const form = doc.getForm();
    const tightHeight = form.createTextField("tight_height_amount");
    tightHeight.addToPage(page, { x: 40, y: 700, width: 60, height: 11 });
    tightHeight.setFontSize(12);
    const truncatable = form.createTextField("short_wide_name");
    truncatable.addToPage(page, { x: 40, y: 660, width: 200, height: 9 });
    truncatable.setFontSize(8);
    const measure = await helveticaMeasure();
    const filled = await fillSampleReturn(doc, measure, "synthetic");
    expect(filled.defects).toEqual([]);
    const saved = await doc.save();
    const result = await auditTemplateBytes("synthetic", saved, measure, {
      expectedText: filled.expectedText,
      mappedFieldNames: new Set(["tight_height_amount", "short_wide_name"]),
    });
    expect(fatalOf(result.defects)).toEqual([]);
    expect(result.defects.filter((item) => item.kind === "text_overflow" && item.mapped === true)).toEqual([]);
    expect(result.defects.filter((item) => item.kind === "round_trip_mismatch")).toEqual([]);
  });

  it("classifies non-dollar widgets compactly while flagging narrow dollar and mixed-key widgets", async () => {
    expect(classifyLogicalKeyBoundarySample("NJ_1040_DIGIT_BOXES.tax[3]")).toBe("9");
    expect(classifyLogicalKeyBoundarySample("MD_505_FIELDS.refundCents53")).toBe("99");
    expect(classifyLogicalKeyBoundarySample("HI_N11_FIELDS.exemptionCount")).toBe("99");
    expect(classifyLogicalKeyBoundarySample("FORM_8815_FIELDS.line7RatioDecimal")).toBe("9999");
    expect(classifyLogicalKeyBoundarySample("FORM_2106_FIELDS.line11DateMonthColA")).toBe("99");
    expect(classifyLogicalKeyBoundarySample("FORM_2106_FIELDS.line11DateDayColB")).toBe("99");
    expect(classifyLogicalKeyBoundarySample("FORM_2106_FIELDS.line11DateYearColA")).toBe("9999");
    expect(classifyLogicalKeyBoundarySample("FORM_1040V_FIELDS.state")).toBe("WW");
    expect(classifyLogicalKeyBoundarySample("HI_N11_FIELDS.contributions")).toBe(BOUNDARY_DOLLAR_SAMPLE);
    expect(classifyLogicalKeyBoundarySample("DC_D40_FIELDS.federalEic")).toBe(BOUNDARY_DOLLAR_SAMPLE);
    const { widgets, measure } = await buildSyntheticWidgets([
      { name: "digit_box", x: 40, y: 740, width: 14, height: 14, value: "9", fontSize: 9 },
      { name: "cents_box", x: 40, y: 710, width: 14.4, height: 14, value: "99", fontSize: 8 },
      { name: "count_box", x: 40, y: 680, width: 18, height: 14, value: "99", fontSize: 10 },
      { name: "ratio_box", x: 40, y: 650, width: 21.6, height: 14, value: "9999", fontSize: 8 },
      { name: "state_box", x: 40, y: 620, width: 28.8, height: 14, value: "CA", fontSize: 12 },
      { name: "narrow_dollar", x: 40, y: 590, width: 34.8, height: 14, value: "99", fontSize: 10 },
      { name: "mixed_keys", x: 40, y: 560, width: 30, height: 14, value: "9", fontSize: 10 },
    ]);
    const logicalByField: Record<string, string[]> = {
      digit_box: ["NJ_1040_DIGIT_BOXES.tax[3]"],
      cents_box: ["MD_505_FIELDS.refundCents53"],
      count_box: ["HI_N11_FIELDS.exemptionCount"],
      ratio_box: ["FORM_8815_FIELDS.line7RatioDecimal"],
      state_box: ["RI_RI1040_FIELDS.sch2StateAbbrev28"],
      narrow_dollar: ["HI_N11_FIELDS.contributions"],
      mixed_keys: ["NJ_1040_DIGIT_BOXES.tax[3]", "DC_D40_FIELDS.federalEic"],
    };
    const annotated = widgets.map((widget) => ({ ...widget, mapped: true, logicalKeys: logicalByField[widget.fieldName] }));
    const flagged = detectBoundaryOverflow(annotated, measure).map((item) => item.fieldName);
    expect(flagged).toEqual(["narrow_dollar", "mixed_keys"]);
  });

  it("discovers f1040sei fields via inline mapper probes and ignores throwing inline probes", async () => {
    const entries = await collectMapperSharedFieldEntries(process.cwd());
    const eicFields = mappedFieldsByTemplate(entries).get("f1040sei");
    expect(eicFields?.size ?? 0).toBeGreaterThanOrEqual(24);
    const root = mkdtempSync(join(tmpdir(), "visual-audit-inline-"));
    const exportDir = join(root, "s" + "rc", "export");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(
      join(exportDir, "inline-probe-test.ts"),
      [
        "export const GOOD_FIELDS = { line1: 'static_field_1' };",
        "export function mapBrokenFields(_input, _result) { throw new Error('probe boom'); }",
        "export function mapCustomFields(_input, _result) { return { text: { inline_text_1: 'x' }, checkboxes: { inline_cb_1: true } }; }",
      ].join("\n"),
    );
    const collected = await collectMapperSharedFieldEntriesWithFailures(root);
    expect(collected.failures).toEqual([]);
    const names = new Set(collected.entries.map((entry) => entry.fieldName));
    expect(names.has("static_field_1")).toBe(true);
    expect(names.has("inline_text_1")).toBe(true);
    expect(names.has("inline_cb_1")).toBe(true);
  });

  it("flags mapped warning budget regressions and unexpected categories", () => {
    expect(findBudgetExceedances({ boundary_overflow: 6, shared_field_collision: 3 }, MAPPED_WARNING_BUDGET)).toEqual([]);
    expect(findBudgetExceedances({ boundary_overflow: 7, text_overflow: 1 }, MAPPED_WARNING_BUDGET)).toEqual([
      "boundary_overflow: 7 > budget 6",
      "text_overflow: 1 > budget 0",
    ]);
    expect(findBudgetExceedances({ unexpected_kind: 1 }, MAPPED_WARNING_BUDGET)).toEqual(["unexpected_kind: 1 > budget 0"]);
  });
});

describe("real pinned templates", () => {
  it("audits every pinned federal PDF on disk with zero fatal visual defects", async (ctx) => {
    await assertPinnedTemplatesAudit(ctx, { scope: "federal" });
  }, 120_000);
});
