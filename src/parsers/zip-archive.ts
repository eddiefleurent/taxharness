import {
  createZipBudget,
  DOCUMENT_ZIP_LIMITS,
  isSupportedArchiveEntryName,
  isSupportedDocumentName,
  isZipEntryName,
  MAX_ZIP_NESTING_DEPTH,
  unpackZipWithSkipped,
  type ZipBudget,
  type ZipLimits,
  type ZipSkipReason,
} from "./zip.js";

export interface ZipWarning {
  filename: string;
  message: string;
}

export interface ExpandedZipMember {
  filename: string;
  archivePath: string;
  content: Uint8Array;
}

export interface ExpandedZipArchive {
  files: ExpandedZipMember[];
  warnings: ZipWarning[];
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif|heic|heif|tiff?|bmp)$/i;

export function formatSkippedZipWarning(archivePath: string, reason: ZipSkipReason): ZipWarning {
  if (reason === "nesting_limit_exceeded") {
    return {
      filename: archivePath,
      message:
        `Skipped nested ZIP archive because it exceeds the maximum nesting depth of ${MAX_ZIP_NESTING_DEPTH}. ` +
        "Unpack this archive and upload its tax documents directly.",
    };
  }
  if (IMAGE_EXTENSION.test(archivePath)) {
    return {
      filename: archivePath,
      message:
        "Skipped image file in ZIP archive because image scans cannot be imported directly from ZIP uploads. " +
        "Convert this image to a PDF and upload it directly.",
    };
  }
  return {
    filename: archivePath,
    message:
      "Skipped unsupported file format in ZIP archive. " +
      "Upload supported tax documents (PDF, CSV, TXF, XLS, XLSX, carryforward JSON, or prior-year Form 1040 text) instead.",
  };
}

export function formatSkippedZipTextWarning(archivePath: string): ZipWarning {
  return {
    filename: archivePath,
    message:
      "Skipped plain-text file in ZIP archive. " +
      "Plain-text and Markdown files are only accepted as a prior-year Form 1040; upload this tax document as a PDF instead.",
  };
}

export async function unpackZipRecursive(
  bytes: Uint8Array,
  archiveName: string,
  zipBudget?: ZipBudget,
  overrides: Partial<ZipLimits> = {},
  maxDepth: number = MAX_ZIP_NESTING_DEPTH,
): Promise<ExpandedZipArchive> {
  const budget = zipBudget ?? createZipBudget();
  const files: ExpandedZipMember[] = [];
  const warnings: ZipWarning[] = [];

  async function expand(archiveBytes: Uint8Array, archivePrefix: string, memberPrefix: string, depth: number): Promise<void> {
    const canRecurse = depth < maxDepth;
    const include = canRecurse ? isSupportedArchiveEntryName : isSupportedDocumentName;
    const classifySkip = (name: string): ZipSkipReason =>
      !canRecurse && isZipEntryName(name) ? "nesting_limit_exceeded" : "unsupported_format";
    const result = await unpackZipWithSkipped(archiveBytes, overrides, include, false, budget, classifySkip);
    for (const skipped of result.skipped) {
      warnings.push(formatSkippedZipWarning(`${archivePrefix}/${skipped.filename}`, skipped.reason));
    }
    for (const file of result.files) {
      const archivePath = `${archivePrefix}/${file.filename}`;
      const memberPath = memberPrefix ? `${memberPrefix}/${file.filename}` : file.filename;
      if (canRecurse && isZipEntryName(file.filename)) {
        await expand(file.content, archivePath, memberPath, depth + 1);
      } else {
        files.push({ filename: memberPath, archivePath, content: file.content });
      }
    }
  }

  await expand(bytes, archiveName, "", 0);
  return { files, warnings };
}

export interface ClassifiedZipMember extends ExpandedZipMember {
  kind: "document" | "prior_year_1040";
}

export interface ClassifiedZipArchive {
  files: ClassifiedZipMember[];
  warnings: ZipWarning[];
}

const TEXT_EXTENSION = /\.(?:txt|md)$/i;

export async function unpackZipForIngest(
  bytes: Uint8Array,
  archiveName: string,
  isPriorYearText: (text: string) => boolean,
  budget?: ZipBudget,
  overrides: Partial<ZipLimits> = DOCUMENT_ZIP_LIMITS,
  maxDepth: number = MAX_ZIP_NESTING_DEPTH,
): Promise<ClassifiedZipArchive> {
  const unpacked = await unpackZipRecursive(bytes, archiveName, budget, overrides, maxDepth);
  const files: ClassifiedZipMember[] = [];
  const warnings = [...unpacked.warnings];
  const decoder = new TextDecoder();
  for (const file of unpacked.files) {
    if (TEXT_EXTENSION.test(file.filename.trim())) {
      if (isPriorYearText(decoder.decode(file.content))) {
        files.push({ ...file, kind: "prior_year_1040" });
      } else {
        warnings.push(formatSkippedZipTextWarning(file.archivePath));
      }
      continue;
    }
    files.push({ ...file, kind: "document" });
  }
  return { files, warnings };
}
