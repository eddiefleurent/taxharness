import { buildFilingTransferSheet, type FilingLine } from "../../export/transfer-sheet.js";
import { formatUsd } from "../../tax/core/money.js";
import type { StateCode } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";

export function workspaceTransferLines(result: TaxCalculationResult | null, state: StateCode | null): FilingLine[] {
  if (!result) return [];
  return buildFilingTransferSheet(result).filter(
    (line) => (state !== null && state !== "none") || (result.stateReturns?.length ?? 0) > 0 || line.form !== result.state.formName,
  );
}

export function plainAmount(cents: number): string {
  return formatUsd(cents).replace(/[$,]/g, "");
}

export function groupByForm(lines: readonly FilingLine[]): [FilingLine["form"], FilingLine[]][] {
  const groups = new Map<FilingLine["form"], FilingLine[]>();
  for (const line of lines) {
    const existing = groups.get(line.form);
    if (existing) existing.push(line);
    else groups.set(line.form, [line]);
  }
  return [...groups.entries()];
}
