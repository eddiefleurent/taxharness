import type { TaxYear } from "../core/schemas.js";
import type { FilingStateCode } from "./types.js";

export type PtetAddbackTreatment = "addback" | "exclusion" | "none";
export type PtetOutOfStateAddbackTreatment = "when_ostc_creditable" | "when_ostc_claimed" | "all_out_of_state" | "none";
export type PtetCreditRefundability = "refundable" | "nonrefundable_carryforward" | "nonrefundable_no_carryforward" | "none";
export type PtetOstcCreditability = "allowed" | "substantially_similar" | "disallowed";

export interface StatePtetRule {
  readonly state: FilingStateCode;
  readonly hasPtet: boolean;
  readonly firstEffectiveYear?: number;
  readonly sunsetYear?: number;
  readonly addbackTreatment: PtetAddbackTreatment;
  readonly outOfStateAddbackTreatment: PtetOutOfStateAddbackTreatment;
  readonly outOfStateAddbackFirstEffectiveYear?: number;
  readonly creditRefundability: PtetCreditRefundability;
  readonly carryforwardYears?: number;
  readonly ostcCreditability: PtetOstcCreditability;
}

const ptetRule = (
  state: FilingStateCode,
  firstEffectiveYear: number,
  addbackTreatment: PtetAddbackTreatment,
  outOfStateAddbackTreatment: PtetOutOfStateAddbackTreatment,
  creditRefundability: PtetCreditRefundability,
  ostcCreditability: PtetOstcCreditability,
  carryforwardYears?: number,
): StatePtetRule => ({
  state,
  hasPtet: true,
  firstEffectiveYear,
  addbackTreatment,
  outOfStateAddbackTreatment,
  creditRefundability,
  ...(carryforwardYears !== undefined ? { carryforwardYears } : {}),
  ostcCreditability,
});

const noPtetRule = (
  state: FilingStateCode,
  ostcCreditability: PtetOstcCreditability,
  outOfStateAddbackTreatment: PtetOutOfStateAddbackTreatment = "none",
  outOfStateAddbackFirstEffectiveYear?: number,
): StatePtetRule => ({
  state,
  hasPtet: false,
  addbackTreatment: "none",
  outOfStateAddbackTreatment,
  ...(outOfStateAddbackFirstEffectiveYear !== undefined ? { outOfStateAddbackFirstEffectiveYear } : {}),
  creditRefundability: "none",
  ostcCreditability,
});

