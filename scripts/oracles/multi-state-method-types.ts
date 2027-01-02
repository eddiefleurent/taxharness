export type ApportionedResidency = "nonresident" | "part_year";

export type OracleMethod =
  | {
      kind: "resident";
      refundableCredits?: readonly string[];
      unproratedTaxes?: readonly string[];
      refundableExcessOtherStateTax?: boolean;
      creditIncomeVariable?: string;
      creditRateByYear?: Readonly<Partial<Record<number, number>>>;
      scopeGapReason?: string;
    }
  | { kind: "local_tax"; variable: string; scopeGapReason?: string }
  | {
      kind: "ratio_of_tax";
      ratioDecimals?: number;
      incomeVariable?: string;
      residentOnlyCredits?: readonly string[];
      unproratedTaxes?: readonly string[];
      roundedRate?: { taxableVariable: string; taxVariable: string; decimals: number };
      surtax?: { taxableVariable: string; rate: number };
    }
  | {
      kind: "apportioned_income";
      entity: "person" | "tax_unit";
      taxableVariable: string;
      taxVariable: string;
      deductions: "prorated" | "full";
      incomeVariable?: string;
      incomeAddbacks?: readonly string[];
      ratioDecimals?: number;
      deductionRatio?: number;
      timeBasedDeductions?: { variables: readonly string[]; ratio: number } | { variables: readonly string[]; useIncomeRatio: true };
      creditRatio?: number;
      refundableCredits?: readonly string[];
      limitedResidentCredits?: readonly string[];
      residentOnlyCredits?: readonly string[];
      unproratedTaxes?: readonly string[];
    }
  | { kind: "scope_gap"; reason: string };

export interface CitedMethod {
  method: OracleMethod;
  citation: string;
}
