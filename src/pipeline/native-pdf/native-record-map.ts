import { containsUnmaskedTin } from "../../redaction/index.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import { hasExplicitSummaryEvidence } from "../multi-account-summary.js";
import { ownerForRecipient } from "../owner.js";
import type { W2OwnerHints } from "../types.js";

export interface UncertainOwnerNotice {
  formLabel: string;
  path: string;
  message: string;
}

export type NativeIdentity = {
  payerOrEmployerName?: string;
  recipientName?: string;
  employeeName?: string;
  accountLast4?: string;
  corrected?: boolean;
  voided?: boolean;
  ownerHint?: string;
  ownerFallback?: boolean;
};
export type NativeSummaryIdentity = { copyLabel?: string; isSummary?: boolean };

export const nativeIdentities = new WeakMap<object, NativeIdentity & NativeSummaryIdentity>();

export function safePayer(value: string | undefined, fallback: string): string {
  return value && !containsUnmaskedTin(value) ? value : fallback;
}

export function hasPrintedValues(record: object): boolean {
  return Object.entries(record).some(
    ([key, value]) =>
      ((key.endsWith("Cents") || key.endsWith("Micros")) && typeof value === "number") ||
      (key === "sharesTransferred" && typeof value === "string") ||
      (Array.isArray(value) && value.some((row) => row !== null && typeof row === "object" && hasPrintedValues(row))),
  );
}

export function mapNativeRecords<Row extends NativeIdentity & NativeSummaryIdentity, Output extends object>(
  rows: readonly Row[] | undefined,
  idPrefix: string,
  map: (row: Row, id: string, payer: string, index: number) => Output | undefined,
  failures?: string[],
): Output[] {
  return (rows ?? []).flatMap((row, index) => {
    if (row.voided || !hasPrintedValues(row)) return [];
    try {
      const result = map(row, `${idPrefix}-${index}`, safePayer(row.payerOrEmployerName, "Unknown payer"), index);
      if (!result) return [];
      const recipientName = row.recipientName ?? row.employeeName;
      nativeIdentities.set(result, {
        accountLast4: row.accountLast4,
        recipientName,
        copyLabel: row.copyLabel,
        isSummary: hasExplicitSummaryEvidence(row.isSummary, row.copyLabel),
        corrected: row.corrected,
        ownerHint: row.ownerHint,
      });
      const isUnset = (key: string) => Reflect.get(result, key) === undefined;
      if (row.corrected === true && isUnset("corrected")) Reflect.set(result, "corrected", true);
      if (row.accountLast4?.trim() && isUnset("accountLast4")) Reflect.set(result, "accountLast4", row.accountLast4.trim());
      if (recipientName?.trim() && !containsUnmaskedTin(recipientName) && isUnset("recipientName")) {
        Reflect.set(result, "recipientName", recipientName.trim());
      }
      if (
        (row.ownerHint === "primary" || row.ownerHint === "spouse" || row.ownerHint === "joint" || row.ownerHint === "unknown") &&
        isUnset("ownerHint")
      ) {
        Reflect.set(result, "ownerHint", row.ownerHint);
      }
      return [result];
    } catch {
      failures?.push(idPrefix);
      return [];
    }
  });
}

export function uncertainOwnerWarningMessage(formLabel: string): string {
  return `${formLabel} owner could not be matched to primary or spouse on an MFJ return and defaulted to primary. Confirm owner before filing.`;
}

export function recordUncertainOwner(
  uncertainOwners: UncertainOwnerNotice[] | undefined,
  uncertain: boolean,
  formKey: string,
  formLabel: string,
  index: number,
): void {
  if (uncertain) {
    uncertainOwners?.push({ formLabel, path: `${formKey}[${index}]`, message: uncertainOwnerWarningMessage(formLabel) });
  }
}

export function resolveIndividualOwner(
  row: { recipientName?: string; ownerHint?: string },
  hints: W2OwnerHints | undefined,
  filingStatus: FilingStatus = "mfj",
): { owner: "primary" | "spouse"; uncertain: boolean; fallback?: boolean } {
  const ownership = ownerForRecipient(row.recipientName, hints, row.ownerHint);
  if (!ownership.uncertain) return { owner: ownership.owner, uncertain: false };
  if (row.ownerHint === "primary" || row.ownerHint === "spouse") {
    return { owner: row.ownerHint, uncertain: false };
  }
  return filingStatus === "mfj" ? { owner: "primary", uncertain: true } : { owner: "primary", uncertain: false, fallback: true };
}

export function recipientOwner(
  row: { recipientName?: string; ownerHint?: string },
  hints: W2OwnerHints | undefined,
): "primary" | "spouse" | undefined {
  const ownership = ownerForRecipient(row.recipientName, hints, row.ownerHint);
  if (!ownership.uncertain) return ownership.owner;
  return row.ownerHint === "spouse" || row.ownerHint === "primary" ? row.ownerHint : undefined;
}

export function matchedJointCapableOwner(
  row: { recipientName?: string; ownerHint?: string },
  hints: W2OwnerHints | undefined,
): "primary" | "spouse" | "joint" | undefined {
  if (row.ownerHint === "joint") return "joint";
  const ownership = ownerForRecipient(row.recipientName, hints, row.ownerHint);
  if (!ownership.uncertain) return ownership.owner;
  return row.ownerHint === "spouse" ? "spouse" : undefined;
}

export function resolveRecordOwnerMeta(record: object): string | undefined {
  const identity = nativeIdentities.get(record);
  const rawHint = identity?.ownerHint?.trim().toLowerCase();
  const hintOwner = rawHint === "primary" || rawHint === "spouse" || rawHint === "joint" ? rawHint : undefined;
  if (!hintOwner) return undefined;
  const uncertainOrFallback = ("ownerUncertain" in record && record.ownerUncertain === true) || identity?.ownerFallback === true;
  if (uncertainOrFallback) return hintOwner;
  const resolved = ["owner" in record ? record.owner : undefined, "recipient" in record ? record.recipient : undefined].find(
    (value): value is string => value === "primary" || value === "spouse" || value === "joint",
  );
  return resolved ?? hintOwner;
}
