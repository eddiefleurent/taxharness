import type { EngineWarning } from "./engine-warning.js";
import { sumSafeCents } from "./money.js";
import type { Form5329YearParams } from "./params-year-shape.js";
import type { Form1099R } from "./schemas.js";

const NON_PENALTY_CODES = new Set(["2", "3", "4", "7", "8", "G", "H", "N", "P", "Q", "R"]);
const NON_TAXABLE_DEFAULT_CODES = new Set(["G", "H", "N", "Q", "R"]);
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
  if (codes.includes("1") || codes.includes("J") || codes.includes("S")) return true;
  return form.recipientUnderAge59Half === true;
}

export function isSubjectToEarlyDistributionPenalty(form: Form1099R, recipientAge?: number): boolean {
  return !form.earlyDistributionException && isEarlyDistribution(form, recipientAge);
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isDistributionAfterYmd(distributionDate: string | undefined, afterYmd: number | undefined): boolean {
  if (afterYmd === undefined) return true;
  if (!distributionDate) return false;
  const match = ISO_DATE_RE.exec(distributionDate);
  if (!match) return false;
  return Number(`${match[1]}${match[2]}${match[3]}`) > afterYmd && match[1] === String(afterYmd).slice(0, 4);
}

const FORM_5329_DATE_GATES = {
  "01": {
    paramKey: "publicSafety25YearAfterYmd",
    warningCode: "FORM_5329_CODE_01_PUBLIC_SAFETY_DATE_INELIGIBLE",
    exceptionLabel: "public safety 25-year exception (code 01)",
    cutoffLabel: "December 29, 2022",
  },
  "20": {
    paramKey: "terminalIllnessAfterYmd",
    warningCode: "FORM_5329_CODE_20_DATE_INELIGIBLE",
    exceptionLabel: "terminal illness exception (code 20)",
    cutoffLabel: "December 29, 2022",
  },
  "24": {
    paramKey: "longTermCareAfterYmd",
    warningCode: "FORM_5329_CODE_24_YEAR_INELIGIBLE",
    exceptionLabel: "qualified long-term care exception (code 24)",
    cutoffLabel: "December 29, 2025",
  },
} as const;

export function checkForm5329DateGate(
  code: keyof typeof FORM_5329_DATE_GATES,
  distributionDate: string | undefined,
  yearParams: Form5329YearParams,
  ownerPrefix: string,
  warnings: EngineWarning[],
): boolean {
  const gate = FORM_5329_DATE_GATES[code];
  if (isDistributionAfterYmd(distributionDate, yearParams[gate.paramKey])) return true;
  const suffix = distributionDate ? "" : "; supply distributionDate to claim this exclusion";
  warnings.push({
    code: gate.warningCode,
    message: `${ownerPrefix}: ${gate.exceptionLabel} applies only to distributions made after ${gate.cutoffLabel}${suffix}.`,
  });
  return false;
}
