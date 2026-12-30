import { createHash } from "node:crypto";
import type { PDF as LocalPdf } from "@libpdf/core";
import { z } from "zod";
import { type IngestLimits, preflightPdfBytes } from "../../security/limits.js";
import { isRecord } from "../../tax/core/guards.js";
import { readFileRegularNoFollow } from "../../workspace/fs-safe.js";
import { type AcroFormInspection, formatPageWithAcroForm, inspectPdfAcroForm } from "./acroform.js";
import { discoverIngestPaths, prepareLocalPdf } from "./fs.js";

const PAGE_LIMIT = 200;
const RANGE_LIMIT = 5;
const TEXT_LIMIT = 12_000;
const pageNumber = z.int().min(1).max(PAGE_LIMIT);
const request = z.union([
  z.strictObject({ mode: z.literal("triage") }),
  z.strictObject({ mode: z.literal("render"), documentId: z.string().max(100), pageNumber }),
  z.strictObject({
    mode: z.literal("read"),
    documentId: z.string().max(100),
    firstPage: pageNumber,
    lastPage: pageNumber,
    offset: z.int().nonnegative().optional(),
  }),
]);

export const PDF_PAGES_SCHEMA = {
  type: "object",
  description: "One PDF path; call triage first for documentId, then read/render with it",
  properties: {
    mode: { type: "string", enum: ["triage", "read", "render"] },
    documentId: { type: "string", maxLength: 100 },
    pageNumber: { type: "integer", minimum: 1, maximum: PAGE_LIMIT },
    firstPage: { type: "integer", minimum: 1, maximum: PAGE_LIMIT },
    lastPage: { type: "integer", minimum: 1, maximum: PAGE_LIMIT },
    offset: { type: "integer", minimum: 0 },
  },
  required: ["mode"],
  additionalProperties: false,
};

const FILED_RETURN_TITLES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["form_8949", ["SALES AND OTHER DISPOSITIONS OF CAPITAL ASSETS"]],
  ["schedule_d", ["SCHEDULE D", "CAPITAL GAINS AND LOSSES"]],
  ["form_1116", ["FORM 1116", "FOREIGN TAX CREDIT"]],
  ["form_8582", ["PASSIVE ACTIVITY LOSS LIMITATIONS"]],
  ["form_8801", ["CREDIT FOR PRIOR YEAR MINIMUM TAX"]],
  ["form_1040", ["U.S. INDIVIDUAL INCOME TAX RETURN"]],
  ["form_1040", ["U.S. TAX RETURN FOR SENIORS"]],
];
const STATE_RETURN_TITLES = [
  "RESIDENT INCOME TAX RETURN",
  "NONRESIDENT INCOME TAX RETURN",
  "STATE INCOME TAX RETURN",
  "INDIVIDUAL INCOME TAX RETURN",
];

function filedReturnClassification(hint: string): string | undefined {
  const brokerForm = ["1099-B", "1099 B", "1099-DA", "1099 DA"].some((form) => hint.includes(form));
  if (brokerForm && !hint.includes("ATTACHMENT SEQUENCE")) return undefined;
  const federal = FILED_RETURN_TITLES.find(([, titles]) => titles.every((title) => hint.includes(title)));
  if (federal) return federal[0];
  return STATE_RETURN_TITLES.some((title) => hint.includes(title)) && !hint.includes("U.S. INDIVIDUAL") ? "state_return" : undefined;
}

function readPage(pdf: LocalPdf, pageNumber: number, acroForm: AcroFormInspection) {
  try {
    const staticText = pdf.getPage(pageNumber - 1)?.extractText({ includeChars: false }).text ?? "";
    const pageSummary = acroForm.kind === "ok" ? acroForm.pages.get(pageNumber) : undefined;
    const text = pageSummary ? formatPageWithAcroForm(staticText, pageSummary.lines) : staticText;
    if (acroForm.kind === "failed" || (acroForm.kind === "ok" && (acroForm.allPagesVisualReview || pageSummary?.visualReview))) {
      return { pageNumber, classification: "visual_review", text };
    }
    if (!text.trim()) return { pageNumber, classification: "visual_review", text: "" };
    const hint = text.toUpperCase().replaceAll("–", "-").replaceAll("‑", "-").replace(/\s+/g, " ");
    const classification =
      filedReturnClassification(hint) ??
      (hint.includes("1099-DA") || hint.includes("1099 DA")
        ? "1099-da"
        : hint.includes("1099-B") || hint.includes("1099 B")
          ? "1099-b"
          : hint.includes("PROCEEDS") || hint.includes("COST BASIS")
            ? "possible_sales"
            : hint.includes("1099")
              ? "other_1099"
              : ["THIS PAGE INTENTIONALLY LEFT BLANK", "INSTRUCTIONS FOR RECIPIENT"].includes(hint.trim())
                ? "possible_noise"
                : "review");
    return { pageNumber, classification, text };
  } catch {
    return { pageNumber, classification: "visual_review", text: "" };
  }
}

