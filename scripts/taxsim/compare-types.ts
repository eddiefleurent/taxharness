export interface TaxsimOutputRow {
  taxsimid: number;
  year: number;
  state: number;
  fiitax: number;
  siitax: number;
  v10: number;
  v18: number;
  v25?: number;
  v43?: number;
  qbid?: number;
}

export interface TaxHarnessExpectation {
  taxsimid: number;
  fiitax: number;
  siitax: number | null;
  v10: number;
  v18: number;
  niit?: number;
  deductibleHalfSeTax?: number;
  qbid?: number;
}

export interface TaxsimDivergence {
  taxsimid: number;
  field: "fiitax" | "siitax" | "v10" | "v18" | "qbid";
  taxharness: number;
  taxsim: number;
  diff: number;
}

export type TaxsimDeltaCategory = "post_2021_law" | "taxsim_2021_deflation" | "taxsim_model_quirk" | "unclassified";

export interface ClassifiedDivergence extends TaxsimDivergence {
  state: string;
  year: number;
  filingStatus: string;
  profile: string;
  category: TaxsimDeltaCategory;
  reason: string;
}

export interface TaxsimComparison {
  compared: number;
  divergences: TaxsimDivergence[];
  missing: number[];
  unexpected: number[];
}

export interface TaxsimClassifiedReport {
  totalDivergences: number;
  byCategory: Record<TaxsimDeltaCategory, number>;
  byState: Record<string, { total: number; unclassified: number; maxAbsDiff: number }>;
  classified: ClassifiedDivergence[];
  unclassified: ClassifiedDivergence[];
}

export const TAXSIM_TOLERANCE_DOLLARS = 1;

export interface Post2021LawDelta {
  effectiveYear: 2022 | 2023;
  summary: string;
}

export const KNOWN_POST_2021_STATE_LAW_DELTAS: Record<string, Post2021LawDelta> = {
  AL: { effectiveYear: 2022, summary: "Act 2022-53 raised standard deduction caps and phaseout thresholds starting TY 2022" },
  AR: { effectiveYear: 2022, summary: "Act 1 of 2021/2022/2023 cut top rate from 5.9% (2021) to 4.9% (2022) and 4.7% (2023)" },
  AZ: { effectiveYear: 2022, summary: "SB 1828/SB 1783 moved from 4-bracket 4.5% (2021) to 2.55%/2.98% (2022) and 2.5% flat (2023)" },
  CO: { effectiveYear: 2022, summary: "Prop 121 reduced flat rate from 4.55% (2021) to 4.40% (2022-2023)" },
  DC: { effectiveYear: 2022, summary: "D.C. Law 24-45 added 9.25%/9.75%/10.75% brackets over $250k/$500k/$1M starting TY 2022" },
  GA: { effectiveYear: 2022, summary: "HB 593 increased standard deductions starting TY 2022 ($5,400 Single / $7,100 MFJ)" },
  IA: { effectiveYear: 2023, summary: "HF 2317 repealed federal tax deductibility and cut top rate from 8.53% to 6.0% starting TY 2023" },
  ID: { effectiveYear: 2022, summary: "HB 436/HB 1 cut top rate from 6.5% (2021) to 6.0% (2022) and 5.8% flat (2023)" },
  IN: { effectiveYear: 2023, summary: "HEA 1002 reduced flat rate from 3.23% (2022) to 3.15% (2023)" },
  KY: { effectiveYear: 2023, summary: "HB 8 reduced flat rate from 5.0% (2022) to 4.5% (2023)" },
  LA: { effectiveYear: 2022, summary: "Act 395 repealed federal tax deductibility and cut top rate from 6.0% (2021) to 4.25% (2022-2024)" },
  MI: { effectiveYear: 2023, summary: "MCL 206.51 revenue trigger temporarily reduced flat rate from 4.25% to 4.05% for TY 2023" },
  MO: { effectiveYear: 2022, summary: "SB 509/SB 3 cut top rate from 5.4% (2021) to 5.3% (2022) and 4.95% (2023)" },
  MS: { effectiveYear: 2023, summary: "HB 531 eliminated the 4% bracket ($5k-$10k became 0%) starting TY 2023" },
  MT: { effectiveYear: 2022, summary: "SB 159 cut top rate from 6.9% (2021) to 6.75% (2022-2023)" },
  NC: {
    effectiveYear: 2022,
    summary: "SL 2021-180 cut flat rate from 5.25% (2021) to 4.99% (2022) and 4.75% (2023) and raised standard deduction",
  },
  ND: { effectiveYear: 2023, summary: "HB 1158 consolidated brackets to 0%/1.95%/2.50% starting TY 2023" },
  NE: { effectiveYear: 2023, summary: "LB 754 cut top rate from 6.84% (2022) to 6.64% (2023)" },
  NY: {
    effectiveYear: 2022,
    summary: "N.Y. Tax Law 601(d-1) supplemental recapture on 9.65%+ brackets and 2022-2023 middle-class rate cuts",
  },
  OH: { effectiveYear: 2023, summary: "HB 33 collapsed brackets and cut top rate from 3.99% (2022) to 3.75% (2023)" },
  OK: { effectiveYear: 2022, summary: "HB 2962 cut all six marginal rates by 0.25% (top rate 5.0% to 4.75%) starting TY 2022" },
  SC: { effectiveYear: 2022, summary: "Act 228 collapsed brackets and cut top rate from 7.0% (2021) to 6.5% (2022) and 6.4% (2023)" },
  UT: { effectiveYear: 2022, summary: "SB 59/HB 54 cut flat rate from 4.95% (2021) to 4.85% (2022) and 4.65% (2023)" },
  VA: { effectiveYear: 2022, summary: "2022 budget raised standard deduction from $4,500/$9,000 (2021) to $8,000/$16,000 (2022-2023)" },
  WI: { effectiveYear: 2023, summary: "2023 Act 19 cut bottom two rates from 3.54%/4.65% (2022) to 3.50%/4.40% (2023)" },
  WV: { effectiveYear: 2023, summary: "HB 2526 cut all five marginal rates by 21.25% (top rate 6.5% to 5.12%) starting TY 2023" },
};

export const STATE_DEFLATION_STATES: ReadonlySet<string> = new Set(
  "CA CT DE HI IL KS MD ME MI MN MS ND NE NJ NM OH OR RI VT WI WV".split(" "),
);

export const TAXSIM_AUTO_ITEMIZE_OR_DEDUCT_STATES: ReadonlySet<string> = new Set(["AL", "DE", "HI", "IA", "MA", "MO", "MT", "VA"]);

export const TAXSIM_LOW_INCOME_CREDIT_STATES: ReadonlySet<string> = new Set(
  "CA CO CT DC ID IL IN KY MA MD ME MN NM NY OK RI VT".split(" "),
);
