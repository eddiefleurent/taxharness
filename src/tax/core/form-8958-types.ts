export type Form8958NamedLineKey =
  | "wages"
  | "interest"
  | "dividends"
  | "stateTaxRefund"
  | "selfEmployment"
  | "capitalGains"
  | "pension"
  | "rentsRoyalties"
  | "seTaxDeduction"
  | "seTax"
  | "taxesWithheld";

export type Form8958LineKey = Form8958NamedLineKey | "otherItems";

export interface Form8958LineResult {
  lineNumber: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  key: Form8958LineKey;
  label: string;
  totalCents: number;
  taxpayerCents: number;
  spouseCents: number;
  allocatedSumCents: number;
  discrepancyCents: number;
  balanced: boolean;
}

export interface Form8958Result {
  spouseAllocationConfirmed: boolean;
  lines: Form8958LineResult[];
  totalAmountCents: number;
  totalTaxpayerAllocatedCents: number;
  totalSpouseAllocatedCents: number;
  allRowsBalanced: boolean;
  unbalancedLines: number[];
  missingReportedCategories: Form8958LineKey[];
  coversReportedIncome: boolean;
  isComplete: boolean;
}
