import { RESIDENCY_PACKET_SOURCE_KEYS, STATE_FULL_YEAR_PACKET_KEYS } from "../acroform-manifest.js";
import type { FormSource } from "../acroform-packet-source-kit.js";

export const STATE_FULL_YEAR_KEYS: ReadonlySet<string> = new Set(STATE_FULL_YEAR_PACKET_KEYS);

export const RESIDENCY_SOURCE_KEYS: ReadonlySet<string> = new Set(RESIDENCY_PACKET_SOURCE_KEYS);

export const lazyPacketSourceLoaders: {
  loadStateFullYear: () => Promise<readonly FormSource[]>;
  loadResidency: () => Promise<readonly FormSource[]>;
} = {
  loadStateFullYear: async () => (await import("./acroform-packet-state-sources.js")).STATE_FORM_SOURCES,
  loadResidency: async () => (await import("./acroform-packet-residency-sources.js")).RESIDENCY_FORM_SOURCES,
};

export async function loadLazySourcesForKeys(keys: ReadonlySet<string>): Promise<readonly FormSource[]> {
  let needState = false;
  let needResidency = false;
  for (const key of keys) {
    if (STATE_FULL_YEAR_KEYS.has(key)) needState = true;
    if (RESIDENCY_SOURCE_KEYS.has(key)) needResidency = true;
    if (needState && needResidency) break;
  }
  const [stateSources, residencySources] = await Promise.all([
    needState ? lazyPacketSourceLoaders.loadStateFullYear() : Promise.resolve<readonly FormSource[]>([]),
    needResidency ? lazyPacketSourceLoaders.loadResidency() : Promise.resolve<readonly FormSource[]>([]),
  ]);
  return [...stateSources, ...residencySources];
}

export async function loadAllLazyStateSources(): Promise<readonly FormSource[]> {
  const [stateSources, residencySources] = await Promise.all([
    lazyPacketSourceLoaders.loadStateFullYear(),
    lazyPacketSourceLoaders.loadResidency(),
  ]);
  return [...stateSources, ...residencySources];
}
