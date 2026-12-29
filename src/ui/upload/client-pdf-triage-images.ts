import type { PDFDocumentLoadingTask } from "pdfjs-dist/types/src/display/api.js";
import {
  MAX_TRIAGE_IMAGE_BYTES,
  MAX_TRIAGE_IMAGE_DIMENSION,
  MAX_TRIAGE_IMAGES_TOTAL_BYTES,
  TRIAGE_JPEG_QUALITY,
} from "../../pipeline/triage-image-limits.js";
import {
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_FILES,
  INGEST_MAX_PAGES,
  INGEST_MAX_TOTAL_BYTES,
  INGEST_MAX_UNPACKED_ZIP_BYTES,
  INGEST_MAX_UNPACKED_ZIP_FILES,
} from "../../security/pdf-preflight.js";
import { BROWSER_MAX_PDF_BYTES, openHardenedBrowserPdfTask } from "./browser-pdf-loader.js";

function isZipFile(file: File): boolean {
  return /\.zip$/i.test(file.name);
}

const SUPPORTED_MEMBER = /\.(?:pdf|csv|txf|xls|xlsx|json)$/i;
const TEXT_MEMBER = /\.(?:txt|md)$/i;

function memberFile(filename: string, content: Uint8Array, usedNames: Set<string>): File {
  const parts = filename.split(/[\\/]/).filter((part) => part && part !== "." && part !== "..");
  const flattened = (parts.join("__") || "document").replace(/[^\w.\- ]+/g, "_");
  let name = flattened;
  for (let counter = 2; usedNames.has(name.toLowerCase()); counter++) {
    const dot = flattened.lastIndexOf(".");
    name = dot > 0 ? `${flattened.slice(0, dot)}-${counter}${flattened.slice(dot)}` : `${flattened}-${counter}`;
  }
  usedNames.add(name.toLowerCase());
  return new File([new Uint8Array(content)], name, { type: /\.pdf$/i.test(name) ? "application/pdf" : "" });
}

export async function expandZipFiles(
  files: readonly File[],
  sourceIndices?: Map<File, number>,
): Promise<{ expanded: File[]; replacedZip: boolean }> {
  if (!files.some(isZipFile)) return { expanded: [...files], replacedZip: false };
  const {
    createZipBudget,
    DOCUMENT_ZIP_LIMITS,
    isSupportedArchiveEntryName,
    isSupportedDocumentName,
    isZipEntryName,
    MAX_ZIP_NESTING_DEPTH,
    unpackZipWithSkipped,
  } = await import("../../parsers/zip.js");
  const expanded: File[] = [];
  const zipBudget = createZipBudget(INGEST_MAX_UNPACKED_ZIP_FILES, INGEST_MAX_UNPACKED_ZIP_BYTES);
  let replacedZip = false;
  async function unpackAll(
    bytes: Uint8Array,
    prefix: string,
    depth: number,
  ): Promise<{ files: Array<{ filename: string; content: Uint8Array }>; hasSkipped: boolean }> {
    const canRecurse = depth < MAX_ZIP_NESTING_DEPTH;
    const include = canRecurse ? isSupportedArchiveEntryName : isSupportedDocumentName;
    const result = await unpackZipWithSkipped(bytes, DOCUMENT_ZIP_LIMITS, include, false, zipBudget);
    const collected: Array<{ filename: string; content: Uint8Array }> = [];
    let hasSkipped = result.skipped.length > 0;
    for (const member of result.files) {
      const path = prefix ? `${prefix}/${member.filename}` : member.filename;
      if (canRecurse && isZipEntryName(member.filename)) {
        const nested = await unpackAll(member.content, path, depth + 1);
        if (nested.hasSkipped) hasSkipped = true;
        collected.push(...nested.files);
      } else {
        collected.push({ filename: path, content: member.content });
      }
    }
    return { files: collected, hasSkipped };
  }
  let totalInputBytes = 0;
  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const file = files[fileIndex];
    if (file === undefined) continue;
    totalInputBytes += file.size;
    if (!isZipFile(file)) {
      expanded.push(file);
      continue;
    }
    if (file.size > INGEST_MAX_FILE_BYTES || totalInputBytes > INGEST_MAX_TOTAL_BYTES) {
      expanded.push(file);
      continue;
    }
    let unpacked: { files: Array<{ filename: string; content: Uint8Array }>; hasSkipped: boolean };
    try {
      unpacked = await unpackAll(new Uint8Array(await file.arrayBuffer()), "", 0);
    } catch {
      expanded.push(file);
      continue;
    }
    const members = unpacked.files;
    if (members.length === 0 || unpacked.hasSkipped) {
      expanded.push(file);
      continue;
    }
    const supported = members.filter((member) => SUPPORTED_MEMBER.test(member.filename));
    const remainingFiles = files.length - fileIndex - 1;
    if (
      supported.length === 0 ||
      supported.length !== members.length ||
      members.some((member) => TEXT_MEMBER.test(member.filename.trim())) ||
      expanded.length + supported.length + remainingFiles > INGEST_MAX_FILES
    ) {
      expanded.push(file);
      continue;
    }
    replacedZip = true;
    const usedNames = new Set<string>();
    for (const member of supported) {
      const entry = memberFile(member.filename, member.content, usedNames);
      sourceIndices?.set(entry, fileIndex);
      expanded.push(entry);
    }
  }
  return { expanded, replacedZip };
}

const MAX_TRIAGE_PAGES = INGEST_MAX_PAGES;

export interface RenderedTriageImage {
  pageNumber: number;
  blob: Blob;
}

export function triageImageFieldName(fileIndex: number, pageNumber: number): string {
  return `triageImage:${fileIndex}:${pageNumber}`;
}

function isPdfFile(file: File): boolean {
  return /\.pdf$/i.test(file.name);
}

function canvasToJpegBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      if (typeof canvas.toBlob === "function") {
        canvas.toBlob(
          (blob) => resolve(blob && blob.type === "image/jpeg" ? blob : blob ? new Blob([blob], { type: "image/jpeg" }) : null),
          "image/jpeg",
          TRIAGE_JPEG_QUALITY,
        );
        return;
      }
      const url = canvas.toDataURL("image/jpeg", TRIAGE_JPEG_QUALITY);
      const comma = url.indexOf(",");
      if (comma < 0) return resolve(null);
      const binary = atob(url.slice(comma + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      resolve(new Blob([bytes], { type: "image/jpeg" }));
    } catch {
      resolve(null);
    }
  });
}

export async function renderPdfTriageImages(file: File): Promise<RenderedTriageImage[]> {
  if (!isPdfFile(file) || file.size === 0 || file.size > BROWSER_MAX_PDF_BYTES) return [];
  if (typeof document === "undefined" || typeof document.createElement !== "function") return [];
  let task: PDFDocumentLoadingTask | undefined;
  const images: RenderedTriageImage[] = [];
  let totalBytes = 0;
  try {
    task = await openHardenedBrowserPdfTask(file);
    const pdf = await task.promise;
    const pageCount = Math.min(pdf.numPages, MAX_TRIAGE_PAGES);
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      if (totalBytes >= MAX_TRIAGE_IMAGES_TOTAL_BYTES) break;
      let page: Awaited<ReturnType<typeof pdf.getPage>> | undefined;
      try {
        page = await pdf.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const longest = Math.max(base.width, base.height);
        if (!Number.isFinite(longest) || longest <= 0) continue;
        const scale = Math.min(MAX_TRIAGE_IMAGE_DIMENSION / longest, 2.5);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const context = canvas.getContext("2d");
        if (!context) continue;
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, viewport }).promise;
        const blob = await canvasToJpegBlob(canvas);
        if (!blob || blob.size === 0 || blob.size > MAX_TRIAGE_IMAGE_BYTES) continue;
        if (totalBytes + blob.size > MAX_TRIAGE_IMAGES_TOTAL_BYTES) break;
        totalBytes += blob.size;
        images.push({ pageNumber, blob });
      } catch {
        void 0;
      } finally {
        try {
          page?.cleanup();
        } catch {
          void 0;
        }
      }
    }
  } catch {
    return images;
  } finally {
    await task?.destroy().catch(() => undefined);
  }
  return images;
}

async function unlockPdfFiles(
  files: File[],
  signal?: AbortSignal,
  onUnlocked?: (files: File[]) => void,
  sourceIndices?: ReadonlyMap<File, number>,
): Promise<boolean> {
  let unlocked = false;
  for (const [i, file] of files.entries()) {
    if (!isPdfFile(file) && file.type !== "application/pdf") continue;
    const { prepareBrowserPdf } = await import("./pdf-unlock.js");
    const ready = await prepareBrowserPdf(file, true, signal, sourceIndices?.get(file) ?? i);
    if (ready !== file) {
      files[i] = ready;
      unlocked = true;
    }
  }
  if (unlocked) onUnlocked?.(files);
  return unlocked;
}

function cloneFormWithFiles(form: FormData, files: readonly File[]): FormData {
  const copy = new FormData();
  for (const [key, value] of form.entries()) {
    if (key !== "files") copy.append(key, value);
  }
  for (const file of files) copy.append("files", file);
  return copy;
}

export async function withUnlockedPdfs(form: FormData, signal?: AbortSignal, onUnlocked?: (files: File[]) => void): Promise<FormData> {
  signal?.throwIfAborted();
  const files = form.getAll("files").filter((item): item is File => typeof item !== "string");
  if (!(await unlockPdfFiles(files, signal, onUnlocked))) return form;
  return cloneFormWithFiles(form, files);
}

export async function withTriageImages(
  form: FormData,
  render: (file: File) => Promise<RenderedTriageImage[]> = renderPdfTriageImages,
  signal?: AbortSignal,
  onUnlocked?: (files: File[]) => void,
): Promise<FormData> {
  const originalFiles = form.getAll("files").filter((item): item is File => typeof item !== "string");
  const sourceIndices = new Map(originalFiles.map((file, index) => [file, index]));
  let files = originalFiles;
  try {
    files = (await expandZipFiles(originalFiles, sourceIndices)).expanded;
  } catch {
    files = originalFiles;
  }
  await unlockPdfFiles(files, signal, onUnlocked, sourceIndices);
  const copy = cloneFormWithFiles(form, files);
  let totalBytes = 0;
  outer: for (const [fileIndex, file] of files.entries()) {
    if (totalBytes >= MAX_TRIAGE_IMAGES_TOTAL_BYTES) break;
    if (!isPdfFile(file)) continue;
    let rendered: RenderedTriageImage[];
    try {
      rendered = await render(file);
    } catch {
      continue;
    }
    for (const image of rendered) {
      if (!Number.isInteger(image.pageNumber) || image.pageNumber < 1 || image.pageNumber > MAX_TRIAGE_PAGES) continue;
      if (!image.blob || image.blob.size === 0 || image.blob.size > MAX_TRIAGE_IMAGE_BYTES) continue;
      if (totalBytes + image.blob.size > MAX_TRIAGE_IMAGES_TOTAL_BYTES) break outer;
      totalBytes += image.blob.size;
      copy.append(
        triageImageFieldName(fileIndex, image.pageNumber),
        new File([image.blob], `page-${image.pageNumber}.jpg`, { type: "image/jpeg" }),
      );
      if (totalBytes >= MAX_TRIAGE_IMAGES_TOTAL_BYTES) break outer;
    }
  }
  return copy;
}
