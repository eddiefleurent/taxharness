import { z } from "zod";
import { maskAccountId } from "../../redaction/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import {
  type EquityCompReturnReconciliation,
  equityCompWarnings,
  excludesSpouseForInput,
  groupWashSaleLinksBySecurity,
  inspectWashSaleRows,
  previewWalletBasisForReturn,
  reconcileEquityCompForReturn,
  type WalletBasisPreviewData,
  type WalletLotMethod,
  walletKey,
  washSaleChainComplexityWarning,
} from "../../tax/index.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { invalidTaxInputResult, labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import {
  type ComplexityLimits,
  collectCallerLabels,
  createDiagnosticSanitizer,
  exceedsComplexityLimits,
  sanitizeDiagnostics,
} from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";
import { printedWashSaleCents } from "./wash-sale-helpers.js";

export const RECONCILE_EQUITY_COMP_TOOL: McpToolDefinition = {
  name: "taxharness_reconcile_equity_comp",
  title: "Reconcile equity comp",
  description: "RSU/ESPP/ISO/NSO; esppOrdinaryIncomeCents/basisReductionCents",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      factIds: { type: "array", items: { type: "string" }, maxItems: 5000 },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input"],
    additionalProperties: false,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

export const FILL_WALLET_BASIS_TOOL: McpToolDefinition = {
  name: "taxharness_fill_wallet_basis",
  title: "Fill 1099-DA wallet basis",
  description: "FIFO/HIFO 1099-DA wallet basis",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      method: { type: "string", enum: ["fifo", "hifo"] },
      specificIds: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input"],
    additionalProperties: false,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

export const INSPECT_WASH_SALES_TOOL: McpToolDefinition = {
  name: "taxharness_inspect_wash_sales",
  title: "Inspect wash-sale chains",
  description: "Wash sales, deferred basis, IRA",
  inputSchema: {
    type: "object",
    properties: { input: COMPACT_TAX_INPUT_PROPERTY, intent: INTENT_SCHEMA_PROPERTY },
    required: ["input"],
    additionalProperties: false,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

export const INVESTOR_TOOLS: readonly McpToolDefinition[] = [RECONCILE_EQUITY_COMP_TOOL, FILL_WALLET_BASIS_TOOL, INSPECT_WASH_SALES_TOOL];
export const INVESTOR_TOOL_NAMES: ReadonlySet<string> = new Set(INVESTOR_TOOLS.map((tool) => tool.name));

const FactIdsSchema = z.array(z.string().min(1).max(200)).max(5000);
const WalletMethodSchema = z.enum(["fifo", "hifo"]);
const SpecificIdsSchema = z.record(z.string().min(1).max(200), z.array(z.string().min(1).max(200)).max(500));

export function parseFactIds(raw: unknown): { ok: true; factIds: ReadonlySet<string> | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, factIds: undefined };
  const parsed = FactIdsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "factIds must be an array of non-empty strings." };
  return { ok: true, factIds: new Set(parsed.data) };
}

export function parseWalletBasisOptions(
  args: Record<string, unknown>,
): { ok: true; method: WalletLotMethod; specificIds: Record<string, string[]> | undefined } | { ok: false; error: string } {
  let method: WalletLotMethod = "fifo";
  if (args.method !== undefined) {
    const parsedMethod = WalletMethodSchema.safeParse(args.method);
    if (!parsedMethod.success) return { ok: false, error: "method must be 'fifo' or 'hifo'." };
    method = parsedMethod.data;
  }
  let specificIds: Record<string, string[]> | undefined;
  if (args.specificIds !== undefined) {
    const parsedIds = SpecificIdsSchema.safeParse(args.specificIds);
    if (!parsedIds.success) return { ok: false, error: "specificIds must map lot IDs to arrays of acquisition IDs." };
    specificIds = parsedIds.data;
  }
  return { ok: true, method, specificIds };
}

export function equityCompPreviewMeta(workspaceRevision: number, fixCount?: number) {
  const hint =
    fixCount === 0
      ? `Preview only; no fixes to apply at workspace revision ${workspaceRevision}.`
      : `Preview only; pass apply: true and expectedRevision: ${workspaceRevision} to apply fixes.`;
  return { workspaceRevision, hint };
}

export function buildEquityCompPayload(
  input: TaxReturnInput,
  result: EquityCompReturnReconciliation,
  labels: readonly string[],
  applied = false,
  workspaceRevision?: number,
) {
  const sanitize = createDiagnosticSanitizer(labels);
  const warnings = sanitizeDiagnostics(equityCompWarnings(input, result.excludesSpouse), sanitize);
  const lots = result.reconciliation.lots.map((entry) =>
    entry.status === "skipped" && entry.reason === "missing_quantity"
      ? { ...entry, message: `Lot ${entry.lotId} is missing quantity; set capitalLots[].quantity to match equityCompFacts[].quantity` }
      : entry,
  );
  return {
    applied,
    ...(workspaceRevision !== undefined && !applied ? equityCompPreviewMeta(workspaceRevision, result.reconciliation.fixes.length) : {}),
    excludesSpouse: result.excludesSpouse,
    adjustmentConvention:
      "Use apply: true in workspace mode to update lots safely. For manual patches, set capitalLots[].esppOrdinaryIncomeCents = -neededAdjustmentCents when negative (basis increase) or capitalLots[].basisReductionCents = neededAdjustmentCents when positive (basis reduction); do not overwrite adjustmentCents on 'W' wash-sale lots.",
    lots,
    fixes: result.reconciliation.fixes,
    totalOrdinaryIncomeCents: result.reconciliation.totalOrdinaryIncomeCents,
    totalAdjustmentChangeCents: result.reconciliation.totalAdjustmentChangeCents,
    totalDoubleTaxedCents: result.totalDoubleTaxedCents,
    w2: result.reconciliation.w2,
    w2ShortfallCents: result.reconciliation.w2ShortfallCents,
    warnings,
  };
}

const SHORTFALL_NON_PII_LABEL_KEYS: ReadonlySet<string> = new Set([
  "id",
  "broker",
  "payer",
  "payerName",
  "institution",
  "symbol",
  "cusip",
  "description",
]);

export function walletShortfallPiiLabels(rawInput: unknown): string[] {
  const labels = new Set<string>();
  collectCallerLabels(rawInput, labels, SHORTFALL_NON_PII_LABEL_KEYS);
  return [...labels];
}

function formatSanitizedWallet(broker: string, accountId: string | undefined, sanitizeBroker: (message: string) => string): string {
  const safeBroker = broker.trim().length > 0 ? sanitizeBroker(broker.trim()) : "";
  const trimmedAccount = accountId?.trim() ?? "";
  const safeAccount = trimmedAccount.length > 0 ? maskAccountId(trimmedAccount).trim() : "";
  return [safeBroker, safeAccount].filter((part) => part.length > 0).join(" ");
}

function resolveShortfallPiiLabels(
  preview: WalletBasisPreviewData,
  labels: readonly string[],
  shortfallPiiLabels: readonly string[] | undefined,
): readonly string[] {
  if (shortfallPiiLabels !== undefined) return shortfallPiiLabels;
  const accountSet = new Set(preview.lots.map((lot) => lot.accountId?.trim().toLowerCase()).filter((v): v is string => Boolean(v)));
  const nonPii = new Set<string>();
  for (const entry of preview.shortfalls) {
    const lot = preview.lots[entry.lotIndex];
    const [entryBroker = ""] = entry.wallet.split("\0");
    const brokerName = (lot?.broker ?? entryBroker).trim().toLowerCase();
    if (brokerName && !accountSet.has(brokerName)) nonPii.add(brokerName);
    const asset = entry.assetKey.trim().toLowerCase();
    if (asset && !accountSet.has(asset)) nonPii.add(asset);
  }
  return labels.filter((label) => !nonPii.has(label.trim().toLowerCase()));
}

export function buildWalletBasisPayload(
  preview: WalletBasisPreviewData,
  labels: readonly string[],
  applied = false,
  shortfallPiiLabels?: readonly string[],
) {
  const sanitizeLabels = createDiagnosticSanitizer(labels);
  const sanitizeShortfallBase = createDiagnosticSanitizer(resolveShortfallPiiLabels(preview, labels, shortfallPiiLabels));
  const walletSanitizers = new Map<string, (message: string) => string>();
  const shortfallSanitizers = new Map<string, (message: string) => string>();
  const sanitizerFor = (broker: string, accountId: string | undefined) => {
    const key = walletKey(broker, accountId);
    const existing = walletSanitizers.get(key);
    if (existing) return existing;
    const ownLabels = new Set<string>();
    collectCallerLabels({ broker, accountId }, ownLabels);
    const own = createDiagnosticSanitizer([...ownLabels]);
    const combined = (message: string) => sanitizeLabels(own(message));
    walletSanitizers.set(key, combined);
    return combined;
  };
  const shortfallSanitizerFor = (accountId: string | undefined) => {
    const trimmed = accountId?.trim() ?? "";
    if (!trimmed) return sanitizeShortfallBase;
    const key = trimmed.toLowerCase();
    const existing = shortfallSanitizers.get(key);
    if (existing) return existing;
    const ownLabels = new Set<string>();
    collectCallerLabels({ accountId: trimmed }, ownLabels);
    const own = createDiagnosticSanitizer([...ownLabels]);
    const combined = (message: string) => sanitizeShortfallBase(own(message));
    shortfallSanitizers.set(key, combined);
    return combined;
  };
  return {
    applied,
    method: preview.method,
    excludesSpouse: preview.excludesSpouse,
    rows: preview.rows.map((row) => {
      const lot = preview.lots[row.lotIndex];
      const sanitize = lot !== undefined ? sanitizerFor(lot.broker, lot.accountId) : sanitizeLabels;
      const wallet =
        lot !== undefined
          ? formatSanitizedWallet(lot.broker, lot.accountId, sanitize)
          : row.wallet !== undefined
            ? sanitize(row.wallet)
            : undefined;
      return { ...row, description: sanitize(row.description), ...(wallet !== undefined ? { wallet } : {}) };
    }),
    basisAddedCents: preview.basisAddedCents,
    assignmentCount: preview.assignments.length,
    shortfallCount: preview.shortfallCount,
    ...(preview.mismatchHint !== undefined ? { mismatchHint: preview.mismatchHint } : {}),
    shortfalls: preview.shortfalls.map((entry) => {
      const lot = preview.lots[entry.lotIndex];
      const [entryBroker = "", entryAccount = ""] = entry.wallet.split("\0");
      const broker = lot?.broker ?? entryBroker;
      const account = lot?.accountId ?? (entryAccount || undefined);
      const sanitize = shortfallSanitizerFor(account);
      return {
        disposalId: entry.disposalId,
        lotIndex: entry.lotIndex,
        rowId: entry.rowId,
        wallet: formatSanitizedWallet(broker, account, sanitize),
        assetKey: sanitize(entry.assetKey),
        microUnits: entry.microUnits,
        proceedsCents: entry.proceedsCents,
        ...(entry.missingBasisAcquisitionId !== undefined ? { missingBasisAcquisitionId: entry.missingBasisAcquisitionId } : {}),
      };
    }),
    skippedLots: (preview.skippedLots ?? []).map((entry) => {
      const lot = preview.lots[entry.lotIndex];
      const sanitize = lot !== undefined ? sanitizerFor(lot.broker, lot.accountId) : sanitizeLabels;
      return { lotId: entry.lotId, lotIndex: entry.lotIndex, reason: entry.reason, message: sanitize(entry.message) };
    }),
  };
}

function buildWashSalesPayload(input: TaxReturnInput, labels: readonly string[]) {
  const sanitize = createDiagnosticSanitizer(labels);
  const spouseOut = excludesSpouseForInput(input);
  const chain = inspectWashSaleRows(input.capitalLots, input.capitalAcquisitions, spouseOut, input);
  const chains = groupWashSaleLinksBySecurity(chain.links).map(([securityKey, links]) => ({
    securityKey: sanitize(securityKey),
    links: links.map((link) => ({ ...link, securityKey: sanitize(link.securityKey) })),
  }));
  const deferred = chain.deferred.map((entry) => ({ ...entry, securityKey: sanitize(entry.securityKey) }));
  const rollover = chain.rollover
    ? {
        ...chain.rollover,
        applied: chain.rollover.applied.map((entry) => ({ ...entry, securityKey: sanitize(entry.securityKey) })),
        remaining: chain.rollover.remaining.map((entry) => ({ ...entry, securityKey: sanitize(entry.securityKey) })),
        held: chain.rollover.held.map((entry) => ({ ...entry, entry: { ...entry.entry, securityKey: sanitize(entry.entry.securityKey) } })),
      }
    : undefined;
  const includedLots = spouseOut ? input.capitalLots.filter((lot) => lot.owner !== "spouse") : input.capitalLots;
  const brokerWashAmounts = includedLots.map(printedWashSaleCents).filter((cents) => cents > 0);
  const brokerReportedDisallowedCents = sumSafeCents(brokerWashAmounts);
  const brokerReportedWashSales =
    brokerWashAmounts.length > 0
      ? {
          lotCount: brokerWashAmounts.length,
          totalDisallowedCents: brokerReportedDisallowedCents,
          note: "Broker-reported wash-sale disallowances (washSaleDisallowedCents or Form 8949 code W adjustmentCents) are already reflected in Schedule D / Form 8949, even when cross-lot replacement chains is empty.",
        }
      : undefined;
  return {
    ...(chain.truncated ? { truncated: true, warnings: sanitizeDiagnostics([washSaleChainComplexityWarning()], sanitize) } : {}),
    excludesSpouse: spouseOut,
    brokerReportedDisallowedCents,
    totalDisallowedCents: sumSafeCents([brokerReportedDisallowedCents, chain.appliedDisallowedCents]),
    appliedDisallowedCents: chain.appliedDisallowedCents,
    deferredBasisCarryforwardCents: chain.deferredBasisCarryforwardCents,
    permanentIraDisallowedCents: chain.permanentIraDisallowedCents,
    linkCount: chain.links.length,
    chains,
    deferred,
    ...(brokerReportedWashSales ? { brokerReportedWashSales } : {}),
    ...(rollover ? { rollover } : {}),
  };
}

function parseInputOrError(
  rawInput: unknown,
  limits?: ComplexityLimits,
): { ok: true; data: TaxReturnInput; labels: string[] } | { ok: false; error: McpToolCallResult } {
  const parsed = parseTaxInput(rawInput, limits);
  const labels = labelsFrom(rawInput);
  if (!parsed.ok) {
    return { ok: false, error: invalidTaxInputResult(parsed.issues, labels) };
  }
  return { ok: true, data: parsed.data, labels };
}

export function dispatchInvestorTool(name: string, rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult {
  if (exceedsComplexityLimits(rawArgs, limits)) {
    return toolResult({ error: "Input exceeds maximum allowed length or complexity limits." }, true);
  }
  const args = isRecord(rawArgs) ? rawArgs : {};
  const parsed = parseInputOrError(args.input, limits);
  if (!parsed.ok) return parsed.error;
  if (name === RECONCILE_EQUITY_COMP_TOOL.name) {
    const ids = parseFactIds(args.factIds);
    if (!ids.ok) return toolResult({ error: ids.error }, true);
    const result = reconcileEquityCompForReturn(parsed.data, ids.factIds);
    return toolResult(buildEquityCompPayload(parsed.data, result, parsed.labels, false));
  }
  if (name === FILL_WALLET_BASIS_TOOL.name) {
    const opts = parseWalletBasisOptions(args);
    if (!opts.ok) return toolResult({ error: opts.error }, true);
    const preview = previewWalletBasisForReturn(parsed.data.capitalLots, parsed.data.capitalAcquisitions, {
      method: opts.method,
      specificIds: opts.specificIds,
      excludesSpouse: excludesSpouseForInput(parsed.data),
    });
    return toolResult(buildWalletBasisPayload(preview, parsed.labels, false, walletShortfallPiiLabels(args.input)));
  }
  if (name === INSPECT_WASH_SALES_TOOL.name) {
    return toolResult(buildWashSalesPayload(parsed.data, parsed.labels));
  }
  return toolResult({ error: "Unknown investor tool." }, true);
}
