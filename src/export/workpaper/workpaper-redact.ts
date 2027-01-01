import { containsUnmaskedTin, foldForDetection, redactUnmaskedTins } from "../../redaction/index.js";
import { isNyTaxableBox14Code } from "../../tax/core/box14-ny.js";
import { GIFT_ANNUITY_LOT_PATTERN, QOF_DESC_PATTERN } from "../../tax/index.js";
import { EMAIL_PATTERN, PHONE_PATTERNS } from "../contact-pii.js";
import {
  isAllowlisted1099RBox7Code,
  isAllowlistedBox12Code,
  isAllowlistedBox14Code,
  isAllowlistedOpportunityZoneCode,
} from "../filing-plan/filing-plan-codes.js";

type RedactionClass = "person" | "organization" | "address" | "identifier" | "freeText";
type CodeFieldKind = "box12" | "box14" | "1099rBox7" | "opportunityZone";

const CLASS_BY_KEY: Readonly<Record<string, RedactionClass>> = {
  firstName: "person",
  lastName: "person",
  spouseFirstName: "person",
  spouseLastName: "person",
  name: "person",
  recipient: "person",
  recipientName: "person",
  debtorName: "person",
  dependentName: "person",
  studentName: "person",
  providerName: "person",
  ownerName: "person",
  beneficiaryName: "person",
  trusteeName: "person",
  preparerName: "person",
  occupation: "person",
  primaryOccupation: "person",
  spouseOccupation: "person",
  payer: "organization",
  payerName: "organization",
  employer: "organization",
  employerName: "organization",
  entityName: "organization",
  lender: "organization",
  lenderName: "organization",
  businessName: "organization",
  broker: "organization",
  institution: "organization",
  institutionName: "organization",
  bankName: "organization",
  trustName: "organization",
  planSponsor: "organization",
  planName: "organization",
  creditor: "organization",
  corporation: "organization",
  issuer: "organization",
  qsbsIssuer: "organization",
  section1045ReplacementIssuer: "organization",
  propertyName: "address",
  activityName: "organization",
  address: "address",
  businessAddress: "address",
  businessCityStateZip: "address",
  payerAddress: "address",
  recipientAddress: "address",
  providerAddress: "address",
  propertyAddress: "address",
  rentalAddress: "address",
  mailingAddress: "address",
  streetAddress: "address",
  street: "address",
  apartment: "address",
  apt: "address",
  city: "address",
  county: "address",
  locality: "address",
  box20LocalityName: "address",
  localJurisdiction: "address",
  municipality: "address",
  schoolDistrict: "address",
  zip: "address",
  zipCode: "address",
  postalCode: "address",
  ssn: "identifier",
  ein: "identifier",
  qualifyingVehicleVin: "identifier",
  qofEin: "identifier",
  itin: "identifier",
  ptin: "identifier",
  identityProtectionPin: "identifier",
  ipPin: "identifier",
  controlNumber: "identifier",
  licenseNumber: "identifier",
  policyNumber: "identifier",
  routingNumber: "identifier",
  accountId: "identifier",
  accountNumber: "identifier",
  accountLast4: "identifier",
  accountLabel: "identifier",
  insuredId: "identifier",
  documentId: "identifier",
  wallet: "identifier",
  email: "identifier",
  phone: "identifier",
  notes: "freeText",
  note: "freeText",
  description: "freeText",
  memo: "freeText",
  comment: "freeText",
  comments: "freeText",
  explanation: "freeText",
  collectionEfforts: "freeText",
  box4DebtDescription: "freeText",
  otherExpenseDescription: "freeText",
  accountingMethodOther: "freeText",
  principalBusiness: "freeText",
  principalCropOrActivity: "freeText",
  printedLabel: "freeText",
  statement: "freeText",
  narrative: "freeText",
  label: "freeText",
  title: "freeText",
  warnings: "freeText",
  relationship: "freeText",
  accountType: "freeText",
  box5Transaction: "freeText",
  box6IdentifiableEventCode: "freeText",
  activityCode: "freeText",
  businessCode: "freeText",
  iaSchoolDistrictCode: "address",
  disasterId: "identifier",
  femaDisasterCode: "identifier",
};

const PLACEHOLDER_PREFIX: Readonly<Record<RedactionClass, string>> = {
  person: "person",
  organization: "organization",
  address: "address",
  identifier: "identifier",
  freeText: "redacted",
};

const PLACEHOLDER_BY_CLASS: Readonly<Record<RedactionClass, RegExp>> = {
  person: /^\[person [1-9]\d*\]$/,
  organization: /^\[organization [1-9]\d*\]$/,
  address: /^\[address [1-9]\d*\]$/,
  identifier: /^\[identifier [1-9]\d*\]$/,
  freeText: /^\[redacted [1-9]\d*(?:: (?:opportunity fund|gift annuity))?\]$/,
};

