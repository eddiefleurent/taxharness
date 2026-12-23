import { MAX_SNAPSHOT_BYTES, parseSnapshot, type ReturnSnapshot, type SnapshotResult } from "../../workspace/return-snapshot.js";

export async function readSnapshotFile(file: File): Promise<SnapshotResult<ReturnSnapshot>> {
  if (file.size > MAX_SNAPSHOT_BYTES) return { ok: false, error: `${file.name}: return snapshot is too large.` };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, error: `Could not read ${file.name}.` };
  }
  const parsed = await parseSnapshot(text);
  return parsed.ok ? parsed : { ok: false, error: `${file.name}: ${parsed.error}` };
}
