import { expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { NJ_1040_DIGIT_BOXES } from "../../src/export/states/nj-1040-digit-boxes.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

it.each([123400, 400000, 9876500])("rejects shifted or crowded NJ withholding boxes for %i cents", (amount) => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NJ",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: "NJ",
        box1WagesCents: 15000000,
        box2FedWithheldCents: 2500000,
        box17StateWithheldCents: amount,
      },
    ],
  });
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((p) => p.code === "NJ");
  const spec = plan?.specs.find((s) => s.key === "nj_1040");
  if (!plan || !spec) throw new Error("Missing NJ return");
  const fields = spec.mapFields(input, plan.stateReturn, result, plan.residency);
  const verify = (text: Record<string, string>) =>
    reconcileStateReadback(spec, { ...fields, text }, input, plan.stateReturn, result, plan.residency);
  verify(fields.text);
  const boxes = NJ_1040_DIGIT_BOXES.withholding;
  const digits = String(amount);
  for (const layout of [`${digits} `, `${digits.slice(0, 1)} ${digits.slice(1)}`]) {
    const text = { ...fields.text };
    boxes.forEach((box, i) => {
      text[box] = layout.padStart(boxes.length).charAt(i).trim();
    });
    expect(() => verify(text)).toThrow(ExportReconciliationError);
  }
  const text = { ...fields.text };
  boxes.forEach((box, i) => {
    text[box] = i === boxes.length - 1 ? digits : "";
  });
  expect(() => verify(text)).toThrow(ExportReconciliationError);
});
