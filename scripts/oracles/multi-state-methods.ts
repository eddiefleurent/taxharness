import type { FilingStateCode } from "../../src/tax/states/registry.js";
import { borderMethodFor, minnesotaWisconsinCredit } from "./multi-state-border-methods.js";
import type { ApportionedResidency, CitedMethod } from "./multi-state-method-types.js";

export type { ApportionedResidency, CitedMethod, OracleMethod } from "./multi-state-method-types.js";

const RATIO_OF_TAX: CitedMethod = {
  method: { kind: "ratio_of_tax" },
  citation: "Default method: resident tax on all income multiplied by the in-state income ratio",
};

function apportioned(
  state: string,
  citation: string,
  options: {
    deductions?: "prorated" | "full";
    before?: string;
    taxable?: string;
    person?: string;
    incomeVariable?: string;
    incomeAddbacks?: readonly string[];
    ratioDecimals?: number;
  } = {},
): CitedMethod {
  return {
    method: {
      kind: "apportioned_income",
      entity: options.person ? "person" : "tax_unit",
      taxableVariable: options.person ?? options.taxable ?? `${state}_taxable_income`,
      taxVariable: options.before ?? `${state}_income_tax_before_non_refundable_credits`,
      deductions: options.deductions ?? "prorated",
      ...(options.incomeVariable === undefined ? {} : { incomeVariable: options.incomeVariable }),
      ...(options.incomeAddbacks === undefined ? {} : { incomeAddbacks: options.incomeAddbacks }),
      ...(options.ratioDecimals === undefined ? {} : { ratioDecimals: options.ratioDecimals }),
    },
    citation,
  };
}

const gap = (reason: string, citation: string): CitedMethod => ({ method: { kind: "scope_gap", reason }, citation });

const both = (entry: CitedMethod): Record<ApportionedResidency, CitedMethod> => ({ nonresident: entry, part_year: entry });

const STATE_METHODS: Partial<Record<FilingStateCode, Partial<Record<ApportionedResidency, CitedMethod>>>> = {
  AL: {
    nonresident: apportioned(
      "al",
      "2025 Alabama Form 40NR booklet, line 10 percentage applied to the standard deduction (line 13), federal tax deduction (Part IV) and personal exemption (line 15)",
    ),
    part_year: gap(
      "Part-year Alabama residents keep the full exemption and prorate only some deductions, which one PolicyEngine deduction total cannot separate",
      "2025 Alabama Form 40NR booklet, Special Rules: the total personal and dependent exemption is claimed on the part-year Form 40",
    ),
  },
  AZ: {
    part_year: apportioned(
      "az",
      "A.R.S. § 43-1095 apportions the standard deduction for a nonresident taxpayer only; part-year residents keep the full amount",
      { deductions: "full" },
    ),
  },
  CA: both({
    method: {
      kind: "ratio_of_tax",
      roundedRate: { taxableVariable: "ca_taxable_income", taxVariable: "ca_income_tax_before_credits", decimals: 4 },
    },
    citation: "2025 California Form 540NR booklet, line 36: tax on total taxable income becomes a rate rounded to four digits",
  }),
  CO: both({
    method: { kind: "ratio_of_tax", residentOnlyCredits: ["co_sales_tax_refund"] },
    citation:
      "2025 Form DR 0104PN lines 34-36; Colorado DOR Income Tax Topics: State Sales Tax Refund excludes part-year residents and nonresidents",
  }),
  DC: {
    nonresident: gap("The District does not tax nonresident individuals", "D.C. Code § 1-206.02(a)(5)"),
    part_year: apportioned(
      "dc",
      "DC OTR Individual Income Tax Filing FAQ: part-year residents prorate the standard deduction on Form D-40",
      { taxable: "dc_taxable_income_joint", before: "dc_income_tax_before_credits_joint" },
    ),
  },
  HI: both(
    apportioned(
      "hi",
      "Hawaii Form N-15 (Rev. 2024) lines 37, 40b, 42b and 43: deduction and exemptions multiplied by the Hawaii AGI ratio",
    ),
  ),
  ID: {
    nonresident: {
      method: {
        kind: "apportioned_income",
        entity: "tax_unit",
        taxableVariable: "id_taxable_income",
        taxVariable: "id_income_tax_before_non_refundable_credits",
        deductions: "prorated",
        residentOnlyCredits: ["id_grocery_credit"],
        unproratedTaxes: ["id_pbf"],
      },
      citation:
        "Idaho Code §§ 63-3024, 63-3026A and 2025 Form 43: tax schedule applied to Idaho taxable income (line 42); no food tax credit for nonresidents (line 63); flat $10 PBF (line 52)",
    },
    part_year: {
      method: {
        kind: "apportioned_income",
        entity: "tax_unit",
        taxableVariable: "id_taxable_income",
        taxVariable: "id_income_tax_before_non_refundable_credits",
        deductions: "prorated",
        limitedResidentCredits: ["id_grocery_credit"],
        unproratedTaxes: ["id_pbf"],
      },
      citation:
        "Idaho Code §§ 63-3024, 63-3026A, 63-3024A(8); 2025 Form 43 lines 42, 52 and 63: tax on Idaho taxable income, flat $10 PBF, food tax credit by qualifying domicile months limited to Idaho income tax",
    },
  },
  KY: both(
    apportioned(
      "ky",
      "2025 Kentucky Form 740-NP instructions lines 10-14: standard deduction entered in full, percentage applied to itemized deductions",
      { deductions: "full", person: "ky_taxable_income_joint", before: "ky_income_tax_before_non_refundable_credits_joint" },
    ),
  ),
  MD: {
    nonresident: {
      method: { kind: "ratio_of_tax", surtax: { taxableVariable: "md_taxable_income", rate: 0.0225 } },
      citation:
        "Md. Code, Tax-Gen. § 10-105(d)(2): tax on total taxable income multiplied by the Maryland fraction; § 10-106.1 adds the lowest county rate (2.25%)",
    },
    part_year: apportioned(
      "md",
      "Md. Code, Tax-Gen. § 10-220: a part-year resident claims only the deductions and exemptions attributable to Maryland",
      { before: "md_income_tax_before_credits" },
    ),
  },
  MS: both(
    apportioned(
      "ms",
      "Mississippi Form 80-100 instructions, Form 80-205 lines 13c, 14b and 15b: deductions and exemptions multiplied by the income ratio",
      { person: "ms_taxable_income_joint", before: "ms_income_tax_before_credits_unit" },
    ),
  ),
  NJ: {
    part_year: gap(
      "New Jersey taxes a part-year resident on income of the residence period, which PolicyEngine's annual household cannot express",
      "N.J.S.A. 54A:2-1.1(a) limits the resident-tax ratio method to nonresident taxpayers",
    ),
  },
  OR: {
    nonresident: apportioned(
      "or",
      "Oregon Form OR-40-N lines 32–46: remove Social Security before forming the Oregon percentage, but prorate the federal tax subtraction and deductions on line 42",
      {
        before: "or_income_tax_before_credits",
        incomeVariable: "or_agi",
        incomeAddbacks: ["or_federal_tax_liability_subtraction"],
        ratioDecimals: 3,
      },
    ),
    part_year: {
      method: { kind: "ratio_of_tax" },
      citation: "2025 Oregon Form OR-40-P instructions line 45: tax on taxable income multiplied by the Oregon percentage",
    },
  },
  SC: both(
    apportioned(
      "sc",
      "2025 South Carolina Schedule NR instructions line 45 proration, applied to deductions before line 48 taxable income",
    ),
  ),
  VA: both(
    apportioned(
      "va",
      "Va. Code § 58.1-325(A): nonresident taxable income is the Virginia-source share of taxable income computed as a resident",
    ),
  ),
  DE: both({
    method: { kind: "ratio_of_tax" },
    citation:
      "2025 Delaware Form PIT-NON lines 38-43: tax on total taxable income multiplied by the proration decimal (line 30A / line 30B)",
  }),
};

