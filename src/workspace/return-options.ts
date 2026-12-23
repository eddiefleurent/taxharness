import type { FilingStatus, RoundingMode, StateCode, TaxYear } from "../tax/core/schemas.js";

export interface ReturnOptions {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  state: StateCode;
  roundingMode: RoundingMode;
  qualifyingSurvivingSpouse?: boolean;
}