const DATE_KEY = /^date(?![a-z])|Date/;
const CASE_SENSITIVE_KEY = /^id$|(?<!^account)Ids?$/;

function classForKey(key: string | undefined): RedactionClass | undefined {
  if (key === undefined) return undefined;
  if (Object.hasOwn(CLASS_BY_KEY, key)) return CLASS_BY_KEY[key];
  return DATE_KEY.test(key) ? "freeText" : undefined;
}

const SAFE_VALUES_BY_KEY: Readonly<Record<string, ReadonlySet<string>>> = {
  recipient: new Set(["primary", "spouse"]),
  box20LocalityName: new Set(["NYC", "YONKERS"]),
};

const SAFE_PATTERN_BY_KEY: Readonly<Record<string, RegExp>> = {
  relationship:
    /^(?:(?:step|adopted|foster)?[ -]?(?:child|son|daughter)|(?:legal[ -]?)?ward|(?:half |step)?(?:brother|sister|sibling)|grand(?:child|son|daughter)|niece|nephew|parent|mother|father)$/i,
  accountType:
    /^(?:529|coverdell|rothRolled529|hsa|archerMsa|maMsa|(?:(?:traditional|roth|sep|simple|rollover|inherited) )?ira|roth|taxable|brokerage|individual|joint|margin|cash)$/i,
  box6IdentifiableEventCode: /^[A-I]$/i,
  activityCode: /^\d{1,6}$/,
  businessCode: /^\d{1,6}$/,
  disasterId: /^default$/,
  femaDisasterCode: /^(?:[A-Z]{1,4}[- ]?)?\d{1,4}(?:-[A-Z]{2})?$/i,
};

const SAFE_DATE =
  /^(?:various|inherited|inherit|inh|(?:19|20)\d{2}(?:-\d{1,2}-\d{1,2}(?:T[\d:.]{4,15}(?:Z|[+-]\d{2}:?\d{2})?)?)?|(?:19|20)\d{6}|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{2}|\d{4})|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}\.? \d{1,2},? \d{4})$/i;

const IRA_ACCOUNT = /\b(?:ira|roth)\b/i;
const TICKER_OR_CUSIP = /^[A-Z0-9.\-/]{1,12}$/i;

const TAX_LOCALITY_ALIASES: Readonly<Record<string, string>> = {
  NYC: "NYC",
  "NEW YORK": "NYC",
  "NEW YORK CITY": "NYC",
  YONKERS: "YONKERS",
  YON: "YONKERS",
};

function codeFieldKind(path: readonly string[]): CodeFieldKind | undefined {
  const key = path[path.length - 1];
  if (key === "box7DistributionCode") return "1099rBox7";
  if (key !== "code") return undefined;
  const parent = path[path.length - 2];
  if (parent === "box12") return "box12";
  if (parent === "box14Items") return "box14";
  return path.includes("opportunityZones") ? "opportunityZone" : undefined;
}

function isAllowlistedCode(kind: CodeFieldKind, value: string): boolean {
  if (kind === "box12") return isAllowlistedBox12Code(value);
  if (kind === "box14") return isAllowlistedBox14Code(value);
  if (kind === "1099rBox7") return isAllowlisted1099RBox7Code(value);
  return isAllowlistedOpportunityZoneCode(value);
}

function isRedactedCode(value: string): boolean {
  return PLACEHOLDER_BY_CLASS.freeText.test(value.toLowerCase());
}

function isSafeValue(key: string | undefined, value: string): boolean {
  if (key === undefined) return false;
  if (Object.hasOwn(SAFE_VALUES_BY_KEY, key)) return SAFE_VALUES_BY_KEY[key]?.has(value) === true;
  if (Object.hasOwn(SAFE_PATTERN_BY_KEY, key)) return SAFE_PATTERN_BY_KEY[key]?.test(value.trim()) === true;
  return DATE_KEY.test(key) && SAFE_DATE.test(value.trim());
}

function calculationCode(key: string | undefined, value: string): string | undefined {
  if (key === "accountType" && !isSafeValue(key, value) && IRA_ACCOUNT.test(value)) return "IRA";
  const name = value.trim().toUpperCase();
  return key === "box20LocalityName" && Object.hasOwn(TAX_LOCALITY_ALIASES, name) ? TAX_LOCALITY_ALIASES[name] : undefined;
}

function descriptionMarker(key: string | undefined, value: string): string {
  if (key !== "description" && key !== "securityKey") return "";
  if (QOF_DESC_PATTERN.test(value)) return ": opportunity fund";
  return GIFT_ANNUITY_LOT_PATTERN.test(value) ? ": gift annuity" : "";
}

function isLinkingKey(key: string | undefined): boolean {
  return key === "id" || key === "cusip" || key === "symbol" || key === "securityKey" || key === "source" || /Ids?$/.test(key ?? "");
}