function boundedText(text: string, offset: number, budget: number) {
  let end = Math.min(offset + budget, text.length);
  if (end < text.length && end > offset && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  return text.slice(offset, end);
}

type PageResponse = { error: string } | { documentId: string; pageCount: number; pages: object[]; nextRange?: object };

export async function ingestPdfPages(
  args: Record<string, unknown>,
  limits: Required<IngestLimits>,
  signal?: AbortSignal,
): Promise<PageResponse> {
  if (signal?.aborted) return { error: "Local ingest aborted." };
  const rawPages = isRecord(args.pdfPages) ? args.pdfPages : undefined;
  const rawPageKeys = rawPages ? Object.keys(rawPages) : [];
  if (rawPageKeys.some((key) => /pass(?:word|phrase|code)?/i.test(key)))
    return {
      error: "Invalid pdfPages: Never send passwords in tool arguments. Set TAXHARNESS_PDF_PASSWORD privately on the local server.",
    };
  if (rawPageKeys.some((key) => !["mode", "documentId", "pageNumber", "firstPage", "lastPage", "offset"].includes(key)))
    return {
      error:
        "Invalid pdfPages: unexpected property. Use only mode, documentId, pageNumber, firstPage, lastPage or offset. Never send passwords.",
    };
  if (!Array.isArray(args.paths) || args.paths.length !== 1)
    return { error: "pdfPages requires exactly one PDF path in paths (call separately from CSV/other files)." };
  if (Object.keys(args).some((key) => !["paths", "pdfPages", "intent", "dryRun", "includeInput", "recursive"].includes(key)))
    return {
      error: "Invalid pdfPages arguments: use only paths, pdfPages, intent, dryRun, includeInput or recursive. Never send passwords.",
    };
  const rawMode = rawPages?.mode;
  if ((rawMode === "read" || rawMode === "render") && (typeof rawPages?.documentId !== "string" || rawPages.documentId.length === 0))
    return { error: `pdfPages mode "${rawMode}" requires documentId from a prior pdfPages: { mode: "triage" } call on that PDF.` };
  const parsed = request.safeParse(args.pdfPages);
  if (!parsed.success)
    return {
      error:
        'Invalid pdfPages: use { mode: "triage" }, read with documentId, firstPage, lastPage, or render with documentId, pageNumber. Never send passwords.',
    };
  const range = parsed.data;
  if (range.mode === "read" && (range.lastPage < range.firstPage || range.lastPage - range.firstPage >= RANGE_LIMIT))
    return { error: "Invalid range: request one to five consecutive pages." };
  const discovery = discoverIngestPaths({ rawPaths: args.paths, rawDirectories: undefined, recursive: false, maxFiles: 1 });
  if (!discovery.ok || !discovery.paths[0]?.toLowerCase().endsWith(".pdf")) return { error: "Expected one readable local PDF path." };
  const file = readFileRegularNoFollow(discovery.paths[0], limits.maxFileBytes, "PDF");
  if (!file.ok) return { error: "Could not read PDF within local limits." };
  try {
    const prepared = await prepareLocalPdf(file.bytes, limits, signal);
    if (signal?.aborted) return { error: "Local ingest aborted." };
    if (prepared.kind !== "plain" && prepared.kind !== "unlocked")
      return { error: "PDF unlock failed. Configure TAXHARNESS_PDF_PASSWORD privately on the local server. Never send passwords." };
    const bytes = prepared.kind === "plain" ? file.bytes : prepared.bytes;
    await preflightPdfBytes(bytes, limits.maxFileBytes);
    const { PDF } = await import("@libpdf/core");
    const pdf = await PDF.load(bytes);
    const pageCount = pdf.getPageCount();
    if (pdf.isEncrypted || pageCount < 1 || pageCount > PAGE_LIMIT || (prepared.kind === "unlocked" && prepared.pages !== pageCount))
      return { error: "Expected a readable PDF of 1–200 pages." };
    const acroForm = await inspectPdfAcroForm(bytes, pageCount, PAGE_LIMIT);
    const digest = createHash("sha256").update(file.bytes).digest("hex");
    const documentId = `taxharness-pdf-v1:${pageCount}:${digest}`;
    if (range.mode === "triage") {
      const pages = Array.from({ length: pageCount }, (_, index) => {
        const { pageNumber, classification } = readPage(pdf, index + 1, acroForm);
        return { pageNumber, classification };
      });
      return { documentId, pageCount, pages };
    }
    if (range.mode === "render") {
      if (documentId !== range.documentId || range.pageNumber > pageCount)
        return { error: "PDF changed or page range invalid. Repeat triage." };
      const { createHeadlessPdfPageRenderer } = await import("./pdf-render.js");
      const renderer = createHeadlessPdfPageRenderer([{ filename: "page.pdf", mimeType: "application/pdf", content: bytes }]);
      try {
        const jpegBase64 = await renderer.renderPageImage(0, range.pageNumber - 1);
        if (signal?.aborted) return { error: "Local ingest aborted." };
        if (!jpegBase64) return { error: "Could not render this page locally. Review the original PDF manually." };
        return { documentId, pageCount, pages: [{ pageNumber: range.pageNumber, jpegBase64 }] };
      } finally {
        await renderer.close();
      }
    }
    if (documentId !== range.documentId || range.lastPage > pageCount)
      return { error: "PDF changed or page range invalid. Repeat triage." };
    if (acroForm.kind === "failed") return { error: "PDF AcroForm could not be inspected safely. Review it visually." };
    const pages: object[] = [];
    let budget = TEXT_LIMIT;
    for (let number = range.firstPage; number <= range.lastPage; number++) {
      const page = readPage(pdf, number, acroForm);
      const offset = number === range.firstPage ? (range.offset ?? 0) : 0;
      if (offset > 0 && (offset >= page.text.length || /[\uDC00-\uDFFF]/.test(page.text.charAt(offset))))
        return { error: "Invalid page offset." };
      const text = boundedText(page.text, offset, budget);
      const nextOffset = offset + text.length;
      const complete = nextOffset === page.text.length;
      if (complete || text.length) pages.push({ ...page, text, offset, complete });
      if (!complete) return { documentId, pageCount, pages, nextRange: { ...range, firstPage: number, offset: nextOffset } };
      budget -= text.length;
    }
    return { documentId, pageCount, pages };
  } catch {
    return { error: "PDF could not be inspected locally. Review it manually." };
  }
}
