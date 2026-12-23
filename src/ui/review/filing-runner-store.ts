import { type DraftStorage, defaultStorage, legacySessionStorage } from "../draft/draft-keys.js";
import { RUNNER_PROVIDERS, type RunnerProviderId } from "./filing-runner.js";

type SavedRecord = Readonly<Record<string, string>>;

interface RunnerBackend {
  taxYear: number;
  read: (provider: RunnerProviderId) => SavedRecord;
  write: (provider: RunnerProviderId, record: SavedRecord) => void;
  failed: () => boolean;
}

let backend: RunnerBackend | null = null;
const listeners = new Set<() => void>();

export function notifyRunnerChanged(): void {
  for (const listener of listeners) listener();
}

export function subscribeRunner(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function bindRunnerBackend(next: RunnerBackend): () => void {
  backend = next;
  notifyRunnerChanged();
  return () => {
    if (backend !== next) return;
    backend = null;
    notifyRunnerChanged();
  };
}

const backendFor = (taxYear: number) => (backend?.taxYear === taxYear ? backend : null);

export function readRunnerRecord(taxYear: number, provider: RunnerProviderId): SavedRecord {
  const bound = backendFor(taxYear);
  return bound ? bound.read(provider) : readSavedRecord(defaultStorage(), runnerStorageKey(taxYear, provider));
}

export function writeRunnerRecord(taxYear: number, provider: RunnerProviderId, record: SavedRecord): boolean {
  const bound = backendFor(taxYear);
  if (!bound) return writeSavedRecord(defaultStorage(), runnerStorageKey(taxYear, provider), record);
  bound.write(provider, record);
  return true;
}

export const runnerSaveFailed = (taxYear: number): boolean => backendFor(taxYear)?.failed() ?? false;

export function externalSummaryKey(taxYear: number, provider: RunnerProviderId, hubWorkspaceId?: string): string {
  const scope = hubWorkspaceId === undefined ? "" : `:hub:${hubWorkspaceId}`;
  return `${runnerStorageKey(taxYear, provider)}${scope}:summary`;
}

export function clearExternalSummaries(taxYear: number, hubWorkspaceId?: string): void {
  for (const { id } of RUNNER_PROVIDERS) writeSavedRecord(legacySessionStorage(), externalSummaryKey(taxYear, id, hubWorkspaceId), {});
}

export function moveExternalSummariesToHub(taxYear: number, hubWorkspaceId: string): void {
  const storage = legacySessionStorage();
  for (const { id } of RUNNER_PROVIDERS) {
    const typed = readSavedRecord(storage, externalSummaryKey(taxYear, id));
    if (Object.keys(typed).length > 0) writeSavedRecord(storage, externalSummaryKey(taxYear, id, hubWorkspaceId), typed);
  }
  clearExternalSummaries(taxYear);
}

export function clearDeviceRunnerState(taxYear: number, hubWorkspaceId?: string): void {
  for (const { id } of RUNNER_PROVIDERS) writeSavedRecord(defaultStorage(), runnerStorageKey(taxYear, id), {});
  clearExternalSummaries(taxYear);
  if (hubWorkspaceId !== undefined) clearExternalSummaries(taxYear, hubWorkspaceId);
}

export function runnerStorageKey(taxYear: number, provider: RunnerProviderId): string {
  return `taxharness:filing-runner:v1:${taxYear}:${provider}`;
}

export function readSavedRecord(storage: DraftStorage | null, key: string): SavedRecord {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(key) ?? "{}");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

export function writeSavedRecord(storage: DraftStorage | null, key: string, record: SavedRecord): boolean {
  if (!storage) return false;
  try {
    if (Object.keys(record).length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function savedRunnerProvider(taxYear: number): RunnerProviderId | null {
  let best: { id: RunnerProviderId; count: number } | null = null;
  for (const { id } of RUNNER_PROVIDERS) {
    const count = Object.keys(readRunnerRecord(taxYear, id)).length;
    if (count > (best?.count ?? 0)) best = { id, count };
  }
  return best?.id ?? null;
}
