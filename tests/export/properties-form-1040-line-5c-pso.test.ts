import { readFileSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect } from "vitest";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

interface Mark {
  text: string;
  x: number;
  y: number;
}

async function pageOneMarks(path: string): Promise<{ labels: Mark[]; boxes: Mark[] }> {
  const task = getDocument({ data: new Uint8Array(readFileSync(path)) });
  try {
    const page = await (await task.promise).getPage(1);
    const { items } = await page.getTextContent();
    const labels = items.flatMap((item) =>
      "str" in item && item.str.trim() ? [{ text: item.str.trim(), x: Number(item.transform[4]), y: Number(item.transform[5]) }] : [],
    );
    const annotations = await page.getAnnotations();
    const boxes = annotations
      .filter((annotation) => annotation.checkBox === true)
      .map(({ fieldName, rect }) => ({ text: String(fieldName), x: Number(rect[0]), y: Number(rect[1]) }));
    return { labels, boxes };
  } finally {
    await task.destroy();
  }
}

describe("Form 1040 line 5c, public safety officer box", () => {
  test("is the checkbox printed next to PSO on the official 2025 form", async () => {
    const { labels, boxes } = await pageOneMarks("assets/forms/2025/f1040.pdf");
    const label = labels.find(({ text }) => /\bPSO\b/.test(text));
    const near = (mark: Mark) => label !== undefined && Math.abs(mark.y - label.y) < 30;
    const found = boxes
      .filter((box) => label !== undefined && Math.abs(box.y - label.y) < 6 && box.x < label.x)
      .sort((left, right) => right.x - left.x)[0];
    const context = JSON.stringify({ label, labels: labels.filter(near), boxes: boxes.filter(near) });
    expect(found?.text, context).toBe("topmostSubform[0].Page1[0].c1_39[0]");
  });
});
