import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { fillTemplateDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { secondOpinion } from "../../src/tax/index.js";

const template = "assets/forms/2026/states/hi_n15.pdf";

function draft(taxYear: 2025 | 2026, income: number, withheld: number, residency: "part_year" | "nonresident"): TaxReturnInputDraft {
  return {
    taxYear,
    state: "HI",
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: income
      ? [
          {
            id: "w",
            owner: "primary",
            employer: "Synthetic",
            state: "HI",
            box1WagesCents: income * 200,
            box2FedWithheldCents: 0,
            box16StateWagesCents: income * 100,
            box17StateWithheldCents: withheld * 100,
          },
        ]
      : [],
    partYearStates: [
      {
        state: "HI",
        residency,
        apportionmentRatio: income ? 0.5 : 0,
        ...(residency === "part_year" ? { startDate: `${taxYear}-01-01`, endDate: `${taxYear}-06-30` } : {}),
      },
    ],
  };
}

function mapped(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((entry) => entry.code === "HI");
  const spec = plan?.specs[0];
  if (!plan || !spec) throw new Error("Missing Hawaii PDF plan");
  expect(spec.key).toBe("hi_n15");
  return {
    plan,
    values: spec.mapFields(input, plan.stateReturn, result, plan.residency),
    reconcile: (readback: ReturnType<typeof readFormFieldValues>) =>
      reconcileStateReadback(spec, readback, input, plan.stateReturn, result, plan.residency),
  };
}

describe("Hawaii TY2026 N-15 AcroForm", () => {
  it("keeps the 2025 field meanings and uses the 2026 layout even for an empty return", () => {
    const previous = mapped(draft(2025, 0, 0, "nonresident"));
    const current = mapped(draft(2026, 0, 0, "nonresident"));
    expect(previous.values.text).toMatchObject({ "40a": "4400", "43": "0", "64a": "0" });
    expect(current.values.text).toMatchObject({ "40a": "8000", "43": "0", "44": "0", "45": "0", "66": "0" });
    expect(current.values.text["64a"]).toBeUndefined();
    expect(current.plan.tier).toBe("worksheet");
    current.reconcile(current.values);
  });

  it.skipIf(!existsSync(template))("fills, reconciles, and imports both residency variants of the official PDF", async () => {
    const bytes = readFileSync(template);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("f59f9f51a182746b31e6479448b0fb32f1beb706e886d347b0d90e75c0423e57");
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 15_000, max: 40_000 }), fc.integer({ min: 3_000, max: 4_000 }), async (income, withheld) => {
        for (const residency of ["part_year", "nonresident"] as const) {
          const sampleWithheld = residency === "part_year" ? withheld : 0;
          const input = TaxReturnInputSchema.parse(draft(2026, income, sampleWithheld, residency));
          const { values, reconcile } = mapped(input);
          const filled = await fillTemplateDocument(bytes, "HI Form N-15", values, false, true);
          expect(filled.diagnostics).toEqual([]);
          const saved = await filled.doc.save();
          const doc = await PDFDocument.load(saved);
          const form = doc.getForm();
          const field = (name: string) => form.getTextField(name).getText();
          expect(field("35b")).toBe(String(income));
          expect(field("40a")).toBe("8000");
          expect(field("40b")).toBe("4000");
          expect(field("43")).toBe("0");
          expect(field("44")).toBe("572");
          expect(field("45")).toBe(String(income - 4572));
          expect(field("56")).toBe(String(sampleWithheld));
          expect(field("60")).toBe(String(sampleWithheld));
          expect(field("66")).toBe(String(Math.max(0, sampleWithheld - Number(field("55")))));
          expect(field("67")).toBe(String(Math.max(0, Number(field("55")) - sampleWithheld)));
          expect(field("ckbox1.0.0") ?? "").toBe(residency === "part_year" ? "X" : "");
          expect(field("ckbox1.0.1") ?? "").toBe(residency === "nonresident" ? "X" : "");
          expect(field("text2") ?? "").toBe(residency === "part_year" ? "063026" : "");
          const readback = readFormFieldValues(doc);
          reconcile(readback);
          expect(() => reconcile({ ...readback, text: { ...readback.text, "45": "0" } })).toThrow(/line_mismatch/);
          const imported = await acroformToFiledPacket(saved);
          if (!imported.ok) throw new Error(imported.error);
          expect(secondOpinion(input, calculateReturn(input), imported.packet, calculateReturn).rows).toContainEqual(
            expect.objectContaining({ form: "State", line: "43", state: "HI", status: "match", deltaCents: 0 }),
          );
          expect(imported).toMatchObject({
            ok: true,
            packet: {
              taxYear: 2026,
              lines: expect.arrayContaining([
                { form: "State", line: "35B", state: "HI", amountCents: income * 100 },
                { form: "State", line: "43", state: "HI", amountCents: (income - 4572) * 100 },
              ]),
            },
          });
        }
      }),
      { numRuns: 4 },
    );
  });
});
