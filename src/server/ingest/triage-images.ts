import { documentMimeType } from "../../parsers/index.js";
import { isJpegBytes, MAX_TRIAGE_IMAGE_BYTES, MAX_TRIAGE_IMAGES_TOTAL_BYTES } from "../../pipeline/triage-image-limits.js";
import { toBase64 } from "../../redaction/index.js";
import { INGEST_MAX_PAGES } from "../../security/index.js";

export { isJpegBytes, MAX_TRIAGE_IMAGE_BYTES, MAX_TRIAGE_IMAGES_TOTAL_BYTES };
export const MAX_TRIAGE_FORM_ENTRIES = 2500;
const TRIAGE_IMAGE_FIELD_RE = /^triageImage:(\d+):(\d+)$/;

export async function parseTriageImages(
  form: FormData,
  files: readonly File[],
  maxPages: number = INGEST_MAX_PAGES,
): Promise<Map<number, Map<number, string>>> {
  const byFile = new Map<number, Map<number, string>>();
  let totalBytes = 0;
  let scannedEntries = 0;
  for (const [fieldName, value] of form.entries()) {
    if (scannedEntries >= MAX_TRIAGE_FORM_ENTRIES) break;
    scannedEntries += 1;
    const match = TRIAGE_IMAGE_FIELD_RE.exec(fieldName);
    if (!match || typeof value === "string") continue;
    const fileIndex = Number(match[1]);
    const pageNumber = Number(match[2]);
    if (!Number.isInteger(fileIndex) || !Number.isInteger(pageNumber)) continue;
    if (pageNumber < 1 || pageNumber > maxPages) continue;
    const target = files[fileIndex];
    if (!target || documentMimeType(target.name) !== "application/pdf") continue;
    if (byFile.get(fileIndex)?.has(pageNumber - 1)) continue;
    if (!Number.isFinite(value.size) || value.size <= 0 || value.size > MAX_TRIAGE_IMAGE_BYTES) continue;
    if (totalBytes + value.size > MAX_TRIAGE_IMAGES_TOTAL_BYTES) continue;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await value.arrayBuffer());
    } catch {
      continue;
    }
    if (bytes.length === 0 || bytes.length > MAX_TRIAGE_IMAGE_BYTES || !isJpegBytes(bytes)) continue;
    if (totalBytes + bytes.length > MAX_TRIAGE_IMAGES_TOTAL_BYTES) continue;
    totalBytes += bytes.length;
    let pages = byFile.get(fileIndex);
    if (!pages) {
      pages = new Map();
      byFile.set(fileIndex, pages);
    }
    pages.set(pageNumber - 1, toBase64(bytes));
    if (totalBytes >= MAX_TRIAGE_IMAGES_TOTAL_BYTES) break;
  }
  return byFile;
}

export function renderPageImageFromTriageImages(
  triageImages: ReadonlyMap<number, ReadonlyMap<number, string>>,
): (documentIndex: number, pageIndex: number) => Promise<string | null> {
  return async (documentIndex, pageIndex) => triageImages.get(documentIndex)?.get(pageIndex) ?? null;
}
