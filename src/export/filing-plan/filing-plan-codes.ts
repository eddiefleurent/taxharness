import { isGenericSection125Box14Code, NY_TAXABLE_BOX14_CODES } from "../../tax/core/box14-ny.js";

const VALID_W2_BOX12_CODES = new Set<string>([
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "J",
  "K",
  "L",
  "M",
  "N",
  "P",
  "Q",
  "R",
  "S",
  "T",
  "V",
  "W",
  "Y",
  "Z",
  "AA",
  "BB",
  "DD",
  "EE",
  "FF",
  "GG",
  "HH",
  "II",
  "TA",
  "TP",
  "TT",
]);

const VALID_W2_BOX14_CODES = new Set<string>([
  "SDI",
  "CASDI",
  "FLI",
  "NYPFL",
  "PFL",
  "SUI",
  "VPDI",
  "414H",
  "IRC125",
  "SEC125",
  "HSA",
  "UNION",
  "PARSON",
  "STD",
  "LTD",
  "ROTH",
  "RSU",
  "ESPP",
]);

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const VALID_1099R_BOX7_PATTERN = /^[1-9A-HJ-NP-UWY](?:[ ,/-]{0,2}[1-9A-HJ-NP-UWY])?$/;
const VALID_OPPORTUNITY_ZONE_CODE_PATTERN = /^[A-H]$/;

function normalizeBox14Code(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]/g, "");
}

export function safeBox12Code(code: string): string {
  const normalized = code.trim().toUpperCase();
  return VALID_W2_BOX12_CODES.has(normalized) ? normalized : "Other";
}

export function safeBox14Code(code: string): string {
  const normalized = normalizeBox14Code(code);
  return VALID_W2_BOX14_CODES.has(normalized) ? normalized : "Other";
}

export function safe1099RBox7Code(code: string | undefined): string {
  const normalized = (code ?? "").trim().toUpperCase();
  return VALID_1099R_BOX7_PATTERN.test(normalized) ? normalized : "Other";
}

export function isAllowlistedBox12Code(code: string): boolean {
  return VALID_W2_BOX12_CODES.has(code.trim().toUpperCase());
}

export function isAllowlistedBox14Code(code: string): boolean {
  if (!PRINTABLE_ASCII.test(code)) return false;
  return code.split(/[/,]/).every((segment) => {
    const normalized = normalizeBox14Code(segment);
    return VALID_W2_BOX14_CODES.has(normalized) || NY_TAXABLE_BOX14_CODES.has(normalized) || isGenericSection125Box14Code(segment);
  });
}

export function isAllowlisted1099RBox7Code(code: string): boolean {
  return VALID_1099R_BOX7_PATTERN.test(code.trim().toUpperCase());
}

export function isAllowlistedOpportunityZoneCode(code: string): boolean {
  return VALID_OPPORTUNITY_ZONE_CODE_PATTERN.test(code.trim().toUpperCase());
}
