import type { RecordSources } from "../pipeline/types.js";

export interface PersistedImportSources {
  records?: RecordSources;
  unreadDocs?: Readonly<Record<string, number>>;
}

export function sanitizeImportSources(sources?: PersistedImportSources | null): PersistedImportSources | undefined {
  if (!sources) return undefined;
  const records = sources.records;
  const unreadDocs = sources.unreadDocs && Object.keys(sources.unreadDocs).length > 0 ? { ...sources.unreadDocs } : undefined;
  if (!records && !unreadDocs) return undefined;
  return { ...(records ? { records } : {}), ...(unreadDocs ? { unreadDocs } : {}) };
}
