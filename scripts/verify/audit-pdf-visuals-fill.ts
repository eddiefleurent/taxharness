import { PDFCheckBox, PDFDocument, PDFDropdown, PDFRadioGroup, PDFTextField, StandardFonts } from "pdf-lib";
import type { RadioFieldValue } from "../../src/export/field-format.js";
import { selectRadioGroupValue } from "../../src/export/pdf/pdf-readback.js";
import { fitTextToWidget } from "../../src/export/pdf/pdf-text-fit.js";
import {
  chooseSampleForRect,
  normalizeRect,
  parseDefaultAppearanceFontSize,
  type TextMeasure,
  type VisualDefect,
} from "./audit-pdf-visuals-checks.js";

export async function helveticaMeasure(): Promise<TextMeasure> {
  const doc = await PDFDocument.create();
  const font = await doc.embedStandardFont(StandardFonts.Helvetica);
  return (text, size) => font.widthOfTextAtSize(text, size);
}

export interface SampleFillResult {
  expectedText: Map<string, string>;
  expectedFlags: Map<string, string>;
  defects: VisualDefect[];
}

export async function fillSampleReturn(
  doc: PDFDocument,
  measure: TextMeasure,
  template: string,
  mappedFieldNames?: ReadonlySet<string>,
  mappedRadioOptions?: ReadonlyMap<string, readonly RadioFieldValue[]>,
): Promise<SampleFillResult> {
  const expectedText = new Map<string, string>();
  const expectedFlags = new Map<string, string>();
  const defects: VisualDefect[] = [];
  const helvetica = doc.embedStandardFont(StandardFonts.Helvetica);
  const seenRadioGroups = new Set<string>();
  const fail = (fieldName: string, detail: string, forceMapped = false): void => {
    const mapped = forceMapped || (mappedFieldNames ? mappedFieldNames.has(fieldName) : true);
    defects.push({ template, page: -1, fieldName, kind: "fill_failed", severity: mapped ? "fatal" : "warning", mapped, detail });
  };
  for (const field of doc.getForm().getFields()) {
    const name = field.getName();
    if (field instanceof PDFTextField) {
      const widgets = field.acroField.getWidgets();
      if (widgets.length === 0) continue;
      const rects = widgets.map((widget) => {
        const raw = widget.getRectangle();
        return normalizeRect(raw.x, raw.y, raw.width, raw.height);
      });
      const firstRect = rects[0];
      if (firstRect === undefined) continue;
      const rect = rects.reduce((smallest, current) => (current.width < smallest.width ? current : smallest), firstRect);
      const fontSize =
        parseDefaultAppearanceFontSize(widgets[0]?.getDefaultAppearance()) ||
        parseDefaultAppearanceFontSize(field.acroField.getDefaultAppearance());
      const chosen = chooseSampleForRect(rect, fontSize, measure);
      const maxLen = field.getMaxLength();
      const sample = chosen !== undefined && maxLen && maxLen > 0 ? chosen.slice(0, maxLen) : chosen;
      if (sample === undefined) {
        fail(name, `no boundary sample fits a ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}pt widget at minimum font size`);
        continue;
      }
      try {
        const fit = fitTextToWidget(field, sample, helvetica);
        expectedText.set(name, fit.truncated ? (field.getText() ?? "") : sample);
      } catch {
        fail(name, "setText failed for sample value");
      }
      continue;
    }
    if (field instanceof PDFCheckBox) {
      try {
        field.check();
        expectedFlags.set(name, "checked");
      } catch {
        fail(name, "check failed for sample value");
      }
      continue;
    }
    if (field instanceof PDFRadioGroup) {
      seenRadioGroups.add(name);
      const mappedOptions = mappedRadioOptions?.get(name);
      if (mappedOptions && mappedOptions.length > 0) {
        let lastSelected: string | undefined;
        let allOk = true;
        for (const option of mappedOptions) {
          let outcome: { ok: true } | { ok: false; reason: string };
          try {
            outcome = selectRadioGroupValue(field, option);
          } catch {
            outcome = { ok: false, reason: "unexpected error while selecting radio option" };
          }
          if (!outcome.ok) {
            fail(name, `mapped radio option ${JSON.stringify(option)} failed (${outcome.reason})`, true);
            allOk = false;
            continue;
          }
          lastSelected = typeof option === "string" ? option : field.getSelected();
        }
        if (allOk && lastSelected !== undefined) {
          expectedFlags.set(name, lastSelected);
        }
        continue;
      }
      try {
        const first = field.getOptions()[0];
        if (first !== undefined) {
          field.select(first);
          expectedFlags.set(name, first);
        }
      } catch {
        fail(name, "select failed for sample value");
      }
      continue;
    }
    if (field instanceof PDFDropdown) {
      try {
        const first = field.getOptions()[0];
        if (first !== undefined) {
          field.select(first);
          expectedFlags.set(name, first);
        }
      } catch {
        fail(name, "select failed for sample value");
      }
    }
  }
  if (mappedRadioOptions) {
    for (const fieldName of mappedRadioOptions.keys()) {
      if (!seenRadioGroups.has(fieldName)) {
        fail(fieldName, `mapped radio group "${fieldName}" is missing or not a PDFRadioGroup`, true);
      }
    }
  }
  return { expectedText, expectedFlags, defects };
}
