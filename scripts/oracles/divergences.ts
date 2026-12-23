import { type DivergenceContext, pe2025DivergenceReason } from "./divergences-2025.js";

const near = (actual: number, expected: number, slack: number) => Math.abs(actual - expected) <= slack;

function orDivergenceReason(ctx: DivergenceContext): string | undefined {
  const { stratum, externalDelta } = ctx;
  if (stratum.state !== "OR") return undefined;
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

export function stateRichPolicyEngineDivergence(ctx: DivergenceContext): string | undefined {
  const { stratum, externalDelta, taxsimValue, taxharness, tolerance } = ctx;
  if (taxsimValue !== undefined && Math.abs(Math.round((taxharness - taxsimValue) * 100) / 100) > tolerance) {
    return undefined;
  }
  const orReason = orDivergenceReason(ctx);
  if (orReason) return orReason;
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
  if (state === "MD" && taxYear === 2025) {
    if (filingStatus === "mfs" && near(externalDelta, -191.62, 3)) {
      return "Maryland Form 502 Line 9 dependent care subtraction requires federal Form 2441 eligibility (disallowed for MFS); PolicyEngine grants $4,000 subtraction to MFS";
    }
    const expectedCdcc = filingStatus === "single" ? 358.4 : filingStatus === "mfj" ? 272 : filingStatus === "hoh" ? 140 : 0;
    if (expectedCdcc > 0 && near(externalDelta, expectedCdcc, 3)) {
      return "2025 MD Form 502CR Worksheet 21B makes MD CDCC refundable for FAGI <= $60,900/$91,400; PolicyEngine treats MD CDCC as nonrefundable";
    }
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