export function methodFor(state: FilingStateCode, residency: ApportionedResidency): CitedMethod {
  return STATE_METHODS[state]?.[residency] ?? RATIO_OF_TAX;
}

export function pairedMoverMethodFor(state: FilingStateCode, residentDays: number): CitedMethod {
  const daysRatio = (digits: number) => Number((residentDays / 365).toFixed(digits));
  if (state === "DC") {
    return {
      method: {
        kind: "apportioned_income",
        entity: "tax_unit",
        taxableVariable: "dc_taxable_income_joint",
        taxVariable: "dc_income_tax_before_credits_joint",
        deductions: "prorated",
        deductionRatio: daysRatio(4),
        creditRatio: daysRatio(4),
      },
      citation:
        "2025 DC Form D-40 instructions, Part-Year Instructions and Calculation C: deductions and credits use the domicile-day fraction",
    };
  }
  if (state === "VA") {
    return {
      method: {
        kind: "apportioned_income",
        entity: "tax_unit",
        taxableVariable: "va_taxable_income",
        taxVariable: "va_income_tax_before_non_refundable_credits",
        deductions: "prorated",
        timeBasedDeductions: { variables: ["va_total_exemptions"], ratio: daysRatio(3) },
      },
      citation:
        "2025 Virginia Form 760PY lines 12 and 13, Standard Deductions Worksheet and Schedule of Income Part 2: standard deduction by income, exemptions by residency days",
    };
  }
  if (state === "MA") {
    return {
      method: {
        kind: "apportioned_income",
        entity: "tax_unit",
        taxableVariable: "ma_part_b_taxable_income",
        taxVariable: "ma_income_tax_before_credits",
        deductions: "full",
        timeBasedDeductions: { variables: ["ma_part_b_taxable_income_exemption"], ratio: daysRatio(4) },
        creditRatio: daysRatio(4),
        refundableCredits: ["ma_child_and_family_credit"],
      },
      citation:
        "2025 Massachusetts Form 1-NR/PY lines 3, 15, 22 and 50: MA wages in this profile reach the $2,000 FICA cap, while exemptions and Child and Family Tax Credit use the domicile-day fraction",
    };
  }
  return borderMethodFor(state, "part_year") ?? methodFor(state, "part_year");
}

