import type { FilingStateCode, StateSupport } from "../core/index.js";
import type { StateCode } from "../core/schemas.js";

export type { FilingStateCode, StateSupport };

export const STATE_NAMES: Record<FilingStateCode, string> = {
  AK: "Alaska",
  AL: "Alabama",
  AR: "Arkansas",
  AZ: "Arizona",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DC: "District of Columbia",
  DE: "Delaware",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  IA: "Iowa",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  MA: "Massachusetts",
  MD: "Maryland",
  ME: "Maine",
  MI: "Michigan",
  MN: "Minnesota",
  MO: "Missouri",
  MS: "Mississippi",
  MT: "Montana",
  NC: "North Carolina",
  ND: "North Dakota",
  NE: "Nebraska",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NV: "Nevada",
  NY: "New York",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VA: "Virginia",
  VT: "Vermont",
  WA: "Washington",
  WI: "Wisconsin",
  WV: "West Virginia",
  WY: "Wyoming",
};

export const CALCULATED_STATES: readonly FilingStateCode[] = [
  "NC",
  "CA",
  "NY",
  "NJ",
  "VA",
  "MD",
  "OR",
  "HI",
  "NM",
  "MT",
  "ND",
  "WV",
  "CT",
  "DC",
  "DE",
  "ME",
  "RI",
  "VT",
  "IL",
  "GA",
  "MI",
  "AZ",
  "IN",
  "CO",
  "PA",
  "MA",
  "UT",
  "KY",
  "ID",
  "IA",
  "OH",
  "MN",
  "WI",
  "MO",
  "KS",
  "NE",
  "OK",
  "AR",
  "LA",
  "AL",
  "MS",
  "SC",
];

export const NO_INCOME_TAX_STATES: readonly FilingStateCode[] = ["AK", "FL", "NV", "NH", "SD", "TN", "TX", "WA", "WY"];

export const ALL_FILING_STATES: readonly FilingStateCode[] = Object.keys(STATE_NAMES).filter((code): code is FilingStateCode =>
  Object.hasOwn(STATE_NAMES, code),
);

export function stateSupport(code: StateCode): StateSupport {
  if (code === "none") return "federal_only";
  if (CALCULATED_STATES.includes(code)) return "calculated";
  if (NO_INCOME_TAX_STATES.includes(code)) return "no_income_tax";
  return "coming_soon";
}

export function stateName(code: StateCode): string {
  return code === "none" ? "Federal only" : STATE_NAMES[code];
}
