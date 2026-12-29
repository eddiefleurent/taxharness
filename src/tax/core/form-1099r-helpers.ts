import { sumSafeCents } from "./money.js";
import type { Form1099R } from "./schemas.js";

const NON_PENALTY_CODES = new Set(["2", "3", "4", "7", "8", "G", "H", "N", "P", "Q", "R"]);
const NON_TAXABLE_DEFAULT_CODES = new Set(["G", "H", "N", "R"]);
const EXCESS_RETURN_CODES = new Set(["8", "P"]);
const ROTH_IRA_CODES = new Set(["J", "Q", "T"]);
const ROTH_DISTRIBUTION_CODES = new Set(["B", "J", "Q", "T"]);
const PENALTY_FREE_AGE = 61;
const LABELED_BOX7_PREFIX_RE = /^([A-Z0-9](?:(?:\s*[,/-]\s*|\s+)?[A-Z0-9])?)\s*(?:\(|[-–—:]\s+)/;

type IraClassificationInput = Partial<Pick<Form1099R, "iraSepSimple" | "isRothConversion" | "box7DistributionCode">>;
type DistributionAccountType = "roth_ira" | "simple_ira" | "traditional_ira" | "non_ira_plan";
type Taxable1099RInput = Pick<Form1099R, "box1GrossDistributionCents" | "box2aTaxableAmountCents" | "rolloverCents"> &
  IraClassificationInput;

export function parseBox7DistributionCodes(raw: string): readonly string[] {
  const trimmed = raw.trim().toUpperCase();
  const compact = trimmed.replace(/[\s,/-]+/g, "");
  if (compact.length >= 1 && compact.length <= 2 && /^[A-Z0-9]+$/.test(compact)) {
    return [...compact];
  }
  const labeled = LABELED_BOX7_PREFIX_RE.exec(trimmed);
  if (!labeled?.[1]) return [];
  const prefix = labeled[1].replace(/[\s,/-]+/g, "");
  return prefix.length >= 1 && prefix.length <= 2 && /^[A-Z0-9]+$/.test(prefix) ? [...prefix] : [];
}

export function classify1099RDistributionAccount(form: IraClassificationInput): DistributionAccountType {
  const codes = parseBox7DistributionCodes(form.box7DistributionCode ?? "");
  if (codes.some((code) => ROTH_IRA_CODES.has(code))) return "roth_ira";
  if (codes.includes("S")) return "simple_ira";
  if (form.iraSepSimple || form.isRothConversion) return "traditional_ira";
  return "non_ira_plan";
}

export function isRothIraDistribution(form: IraClassificationInput): boolean {
  return classify1099RDistributionAccount(form) === "roth_ira";
}

export function isSimpleIraDistribution(form: IraClassificationInput): boolean {
  return classify1099RDistributionAccount(form) === "simple_ira";
}

export function isIraDistribution(form: IraClassificationInput): boolean {
  return classify1099RDistributionAccount(form) !== "non_ira_plan";
}

export function isIraOrRothExcessReturn(form: IraClassificationInput): boolean {
  const codes = parseBox7DistributionCodes(form.box7DistributionCode ?? "");
  return (
    codes.some((code) => EXCESS_RETURN_CODES.has(code)) &&
    (isIraDistribution(form) || codes.some((code) => ROTH_DISTRIBUTION_CODES.has(code)))
  );
}

export function nonRollover1099RGrossCents(form: Pick<Form1099R, "box1GrossDistributionCents" | "rolloverCents">): number {
  return Math.max(0, sumSafeCents([form.box1GrossDistributionCents, -(form.rolloverCents ?? 0)]));
}

export function taxableAmountFor1099R(form: Taxable1099RInput): number {
  const netGrossCents = nonRollover1099RGrossCents(form);
  if (form.box2aTaxableAmountCents !== undefined) {
    return Math.min(form.box2aTaxableAmountCents, netGrossCents);
  }
  const box7DistributionCode = form.box7DistributionCode ?? "7";
  if (
    parseBox7DistributionCodes(box7DistributionCode).some((code) => NON_TAXABLE_DEFAULT_CODES.has(code)) ||
    isIraOrRothExcessReturn({
      iraSepSimple: form.iraSepSimple ?? false,
      isRothConversion: form.isRothConversion ?? false,
      box7DistributionCode,
    })
  ) {
    return 0;
  }
  return netGrossCents;
}

export function isEarlyDistribution(form: Form1099R, recipientAge?: number): boolean {
  if (form.isRothConversion) return false;
  if (recipientAge !== undefined && recipientAge >= PENALTY_FREE_AGE) return false;
  const codes = parseBox7DistributionCodes(form.box7DistributionCode);
  if (codes.some((code) => NON_PENALTY_CODES.has(code))) return false;
  if (codes.includes("1") || codes.includes("S")) return true;
  return form.recipientUnderAge59Half === true;
}

export function isSubjectToEarlyDistributionPenalty(form: Form1099R, recipientAge?: number): boolean {
  return !form.earlyDistributionException && isEarlyDistribution(form, recipientAge);
}
