import { isFields } from "../untrusted.js";
import type { NativePageExtraction } from "./native-pdf-schema.js";
import { SCHEDULE_K1_SIGNED_MONEY_KEYS, SCHEDULE_K1_UNSIGNED_MONEY_KEYS } from "./native-pdf-schema-k1.js";

export const MONEY_KEYS = [
  "box1Wages",
  "box2FedWithheld",
  "box3SsWages",
  "box4SsWithheld",
  "box7SocialSecurityTips",
  "box5MedicareWages",
  "box6MedicareWithheld",
  "box10DependentCare",
  "amount",
  "box16StateWages",
  "box17StateWithheld",
  "box18LocalWages",
  "box19LocalWithheld",
  "stateIncome",
  "stateTaxWithheld",
  "box1Interest",
  "box2EarlyWithdrawalPenalty",
  "box3UsTreasuryInterest",
  "box4FedWithheld",
  "box6ForeignTaxPaid",
  "box8TaxExemptInterest",
  "box9PrivateActivityBondInterest",
  "box1aOrdinaryDividends",
  "box1bQualifiedDividends",
  "box2aCapitalGainDistributions",
  "box2bUnrecap1250Gain",
  "box2dCollectiblesGain",
  "box3NondividendDistributions",
  "box5Section199aDividends",
  "box7ForeignTaxPaid",
  "box12ExemptInterestDividends",
  "box13SpecifiedPrivateActivityBondInterest",
  "usTreasuryDividend",
  "proceeds",
  "basis",
  "washSale",
  "marketDiscount",
  "gainLoss",
  "fedWithheld",
  "box1Unemployment",
  "box2StateLocalRefund",
  "box1PaymentsReceived",
  "box4PriorYearAdjustments",
  "box5ScholarshipsGrants",
  "box6PriorYearScholarshipAdjustments",
  "box1GrossDistribution",
  "box2aTaxableAmount",
  "box1NonemployeeComp",
  "box1Rents",
  "box2Royalties",
  "box3OtherIncome",
  "box5FishingBoatProceeds",
  "box6MedicalHealthCarePayments",
  "box8SubstitutePayments",
  "box9CropInsuranceProceeds",
  "box10GrossProceedsPaidToAttorney",
  "box11FishPurchasedForResale",
  "box12Section409aDeferrals",
  "box14ExcessGoldenParachutePayments",
  "box14OvertimeCompensation",
  "box15NonqualifiedDeferredCompensation",
  "box1aGrossAmount",
  "box8StateWithheld",
  "box1GrossWinnings",
  "box15StateWithheld",
  "box1StudentLoanInterest",
  "box2Earnings",
  "box3Basis",
  "box2EarningsOnExcess",
  "box4FmvOnDateOfDeath",
  "box1MortgageInterest",
  "box2OutstandingPrincipal",
  "box5MortgageInsurancePremiums",
  "box6PointsPaid",
  "propertyTax",
  "enrollmentPremium",
  "slcsp",
  "aptc",
  "annualEnrollmentPremium",
  "annualSlcsp",
  "annualAptc",
  "box5NetBenefits",
  "box6VoluntaryTaxWithheld",
  "box1GrossLtcBenefits",
  "box2AcceleratedDeathBenefits",
  "box2AmountOfDebtDischarged",
  "box3InterestIncluded",
  "box7FairMarketValueOfProperty",
  "adjustedGrossIncome",
  "totalTax",
  "capitalGainOrLoss",
  "taxableInterest",
  "retirementDistributions",
  "shortTermLossCarryforward",
  "longTermLossCarryforward",
  "qbiLossCarryforward",
  "charitableCarryover",
  ...SCHEDULE_K1_SIGNED_MONEY_KEYS,
  ...SCHEDULE_K1_UNSIGNED_MONEY_KEYS,
] as const;

type MoneyKey = (typeof MONEY_KEYS)[number];

export const PER_SHARE_MONEY_KEYS = [
  "exercisePricePerShare",
  "fmvPerShareAtExercise",
  "fmvAtGrant",
  "fmvAtPurchase",
  "purchasePricePerShare",
] as const;

type PerShareMoneyKey = (typeof PER_SHARE_MONEY_KEYS)[number];

