import type { StateCode } from "../../tax/core/schemas.js";

export type FilingOptionId = "freetaxusa" | "cashapp" | "olt" | "ffff" | "paper" | "txf";

export interface FilingOptionPlan {
  id: FilingOptionId;
  name: string;
  eligible: boolean;
  recommended: boolean;
  disqualifiers: string[];
  estimatedCostUsd: string;
  pros: string[];
  cons: string[];
}

export interface IrsMailingAddress {
  state: StateCode;
  owesTax: boolean;
  address: string;
  mailWithoutPaymentEnclosed: string;
  mailWithPaymentEnclosed: string;
  note: string;
}

export const IRS_DIRECT_PAY_URL = "https://www.irs.gov/payments/direct-pay";

export const MFS_SPOUSE_HAND_FILL_FIELD = "Spouse name and SSN (required on MFS Form 1040)";
export const MFS_STATE_SPOUSE_HAND_FILL_FIELD = "Spouse name and SSN on the state return (required on MFS state returns)";

export const HAND_FILL_PII_FIELDS: readonly string[] = [
  "Full legal name(s) (primary and spouse if MFJ)",
  "Social Security Number(s) (SSN / ITIN)",
  "Current mailing address",
  "Bank routing & account number (for direct deposit or debit)",
  "Signature(s), date, and occupation(s) (both spouses must sign if MFJ)",
];

const AUSTIN_NO_PAY = "Department of the Treasury, Internal Revenue Service, Austin, TX 73301-0002";
const OGDEN_NO_PAY = "Department of the Treasury, Internal Revenue Service, Ogden, UT 84201-0002";
const KANSAS_CITY_NO_PAY = "Department of the Treasury, Internal Revenue Service, Kansas City, MO 64999-0002";
const FOREIGN_NO_PAY = "Department of the Treasury, Internal Revenue Service, Austin, TX 73301-0215";

const CHARLOTTE_PAY = "Internal Revenue Service, P.O. Box 1214, Charlotte, NC 28201-1214";
const LOUISVILLE_PAY = "Internal Revenue Service, P.O. Box 931000, Louisville, KY 40293-1000";
const FOREIGN_PAY = "Internal Revenue Service, P.O. Box 1303, Charlotte, NC 28201-1303";

const SOUTH_AUSTIN_CHARLOTTE_STATES = new Set<string>(["AL", "FL", "GA", "LA", "MS", "NC", "SC", "TN", "TX"]);
const WEST_OGDEN_LOUISVILLE_STATES = new Set<string>([
  "AK",
  "CA",
  "CO",
  "HI",
  "ID",
  "KS",
  "MI",
  "MT",
  "NE",
  "NV",
  "ND",
  "OH",
  "OR",
  "SD",
  "UT",
  "WA",
  "WY",
]);
const SOUTHWEST_AUSTIN_LOUISVILLE_STATES = new Set<string>(["AZ", "AR", "NM", "OK"]);
const EAST_KANSAS_CITY_LOUISVILLE_STATES = new Set<string>([
  "CT",
  "DE",
  "DC",
  "IL",
  "IN",
  "IA",
  "KY",
  "ME",
  "MD",
  "MA",
  "MN",
  "MO",
  "NH",
  "NJ",
  "NY",
  "PA",
  "RI",
  "VT",
  "VA",
  "WV",
  "WI",
]);

const MAILING_ADDRESS_YEAR = 2025;

function paymentGuidance(owesTax: boolean): string {
  return owesTax
    ? "This return has a balance due: use mailWithPaymentEnclosed if enclosing a paper check or money order with Form 1040-V, or mailWithoutPaymentEnclosed if paying electronically via IRS Direct Pay."
    : "This return has no balance due: use mailWithoutPaymentEnclosed and do not enclose a payment.";
}

export function primaryStateLabel(
  state: StateCode | undefined,
  partYearStates: ReadonlyArray<{ state: StateCode; residency: "full_year" | "part_year" | "nonresident"; endDate?: string }> | undefined,
): string {
  if (state && state !== "none") return state;
  const entries = partYearStates ?? [];
  if (entries.length === 0) return "none";
  const fullYear = entries.filter((entry) => entry.residency === "full_year");
  const partYear = entries.filter((entry) => entry.residency === "part_year");
  const selected = fullYear.length > 0 ? fullYear : partYear.length > 0 ? partYear : entries;
  return [...new Set(selected.map((entry) => entry.state))].join(", ");
}

export function residenceStateForMailing(
  state: StateCode | undefined,
  partYearStates: ReadonlyArray<{ state: StateCode; residency: "full_year" | "part_year" | "nonresident"; endDate?: string }> | undefined,
): StateCode {
  if (state && state !== "none") return state;
  const fullYearEntries = (partYearStates ?? []).filter((entry) => entry.residency === "full_year");
  if (fullYearEntries.length > 0) return fullYearEntries[fullYearEntries.length - 1]?.state ?? "none";
  const partYearEntries = (partYearStates ?? []).filter((entry) => entry.residency === "part_year");
  if (partYearEntries.length === 0) return "none";
  const withEndDate = partYearEntries.filter((entry): entry is typeof entry & { endDate: string } => Boolean(entry.endDate));
  if (withEndDate.length > 0) {
    return withEndDate.reduce((latest, entry) => (entry.endDate >= latest.endDate ? entry : latest)).state;
  }
  return partYearEntries[partYearEntries.length - 1]?.state ?? "none";
}

export function irsMailingAddressFor(state: StateCode, owesTax: boolean, taxYear: number): IrsMailingAddress {
  if (state === "none") {
    return {
      state,
      owesTax,
      address: "",
      mailWithoutPaymentEnclosed: "",
      mailWithPaymentEnclosed: "",
      note: `State of residence is not set (state = 'none'). Look up your ${taxYear} Form 1040 mailing address in the Form 1040 instructions ('Where Do You File?'). ${paymentGuidance(owesTax)}`,
    };
  }
  let mailWithoutPaymentEnclosed = FOREIGN_NO_PAY;
  let mailWithPaymentEnclosed = FOREIGN_PAY;
  if (SOUTH_AUSTIN_CHARLOTTE_STATES.has(state)) {
    mailWithoutPaymentEnclosed = AUSTIN_NO_PAY;
    mailWithPaymentEnclosed = CHARLOTTE_PAY;
  } else if (WEST_OGDEN_LOUISVILLE_STATES.has(state)) {
    mailWithoutPaymentEnclosed = OGDEN_NO_PAY;
    mailWithPaymentEnclosed = LOUISVILLE_PAY;
  } else if (SOUTHWEST_AUSTIN_LOUISVILLE_STATES.has(state)) {
    mailWithoutPaymentEnclosed = AUSTIN_NO_PAY;
    mailWithPaymentEnclosed = LOUISVILLE_PAY;
  } else if (EAST_KANSAS_CITY_LOUISVILLE_STATES.has(state)) {
    mailWithoutPaymentEnclosed = KANSAS_CITY_NO_PAY;
    mailWithPaymentEnclosed = LOUISVILLE_PAY;
  }
  const address = mailWithoutPaymentEnclosed;
  const yearCheck =
    taxYear === MAILING_ADDRESS_YEAR
      ? ""
      : ` Confirm them against the ${taxYear} Form 1040 instructions ('Where Do You File?') before mailing.`;
  const note = `${MAILING_ADDRESS_YEAR} Form 1040 mailing addresses for ${state}.${yearCheck} ${paymentGuidance(owesTax)}`;
  return { state, owesTax, address, mailWithoutPaymentEnclosed, mailWithPaymentEnclosed, note };
}
