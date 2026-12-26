import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { officialFormsTest } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";
import { defaultSyntheticTemplate } from "../helpers/synthetic-templates.js";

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

function pensionReturn(taxYear: number, options: { premiumsCents: number; officer?: boolean; iraSepSimple?: boolean }) {
  return TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state: "none",
    form1099Rs: [
      {
        id: "pension",
        payer: "City Fire Pension",
        box1GrossDistributionCents: 40_000_00,
        iraSepSimple: options.iraSepSimple ?? false,
        retiredPublicSafetyOfficer: options.officer ?? true,
        publicSafetyHealthInsurancePremiumsCents: options.premiumsCents,
      },
    ],
  });
}

const PSO_BOX = {
  2025: { map: mapForm1040Fields, field: "topmostSubform[0].Page1[0].c1_39[0]", row: [38, 39, 40] },
  2026: { map: mapForm10402026Fields, field: "topmostSubform[0].Page1[0].c1_41[0]", row: [40, 41, 42] },
} as const;

describe("Form 1040 line 5c, public safety officer box", () => {
  for (const taxYear of [2025, 2026] as const)
    officialFormsTest(taxYear)(`is the second of the three boxes printed on line 5c of the official ${taxYear} form`, async () => {
      const boxes = await line5cBoxes(taxYear);
      expect(boxes).toEqual(PSO_BOX[taxYear].row.map((box) => `topmostSubform[0].Page1[0].c1_${box}[0]`));
      expect(boxes[1]).toBe(PSO_BOX[taxYear].field);
    });

  it("is checked exactly when officer insurance premiums came off a pension, and then needs no manual step", () => {
    runProperty({
      name: "PSO box follows the officer premium exclusion",
      runs: 60,
      baseSeed: 0x0402_0005,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        officer: rng.pick([true, false]),
        iraSepSimple: rng.pick([true, false, false]),
        premiumsCents: rng.pick([0, 1_00, rng.cents(1, 6_000)]),
      }),
      check: ({ taxYear, officer, iraSepSimple, premiumsCents }) => {
        const input = pensionReturn(taxYear, { premiumsCents, officer, iraSepSimple });
        const { map, field } = PSO_BOX[taxYear];
        const { checkboxes, warnings } = map(input, calculateReturn(input));
        expect(checkboxes[field]).toBe(officer && !iraSepSimple && premiumsCents > 0);
        expect(warnings.filter((warning) => /line 5c/.test(warning))).toEqual([]);
      },
    });
  });

  it.each([
    [2022, "next to line 5b"],
    [2023, "next to line 5b"],
    [2024, "next to line 5b"],
    [2025, "line 5c"],
    [2026, "line 5c"],
  ])("leaves a reminder on a %i transfer sheet to mark PSO %s", async (taxYear, place) => {
    for (const premiumsCents of [0, 1, 2_400_00]) {
      const input = pensionReturn(taxYear, { premiumsCents });
      const { readiness } = await generateValidatedFilingPacket(calculateReturn(input), { input });
      const reminders = readiness.manualSteps.filter(({ message }) => message.includes("PSO"));
      expect(reminders.length).toBe(premiumsCents > 0 ? 1 : 0);
      if (reminders[0]) expect(reminders[0].message).toContain(place);
    }
  });

  async function expectFilledBoxAndNoReminder(f1040: Uint8Array | undefined): Promise<void> {
    if (!f1040) throw new Error("Expected a Form 1040 template");
    for (const premiumsCents of [0, 2_400_00]) {
      const input = pensionReturn(2025, { premiumsCents });
      const result = calculateReturn(input);
      const { forms } = await fillOfficialIrsForms(input, result, { f1040 });
      if (!forms.f1040) throw new Error("Expected a filled Form 1040");
      const box = (await PDFDocument.load(forms.f1040)).getForm().getCheckBox(PSO_BOX[2025].field);
      expect(box.isChecked()).toBe(premiumsCents > 0);
      const { fieldCounts, readiness } = await generateValidatedFilingPacket(result, { input, officialTemplates: { f1040 } });
      expect(fieldCounts.f1040).toBeGreaterThan(0);
      expect(readiness.manualSteps.filter(({ message }) => message.includes("PSO"))).toEqual([]);
    }
  }

  it("checks the box and leaves no reminder in a packet with a filled Form 1040", async () => {
    await expectFilledBoxAndNoReminder(await defaultSyntheticTemplate("f1040"));
  });

  officialFormsTest(2025)("does the same on the official 2025 Form 1040", async () => {
    await expectFilledBoxAndNoReminder(new Uint8Array(readFileSync("assets/forms/2025/f1040.pdf")));
  });
});
