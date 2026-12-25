import type { Form1098Record, Form3921Record, Form3922Record } from "../../src/ai/extracted.js";
import type { Native1099C, Native1099Ltc } from "../../src/pipeline/special-forms-assembly.js";
import type { Form8962Month } from "../../src/tax/core/form-8962.js";
import type {
  CapitalLot,
  Form1098E,
  Form1099Div,
  Form1099G,
  Form1099Int,
  Form1099K,
  Form1099Misc,
  Form1099Nec,
  Form1099R,
  Form1099Sa,
  FormSSA1099,
  FormW2G,
  W2,
} from "../../src/tax/core/schemas.js";
import type { Form1099Q } from "../../src/tax/core/schemas-forms.js";
import type { ScheduleK1Detail } from "../../src/tax/core/schemas-k1.js";
import type { Form8863Student } from "../../src/tax/index.js";

export const PARTY_A = "<NAME_aaaa1111>";
export const PARTY_B = "<NAME_bbbb2222>";
export const ADDRESS_A = "Acme <ADDRESS_aaaa1111>";
export const ADDRESS_B = "Acme <ADDRESS_bbbb2222>";
export const SOURCE_A = "src-alpha";
export const SOURCE_B = "src-beta";
export const BASE_CENTS = 8_000_000;
export const ALT_CENTS = 9_000_000;
export const TAX_YEAR = 2025 as const;

export const FINDING_CE = {
  "F-PDF-TXF": "pdf-txf-overlap",
} as const;

export type Kind =
  | "w2"
  | "1099_int"
  | "1099_div"
  | "1099_b"
  | "1099_r"
  | "1099_nec"
  | "1099_misc"
  | "crypto"
  | "form_3921"
  | "form_3922"
  | "form_1098"
  | "1099_g"
  | "1099_k"
  | "w2_g"
  | "form_1098e"
  | "1099_q"
  | "1099_sa"
  | "ssa_1099"
  | "schedule_k1"
  | "form_1098t"
  | "form_1095a"
  | "1099_ltc"
  | "1099_c";
export type Channel = "pdf" | "structured";
export type Pack = "documents" | "pages" | "statements";
export type Expectation = "conserved" | "F-PDF-TXF" | "lifecycle";
export type ObservationLifecycle = "normal" | "corrected" | "void";

export interface Form1095AConservationRecord {
  kind: "form_1095a";
  month: number;
  enrollmentPremiumsCents: number;
  slcspCents: number;
  aptcCents: number;
}

export type EngineRecord =
  | W2
  | Form1099Int
  | Form1099Div
  | CapitalLot
  | Form1099R
  | Form1099Nec
  | Form1099Misc
  | Form1098Record
  | Form3921Record
  | Form3922Record
  | Form1099G
  | Form1099K
  | FormW2G
  | Form1098E
  | Form1099Q
  | Form1099Sa
  | FormSSA1099
  | ScheduleK1Detail
  | Form8863Student
  | Form1095AConservationRecord
  | Native1099Ltc
  | Native1099C;

export type Form1095AMonthEntry = Form8962Month & { month: number };

export interface Observation {
  obsId: string;
  sourceId: string;
  kind: Kind;
  channel: Channel;
  party: string;
  amountCents: number;
  account?: string;
  owner?: "primary" | "spouse";
  lifecycle?: ObservationLifecycle;
  statement?: string;
  continuation?: boolean;
}

export function sourceIdentity(o: Observation): string {
  return JSON.stringify([o.sourceId, o.kind, o.party, o.amountCents, o.account ?? "1", o.lifecycle ?? "normal", o.owner ?? "primary"]);
}

export function importIdentity(o: Observation): string {
  return JSON.stringify([o.channel, sourceIdentity(o)]);
}

export interface Family {
  id: string;
  kind: Kind;
  pack: Pack;
  expect: Expectation;
  observations: Observation[];
}

export interface RunView {
  order: Observation[];
  expected: Map<string, number>;
  predicted: Map<string, number>;
  actual: Map<string, number>;
  verdict: "conserved" | "known" | "changed" | "unexpected";
  tags: string[];
  taxSignature: string;
  oracleSignature: string;
  agiCents: number;
  totalTaxCents: number;
  oracleAgiCents: number;
  oracleTotalTaxCents: number;
  duplicatesDropped: number;
  warnings: string[];
}

export interface ConservationReport {
  scenarios: number;
  findings: string[];
  lines: string[];
}

export class ConservationFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "ConservationFailure";
  }
}

export function add(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function clean(map: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, count] of map) if (count > 0) out.set(key, count);
  return out;
}

export function same(left: Map<string, number>, right: Map<string, number>): boolean {
  const a = clean(left);
  const b = clean(right);
  if (a.size !== b.size) return false;
  for (const [key, count] of a) if (b.get(key) !== count) return false;
  return true;
}

export function fmt(map: Map<string, number>): string {
  return [...clean(map).entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key, count]) => `${count}x ${key}`)
    .join("; ");
}

export function sum(map: Map<string, number>): number {
  let total = 0;
  for (const count of clean(map).values()) total += count;
  return total;
}

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function orderText(order: Observation[]): string {
  return order
    .map((o) => `${o.channel}${o.owner === "spouse" ? "[spouse]" : ""}${o.lifecycle && o.lifecycle !== "normal" ? `[${o.lifecycle}]` : ""} ${o.sourceId} ${o.party} ${dollars(o.amountCents)}`)
    .join(" | ");
}
