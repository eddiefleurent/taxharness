import { type DivergenceContext, pe2025DivergenceReason } from "./divergences-2025.js";

const near = (actual: number, expected: number, slack: number) => Math.abs(actual - expected) <= slack;

function orDivergenceReason({ stratum, externalDelta }: DivergenceContext): string | undefined {
  const { taxYear, filingStatus, profile } = stratum;
  if (profile === "young_child_credit" && (taxYear === 2025 || taxYear === 2026)) {
    if (filingStatus === "mfs" && near(externalDelta, taxYear === 2025 ? -2_408.06 : -2_405.62, 0.5)) {
      return "PolicyEngine grants Oregon WFHDC ($1,360) without the lived-apart exception in Schedule OR-WFHDC instructions p. 4, and Oregon Kids Credit ($1,050), which Form OR-40 instructions bar for MFS";
    }
    if (taxYear === 2026 && filingStatus === "mfj" && near(externalDelta, 102.15, 0.5)) {
      return "PolicyEngine moves from row J to I using its 2026 federal poverty guideline; TaxHarness provisionally carries forward the 2025 Oregon Publication OR-WFHDC-TB table (73% vs. 68%), plus the OR-40 tax-table difference";
    }
  }
  if (stratum.profile === "low_income_family" && stratum.filingStatus === "mfs" && near(externalDelta, -2_798.06, 5)) {
    return "PolicyEngine grants Oregon WFHDC ($2,800) to MFS without the 6-month lived-apart exception required by 2025 Schedule OR-WFHDC";
  }
  if (stratum.profile === "senior_ss" && stratum.filingStatus === "mfs" && near(externalDelta, 111.98, 5)) {
    return "PolicyEngine applies Single Social Security base amount to MFS instead of $0 (IRC § 86(c)(1)(C)), reducing OR federal tax liability subtraction";
  }
  if (Math.abs(externalDelta) <= 4.5) {
    return "Oregon Form OR-40 mandates $100-band Tax Table under $50,000 and rounded Chart S/J base tax ($50,000+); PolicyEngine uses continuous unrounded brackets";
  }
  return undefined;
}

function newProfileReason({ stratum, externalDelta }: DivergenceContext): string | undefined {
  const { state, profile, filingStatus, taxYear } = stratum;
  if (taxYear !== 2025 && taxYear !== 2026) return undefined;
  const nonMfs = filingStatus !== "mfs";
  const nonJoint = filingStatus !== "mfj";
  if (state === "PA" && taxYear === 2026 && nonMfs) {
    if (
      (profile === "low_income_family" && near(externalDelta, -600, 0.5)) ||
      (profile === "young_child_credit" && near(externalDelta, -300, 0.5))
    ) {
      return "PolicyEngine pa_cdcc uses the current federal CDCC percentage; PA Fiscal Code §§ 1602-W and 1605-W freeze the applicable IRC § 21 percentage to 2022";
    }
  }
  if (state === "MN") {
    if (profile === "young_child_credit" && filingStatus === "mfs" && near(externalDelta, -660, 0.5)) {
      return "PolicyEngine mn_cdcc_eligible omits the MFS lived-apart gate required by Minnesota Schedule M1CD, Married Persons Filing Separately instructions";
    }
    if (filingStatus === "mfj" && (profile === "standard_w2" || profile === "itemized")) {
      const expected = profile === "standard_w2" ? (taxYear === 2025 ? 10.81 : 4.56) : taxYear === 2025 ? 52.04 : 17.39;
      if (near(externalDelta, expected, 0.5)) {
        return `PolicyEngine mn_marriage_credit always uses a continuous formula; ${taxYear} Minnesota Schedule M1MA line 8 requires the table on these returns`;
      }
    }
  }
  if (state === "MI") {
    if (profile === "retiree_pension_ss" && nonJoint && near(externalDelta, taxYear === 2025 ? -163.68 : -327.36, 0.5)) {
      return "PolicyEngine mi_homestead_property_tax_credit treats Schedule A property taxes as eligible and defaults the assessed value to zero; Form MI-1040CR and MCL § 206.508 require qualifying homestead facts";
    }
    const heatingDelta =
      profile === "young_child_credit"
        ? taxYear === 2025
          ? nonJoint
            ? -111
            : -112.2
          : nonJoint
            ? -122.36
            : -126.51
        : profile === "low_income_family" && taxYear === 2026 && nonJoint
          ? -42.51
          : undefined;
    if (heatingDelta !== undefined && near(externalDelta, heatingDelta, 0.5)) {
      return "PolicyEngine mi_home_heating_credit automatically applies its standard allowance without the qualifying homestead facts required by Form MI-1040CR-7 and MCL § 206.527a";
    }
  }
  if (state === "CA" && taxYear === 2026 && nonMfs) {
    if (
      (profile === "low_income_family" && nonJoint && near(externalDelta, 31.59, 0.5)) ||
      (profile === "young_child_credit" && near(externalDelta, nonJoint ? 10.66 : 19.79, 0.5))
    ) {
      return "2026 FTB 3514 instructions use a $50-band CalEITC lookup and whole-dollar YCTC; PolicyEngine ca_eitc uses a continuous CPI-uprated formula and ca_yctc uses an unrounded maximum";
    }
  }
  return undefined;
}

