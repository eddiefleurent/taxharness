import { isRecord } from "../../tax/core/guards.js";
import { WORKSPACE_COLLECTIONS } from "../../workspace/collections.js";

const MAX_RECORD_IDS = 10;

export function recordIdSummary(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) return {};
  const recordIds: Record<string, string[]> = {};
  const recordIdCounts: Record<string, number> = {};
  for (const [collection, path] of Object.entries(WORKSPACE_COLLECTIONS)) {
    let node: unknown = input;
    for (const key of path) {
      node = isRecord(node) ? node[key] : undefined;
      if (node === undefined) break;
    }
    if (!Array.isArray(node)) continue;
    const ids = node.flatMap((item) => (isRecord(item) && typeof item.id === "string" && item.id.length > 0 ? [item.id] : []));
    if (ids.length === 0) continue;
    recordIds[collection] = ids.slice(0, MAX_RECORD_IDS);
    if (ids.length > MAX_RECORD_IDS) recordIdCounts[collection] = ids.length;
  }
  if (Object.keys(recordIds).length === 0) return {};
  return {
    recordIds,
    ...(Object.keys(recordIdCounts).length > 0 ? { recordIdCounts } : {}),
    recordIdHint: "Select records that have an id by id (not array index) in taxharness_workspace_patch update/remove.",
  };
}
