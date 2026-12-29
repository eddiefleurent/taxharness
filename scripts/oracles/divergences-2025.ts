interface DivergenceStratum {
  filingStatus: string;
  state: string;
  taxYear: number;
  profile: string;
}

export interface DivergenceContext {
  stratum: DivergenceStratum;
  taxharness: number;
  externalOracle: number;
  externalDelta: number;
  tolerance: number;
  taxsimValue?: number;
}

const near = (actual: number, expected: number, slack: number) => Math.abs(actual - expected) <= slack;

const TAX_TABLE_BOUNDS: Readonly<Record<string, { maxDelta: number; reason: string }>> = {
  CA: {
    maxDelta: 5,
    reason: "2025 CA Form 540 Tax Table (taxable income <= $100,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
  DC: {
    maxDelta: 2.5,
    reason: "2025 DC Form D-40 Tax Table ($50 bands under $100,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
  MD: {
    maxDelta: 2.5,
    reason: "2025 MD Form 502 Tax Table ($50 bands under $100,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
  MN: {
    maxDelta: 3.5,
    reason: "2025 MN Form M1 Tax Table (taxable income < $100,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
  NJ: {
    maxDelta: 2.1,
    reason: "2025 NJ-1040 Tax Table ($50 bands under $100,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
  NY: {
    maxDelta: 2,
    reason: "2025 NY Form IT-201 Tax Table ($50 bands under $65,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
  RI: {
    maxDelta: 2,
    reason: "2025 RI-1040 Tax Table ($50 bands under $100,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
  SC: {
    maxDelta: 3.5,
    reason: "2025 SC1040TT Tax Table ($100 bands under $100,000) uses band midpoints; PolicyEngine uses continuous brackets",
  },
};

function qssStatusReason({ stratum, externalDelta }: DivergenceContext): string | undefined {
  if (stratum.filingStatus !== "qss") return undefined;
  if (stratum.state === "AL" && externalDelta < 0 && externalDelta >= -200) {
    return "Alabama Form 40 has no QSS status and maps federal QSS to Head of Family (Ala. Code § 40-18-15); PolicyEngine applies MFJ standard deduction and brackets";
  }
  if (stratum.state === "KS" && externalDelta > 0 && externalDelta <= 150) {
    return "2025 Kansas Form K-40 has no QSS status and instructs federal QSS to file as Head of Household; PolicyEngine applies MFJ standard deduction ($8,240)";
  }
  if (stratum.state === "WI" && externalDelta < 0 && externalDelta >= -3_000) {
    return "2025 Wisconsin Form 1 has no QSS status and instructs federal QSS to file as Head of Household; PolicyEngine applies MFJ brackets and standard deduction";
  }
  if (stratum.state === "MA" && near(externalDelta, -120, 2)) {
    return "M.G.L. ch. 62 § 3(B)(b)(1A) adopts IRC § 2(b) excluding the surviving spouse, so TaxHarness maps QSS to Single ($4,400); PolicyEngine applies the Head of Household exemption ($6,800)";
  }
  if (stratum.state === "WV" && externalDelta > 0 && externalDelta <= 96.5) {
    return "W. Va. Code § 11-21-16 grants a surviving spouse an additional $2,000 personal exemption; PolicyEngine omits the extra personal exemption";
  }
  if (stratum.state === "HI" && stratum.profile === "investor_ltcg" && near(externalDelta, -3.54, 0.5)) {
    return "2025 HI Form N-11 Tax on Capital Gains Worksheet line 12 uses $48,000 for MFJ/QSS; PolicyEngine uses the $96,000 7.6% bracket threshold";
  }
  return undefined;
}

export function pe2025DivergenceReason(ctx: DivergenceContext): string | undefined {
  const { stratum, externalDelta, externalOracle } = ctx;
  if (stratum.taxYear !== 2025) return undefined;
  const qss = qssStatusReason(ctx);
  if (qss) return qss;
  const { state, filingStatus, profile } = stratum;
  if (state === "VA" && filingStatus === "mfj" && externalDelta >= 1 && externalDelta <= 2) {
    return "2025 VA Form 760 Spouse Tax Adjustment Worksheet line 5 allows a flat $259 (and Tax Table lines 8-9); PolicyEngine computes $257.50 from continuous brackets";
  }
  if (state === "VA" && profile === "senior_ss" && near(externalDelta, -237.09, 1)) {
    return "2025 VA Form 760 instructions bar a taxpayer claiming the age deduction from the Virginia EITC; PolicyEngine grants both the $12,000 age deduction and the refundable VA EITC";
  }
  if (state === "NY" && filingStatus === "hoh" && profile === "itemized" && near(externalDelta, 18.35, 1)) {
    return "2025 IT-201-I Tax computation worksheet 12 (HOH, taxable income <= $269,300) recaptures (6% x taxable income - rate schedule tax) x phase-in; PolicyEngine applies the $787 Recapture Base as the incremental benefit";
  }
  if (state === "NC" && filingStatus === "mfs" && profile === "itemized" && near(externalDelta, -425, 1)) {
    return "N.C.G.S. § 105-153.5(a)(2)a caps combined MFS mortgage interest and property tax at $20,000 for both spouses; TaxHarness models $10,000 per spouse with advisory NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW";
  }
  if (state === "IA" && filingStatus === "mfs" && externalOracle === 0 && ctx.taxharness > 0) {
    return "Iowa MFS low-income exemption and Form IA 41-145 alternate tax require both spouses' combined net income; TaxHarness lacks the spouse's income and applies regular tax with advisory IA_MFS_ALTERNATE_TAX_COMBINED_INCOME";
  }
  if (state === "MO" && profile === "investor_ltcg" && externalDelta > 0 && externalDelta <= 100) {
    return "2025 MO-1040 Line 12 applies 15% to Missouri AGI of $50,001 to $100,000; PolicyEngine applies 5% at exactly $100,000";
  }
  if (state === "MS" && profile === "investor_ltcg" && near(externalDelta, -88, 1)) {
    return "Mississippi Form 80-105 taxes all dividends; PolicyEngine counts only qualified dividends and omits $2,000 of non-qualified dividends";
  }
  const table = TAX_TABLE_BOUNDS[state];
  if (table && Math.abs(externalDelta) <= table.maxDelta) return table.reason;
  return undefined;
}
