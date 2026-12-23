import type { TaxReturnInput } from "./core/schemas.js";

export type ForeignTaxVintage = NonNullable<TaxReturnInput["foreignTaxCreditVintages"]>[number];

export interface VintageLedger {
  expiredVintages: ForeignTaxVintage[];
  expiredCents: number;
  appliedCarryforwardCents: number;
  currentExcessCents: number;
  remainingVintages: ForeignTaxVintage[];
}
