import * as fc from "fast-check";
import { PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { FORM_8949_PART1_BOX_FIELDS, FORM_8949_PART2_BOX_FIELDS, FORM_8949_TOTAL_FIELDS } from "../../src/export/federal/f8949-fields.js";
import { indexPdfJsFieldObjects, inspectRawPdfStructure } from "../../src/export/pdf/pdf-acroform-structure.js";
import { RESIDENCY_MARKERS } from "../../src/export/states/acroform-packet-state-sources.js";
import { AL_FORM40_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { DC_D40_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import { DC_D40_PART_YEAR_FIELDS } from "../../src/export/states/pynr-mi-dc-field-maps.js";

type CheckboxSpec = {
  name: string;
  v?: string;
  as?: string;
  indirectAs?: boolean;
  ff?: number;
  widgets?: ReadonlyArray<{ as?: string; v?: string }>;
};

async function buildWidgetlessPdf(
  prefix: string,
  textFields: Readonly<Record<string, string>>,
  checkboxes: readonly CheckboxSpec[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const kids = [
    ...Object.entries(textFields).map(([name, value]) =>
      doc.context.register(doc.context.obj({ FT: PDFName.of("Tx"), T: PDFString.of(name), V: PDFString.of(value) })),
    ),
    ...checkboxes.map((box) => {
      const asVal = box.as === undefined ? undefined : box.indirectAs ? doc.context.register(PDFName.of(box.as)) : PDFName.of(box.as);
      const widgets = box.widgets?.map((widget) =>
        doc.context.register(
          doc.context.obj({
            Type: PDFName.of("Annot"),
            Subtype: PDFName.of("Widget"),
            ...(widget.v !== undefined ? { V: PDFName.of(widget.v) } : {}),
            ...(widget.as !== undefined ? { AS: PDFName.of(widget.as) } : {}),
          }),
        ),
      );
      return doc.context.register(
        doc.context.obj({
          FT: PDFName.of("Btn"),
          T: PDFString.of(box.name),
          ...(box.ff !== undefined ? { Ff: PDFNumber.of(box.ff) } : {}),
          ...(box.v !== undefined ? { V: PDFName.of(box.v) } : {}),
          ...(asVal !== undefined ? { AS: asVal } : {}),
          ...(widgets !== undefined ? { Kids: widgets } : {}),
        }),
      );
    }),
  ];
  const rootField = doc.context.register(doc.context.obj({ T: PDFString.of(prefix), Kids: kids }));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(doc.context.obj({ Fields: [rootField] })));
  return doc.save({ useObjectStreams: false });
}

describe("raw AcroForm fallback checkbox state extraction and merging", { timeout: 120_000 }, () => {
  it("populates fallback.checked from /V, falls back to /AS, preserves /V precedence, and handles multi-widget boxes", async () => {
    const bytes = await buildWidgetlessPdf("test", {}, [
      { name: "v_yes", v: "Yes" },
      { name: "v_off", v: "Off" },
      { name: "v_off_stale_as", v: "Off", as: "Yes" },
      { name: "as_yes", as: "Yes" },
      { name: "as_indirect_yes", as: "On", indirectAs: true },
      { name: "as_off", as: "Off" },
      { name: "multi_unchecked_first", widgets: [{ as: "Off" }, { as: "Yes" }] },
      { name: "multi_checked_first", widgets: [{ as: "Yes" }, { as: "Off" }] },
      { name: "multi_v_off_stale_as", v: "Off", widgets: [{ as: "Yes" }, { as: "Off" }] },
      { name: "push_btn", v: "Yes", ff: 1 << 16 },
      { name: "radio_btn", v: "Yes", ff: 1 << 15 },
    ]);

    const inspected = await inspectRawPdfStructure(bytes, false);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    const { checkboxFields, checked } = inspected.fallback;
    expect(checkboxFields.has("test.v_yes")).toBe(true);
    expect(checkboxFields.has("test.v_off")).toBe(true);
    expect(checkboxFields.has("test.v_off_stale_as")).toBe(true);
    expect(checkboxFields.has("test.as_yes")).toBe(true);
    expect(checkboxFields.has("test.as_indirect_yes")).toBe(true);
    expect(checkboxFields.has("test.as_off")).toBe(true);
    expect(checkboxFields.has("test.multi_unchecked_first")).toBe(true);
    expect(checkboxFields.has("test.multi_checked_first")).toBe(true);
    expect(checkboxFields.has("test.multi_v_off_stale_as")).toBe(true);
    expect(checkboxFields.has("test.push_btn")).toBe(false);
    expect(checkboxFields.has("test.radio_btn")).toBe(false);

    expect([...checked].sort()).toEqual([
      "test.as_indirect_yes",
      "test.as_yes",
      "test.multi_checked_first",
      "test.multi_unchecked_first",
      "test.v_yes",
    ]);

    const merged = indexPdfJsFieldObjects(
      {
        "test.v_yes": [{ type: "checkbox", value: "Off", exportValues: "Yes" }],
        "test.pdfjs_only": [{ type: "checkbox", value: "Yes", exportValues: "Yes" }],
      },
      inspected.fallback,
    );
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;

    expect(merged.index.checked.has("test.v_yes")).toBe(false);
    expect(merged.index.checked.has("test.pdfjs_only")).toBe(true);
    expect(merged.index.checked.has("test.as_yes")).toBe(true);
    expect(merged.index.checked.has("test.as_indirect_yes")).toBe(true);
    expect(merged.index.checked.has("test.multi_unchecked_first")).toBe(true);
    expect(merged.index.checked.has("test.v_off_stale_as")).toBe(false);
  });

  it("extracts Form 8949 Part I and Part II totals when box checkboxes are widget-less", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1_000, max: 200_000 }),
        fc.integer({ min: 500, max: 100_000 }),
        fc.constantFrom("V", "AS"),
        async (proceeds, basis, stateKey) => {
          const gain = proceeds - basis;
          const boxEntry = (name: string, active: boolean): CheckboxSpec =>
            stateKey === "V" ? { name, v: active ? "1" : "Off" } : { name, as: active ? "1" : "Off" };

          const bytes = await buildWidgetlessPdf(
            "f8949",
            {
              [FORM_8949_TOTAL_FIELDS.part1Proceeds]: String(proceeds),
              [FORM_8949_TOTAL_FIELDS.part1Basis]: String(basis),
              [FORM_8949_TOTAL_FIELDS.part1Adjustments]: "0",
              [FORM_8949_TOTAL_FIELDS.part1GainLoss]: String(gain),
              [FORM_8949_TOTAL_FIELDS.part2Proceeds]: String(proceeds + 500),
              [FORM_8949_TOTAL_FIELDS.part2Basis]: String(basis),
              [FORM_8949_TOTAL_FIELDS.part2Adjustments]: "0",
              [FORM_8949_TOTAL_FIELDS.part2GainLoss]: String(gain + 500),
            },
            [
              ...Object.entries(FORM_8949_PART1_BOX_FIELDS).map(([box, field]) => boxEntry(field, box === "A")),
              ...Object.entries(FORM_8949_PART2_BOX_FIELDS).map(([box, field]) => boxEntry(field, box === "D")),
            ],
          );

          const result = await acroformToFiledPacket(bytes);
          expect(result.ok).toBe(true);
          if (!result.ok) return;

          expect(result.packet.lines).toEqual([
            { form: "Form 8949", line: "A.d", amountCents: proceeds * 100 },
            { form: "Form 8949", line: "A.e", amountCents: basis * 100 },
            { form: "Form 8949", line: "A.g", amountCents: 0 },
            { form: "Form 8949", line: "A.h", amountCents: gain * 100 },
            { form: "Form 8949", line: "D.d", amountCents: (proceeds + 500) * 100 },
            { form: "Form 8949", line: "D.e", amountCents: basis * 100 },
            { form: "Form 8949", line: "D.g", amountCents: 0 },
            { form: "Form 8949", line: "D.h", amountCents: (gain + 500) * 100 },
          ]);
        },
      ),
      { numRuns: 6 },
    );
  });

  it("classifies AL Form 40 and DC D-40 part-year vs full-year returns with widget-less residency checkboxes", async () => {
    const alFields = {
      [AL_FORM40_FIELDS.alAgi]: "50000",
      [AL_FORM40_FIELDS.taxableIncome]: "42000",
      [AL_FORM40_FIELDS.totalTaxLiability]: "2100",
    };
    const dcFields = {
      [DC_D40_FIELDS.dcAgi]: "60000",
      [DC_D40_FIELDS.deduction]: "15000",
      [DC_D40_FIELDS.taxableIncome]: "45000",
      [DC_D40_FIELDS.tax]: "2700",
    };

    const cases: ReadonlyArray<{
      prefix: string;
      state: string;
      fields: Readonly<Record<string, string>>;
      checkbox: CheckboxSpec;
      expectedLines: readonly string[];
    }> = [
      {
        prefix: "al_40",
        state: "AL",
        fields: alFields,
        checkbox: { name: RESIDENCY_MARKERS.al_40.checkbox, v: "Yes" },
        expectedLines: ["AL Income", "Tax", "Taxable"],
      },
      {
        prefix: "al_40",
        state: "AL",
        fields: alFields,
        checkbox: { name: RESIDENCY_MARKERS.al_40.checkbox, as: "Yes" },
        expectedLines: ["AL Income", "Tax", "Taxable"],
      },
      {
        prefix: "al_40",
        state: "AL",
        fields: alFields,
        checkbox: { name: RESIDENCY_MARKERS.al_40.checkbox, v: "Off", as: "Yes" },
        expectedLines: ["10", "6"],
      },
      {
        prefix: "dc_d40",
        state: "DC",
        fields: dcFields,
        checkbox: { name: DC_D40_PART_YEAR_FIELDS.partYearCheckbox, v: "Yes" },
        expectedLines: ["Deductions", "Line 8", "Tax", "Taxable"],
      },
      {
        prefix: "dc_d40",
        state: "DC",
        fields: dcFields,
        checkbox: { name: DC_D40_PART_YEAR_FIELDS.partYearCheckbox, as: "Yes" },
        expectedLines: ["Deductions", "Line 8", "Tax", "Taxable"],
      },
      {
        prefix: "dc_d40",
        state: "DC",
        fields: dcFields,
        checkbox: { name: DC_D40_PART_YEAR_FIELDS.partYearCheckbox, v: "Off", as: "Yes" },
        expectedLines: ["1", "3", "4"],
      },
    ];

    for (const testCase of cases) {
      const bytes = await buildWidgetlessPdf(testCase.prefix, testCase.fields, [testCase.checkbox]);
      const result = await acroformToFiledPacket(bytes);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const lines = result.packet.lines
        .filter((row) => row.state === testCase.state)
        .map((row) => row.line)
        .sort();
      expect(lines).toEqual(testCase.expectedLines);
    }
  });
});
