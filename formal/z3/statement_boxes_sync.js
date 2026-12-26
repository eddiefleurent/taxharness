import { Form1095ASchema } from "../../src/tax/core/schemas.ts";
import { form8949Box } from "../../src/tax/form-8949-boxes.ts";

const coverage = (month) => ({ month, enrollmentPremiumsCents: 100, slcspCents: 100, aptcCents: 50 });

export function run(c) {
  if (c.kind === "coverage") {
    const parsed = Form1095ASchema.safeParse({ id: "policy", ...(c.months.length > 0 && { months: c.months.map(coverage) }) });
    return parsed.success && parsed.data.months.length === c.months.length;
  }
  return form8949Box({
    id: "lot",
    source: c.source,
    broker: "B",
    description: "D",
    term: c.term,
    covered: c.covered,
    ...(c.reported !== null && { reportedOn1099B: c.reported }),
    proceedsCents: 100,
    costBasisCents: 50,
    washSaleDisallowedCents: 0,
  });
}
