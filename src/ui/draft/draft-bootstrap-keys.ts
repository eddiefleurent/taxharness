export const DEVICE_OWNER = "device";

export function isDraftStorageKey(key: string | null): boolean {
  return key === null || key.startsWith("taxharness:draft-return:") || key.startsWith("taxharness:draft-cleared:");
}

let draftClearGeneration = 0;
const invalidationListeners = new Set<() => void>();

export function draftClearToken(): number {
  return draftClearGeneration;
}

export function subscribeDraftInvalidation(listener: () => void): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

export function invalidateDraftWrites(): void {
  draftClearGeneration += 1;
  for (const listener of [...invalidationListeners]) listener();
}
