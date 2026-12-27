import { sumSafeCents } from "../../tax/core/money.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";

export const NY_IT201_LOCAL_FIELDS = {
  nycTaxableIncome: "Line47",
  nycResidentTax: "Line47a",
  nycHouseholdCredit: "Line48",
  nycTaxAfterHousehold: "Line49",
  nycPartYearTax: "Line50",
  nycTaxBeforeCredits: "Line52",
  nycNetTax: "Line54",
  mctmtZone1Base: "Line54a",
  mctmtZone2Base: "Line54b",
  mctmtZone1Tax: "Line54c",
  mctmtZone2Tax: "Line54d",
  mctmtTotal: "Line54e",
  yonkersResidentSurcharge: "Line55",
  yonkersPartYearSurcharge: "Line57",
  totalLocalTaxes: "Line58",
  useTax: "Line59",
  nycSchoolCreditFixed: "Line69",
  nycSchoolCreditRateReduction: "Line69a",
  nycEic: "Line70",
} as const;

export const NY_IT203_LOCAL_FIELDS = {
  nycPartYearTax: "51 dollars",
  nycPartYearNetTax: "52a dollars",
  mctmtZone1Base: "52b dollars",
  mctmtZone2Base: "52c dollars",
  mctmtZone1Tax: "53d dollars",
  mctmtZone2Tax: "53e dollars",
  mctmtTotal: "53f dollars",
  yonkersPartYearSurcharge: "54 dollars",
  totalLocalTaxes: "55 dollars",
  useTax: "56 dollars",
  nycSchoolCreditFixed: "60 dollars",
  nycSchoolCreditRateReduction: "60a dollars",
  nycWithholding: "63 dollars",
  yonkersWithholding: "64 dollars",
} as const;

interface NyMctmtPdfFields {
  readonly mctmtZone1Base: string;
  readonly mctmtZone2Base: string;
  readonly mctmtZone1Tax: string;
  readonly mctmtZone2Tax: string;
  readonly mctmtTotal: string;
}

function putIfPositive(text: Record<string, string>, field: string, cents: number | undefined): void {
  if (cents !== undefined && cents > 0) text[field] = wholeDollarDigits(cents);
}

function putIfDefined(text: Record<string, string>, field: string, cents: number | undefined): void {
  if (cents !== undefined) text[field] = wholeDollarDigits(cents);
}

function applyNyMctmtFields(s: StateReturnResult, text: Record<string, string>, L: NyMctmtPdfFields): number {
  const mctmtBase = stateLineCents(s, "54a");
  const mctmtTaxLine = s.lines.find((row) => row.line === "54b");
  if (mctmtBase !== undefined && mctmtTaxLine && mctmtTaxLine.amountCents > 0) {
    const isZone2 = mctmtTaxLine.label.includes("Zone 2");
    text[isZone2 ? L.mctmtZone2Base : L.mctmtZone1Base] = wholeDollarDigits(mctmtBase);
    text[isZone2 ? L.mctmtZone2Tax : L.mctmtZone1Tax] = wholeDollarDigits(mctmtTaxLine.amountCents);
    text[L.mctmtTotal] = wholeDollarDigits(mctmtTaxLine.amountCents);
    return mctmtTaxLine.amountCents;
  }
  return 0;
}

const IT201_HAND_ENTRY_LINES = [
  ["25", "taxable refunds of state and local income taxes"],
  ["53", "the New York City nonrefundable child and dependent care credit"],
  ["70a", "the New York City income tax elimination credit"],
] as const;
const IT203_HAND_ENTRY_LINES = [
  ["24", "taxable refunds of state and local income taxes"],
  ["52", "the New York City nonrefundable child and dependent care credit"],
  ["60b", "the New York City income tax elimination credit"],
] as const;

export function nyHandEntryWarnings(s: StateReturnResult, form: "IT-201" | "IT-203"): string[] {
  const rows = form === "IT-201" ? IT201_HAND_ENTRY_LINES : IT203_HAND_ENTRY_LINES;
  return rows.flatMap(([line, name]) => {
    const cents = stateLineCents(s, line) ?? 0;
    return cents > 0
      ? [
          `NY_LINE_${line.toUpperCase()}_HAND_ENTRY: Write ${wholeDollarDigits(cents)} on Form ${form} line ${line} (${name}). It is included in the printed totals, but the line itself is not filled in.`,
        ]
      : [];
  });
}

export function applyNyIt201LocalFields(s: StateReturnResult, text: Record<string, string>): void {
  const L = NY_IT201_LOCAL_FIELDS;
  const nycLine47 = s.lines.find((row) => row.line === "47");
  if (nycLine47) {
    if (nycLine47.label.includes("part-year")) {
      putIfDefined(text, L.nycPartYearTax, stateLineCents(s, "52"));
      putIfDefined(text, L.nycTaxBeforeCredits, stateLineCents(s, "52"));
      putIfDefined(text, L.nycNetTax, stateLineCents(s, "54"));
    } else {
      putIfDefined(text, L.nycTaxableIncome, nycLine47.amountCents);
      putIfDefined(text, L.nycResidentTax, stateLineCents(s, "47a"));
      putIfPositive(text, L.nycHouseholdCredit, stateLineCents(s, "48"));
      putIfDefined(text, L.nycTaxAfterHousehold, stateLineCents(s, "49"));
      putIfDefined(text, L.nycTaxBeforeCredits, stateLineCents(s, "52"));
      putIfDefined(text, L.nycNetTax, stateLineCents(s, "54"));
    }
  }
  applyNyMctmtFields(s, text, L);
  const yonkersLine55 = s.lines.find((row) => row.line === "55");
  if (yonkersLine55) {
    putIfDefined(
      text,
      yonkersLine55.label.includes("part-year") ? L.yonkersPartYearSurcharge : L.yonkersResidentSurcharge,
      yonkersLine55.amountCents,
    );
  }
  putIfPositive(text, L.totalLocalTaxes, stateLineCents(s, "58"));
  putIfPositive(text, L.useTax, stateLineCents(s, "59"));
  putIfPositive(text, L.nycSchoolCreditFixed, stateLineCents(s, "69"));
  putIfPositive(text, L.nycSchoolCreditRateReduction, stateLineCents(s, "69a"));
  putIfPositive(text, L.nycEic, stateLineCents(s, "70"));
}

export function applyNyIt203LocalFields(s: StateReturnResult, text: Record<string, string>): void {
  const L = NY_IT203_LOCAL_FIELDS;
  const nycPartYear = stateLineCents(s, "360.1-nyc") ?? 0;
  const nycBeforeCareCredit = sumSafeCents([nycPartYear, stateLineCents(s, "52") ?? 0]);
  if (nycBeforeCareCredit > 0) {
    text[L.nycPartYearTax] = wholeDollarDigits(nycBeforeCareCredit);
    text[L.nycPartYearNetTax] = wholeDollarDigits(nycPartYear);
  }
  const mctmtTaxCents = applyNyMctmtFields(s, text, L);
  putIfPositive(text, L.yonkersPartYearSurcharge, stateLineCents(s, "360.1-yonkers"));
  const localTotal =
    s.localTaxCents !== undefined && s.localTaxCents > 0
      ? s.localTaxCents
      : sumSafeCents([stateLineCents(s, "360.1-total") ?? 0, mctmtTaxCents]);
  putIfPositive(text, L.totalLocalTaxes, localTotal);
  putIfPositive(text, L.nycWithholding, stateLineCents(s, "63"));
  putIfPositive(text, L.yonkersWithholding, stateLineCents(s, "64"));
}