export const PTET_RULES: Partial<Record<FilingStateCode, StatePtetRule>> = {
  AL: ptetRule("AL", 2021, "none", "none", "refundable", "allowed"),
  AR: ptetRule("AR", 2022, "exclusion", "none", "none", "disallowed"),
  AZ: ptetRule("AZ", 2022, "addback", "when_ostc_creditable", "nonrefundable_carryforward", "substantially_similar", 5),
  CA: ptetRule("CA", 2021, "addback", "all_out_of_state", "nonrefundable_carryforward", "substantially_similar", 5),
  CO: ptetRule("CO", 2018, "addback", "when_ostc_creditable", "refundable", "allowed"),
  CT: ptetRule("CT", 2018, "none", "when_ostc_creditable", "refundable", "substantially_similar"),
  DC: noPtetRule("DC", "disallowed", "when_ostc_claimed", 2026),
  DE: noPtetRule("DE", "disallowed"),
  GA: ptetRule("GA", 2022, "exclusion", "none", "none", "allowed"),
  HI: ptetRule("HI", 2023, "addback", "none", "nonrefundable_no_carryforward", "disallowed"),
  IA: ptetRule("IA", 2022, "addback", "when_ostc_creditable", "refundable", "allowed"),
  ID: ptetRule("ID", 2021, "addback", "when_ostc_creditable", "refundable", "allowed"),
  IL: ptetRule("IL", 2021, "addback", "when_ostc_creditable", "refundable", "substantially_similar"),
  IN: ptetRule("IN", 2022, "addback", "when_ostc_creditable", "refundable", "allowed"),
  KS: ptetRule("KS", 2022, "addback", "when_ostc_creditable", "refundable", "allowed"),
  KY: ptetRule("KY", 2022, "addback", "when_ostc_creditable", "refundable", "substantially_similar"),
  LA: ptetRule("LA", 2019, "exclusion", "none", "none", "allowed"),
  MA: ptetRule("MA", 2021, "addback", "all_out_of_state", "refundable", "allowed"),
  MD: ptetRule("MD", 2020, "addback", "when_ostc_creditable", "refundable", "allowed"),
  ME: noPtetRule("ME", "disallowed"),
  MI: ptetRule("MI", 2021, "addback", "none", "refundable", "disallowed"),
  MN: ptetRule("MN", 2021, "addback", "when_ostc_creditable", "refundable", "allowed"),
  MO: ptetRule("MO", 2022, "addback", "when_ostc_creditable", "nonrefundable_carryforward", "allowed"),
  MS: ptetRule("MS", 2022, "addback", "when_ostc_creditable", "refundable", "allowed"),
  MT: ptetRule("MT", 2023, "addback", "when_ostc_creditable", "refundable", "allowed"),
  NC: ptetRule("NC", 2022, "exclusion", "none", "none", "allowed"),
  ND: noPtetRule("ND", "disallowed"),
  NE: ptetRule("NE", 2018, "addback", "when_ostc_creditable", "refundable", "allowed"),
  NJ: ptetRule("NJ", 2020, "addback", "all_out_of_state", "refundable", "substantially_similar"),
  NM: ptetRule("NM", 2022, "exclusion", "none", "none", "allowed"),
  NY: ptetRule("NY", 2021, "addback", "when_ostc_creditable", "refundable", "substantially_similar"),
  OH: ptetRule("OH", 2022, "addback", "when_ostc_creditable", "refundable", "allowed"),
  OK: ptetRule("OK", 2019, "exclusion", "none", "none", "allowed"),
  OR: ptetRule("OR", 2022, "addback", "when_ostc_creditable", "refundable", "allowed"),
  PA: noPtetRule("PA", "allowed", "all_out_of_state"),
  RI: ptetRule("RI", 2019, "addback", "when_ostc_creditable", "refundable", "allowed"),
  SC: ptetRule("SC", 2021, "exclusion", "none", "none", "allowed"),
  UT: ptetRule("UT", 2022, "addback", "none", "nonrefundable_carryforward", "disallowed", 5),
  VA: ptetRule("VA", 2021, "addback", "when_ostc_creditable", "refundable", "allowed"),
  VT: noPtetRule("VT", "allowed", "when_ostc_creditable"),
  WI: ptetRule("WI", 2018, "exclusion", "none", "none", "allowed"),
  WV: ptetRule("WV", 2022, "addback", "when_ostc_creditable", "nonrefundable_carryforward", "allowed", 5),
};

export function ptetRuleFor(state: FilingStateCode): StatePtetRule | undefined {
  return PTET_RULES[state];
}

export function isPtetActiveInYear(state: FilingStateCode, taxYear: TaxYear = 2025): boolean {
  const rule = PTET_RULES[state];
  if (!rule?.hasPtet) return false;
  if (rule.firstEffectiveYear !== undefined && taxYear < rule.firstEffectiveYear) return false;
  if (rule.sunsetYear !== undefined && taxYear > rule.sunsetYear) return false;
  return true;
}

export function ptetOstcCreditabilityFor(state: FilingStateCode): PtetOstcCreditability {
  return PTET_RULES[state]?.ostcCreditability ?? "disallowed";
}

export function ptetOutOfStateAddbackTreatmentFor(state: FilingStateCode, taxYear: TaxYear = 2025): PtetOutOfStateAddbackTreatment {
  const rule = PTET_RULES[state];
  if (!rule) return "none";
  if (rule.outOfStateAddbackFirstEffectiveYear !== undefined && taxYear < rule.outOfStateAddbackFirstEffectiveYear) return "none";
  return rule.outOfStateAddbackTreatment;
}
