import type { FilingStatus, RoundingMode } from "../../src/tax/core/schemas.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

export const ORACLE_FILING_STATUSES = ["single", "mfj", "mfs", "hoh", "qss"] as const;
export type OracleFilingStatus = (typeof ORACLE_FILING_STATUSES)[number];
export type FormalResidencyMode = "part_year" | "nonresident";

export interface FormalCellExecutionRecord {
  readonly id: string;
  readonly state: FilingStateCode;
  readonly filingStatus: OracleFilingStatus;
  readonly residency: FormalResidencyMode;
  readonly source: "formal_statutory_bigint";
  readonly oracleModule: string;
  readonly status: "passed" | "failed";
  readonly checks: number;
  readonly failures?: readonly string[];
}

export function oracleSchemaFilingStatus(status: OracleFilingStatus): FilingStatus {
  return status === "qss" ? "mfj" : status;
}

export function oracleFilingInput(status: OracleFilingStatus): { filingStatus: FilingStatus; qualifyingSurvivingSpouse?: true } {
  return status === "qss" ? { filingStatus: "mfj", qualifyingSurvivingSpouse: true } : { filingStatus: status };
}

export function isOracleJointSpouse(status: OracleFilingStatus): boolean {
  return status === "mfj";
}

export function recordFormalCellPass(
  collector: Map<string, FormalCellExecutionRecord> | undefined,
  state: FilingStateCode,
  filingStatus: OracleFilingStatus,
  residency: FormalResidencyMode,
  oracleModule: string,
  checks: number,
): void {
  if (collector === undefined || checks <= 0) return;
  const id = `${state}:${filingStatus}:${residency}`;
  const existing = collector.get(id);
  collector.set(id, {
    id,
    state,
    filingStatus,
    residency,
    source: "formal_statutory_bigint",
    oracleModule: existing?.oracleModule ?? oracleModule,
    status: "passed",
    checks: (existing?.checks ?? 0) + checks,
  });
}

export function bigLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents" || cents === 0) return cents;
  const a = BigInt(cents);
  const abs = a < 0n ? -a : a;
  const rounded = ((abs + 50n) / 100n) * 100n;
  return Number(a < 0n && rounded > 0n ? -rounded : rounded);
}

export function bigRational(cents: number, num: bigint, den: bigint, mode: RoundingMode): number {
  const a = BigInt(cents);
  if (a === 0n || num === 0n) return 0;
  const neg = (a < 0n) !== (num < 0n);
  const absA = a < 0n ? -a : a;
  const absNum = num < 0n ? -num : num;
  const absDen = den < 0n ? -den : den;
  if (mode === "wholeDollar") {
    const dollars = (absA * absNum + 50n * absDen) / (100n * absDen);
    const out = Number(dollars * 100n);
    return neg && out !== 0 ? -out : out;
  }
  const out = Number((2n * absA * absNum + absDen) / (2n * absDen));
  return neg && out !== 0 ? -out : out;
}

export function bigRoundRatio(num: bigint, den: bigint, scale: bigint, allowAboveOne = false): bigint {
  if (den <= 0n || num <= 0n) return 0n;
  if (!allowAboveOne && num >= den) return scale;
  return (2n * num * scale + den) / (2n * den);
}

export function bigDecimalRatio(ratio: number, scale: bigint, allowAboveOne = false): bigint {
  const str = String(ratio);
  const dot = str.indexOf(".");
  if (dot === -1) return bigRoundRatio(BigInt(str), 1n, scale, allowAboveOne);
  const dec = str.slice(dot + 1);
  const den = 10n ** BigInt(dec.length);
  const num = BigInt(str.slice(0, dot) + dec);
  return bigRoundRatio(num, den, scale, allowAboveOne);
}

export type StepSpec = readonly [startDollars: number, widthDollars: number, stepDollars: number, maxDollars: number];

export function bigCeilDiv(num: number, den: number): number {
  if (num <= 0) return 0;
  return Number((BigInt(num) + BigInt(den) - 1n) / BigInt(den));
}

export function bigStepped(amountCents: number, spec: StepSpec): number {
  const start = spec[0] * 100;
  const width = spec[1] * 100;
  const step = spec[2] * 100;
  const max = spec[3] * 100;
  if (amountCents <= start) return 0;
  return Math.min(max, bigCeilDiv(amountCents - start, width) * step);
}

export function bigBrackets(
  taxableCents: number,
  edgesCents: readonly number[],
  rates: readonly number[],
  mode: RoundingMode,
): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  let millionths = 0n;
  for (let i = 0; i < rates.length; i++) {
    const rate = rates[i];
    if (rate === undefined) throw new Error(`Missing rate at index ${i}`);
    const edge = edgesCents[i];
    const upper = edge !== undefined ? Math.min(taxableCents, edge) : taxableCents;
    millionths += BigInt(upper - lower) * BigInt(rate);
    if (upper === taxableCents) break;
    lower = upper;
  }
  if (mode === "wholeDollar") return Number(((millionths + 50_000_000n) / 100_000_000n) * 100n);
  return Number((millionths + 500_000n) / 1_000_000n);
}

export function bigPerBracket(
  taxableCents: number,
  edgesCents: readonly number[],
  rates: readonly number[],
  mode: RoundingMode,
): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  let sumCents = 0;
  for (let i = 0; i < rates.length; i++) {
    const rate = rates[i];
    if (rate === undefined) throw new Error(`Missing rate at index ${i}`);
    const edge = edgesCents[i];
    const upper = edge !== undefined ? Math.min(taxableCents, edge) : taxableCents;
    const slice = BigInt(upper - lower) * BigInt(rate);
    sumCents += Number((slice + 500_000n) / 1_000_000n);
    if (upper === taxableCents) break;
    lower = upper;
  }
  return bigLine(sumCents, mode);
}