const SIGNED_MONEY_KEYS: ReadonlySet<string> = new Set<MoneyKey>([
  "gainLoss",
  "proceeds",
  "basis",
  "box2Earnings",
  "box5NetBenefits",
  "adjustedGrossIncome",
  "capitalGainOrLoss",
  "shortTermLossCarryforward",
  "longTermLossCarryforward",
  "qbiLossCarryforward",
  "charitableCarryover",
  ...SCHEDULE_K1_SIGNED_MONEY_KEYS,
]);
const MONEY_KEY_SET: ReadonlySet<string> = new Set<string>(MONEY_KEYS);
const PER_SHARE_MONEY_KEY_SET: ReadonlySet<string> = new Set<string>(PER_SHARE_MONEY_KEYS);

type Centsify<T> = T extends readonly (infer U)[]
  ? Centsify<U>[]
  : T extends object
    ? {
        [K in keyof T as K extends MoneyKey ? `${K}Cents` : K extends PerShareMoneyKey ? `${K}Micros` : K]: K extends
          | MoneyKey
          | PerShareMoneyKey
          ? number | undefined
          : Centsify<Exclude<T[K], null>>;
      }
    : T;

export type NormalizedPage = Omit<Centsify<NativePageExtraction>, "taxYear"> & { taxYear: number | null };

interface NormalizeIssue {
  path: string;
  reason: "unparseable" | "too_many_decimals" | "unsafe_integer" | "unexpected_negative";
}

type MoneyParseResult = { ok: true; cents: number } | { ok: false; reason: Exclude<NormalizeIssue["reason"], "unexpected_negative"> };

type MicrosParseResult = { ok: true; micros: number } | { ok: false; reason: Exclude<NormalizeIssue["reason"], "unexpected_negative"> };

