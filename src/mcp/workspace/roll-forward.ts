import { HubNotFoundError, HubRuleError, LabelSchema, readHubIndexAt } from "../../workspace/hub.js";
import { rollForwardHubReturn } from "../../workspace/lineage.js";
import { WORKSPACE_ID_PATTERN } from "../../workspace/store.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { LEDGER_REVIEW } from "./status-payload.js";

const fail = (error: string): McpToolCallResult => toolResult({ error }, true);

type OpenWorkspace = (args: Record<string, unknown>, root: string, now: () => string) => Promise<McpToolCallResult>;

export async function dispatchRollForwardWorkspace(
  cleanArgs: Record<string, unknown>,
  root: string,
  now: () => string,
  openWorkspace: OpenWorkspace,
): Promise<McpToolCallResult> {
  const targetKeys = (["workspace", "targetWorkspace"] as const).filter((key) => cleanArgs[key] !== undefined);
  const sourceKeys = (["rollForwardFrom", "sourceWorkspace"] as const).filter((key) => cleanArgs[key] !== undefined);
  if (targetKeys.length > 1) return fail("Pass only one target workspace name: workspace or targetWorkspace.");
  if (sourceKeys.length > 1) return fail("Pass only one source workspace name: rollForwardFrom or sourceWorkspace.");
  const directionError =
    "Supply exactly one target workspace (workspace or targetWorkspace) to create and one existing source workspace (rollForwardFrom or sourceWorkspace) to roll forward FROM.";
  const [targetKey] = targetKeys;
  const [sourceKey] = sourceKeys;
  if (
    targetKey === undefined ||
    sourceKey === undefined ||
    targetKeys.length !== 1 ||
    sourceKeys.length !== 1 ||
    Object.keys(cleanArgs).length !== 2
  )
    return fail(directionError);
  const target = cleanArgs[targetKey];
  const source = cleanArgs[sourceKey];
  if (typeof target !== "string" || typeof source !== "string") return fail(directionError);
  if (WORKSPACE_ID_PATTERN.test(source)) {
    try {
      if (readHubIndexAt(root).returns.some((entry) => entry.workspaceId === source)) {
        const label = LabelSchema.safeParse(target);
        if (!label.success) return fail("Invalid label for rolled-forward hub return.");
        const { entry, preview } = rollForwardHubReturn(root, source, { label: label.data, now: now() });
        const { sourceYear, targetYear, rows, totals, warnings, digest, seed } = preview;
        const continuity = {
          sourceYear,
          provenance: "prior_workspace",
          expectedDocuments: seed.carryoverLedger?.expectedDocuments?.length ?? 0,
          warningCount: warnings.length,
          review: LEDGER_REVIEW,
        };
        const summary = { sourceYear, targetYear, rows, totals, warnings, digest };
        return toolResult({ created: true, workspace: entry.workspaceId, revision: 1, entry, preview: summary, continuity });
      }
    } catch (err) {
      if (err instanceof HubNotFoundError || err instanceof HubRuleError) return fail(err.message);
      throw err;
    }
  }
  const result = await openWorkspace({ workspace: target, rollForwardFrom: source }, root, now);
  if (result.isError || !result.structuredContent) return fail("Cannot create next-year draft. Verify source and unused target.");
  const { created, revision, continuity } = result.structuredContent;
  return toolResult({ created, revision, continuity });
}
