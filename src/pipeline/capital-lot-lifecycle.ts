import type { RecordLifecycleMeta, RecordLifecycles } from "./statement-lifecycle.js";
import { accountsCompatible, normalizeLifecycleParty, recipientsConflict } from "./statement-scope.js";
import type { PageStatementMeta, PdfSource, StatementLifecycle } from "./types.js";

interface CapitalLotLifecycleInput {
  record: object;
  lifecycles: RecordLifecycles;
  documentIndex: number;
  pageIndex: number;
  kind: "1099_b" | "crypto";
  broker: string;
  account: string | null;
  recipient: string | null;
  ownerHint: "primary" | "spouse" | "joint" | null;
  corrected: boolean;
  source?: PdfSource;
  statementMeta?: PageStatementMeta;
}

interface CapitalLotStatementContext {
  lifecycle: StatementLifecycle;
  account: string | null;
  recipient: string | null;
  ownerHint: "primary" | "spouse" | "joint" | null;
  statementKey: string;
}

const documentLotContexts = new WeakMap<RecordLifecycles, Map<string, CapitalLotStatementContext[]>>();

function ownerHintsCompatible(left: string | null, right: string | null): boolean {
  return !left || !right || left === right;
}

function isStandaloneBoundary(meta: PageStatementMeta | undefined, prevAccount: string | null, account: string | null): boolean {
  return meta?.standaloneHeader === true && !(account !== null && prevAccount !== null && accountsCompatible(prevAccount, account));
}

function buildStatementKey(
  documentIndex: number,
  kind: "1099_b" | "crypto",
  broker: string,
  account: string | null,
  recipient: string | null,
  ownerHint: string | null,
  pageIndex: number,
  lifecycle: StatementLifecycle,
): string {
  return `native:${documentIndex}:${kind}:${broker}:${account ?? ""}:${recipient ?? ""}:${ownerHint ?? ""}:${pageIndex}:${lifecycle}`;
}

export function attachCapitalLotLifecycle(input: CapitalLotLifecycleInput): RecordLifecycleMeta {
  const broker = normalizeLifecycleParty(input.broker);
  const bucketKey = JSON.stringify([input.documentIndex, input.kind, broker]);
  let byBucket = documentLotContexts.get(input.lifecycles);
  if (!byBucket) {
    byBucket = new Map();
    documentLotContexts.set(input.lifecycles, byBucket);
  }
  let contexts = byBucket.get(bucketKey);
  if (!contexts) {
    contexts = [];
    byBucket.set(bucketKey, contexts);
  }
  const explicitLifecycle: StatementLifecycle = input.corrected ? "corrected" : "normal";
  const compatible = contexts.filter(
    (ctx) =>
      accountsCompatible(ctx.account, input.account) &&
      !recipientsConflict(ctx.recipient, input.recipient) &&
      ownerHintsCompatible(ctx.ownerHint, input.ownerHint) &&
      !isStandaloneBoundary(input.statementMeta, ctx.account, input.account),
  );
  const uniqueStatementKeys = new Set(compatible.map((ctx) => ctx.statementKey));
  const matched = uniqueStatementKeys.size === 1 ? compatible[compatible.length - 1] : undefined;

  let effectiveLifecycle: StatementLifecycle = explicitLifecycle;
  let account = input.account;
  let recipient = input.recipient;
  let ownerHint = input.ownerHint;
  let statementKey: string;

  if (matched && (explicitLifecycle === "normal" || explicitLifecycle === matched.lifecycle)) {
    effectiveLifecycle = explicitLifecycle === "normal" && matched.lifecycle !== "normal" ? matched.lifecycle : explicitLifecycle;
    account = input.account ?? matched.account;
    recipient = input.recipient ?? matched.recipient;
    ownerHint = input.ownerHint ?? matched.ownerHint;
    statementKey = matched.statementKey;
  } else {
    statementKey = buildStatementKey(
      input.documentIndex,
      input.kind,
      broker,
      account,
      recipient,
      ownerHint,
      input.pageIndex,
      effectiveLifecycle,
    );
    const nextContext: CapitalLotStatementContext = { lifecycle: effectiveLifecycle, account, recipient, ownerHint, statementKey };
    if (matched) {
      const idx = contexts.indexOf(matched);
      if (idx >= 0) contexts[idx] = nextContext;
      else contexts.push(nextContext);
    } else {
      contexts.push(nextContext);
    }
  }

  const entry: RecordLifecycleMeta = {
    lifecycle: effectiveLifecycle,
    account,
    recipient,
    ...(ownerHint ? { ownerHint } : {}),
    documentIndex: input.documentIndex,
    pageIndex: input.pageIndex,
    statementKey,
    ...(input.source ? { source: input.source } : {}),
  };
  input.lifecycles.set(input.record, entry);
  return entry;
}