function parseScaledMoney(
  raw: string,
  maxDecimals: number,
): { ok: true; units: number } | { ok: false; reason: Exclude<NormalizeIssue["reason"], "unexpected_negative"> } {
  const value = raw
    .trim()
    .replace(/^USD\s*/i, "")
    .replace(/[\u2010-\u2013\u2212]/g, "-")
    .replace(/\$\s+/g, "$");
  const match = /^(?:(?:([+-])\s*\$?|\$([+-])\s*|\$?)([\d,.]+)(-)?|\(\$?([\d,.]+)\)|\$\(([\d,.]+)\))$/.exec(value);
  if (!match || ((match[1] || match[2]) && match[4])) return { ok: false, reason: "unparseable" };
  const amount = match[3] ?? match[5] ?? match[6] ?? "";
  if (amount === "." || !/^(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/.test(amount)) {
    return { ok: false, reason: "unparseable" };
  }
  const [whole, fraction = ""] = amount.replaceAll(",", "").split(".");
  if (fraction.length > maxDecimals) return { ok: false, reason: "too_many_decimals" };
  const units = Number(`${whole}${fraction.padEnd(maxDecimals, "0")}`);
  if (!Number.isSafeInteger(units)) return { ok: false, reason: "unsafe_integer" };
  const negative = match[1] === "-" || match[2] === "-" || Boolean(match[4] || match[5] || match[6]);
  return { ok: true, units: units && negative ? -units : units };
}

export function parseMoneyToCents(raw: string): MoneyParseResult {
  const parsed = parseScaledMoney(raw, 2);
  return parsed.ok ? { ok: true, cents: parsed.units } : parsed;
}

export function parseMoneyToMicros(raw: string): MicrosParseResult {
  const parsed = parseScaledMoney(raw, 6);
  return parsed.ok ? { ok: true, micros: parsed.units } : parsed;
}

const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function normalizeNode(node: unknown, path: string, issues: NormalizeIssue[]): unknown {
  if (node === null || node === undefined) return undefined;
  if (Array.isArray(node)) {
    const out = node.map((item, i) => normalizeNode(item, `${path}[${i}]`, issues)).filter((v) => v !== undefined);
    return out.length > 0 ? out : undefined;
  }
  if (typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (PROTOTYPE_KEYS.has(key) || value === null || value === undefined) continue;
    const childPath = path === "" ? key : `${path}.${key}`;
    if (MONEY_KEY_SET.has(key) && typeof value === "string") {
      const parsed = parseMoneyToCents(value);
      if (!parsed.ok) {
        issues.push({ path: childPath, reason: parsed.reason });
        continue;
      }
      if (parsed.cents < 0 && !SIGNED_MONEY_KEYS.has(key)) {
        issues.push({ path: childPath, reason: "unexpected_negative" });
      }
      out[`${key}Cents`] = parsed.cents;
      continue;
    }
    if (PER_SHARE_MONEY_KEY_SET.has(key) && typeof value === "string") {
      const parsed = parseMoneyToMicros(value);
      if (!parsed.ok) {
        issues.push({ path: childPath, reason: parsed.reason });
        continue;
      }
      if (parsed.micros < 0) {
        issues.push({ path: childPath, reason: "unexpected_negative" });
      }
      out[`${key}Micros`] = parsed.micros;
      continue;
    }
    const normalized = normalizeNode(value, childPath, issues);
    if (normalized === undefined) continue;
    if (typeof normalized === "object" && normalized !== null && !Array.isArray(normalized) && Object.keys(normalized).length === 0)
      continue;
    out[key] = normalized;
  }
  return out;
}

export function normalizePageToCents(page: NativePageExtraction): { page: NormalizedPage; issues: NormalizeIssue[] } {
  const issues: NormalizeIssue[] = [];
  const normalized = normalizeNode(page, "", issues);
  if (!isFields(normalized)) throw new TypeError("Invalid normalized page");
  return { page: { ...normalized, pageKind: page.pageKind, legibility: page.legibility, taxYear: page.taxYear }, issues };
}

export function isMoneyFieldKey(key: string): boolean {
  return key.endsWith("Cents") || key.endsWith("Micros");
}

export function contradictsZero(partial: unknown, rich: unknown): boolean {
  if (!partial || typeof partial !== "object" || !rich || typeof rich !== "object") return false;
  return Object.entries(partial).some(([key, value]) => {
    const other: unknown = Reflect.get(rich, key);
    if (isMoneyFieldKey(key) && value === 0) return typeof other === "number" && other !== 0;
    if (key === "box12" && Array.isArray(value) && Array.isArray(other)) {
      return value.some((entry) => other.some((candidate) => candidate.code === entry.code && contradictsZero(entry, candidate)));
    }
    return contradictsZero(value, other);
  });
}

const ZERO_IS_NOT_OMITTED_KEYS: ReadonlySet<string> = new Set([
  "box1GrossDistributionCents",
  "box2EarningsCents",
  "box3BasisCents",
  "box2EarningsOnExcessCents",
  "box4FmvOnDateOfDeathCents",
  "box2aTaxableAmountCents",
  "basisCents",
  "gainLossCents",
  "box9PrivateActivityBondInterestCents",
  "box1WagesCents",
  "box2FedWithheldCents",
  "box3SsWagesCents",
  "box4SsWithheldCents",
  "box7SocialSecurityTipsCents",
  "box5MedicareWagesCents",
  "box6MedicareWithheldCents",
  "box10DependentCareCents",
  "box16StateWagesCents",
  "box17StateWithheldCents",
  "totalTaxCents",
  "adjustedGrossIncomeCents",
  "exercisePricePerShareMicros",
  "fmvPerShareAtExerciseMicros",
  "purchasePricePerShareMicros",
  "fmvAtPurchaseMicros",
]);

const NESTED_ID_KEYS: ReadonlySet<string> = new Set(["code", "state", "box15State", "month"]);
const ORDERED_ARRAY_KEYS: ReadonlySet<string> = new Set(["states"]);

export function moneySignatureEntries(record: object, nested = false): Array<readonly [string, number | string | string[]]> {
  return Object.entries(record)
    .flatMap<readonly [string, number | string | string[]]>(([key, value]) => {
      if (isMoneyFieldKey(key) && typeof value === "number") {
        return value === 0 && !ZERO_IS_NOT_OMITTED_KEYS.has(key) ? [] : [[key, value] as const];
      }
      if (nested && NESTED_ID_KEYS.has(key) && (typeof value === "string" || typeof value === "number")) return [[key, value] as const];
      if (nested && key === "box20LocalityName" && typeof value === "string" && value.trim())
        return [[key, value.trim().toUpperCase()] as const];
      if (Array.isArray(value)) {
        let signatures = value
          .filter((row): row is object => row !== null && typeof row === "object")
          .map((row) => JSON.stringify(moneySignatureEntries(row, true)));
        if (ORDERED_ARRAY_KEYS.has(key)) {
          while (signatures.at(-1) === "[]") signatures.pop();
        } else {
          signatures = signatures.filter((entry) => entry !== "[]").sort();
        }
        if (signatures.length) return [[key, signatures] as const];
      }
      return [];
    })
    .sort(([a], [b]) => a.localeCompare(b));
}

export function moneySignature(record: object): string {
  return JSON.stringify(moneySignatureEntries(record));
}
