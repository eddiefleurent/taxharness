import type { CapitalLot } from "./core/schemas.js";

export type ReportingBox = "A" | "B" | "C" | "G" | "H" | "I" | "D" | "E" | "F" | "J" | "K" | "L";

export const SHORT_TERM_LINE_BOXES = [
  ["A", "G"],
  ["B", "H"],
  ["C", "I"],
] as const satisfies readonly (readonly ReportingBox[])[];
export const LONG_TERM_LINE_BOXES = [
  ["D", "J"],
  ["E", "K"],
  ["F", "L"],
] as const satisfies readonly (readonly ReportingBox[])[];

export function isBrokerReportedLot(lot: Pick<CapitalLot, "reportedOn1099B">): boolean {
  const reported = lot.reportedOn1099B;
  if (reported === false) return false;
  return true;
}

export function form8949Box(lot: CapitalLot): ReportingBox {
  if (lot.source === "crypto") {
    if (!isBrokerReportedLot(lot)) return lot.term === "short" ? "I" : "L";
    if (lot.covered) return lot.term === "short" ? "G" : "J";
    return lot.term === "short" ? "H" : "K";
  }
  if (!isBrokerReportedLot(lot)) return lot.term === "short" ? "C" : "F";
  if (lot.covered) return lot.term === "short" ? "A" : "D";
  return lot.term === "short" ? "B" : "E";
}

export function lotsInBoxes(lots: readonly CapitalLot[], boxes: readonly ReportingBox[]): CapitalLot[] {
  return lots.filter((lot) => boxes.includes(form8949Box(lot)));
}
