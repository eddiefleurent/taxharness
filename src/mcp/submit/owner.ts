import { type OwnerConflictMatch, ownerConflictWarningMessage } from "../../pipeline/dedupe-record-owner.js";
import {
  matchedJointCapableOwner,
  resolveIndividualOwner,
  type UncertainOwnerNotice,
  uncertainOwnerWarningMessage,
} from "../../pipeline/native-pdf/native-record-map.js";
import { ownerForRecipient } from "../../pipeline/owner.js";
import type { W2OwnerHints } from "../../pipeline/types.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import { parseOwnerNames } from "../ingest/metadata.js";
import type { DocState, Finding } from "./records.js";

const OWNED_ENGINE_FORMS = new Map<string, string>([
  ["w2s", "Form W-2"],
  ["form1099Rs", "Form 1099-R"],
  ["form1099Necs", "Form 1099-NEC"],
  ["form1099Miscs", "Form 1099-MISC"],
  ["form1099Gs", "Form 1099-G"],
  ["form1099Ks", "Form 1099-K"],
  ["formW2Gs", "Form W-2G"],
  ["form1098Es", "Form 1098-E"],
  ["form1099Qs", "Form 1099-Q"],
  ["form1099SAs", "Form 1099-SA"],
  ["ssa1099s", "Form SSA-1099"],
  ["scheduleK1s", "Schedule K-1"],
]);

const JOINT_CAPABLE_ENGINE_FORMS = new Map<string, string>([
  ["form1099Ints", "Form 1099-INT"],
  ["form1099Divs", "Form 1099-DIV"],
  ["capitalLots", "Form 1099-B"],
]);

type OwnerConflictNotice = { path: string; message: string };

export function parseSubmitOwnerHints(
  rawArgs: Record<string, unknown>,
): { ok: true; ownerHints: W2OwnerHints | undefined } | { ok: false; error: string } {
  const parsed = parseOwnerNames(rawArgs);
  if (!parsed.ok) return parsed;
  const ownerHints =
    parsed.primaryNames.length > 0 || parsed.spouseNames.length > 0
      ? { primaryNames: parsed.primaryNames, spouseNames: parsed.spouseNames }
      : undefined;
  return { ok: true, ownerHints };
}

export function attributeEngineRow(
  key: string,
  row: Record<string, unknown>,
  rowIndex: number,
  hints: W2OwnerHints | undefined,
  filingStatus: FilingStatus,
): { row: Record<string, unknown>; notice?: UncertainOwnerNotice; conflict?: OwnerConflictNotice; ownerFallback?: boolean } {
  const recipientName = typeof row.recipientName === "string" ? row.recipientName : undefined;
  const ownerHint = typeof row.ownerHint === "string" ? row.ownerHint : undefined;
  const jointFormLabel = JOINT_CAPABLE_ENGINE_FORMS.get(key);
  if (jointFormLabel) {
    const declared = row.owner;
    if (declared !== undefined) {
      if (declared === "primary" || declared === "spouse") {
        const expectedOwner =
          matchedJointCapableOwner({ recipientName, ownerHint }, hints) ?? (ownerHint === "primary" ? "primary" : undefined);
        if (expectedOwner && expectedOwner !== declared) {
          return {
            row,
            conflict: {
              path: `${key}[${rowIndex}]`,
              message: `${jointFormLabel} owner (${declared}) conflicts with recipient name or owner hints (${expectedOwner}). Confirm owner before filing.`,
            },
          };
        }
      }
      return { row };
    }
    const owner = matchedJointCapableOwner({ recipientName, ownerHint }, hints);
    return { row: owner ? { ...row, owner } : row };
  }
  const formLabel = OWNED_ENGINE_FORMS.get(key);
  if (!formLabel) return { row };
  const field = key === "ssa1099s" ? "recipient" : "owner";
  const declared = row[field];
  if (declared !== undefined) {
    if (declared === "primary" || declared === "spouse") {
      const matched = recipientName && hints ? ownerForRecipient(recipientName, hints) : undefined;
      const hintOwner = ownerHint === "primary" || ownerHint === "spouse" ? ownerHint : undefined;
      const expectedOwner = matched && !matched.uncertain ? matched.owner : hintOwner;
      if (expectedOwner && expectedOwner !== declared) {
        return {
          row,
          conflict: {
            path: `${key}[${rowIndex}]`,
            message: `${formLabel} owner (${declared}) conflicts with recipient name or owner hints (${expectedOwner}). Confirm owner before filing.`,
          },
        };
      }
    }
    return { row };
  }
  const { owner, uncertain, fallback } = resolveIndividualOwner({ recipientName, ownerHint }, hints, filingStatus);
  if (key === "w2s") {
    if (uncertain) return { row: { ...row, owner: "primary", ownerUncertain: true } };
    return fallback ? { row: { ...row, owner, ownerFallback: true }, ownerFallback: true } : { row: { ...row, owner } };
  }
  if (uncertain) return { row, notice: { formLabel, path: `${key}[${rowIndex}]`, message: uncertainOwnerWarningMessage(formLabel) } };
  return { row: owner === "spouse" ? { ...row, [field]: owner } : row };
}

export function submittedRowPath(path: string, rowIndexes: ReadonlyMap<string, readonly number[]> | undefined): string {
  return path.replace(/^(\w+)\[(\d+)\]/, (prefix, key: string, index: string) => {
    const submitted = rowIndexes?.get(key)?.[Number(index)];
    return submitted === undefined ? prefix : `${key}[${submitted}]`;
  });
}

export function reportUncertainOwners(state: DocState, notices: readonly UncertainOwnerNotice[], warnings: Finding[] | undefined): void {
  const { pageNumber, pathDigest } = state;
  const warned = new Set(state.findings.filter((finding) => finding.code === "owner_uncertain").map((finding) => finding.message));
  for (const { message, path } of notices) {
    state.findings.push({ code: "owner_uncertain", message, path, pathDigest, pageNumber });
    if (!warned.has(message)) {
      warned.add(message);
      warnings?.push({ code: "owner_uncertain", message, pageNumber });
    }
  }
}

export function reportOwnerConflict(state: DocState, conflict: OwnerConflictNotice, warnings: Finding[] | undefined): void {
  const { pageNumber, pathDigest } = state;
  state.findings.push({ code: "owner_conflict", message: conflict.message, path: conflict.path, pathDigest, pageNumber });
  warnings?.push({ code: "owner_conflict", message: conflict.message, path: conflict.path, pathDigest, pageNumber });
}

export function reportMergedOwnerConflicts(
  conflicts: ReadonlyArray<OwnerConflictMatch<unknown> & { kind: string }>,
  docStates: readonly DocState[],
  targetOf: ReadonlyMap<object, object>,
  allFindings: Finding[],
  warningsList: Finding[],
): void {
  for (const conflict of conflicts) {
    const message = ownerConflictWarningMessage(conflict.kind, conflict);
    const docIndex = docStates.findIndex((state) =>
      state.extracted.some((item) => item === conflict.record || targetOf.get(item) === conflict.record),
    );
    const state = docIndex >= 0 ? docStates[docIndex] : undefined;
    const finding: Finding = {
      code: "owner_conflict",
      message,
      ...(state ? { pathDigest: state.pathDigest, pageNumber: state.pageNumber } : {}),
    };
    if (state) state.findings.push(finding);
    allFindings.push(finding);
    warningsList.push(finding);
  }
}
