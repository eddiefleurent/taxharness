import { statSync } from "node:fs";
import { join } from "node:path";
import { HUB_INDEX_FILE, type HubStatus, readHubIndex } from "../workspace/hub.js";

interface HubMetadataEvent {
  type: "metadata_changed";
  workspaceId: string;
  revision: number;
  status: HubStatus;
  archived: boolean;
  updatedAt: string;
}

interface MetadataSnapshot {
  signature: string;
  event: HubMetadataEvent;
}

export type MetadataRead = MetadataSnapshot | "busy" | null;

interface CachedHubIndex {
  statKey: string;
  entries: Map<string, MetadataSnapshot>;
}

const hubIndexCache = new Map<string, CachedHubIndex>();

function hubIndexStatKey(rootDir: string): string | null {
  try {
    const stat = statSync(join(rootDir, HUB_INDEX_FILE), { throwIfNoEntry: false });
    if (!stat) return null;
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch {
    return null;
  }
}

export function deleteHubIndexCache(rootDir: string): void {
  hubIndexCache.delete(rootDir);
}

export function readMetadataSafe(rootDir: string, workspaceId: string): MetadataRead {
  try {
    const statKey = hubIndexStatKey(rootDir);
    if (statKey === null) {
      hubIndexCache.delete(rootDir);
      return null;
    }
    let cached = hubIndexCache.get(rootDir);
    if (!cached || cached.statKey !== statKey) {
      const index = readHubIndex(rootDir);
      if (!index.ok) return "busy";
      const entries = new Map<string, MetadataSnapshot>();
      for (const entry of index.value.returns) {
        entries.set(entry.workspaceId, {
          signature: JSON.stringify([entry.revision, entry.status, entry.label, entry.archivedAt ?? null]),
          event: {
            type: "metadata_changed",
            workspaceId: entry.workspaceId,
            revision: entry.revision,
            status: entry.status,
            archived: entry.archivedAt !== undefined,
            updatedAt: entry.updatedAt,
          },
        });
      }
      cached = { statKey, entries };
      hubIndexCache.set(rootDir, cached);
    }
    return cached.entries.get(workspaceId) ?? null;
  } catch {
    return null;
  }
}
