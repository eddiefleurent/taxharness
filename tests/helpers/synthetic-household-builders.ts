import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";

export const d = (dollars: number): number => Math.round(dollars * 100);

export interface HouseholdFederalOracle {
  wagesCents: number;
  agiCents: number;
  deductionUsed: "standard" | "itemized";
  deductionCents: number;
  taxableIncomeCents: number;
  incomeTaxCents: number;
  niitCents: number;
  additionalMedicareTaxCents: number;
  excessSocialSecurityCreditCents: number;
  totalTaxCents: number;
  totalPaymentsCents: number;
  refundOrOwedCents: number;
  allowableCapitalGainLossCents: number;
  shortTermCarryforwardCents: number;
  longTermCarryforwardCents: number;
}

export interface HouseholdStateOracle {
  code: TaxReturnInputDraft["state"];
  status: "calculated" | "no_income_tax" | "federal_only";
  formName: string | null;
  taxableIncomeCents: number;
  totalTaxCents: number;
  withholdingCents: number;
  estimatedPaymentsCents: number;
  refundCents: number;
  amountOwedCents: number;
  lines: ReadonlyArray<readonly [string, number]>;
}

export interface HouseholdOracle {
  id: string;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  input: TaxReturnInputDraft;
  federal: HouseholdFederalOracle;
  state: HouseholdStateOracle;
  ncZero: boolean;
  ncChildDeductionCents: number;
  ncTaxCents: number;
  warningCodes: readonly string[];
}

export const w2 = (
  id: string,
  employer: string,
  owner: "primary" | "spouse",
  box1: number,
  box2: number,
  state: string,
  box17 = 0,
  box4 = 0,
): NonNullable<TaxReturnInputDraft["w2s"]>[number] => ({
  id,
  owner,
  employer,
  box1WagesCents: box1,
  box2FedWithheldCents: box2,
  socialSecurityTaxWithheldCents: box4,
  state,
  box17StateWithheldCents: box17,
});

export const lot = (
  id: string,
  term: "short" | "long",
  proceeds: number,
  basis: number,
): NonNullable<TaxReturnInputDraft["capitalLots"]>[number] => ({
  id,
  source: "1099-b",
  broker: "Synthetic Broker",
  description: term === "short" ? "Short lot" : "Long lot",
  term,
  proceedsCents: proceeds,
  costBasisCents: basis,
});

export const federal = (fields: HouseholdFederalOracle): HouseholdFederalOracle => fields;

export const noTaxState = (code: HouseholdStateOracle["code"], status: "no_income_tax" | "federal_only"): HouseholdStateOracle => ({
  code,
  status,
  formName: null,
  taxableIncomeCents: 0,
  totalTaxCents: 0,
  withholdingCents: 0,
  estimatedPaymentsCents: 0,
  refundCents: 0,
  amountOwedCents: 0,
  lines: [],
});
