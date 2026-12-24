import { z } from "zod";
import { MAX_ARCHIVE_BYTES, parseReturnJson, ReturnJsonError } from "../../security/json-guard.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { comparablePacketLines, freezeValues } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { type FiledArchive, FiledArchiveBodySchema, FiledArchiveSchema } from "../../workspace/filed-archive-schema.js";
import { canonicalJson } from "../../workspace/return-snapshot.js";
import type { DraftStorage } from "../draft/draft-keys.js";
import { digest, packetDigests } from "../shared/packet-digests.js";

export type { FiledArchive } from "../../workspace/filed-archive-schema.js";

declare const __TAXHARNESS_BUILD__: string;
export const engineBuild = typeof __TAXHARNESS_BUILD__ === "string" ? __TAXHARNESS_BUILD__ : "development";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
function checksum(body: unknown) {
  return digest(new TextEncoder().encode(canonicalJson(body)).buffer);
}
export async function createArchive(input: TaxReturnInput, result: TaxCalculationResult, build = engineBuild): Promise<FiledArchive> {
  if (input.taxYear !== result.federal.taxYear || input.roundingMode !== result.federal.roundingMode) throw new Error("Return mismatch");
  const archivedAt = new Date().toISOString();
  const body = FiledArchiveBodySchema.parse({
    schemaVersion: 1,
    id: `${archivedAt}_${crypto.randomUUID()}`,
    archivedAt,
    taxYear: input.taxYear,
    engineBuild: build,
    input,
    values: freezeValues(result),
    packetLines: comparablePacketLines(input, result),
    packets: await packetDigests(result),
  });
  return { body, checksum: await checksum(body) };
}
export async function readArchive(raw: string, year: number, id?: string) {
  const parsed = z.strictObject({ body: z.unknown(), checksum: hash }).safeParse(parseReturnJson(raw, MAX_ARCHIVE_BYTES));
  if (!parsed.success) throw new ReturnJsonError("invalid_json");
  const envelope = parsed.data;
  if ((await checksum(envelope.body)) !== envelope.checksum) throw new Error("Archive checksum mismatch");
  const checked = FiledArchiveSchema.safeParse(envelope);
  if (!checked.success) throw new ReturnJsonError("invalid_json");
  const data = checked.data;
  if (data.body.taxYear !== year || data.body.input.taxYear !== year || (id !== undefined && data.body.id !== id))
    throw new Error("Invalid archive");
  const normalizedChecksum = await checksum(data.body);
  return normalizedChecksum === data.checksum ? data : { ...data, checksum: normalizedChecksum };
}
function prefix(owner: string, year: number) {
  return `taxharness:filed:v1:${encodeURIComponent(owner)}:${year}:`;
}
export function listArchives(store: DraftStorage | null, owner: string, year: number) {
  const start = prefix(owner, year);
  const ids: string[] = [];
  for (let i = 0; i < (store?.length ?? 0); i++) {
    const key = store?.key?.(i);
    if (key?.startsWith(start)) ids.push(key.slice(start.length));
  }
  return ids.sort().reverse();
}
export function saveArchive(store: DraftStorage | null, owner: string, data: FiledArchive) {
  const key = prefix(owner, data.body.taxYear) + data.body.id;
  if (!store || store.getItem(key) !== null) throw new Error("Cannot save archive");
  store.setItem(key, JSON.stringify(data));
}
export function loadArchive(store: DraftStorage | null, owner: string, year: number, id: string) {
  return readArchive(store?.getItem(prefix(owner, year) + id) ?? "", year, id);
}
export function deleteArchive(store: DraftStorage | null, owner: string, year: number, id: string) {
  store?.removeItem(prefix(owner, year) + id);
}
