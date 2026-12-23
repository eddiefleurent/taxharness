import { MAX_RETURN_BYTES } from "../../security/json-guard.js";

const SNAPSHOT_FILE_SUFFIX = ".taxharness.json";

function isSnapshotFile(file: { name: string }): boolean {
  return file.name.trim().toLowerCase().endsWith(SNAPSHOT_FILE_SUFFIX);
}

function isCarryforwardJsonFile(file: { name: string; type?: string }): boolean {
  if (isSnapshotFile(file)) return false;
  const lower = file.name.trim().toLowerCase();
  return lower.endsWith(".json") || file.type === "application/json";
}

export function partitionUploadFiles<T extends { name: string; type?: string }>(
  files: readonly T[],
): { jsonFiles: T[]; ingestFiles: T[]; snapshotFiles: T[] } {
  const jsonFiles: T[] = [];
  const ingestFiles: T[] = [];
  const snapshotFiles: T[] = [];
  for (const file of files) {
    if (isSnapshotFile(file)) snapshotFiles.push(file);
    else if (isCarryforwardJsonFile(file)) jsonFiles.push(file);
    else ingestFiles.push(file);
  }
  return { jsonFiles, ingestFiles, snapshotFiles };
}

export async function readCarryforwardFileBatch(
  jsonFiles: readonly File[],
): Promise<{ ok: true; entries: Array<{ name: string; text: string }> } | { ok: false; message: string }> {
  const entries: Array<{ name: string; text: string }> = [];
  let remaining = MAX_RETURN_BYTES;
  for (const file of jsonFiles) {
    remaining -= file.size;
    if (remaining < 0) return { ok: false, message: "Carryforward files are too large." };
    try {
      entries.push({ name: file.name, text: await file.text() });
    } catch {
      return { ok: false, message: `Could not read ${file.name}.` };
    }
  }
  return { ok: true, entries };
}
