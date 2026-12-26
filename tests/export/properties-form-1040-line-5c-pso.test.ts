import { existsSync, readFileSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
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

async function line5cBoxes(taxYear: number): Promise<string[]> {
  const { labels, boxes } = await pageOneMarks(`assets/forms/${taxYear}/f1040.pdf`);
  const [label, ...others] = labels.filter(({ text }) => /\bPSO\b/.test(text));
  if (!label || others.length > 0) throw new Error(`Expected PSO once on page 1 of the ${taxYear} Form 1040`);
  const row = boxes.filter((box) => Math.abs(box.y - label.y) < 6).sort((left, right) => left.x - right.x);
  const beforePso = row.filter((box) => box.x < label.x);
  if (beforePso.length !== 2) throw new Error(`PSO is not the second box: ${JSON.stringify({ label, row })}`);
  return row.map((box) => box.text);
}

describe("Form 1040 line 5c, public safety officer box", () => {
  test("is the second of the three boxes printed on line 5c of the official 2025 form", async () => {
    expect(await line5cBoxes(2025)).toEqual([38, 39, 40].map((box) => `topmostSubform[0].Page1[0].c1_${box}[0]`));
  });

  it.skipIf(!existsSync("assets/forms/2026/f1040.pdf"))("is the second of the three boxes on the 2026 form too", async () => {
    expect(await line5cBoxes(2026)).toEqual([40, 41, 42].map((box) => `topmostSubform[0].Page1[0].c1_${box}[0]`));
  });
});