export function stateRichPolicyEngineDivergence(ctx: DivergenceContext): string | undefined {
  const { stratum, externalDelta, taxsimValue, taxharness, tolerance } = ctx;
  if (taxsimValue !== undefined && Math.abs(Math.round((taxharness - taxsimValue) * 100) / 100) > tolerance) {
    return undefined;
  }
  const profileReason = stratum.state === "OR" ? orDivergenceReason(ctx) : newProfileReason(ctx);
  if (profileReason) return profileReason;
  if (stratum.profile !== "low_income_family") return pe2025DivergenceReason(ctx);

  const { state, filingStatus, taxYear } = stratum;
  if (state === "CA" && taxYear === 2025 && near(externalDelta, 1.21, 1.5)) {
    return "TaxHarness uses the official 2025 CA FTB Form 3514 CalEITC lookup table ($207); PolicyEngine uses a continuous formula ($205.79)";
  }
  if (state === "CO" && taxYear === 2025) {
    if (near(externalDelta, 1.09, 0.5)) {
      return "2025 CO Form DR 0104CN publishes whole-dollar inflation-adjusted FATC table amounts; PolicyEngine uses unrounded CPI floats";
    }
  }
  if (state === "ID" && taxYear === 2025) {
    const groceryCredit = filingStatus === "mfj" ? 620 : 465;
    if (near(externalDelta, groceryCredit, 2)) {
      return "Idaho Code § 63-3024A (2025 HB 231) provides a $155/person refundable Grocery Credit; PolicyEngine does not model Idaho Grocery Credit";
    }
  }
  if (state === "MD" && (taxYear === 2025 || taxYear === 2026) && filingStatus === "mfs" && near(externalDelta, -191.62, 3)) {
    return "Maryland Form 502 Line 9 dependent care subtraction requires federal Form 2441 eligibility (disallowed for MFS without the exception); PolicyEngine grants $4,000 subtraction to MFS";
  }
  if (state === "MI" && filingStatus !== "mfj" && near(externalDelta, -28.2, 2)) {
    return "PolicyEngine automatically claims Michigan Home Heating Credit (Form MI-1040CR-7, MCL § 206.527a); TaxHarness does not model Form MI-1040CR-7";
  }
  if (state === "MN" && filingStatus === "mfs" && near(externalDelta, -1_120.22, 3)) {
    return "2025 Minnesota Schedule M1CD disallows MN CDCC for MFS without lived-apart exception; PolicyEngine grants $1,120 MN CDCC to MFS";
  }
  if (state === "MS") {
    const peMsCdcc = filingStatus === "single" ? -280 : filingStatus === "mfj" ? -17.6 : filingStatus === "hoh" ? -109.38 : 0;
    if (peMsCdcc !== 0 && near(externalDelta, peMsCdcc, 2)) {
      return "Mississippi Form 80-105 has no individual state Child and Dependent Care Credit (Form 80-401 is employer-only); PolicyEngine erroneously grants individual ms_cdcc";
    }
  }
  if (state === "VA" && filingStatus === "mfs" && near(externalDelta, -200, 2)) {
    return "Va. Code § 58.1-322.03(3) requires federal Form 2441 eligibility (disallowed for MFS); PolicyEngine grants $4,000 VA dependent care deduction to MFS";
  }
  return pe2025DivergenceReason(ctx);
}