export function inheritedRatioCitation(state: FilingStateCode, residency: "full_year" | ApportionedResidency): string {
  if (state === "WI") {
    return residency === "full_year"
      ? "2025 Wisconsin Form 1 line 12: the Wisconsin Tax Table uses income bands; PolicyEngine applies continuous rates"
      : "2025 Wisconsin Form 1NPR lines 37–39: the Wisconsin Tax Table calculates base tax before applying the income percentage; PolicyEngine applies continuous rates";
  }
  return "The full-year resident comparison differs by the same share";
}

const residentScopeGap = (scopeGapReason: string, citation: string): CitedMethod => ({
  method: { kind: "resident", scopeGapReason },
  citation,
});

const RESIDENT_CREDIT_METHODS: Partial<Record<FilingStateCode, CitedMethod>> = {
  AR: residentScopeGap(
    "Arkansas Form AR1000F aggregates out-of-state income and computes Arkansas tax on the combined out-of-state income rather than prorating resident tax per state",
    "Ark. Code § 26-51-504; 2025 Form AR1000F Line 37 instructions",
  ),
  CO: {
    method: { kind: "resident", refundableCredits: ["co_sales_tax_refund"] },
    citation: "Colorado DOR Income Tax Topics: the State Sales Tax Refund is a refundable credit, so it does not reduce the credit limit",
  },
  ID: {
    method: { kind: "resident", refundableCredits: ["id_grocery_credit"], unproratedTaxes: ["id_pbf"] },
    citation: "2025 Idaho Form 39R Part C line 1 limits the credit to Form 40 line 20 tax; the permanent building fund tax is line 31",
  },
  IN: {
    method: { kind: "resident", creditRateByYear: { 2025: 0.03, 2026: 0.0295 } },
    citation: "Ind. Code §§ 6-3-2-1, 6-3-3-3; IT-40 Schedule 6 line 5 caps the credit at the state rate times income taxed by both states",
  },
  KS: {
    method: { kind: "resident" },
    citation:
      "K.S.A. § 79-32,111; K-40 line 13 limits the credit to the other state's liability or Kansas tax allocated by the Kansas AGI share",
  },
  KY: residentScopeGap(
    "Kentucky Form 740 Worksheet A computes Kentucky tax directly on the double-taxed income rather than prorating resident tax by the AGI share",
    "KRS § 141.070; 2025 Kentucky Form 740 Worksheet A instructions",
  ),
  NJ: {
    method: { kind: "resident", creditIncomeVariable: "nj_agi" },
    citation: "New Jersey Schedule NJ-COJ lines 1–4: divide double-taxed income by NJ-1040 line 29, after retirement exclusions",
  },
  MD: residentScopeGap(
    "Maryland Form 502CR Part A compares the other state's taxable income against Maryland taxable income and applies the state-tax-only formula rather than prorating total resident tax by AGI",
    "Md. Code, Tax-Gen. § 10-703; 2025 Form 502CR Part A instructions",
  ),
  VA: residentScopeGap(
    "Virginia Schedule OSC uses Virginia taxable income (rounded to 3 decimals) and compares taxable incomes rather than prorating resident tax by the AGI share",
    "Va. Code § 58.1-332; 2025 Virginia Schedule OSC instructions",
  ),
};

export function residentCreditMethodFor(state: FilingStateCode): CitedMethod {
  return (
    RESIDENT_CREDIT_METHODS[state] ?? {
      method: { kind: "resident" },
      citation:
        "Default method: credit is the lesser of the other state's tax and resident tax multiplied by the double-taxed income share",
    }
  );
}

export function pairedCommuterMethods(
  home: FilingStateCode,
  work: FilingStateCode,
  reciprocity?: string,
): { home: CitedMethod; work: CitedMethod; credit?: "home" | "work" } {
  if (reciprocity) {
    const exempt: CitedMethod = { method: { kind: "resident" }, citation: reciprocity };
    return { home: exempt, work: exempt };
  }
  if (home === "CA" && work === "OR") {
    const citation =
      "ORS 316.131; 2025 Oregon Publication OR-17 pp. 101–104, code 802, Nonresidents (Formulas I and II); 2025 California Schedule S instructions, General Information C";
    return {
      home: { method: { kind: "resident", creditIncomeVariable: "ca_agi" }, citation },
      work: { ...methodFor(work, "nonresident"), citation },
      credit: "work",
    };
  }
  if (home === "MN" && work === "WI") {
    return { home: minnesotaWisconsinCredit, work: borderMethodFor(work, "nonresident") ?? methodFor(work, "nonresident"), credit: "home" };
  }
  const workMethod = borderMethodFor(work, "nonresident") ?? methodFor(work, "nonresident");
  return { home: residentCreditMethodFor(home), work: workMethod, ...(workMethod.method.kind === "scope_gap" ? {} : { credit: "home" }) };
}

export interface EngineDefect {
  state: FilingStateCode;
  residencies: readonly ("full_year" | ApportionedResidency)[];
  summary: string;
  citation: string;
}

export const REPORTED_ENGINE_DEFECTS: readonly EngineDefect[] = [];