function isFreeformLink(key: string | undefined, value: string): boolean {
  if (key === "securityKey") return !TICKER_OR_CUSIP.test(value.trim());
  return isLinkingKey(key) && /\s/.test(value.trim());
}

function replaceMatches(value: string, pattern: RegExp): string {
  let result = "";
  let cursor = 0;
  for (const match of foldForDetection(value).matchAll(pattern)) {
    result += `${value.slice(cursor, match.index)}[redacted]`;
    cursor = match.index + match[0].length;
  }
  return result + value.slice(cursor);
}

function scrubFreeTextPatterns(value: string): string {
  return redactUnmaskedTins([EMAIL_PATTERN, ...PHONE_PATTERNS].reduce(replaceMatches, value));
}

function containsUnredactedFreeTextPii(value: string): boolean {
  return containsUnmaskedTin(value) || [EMAIL_PATTERN, ...PHONE_PATTERNS].some((pattern) => foldForDetection(value).search(pattern) !== -1);
}

export interface RedactionSummary {
  person: number;
  organization: number;
  address: number;
  identifier: number;
  freeText: number;
}

export function isReturnInputRedacted(input: unknown): boolean {
  const walk = (value: unknown, path: readonly string[]): boolean => {
    const key = path[path.length - 1];
    if (typeof value === "string") {
      if (isSafeValue(key, value)) return true;
      const codeKind = codeFieldKind(path);
      if (codeKind !== undefined && value.trim().length > 0) {
        return isAllowlistedCode(codeKind, value) || isRedactedCode(value);
      }
      const kind = classForKey(key);
      if (kind !== undefined && value.trim().length > 0) return PLACEHOLDER_BY_CLASS[kind].test(value);
      if (isFreeformLink(key, value)) return PLACEHOLDER_BY_CLASS.freeText.test(value);
      return !containsUnredactedFreeTextPii(value);
    }
    if (Array.isArray(value)) return value.every((item) => walk(item, path));
    if (typeof value === "object" && value !== null) {
      return Object.keys(value).every((name) => walk(Reflect.get(value, name), [...path, name]));
    }
    return true;
  };
  return walk(input, []);
}

export function redactReturnInput(input: unknown): { value: unknown; summary: RedactionSummary } {
  const placeholders = new Map<string, string>();
  const summary: RedactionSummary = { person: 0, organization: 0, address: 0, identifier: 0, freeText: 0 };
  const placeholderKey = (kind: RedactionClass, original: string, field: string | undefined, marker: string): string => {
    const trimmed = original.trim();
    const match = CASE_SENSITIVE_KEY.test(field ?? "") ? trimmed : trimmed.toUpperCase();
    return `${kind}\u0000${marker}\u0000${match}`;
  };
  const placeholder = (kind: RedactionClass, original: string, field: string | undefined, marker = ""): string => {
    const key = placeholderKey(kind, original, field, marker);
    const existing = placeholders.get(key);
    if (existing !== undefined) return existing;
    summary[kind] += 1;
    const next = `[${PLACEHOLDER_PREFIX[kind]} ${summary[kind]}${marker}]`;
    placeholders.set(key, next);
    return next;
  };
  const walk = (value: unknown, path: readonly string[]): unknown => {
    const key = path[path.length - 1];
    if (typeof value === "string") {
      const codeKind = codeFieldKind(path);
      if (codeKind !== undefined && value.trim().length > 0) {
        if (isAllowlistedCode(codeKind, value) || isRedactedCode(value)) return value;
        if (codeKind === "box14" && isNyTaxableBox14Code(value)) {
          summary.freeText += 1;
          return "414H";
        }
        return placeholder("freeText", value, key);
      }
      const code = calculationCode(key, value);
      if (code !== undefined) return code;
      if (isSafeValue(key, value)) return value;
      const kind = classForKey(key);
      if (kind !== undefined && value.trim().length > 0) return placeholder(kind, value, key, descriptionMarker(key, value));
      const scrubbed = scrubFreeTextPatterns(value);
      const linked =
        key === "securityKey" ? placeholders.get(placeholderKey("freeText", value, key, descriptionMarker(key, value))) : undefined;
      if (linked !== undefined) return linked;
      if (isFreeformLink(key, value) || (scrubbed !== value && isLinkingKey(key))) {
        return placeholder("freeText", value, key, descriptionMarker(key, value));
      }
      if (scrubbed !== value) summary.freeText += 1;
      return scrubbed;
    }
    if (Array.isArray(value)) return value.map((item) => walk(item, path));
    if (typeof value === "object" && value !== null) {
      const out: Record<string, unknown> = {};
      for (const name of Object.keys(value).sort()) out[name] = walk(Reflect.get(value, name), [...path, name]);
      return out;
    }
    return value;
  };
  return { value: walk(input, []), summary };
}
