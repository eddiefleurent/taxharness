import type { CapitalLot } from "../../tax/core/schemas.js";

export function prepareEngineCapitalBox(record: Record<string, unknown>, warn: (message: string) => void) {
  const box = record.form8949Box;
  if (box === undefined) return;
  if (typeof box !== "string" || !/^[A-L]$/.test(box)) {
    warn("The Form 8949 box is not recognized. Verify the submitted sale category.");
    return;
  }
  const canonical = {
    source: box < "G" ? "1099-b" : "crypto",
    term: "ABCGHI".includes(box) ? "short" : "long",
    covered: "ADGJ".includes(box),
    reportedOn1099B: !"CFIL".includes(box),
  };
  if (Object.entries(canonical).some(([key, value]) => record[key] !== undefined && record[key] !== value))
    warn("Submitted source, term, coverage or reporting conflicts with the printed Form 8949 box. The printed box was used.");
  Object.assign(record, canonical);
}

export function applyBrokerWrapperSource(arrays: Partial<Record<string, unknown[]>>, formType: string | undefined) {
  const source = formType === "1099-da" ? "crypto" : formType === "1099-b" ? "1099-b" : undefined;
  if (source)
    for (const key of ["capitalLots", "form1099BSummaries"]) {
      const rows = arrays[key];
      if (rows) arrays[key] = rows.map((row) => (row && typeof row === "object" && !Array.isArray(row) ? { source, ...row } : row));
    }
  return arrays;
}

export function printedWashSaleCents(lot: CapitalLot): number {
  return lot.adjustmentCode === "W" && lot.adjustmentCents !== undefined ? Math.max(0, lot.adjustmentCents) : lot.washSaleDisallowedCents;
}

export interface EngineSaleEvidence {
  unnamed: boolean;
  gainLossCents?: number;
  form8949Box?: string;
  covered?: boolean;
  reportedOn1099B?: boolean;
}

export function engineSaleEvidence(prepared: Record<string, unknown>, gain: unknown, unnamed: boolean): EngineSaleEvidence {
  return {
    unnamed,
    gainLossCents: typeof gain === "number" && Number.isSafeInteger(gain) ? gain : undefined,
    form8949Box: typeof prepared.form8949Box === "string" && /^[A-L]$/.test(prepared.form8949Box) ? prepared.form8949Box : undefined,
    covered: typeof prepared.covered === "boolean" ? prepared.covered : undefined,
    reportedOn1099B: typeof prepared.reportedOn1099B === "boolean" ? prepared.reportedOn1099B : undefined,
  };
}
