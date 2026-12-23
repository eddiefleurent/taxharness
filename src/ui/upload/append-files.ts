import { INGEST_MAX_FILE_BYTES } from "../../security/pdf-preflight.js";

export async function newAppendFiles(existing: readonly File[], incoming: readonly File[]): Promise<File[]> {
  const accepted: File[] = [];
  const seen = new Set<string>();
  const sizes = new Set(incoming.map((file) => file.size));
  async function key(file: File): Promise<string | null> {
    if (file.size > INGEST_MAX_FILE_BYTES) return null;
    const bytes = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(bytes)).join(",");
  }
  for (const file of existing) {
    if (!sizes.has(file.size)) continue;
    const digest = await key(file);
    if (digest !== null) seen.add(digest);
  }
  for (const file of incoming) {
    const digest = await key(file);
    if (digest !== null) {
      if (seen.has(digest)) continue;
      seen.add(digest);
    }
    accepted.push(file);
  }
  return accepted;
}
