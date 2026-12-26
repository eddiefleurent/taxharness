import { expect, it } from "vitest";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

it.each(["cents", "wholeDollar"])("rejects swapped bases within one TXF category in %s mode", (roundingMode) => {
  for (const term of ["short", "long"]) {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      roundingMode,
      capitalLots: ["Alpha", "Beta"].map((description, index) => ({
        id: description,
        description,
        source: "1099-b",
        broker: "Synthetic",
        term,
        covered: true,
        costBasisCents: index ? 20000 : 10000,
        proceedsCents: index ? 25000 : 15000,
      })),
    });
    const result = calculateReturn(input);
    const txf = exportTxf(input);
    expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
    const swapped = txf.replace(/\$(100|200)\.00/g, (value) => (value === "$100.00" ? "$200.00" : "$100.00"));
    const gains = (text: string) => parseTxf(text).capitalLots.map((lot) => lot.proceedsCents - lot.costBasisCents);
    expect(gains(txf)).toEqual([5000, 5000]);
    expect(gains(swapped)).toEqual([-5000, 15000]);
    expect(() => reconcileTxfExport(input, result, swapped)).toThrow(ExportReconciliationError);
  }
});
