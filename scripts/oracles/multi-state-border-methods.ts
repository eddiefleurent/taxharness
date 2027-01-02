import type { FilingStateCode } from "../../src/tax/states/registry.js";
import type { ApportionedResidency, CitedMethod } from "./multi-state-method-types.js";

const ratio = (citation: string, ratioDecimals?: number, incomeVariable?: string): CitedMethod => ({
  method: {
    kind: "ratio_of_tax",
    ...(ratioDecimals === undefined ? {} : { ratioDecimals }),
    ...(incomeVariable === undefined ? {} : { incomeVariable }),
  },
  citation,
});

const BORDER_METHODS: Partial<Record<FilingStateCode, CitedMethod>> = {
  KS: ratio("2025 Kansas Form K-40 lines 8–10 and Schedule S Part B, nonresident percentage"),
  MN: ratio("2025 Minnesota Schedule M1NR lines 28–32, Minnesota-source adjusted gross income fraction", 5),
  MO: ratio("2025 Missouri Form MO-1040 lines 32–34 and Form MO-NRI, Missouri income percentage"),
  NC: ratio("N.C. Gen. Stat. § 105-153.4; 2025 Form D-400 lines 13–15 and Schedule PN line 24"),
  NH: ratio("New Hampshire DRA, Repeal of NH Interest and Dividends Tax Now in Effect, January 1, 2025; no wage income tax"),
  NY: ratio("New York Tax Law § 601(e); Form IT-203 lines 45–46, New York adjusted gross income percentage", 4, "ny_agi"),
  OH: ratio("Ohio Rev. Code § 5747.05(A); 2025 Ohio IT NRC Part C, nonresident credit"),
  PA: ratio("2025 PA-40 instructions, Part-Year Residents and Nonresidents and lines 11–12", undefined, "pa_adjusted_taxable_income"),
  WA: ratio("Washington DOR, Income tax: no individual wage income tax in TY2025 or TY2026"),
  WI: ratio("2025 Wisconsin Form 1NPR lines 32 and 37–39, Wisconsin income percentage", 4),
};

export function borderMethodFor(state: FilingStateCode, residency: ApportionedResidency): CitedMethod | undefined {
  if (state === "RI")
    return ratio(
      `2025 Rhode Island Form RI-1040NR line 11 and Schedule ${residency === "nonresident" ? "II, lines 13–15" : "III, lines 14–16"}, Rhode Island modified AGI fraction`,
      4,
    );
  if (state === "MA" && residency === "nonresident")
    return {
      method: {
        kind: "apportioned_income",
        entity: "tax_unit",
        taxableVariable: "ma_part_b_taxable_income",
        taxVariable: "ma_income_tax_before_credits",
        deductions: "full",
        timeBasedDeductions: { variables: ["ma_part_b_taxable_income_exemption"], useIncomeRatio: true },
        residentOnlyCredits: ["ma_child_and_family_credit"],
      },
      citation:
        "830 CMR 62.5A.1; 2025 Massachusetts Form 1-NR/PY lines 14g, 15 and 22: prorate exemptions by income; MA wages reach the full FICA cap",
    };
  return BORDER_METHODS[state];
}

export const minnesotaWisconsinCredit: CitedMethod = {
  method: { kind: "resident", refundableExcessOtherStateTax: true },
  citation:
    "Wisconsin DOR Reciprocity Termination FAQ; Minnesota Schedule M1RCR lines 5–11 ($0 of double-taxed non-wage income in this profile)",
};
