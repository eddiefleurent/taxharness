import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import type { calculateReturn } from "../../src/tax/engine.js";

export function baseDraft(
  state: "AL" | "AR" | "MO" | "SC" | "LA" | "MS",
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              state,
              box17StateWithheldCents: 0,
            },
          ]
        : [],
    ...extra,
  };
}

export function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}
