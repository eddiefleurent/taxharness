import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  TAX_YEARS,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { ROUNDING_MODES } from "./property-harness.js";

export const ALL_CELLS: ReadonlyArray<{ taxYear: TaxYear; filingStatus: FilingStatus; roundingMode: RoundingMode }> = TAX_YEARS.flatMap(
  (taxYear) => FILING_STATUSES.flatMap((filingStatus) => ROUNDING_MODES.map((roundingMode) => ({ taxYear, filingStatus, roundingMode }))),
);

export const wage = (box1WagesCents: number, id = "w-primary", owner: "primary" | "spouse" = "primary") => ({
  id,
  owner,
  employer: "Synthetic Co",
  box1WagesCents,
  box2FedWithheldCents: 0,
});

export const baseReturn = (
  cell: { taxYear: TaxYear; filingStatus: FilingStatus; roundingMode: RoundingMode },
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft => ({
  taxYear: cell.taxYear,
  filingStatus: cell.filingStatus,
  roundingMode: cell.roundingMode,
  state: "none",
  federalDependentCredits: { dependents: [] },
  ...overrides,
});
