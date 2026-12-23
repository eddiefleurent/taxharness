import type { TaxCalculationResult } from "../../tax/results.js";

const packets = new WeakMap<TaxCalculationResult, Map<string, Promise<string>>>();
export async function digest(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function recordPacket(result: TaxCalculationResult, target: string, blob: Blob) {
  const map = packets.get(result) ?? new Map<string, Promise<string>>();
  map.set(
    target,
    blob
      .arrayBuffer()
      .then(digest)
      .catch(() => ""),
  );
  packets.set(result, map);
}
export async function packetDigests(result: TaxCalculationResult) {
  return Object.fromEntries(await Promise.all(Array.from(packets.get(result) ?? [], async ([key, value]) => [key, await value] as const)));
}
