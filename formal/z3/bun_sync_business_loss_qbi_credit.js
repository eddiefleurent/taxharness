import { allocateCentsByBigIntWeights } from "../../src/tax/qbi-shared-deductions.ts";
import { runForm461, runWorksheetB } from "./bun_sync_business_loss_credit_rows.js";

const cases = await Bun.stdin.json();
for (const row of cases) {
  if (row.kind === "qbi_hamilton") {
    const got = allocateCentsByBigIntWeights(row.total, row.weights, row.unit);
    if (JSON.stringify(got) !== JSON.stringify(row.expected.shares)) {
      throw new Error(`qbi_hamilton ${JSON.stringify(row)}: got ${JSON.stringify(got)}`);
    }
    continue;
  }
  const actual = row.kind === "form461" ? runForm461(row) : runWorksheetB(row.params);
  for (const [key, expected] of Object.entries(row.expected)) {
    if (actual[key] !== expected) {
      throw new Error(`${row.kind} ${JSON.stringify(row)}: ${key} got ${actual[key]} expected ${expected}`);
    }
  }
}
console.log(cases.length);
