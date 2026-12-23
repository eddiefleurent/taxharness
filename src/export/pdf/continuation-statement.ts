import { type PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "pdf-lib";
import type { ContinuationColumnAlign, ContinuationStatement, ContinuationStatementColumn } from "../field-format.js";
import { createDeterministicPdfDocument, stampDeterministicPdfMetadata } from "./pdf-metadata.js";
import { MAX_PDF_PACKET_PAGES, PdfPacketLimitError } from "./pdf-packet-limits.js";
import { sanitizePdfText, truncatePdfTextToWidth, wrapPdfTextLines } from "./pdf-text-layout.js";

export {
  buildTwoColumnContinuation,
  type ContinuationColumnAlign,
  type ContinuationStatement,
  type ContinuationStatementColumn,
  type ContinuationStatementTotalCheck,
} from "../field-format.js";

export const MAX_CONTINUATION_CELL_LINES = 4;

interface RenderContinuationOptions {
  maxPages?: number;
  existingPages?: number;
}

const US_LETTER_WIDTH = 612;
const US_LETTER_HEIGHT = 792;
const MARGIN_X = 44;
const CONTENT_WIDTH = US_LETTER_WIDTH - MARGIN_X * 2;
const TOP_Y = 748;
const BOTTOM_Y = 52;
const FONT_SIZE = 8.5;
const LINE_HEIGHT = 11;
const ROW_PADDING_Y = 4;
const CELL_PAD_X = 4;

const INK_PRIMARY = rgb(0.08, 0.08, 0.1);
const INK_SECONDARY = rgb(0.32, 0.34, 0.4);
const INK_ACCENT = rgb(0.12, 0.22, 0.45);
const BORDER_COLOR = rgb(0.75, 0.78, 0.84);
const HEADER_BG = rgb(0.92, 0.94, 0.98);
const TOTALS_BG = rgb(0.95, 0.96, 0.98);
const STRIPE_BG = rgb(0.98, 0.985, 0.995);

function drawCellLines(
  page: PDFPage,
  lines: readonly string[],
  x: number,
  width: number,
  topY: number,
  align: ContinuationColumnAlign,
  font: PDFFont,
  color: ReturnType<typeof rgb>,
): void {
  let y = topY;
  for (const line of lines) {
    if (line.length > 0) {
      const textWidth = font.widthOfTextAtSize(line, FONT_SIZE);
      const drawX = align === "right" ? Math.max(x + CELL_PAD_X, x + width - CELL_PAD_X - textWidth) : x + CELL_PAD_X;
      page.drawText(line, { x: drawX, y, size: FONT_SIZE, font, color });
    }
    y -= LINE_HEIGHT;
  }
}

function drawTableHeader(page: PDFPage, columns: readonly ContinuationStatementColumn[], startY: number, bold: PDFFont): number {
  const headerHeight = 20;
  page.drawRectangle({ x: MARGIN_X, y: startY - headerHeight + 5, width: CONTENT_WIDTH, height: headerHeight, color: HEADER_BG });
  let colX = MARGIN_X;
  for (const col of columns) {
    const label = truncatePdfTextToWidth(col.header, bold, FONT_SIZE, Math.max(8, col.width - CELL_PAD_X * 2));
    const align = col.align ?? "left";
    drawCellLines(page, [label], colX, col.width, startY - 8, align, bold, INK_ACCENT);
    colX += col.width;
  }
  const bottomY = startY - headerHeight + 5;
  page.drawLine({
    start: { x: MARGIN_X, y: bottomY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: bottomY },
    thickness: 0.75,
    color: BORDER_COLOR,
  });
  return bottomY - 12;
}

function startStatementPage(
  pdf: PDFDocument,
  statement: ContinuationStatement,
  continued: boolean,
  font: PDFFont,
  bold: PDFFont,
  existingPages: number,
  maxPages: number,
): { page: PDFPage; y: number } {
  const nextTotalPages = existingPages + pdf.getPageCount() + 1;
  if (nextTotalPages > maxPages) {
    throw new PdfPacketLimitError("packet_pages", nextTotalPages, maxPages);
  }
  const page = pdf.addPage([US_LETTER_WIDTH, US_LETTER_HEIGHT]);
  page.setMediaBox(0, 0, US_LETTER_WIDTH, US_LETTER_HEIGHT);
  page.setCropBox(0, 0, US_LETTER_WIDTH, US_LETTER_HEIGHT);

  let y = TOP_Y;
  const headingSuffix = continued ? " (continued)" : "";
  const title = `${statement.taxYear} ${statement.formTitle} - Continuation Statement${headingSuffix}`;
  for (const line of wrapPdfTextLines(title, bold, 13, CONTENT_WIDTH)) {
    page.drawText(line, { x: MARGIN_X, y, size: 13, font: bold, color: INK_PRIMARY });
    y -= 16;
  }

  for (const line of wrapPdfTextLines(statement.partLabel, bold, 10, CONTENT_WIDTH)) {
    page.drawText(line, { x: MARGIN_X, y, size: 10, font: bold, color: INK_ACCENT });
    y -= 13;
  }

  if (statement.subtitle) {
    for (const line of wrapPdfTextLines(statement.subtitle, font, 8.5, CONTENT_WIDTH)) {
      page.drawText(line, { x: MARGIN_X, y, size: 8.5, font, color: INK_SECONDARY });
      y -= 11;
    }
  }

  y -= 4;
  page.drawLine({ start: { x: MARGIN_X, y: y + 6 }, end: { x: MARGIN_X + CONTENT_WIDTH, y: y + 6 }, thickness: 1, color: BORDER_COLOR });
  y -= 6;
  y = drawTableHeader(page, statement.columns, y, bold);
  return { page, y };
}

function measureRowCells(
  cells: readonly string[],
  columns: readonly ContinuationStatementColumn[],
  font: PDFFont,
): { wrappedCells: string[][]; rowHeight: number } {
  let maxLines = 1;
  const wrappedCells = columns.map((col, idx) => {
    const raw = cells[idx] ?? "";
    const normalized = raw.replace(/\r\n|\r|\n/g, " ");
    const available = Math.max(8, col.width - CELL_PAD_X * 2);
    const lines = normalized.length > 0 ? wrapPdfTextLines(normalized, font, FONT_SIZE, available) : [""];
    let nonEmpty = lines.length > 0 ? lines : [""];
    if (nonEmpty.length > MAX_CONTINUATION_CELL_LINES) {
      const head = nonEmpty.slice(0, MAX_CONTINUATION_CELL_LINES - 1);
      const tail = nonEmpty.slice(MAX_CONTINUATION_CELL_LINES - 1).join(" ");
      nonEmpty = [...head, truncatePdfTextToWidth(tail, font, FONT_SIZE, available)];
    }
    if (nonEmpty.length > maxLines) maxLines = nonEmpty.length;
    return nonEmpty;
  });
  return { wrappedCells, rowHeight: maxLines * LINE_HEIGHT + ROW_PADDING_Y * 2 };
}

export async function renderContinuationStatements(
  statements: readonly ContinuationStatement[],
  options?: RenderContinuationOptions,
): Promise<PDFDocument> {
  const pdf = await createDeterministicPdfDocument(statements[0]?.taxYear ?? 2025);
  if (statements.length === 0) return pdf;
  const maxPages = options?.maxPages ?? MAX_PDF_PACKET_PAGES;
  const existingPages = options?.existingPages ?? 0;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  for (const statement of statements) {
    let { page, y } = startStatementPage(pdf, statement, false, font, bold, existingPages, maxPages);
    const statementPages: PDFPage[] = [page];

    for (const [rowIndex, row] of statement.rows.entries()) {
      const { wrappedCells, rowHeight } = measureRowCells(row, statement.columns, font);
      if (y - rowHeight < BOTTOM_Y) {
        const next = startStatementPage(pdf, statement, true, font, bold, existingPages, maxPages);
        page = next.page;
        y = next.y;
        statementPages.push(page);
      }

      const rectBottom = y - rowHeight + LINE_HEIGHT - ROW_PADDING_Y;
      if (rowIndex % 2 === 1) {
        page.drawRectangle({ x: MARGIN_X, y: rectBottom, width: CONTENT_WIDTH, height: rowHeight, color: STRIPE_BG });
      }

      let colX = MARGIN_X;
      for (const [colIdx, col] of statement.columns.entries()) {
        drawCellLines(page, wrappedCells[colIdx] ?? [""], colX, col.width, y, col.align ?? "left", font, INK_PRIMARY);
        colX += col.width;
      }

      page.drawLine({
        start: { x: MARGIN_X, y: rectBottom },
        end: { x: MARGIN_X + CONTENT_WIDTH, y: rectBottom },
        thickness: 0.35,
        color: BORDER_COLOR,
      });
      y -= rowHeight;
    }

    if (statement.totalsRow) {
      const { wrappedCells, rowHeight } = measureRowCells(statement.totalsRow, statement.columns, bold);
      if (y - rowHeight < BOTTOM_Y) {
        const next = startStatementPage(pdf, statement, true, font, bold, existingPages, maxPages);
        page = next.page;
        y = next.y;
        statementPages.push(page);
      }
      const rectBottom = y - rowHeight + LINE_HEIGHT - ROW_PADDING_Y;
      page.drawRectangle({ x: MARGIN_X, y: rectBottom, width: CONTENT_WIDTH, height: rowHeight, color: TOTALS_BG });
      page.drawLine({
        start: { x: MARGIN_X, y: rectBottom + rowHeight + 2 },
        end: { x: MARGIN_X + CONTENT_WIDTH, y: rectBottom + rowHeight + 2 },
        thickness: 0.9,
        color: INK_ACCENT,
      });
      let colX = MARGIN_X;
      for (const [colIdx, col] of statement.columns.entries()) {
        drawCellLines(page, wrappedCells[colIdx] ?? [""], colX, col.width, y - 2, col.align ?? "left", bold, INK_PRIMARY);
        colX += col.width;
      }
    }

    const totalPages = statementPages.length;
    statementPages.forEach((stmtPage, idx) => {
      const footerLeft = sanitizePdfText(`${statement.taxYear} ${statement.formTitle} - ${statement.partLabel}`, font);
      const footerRight = sanitizePdfText(`Page ${idx + 1} of ${totalPages}`, font);
      stmtPage.drawText(truncatePdfTextToWidth(footerLeft, font, 8, CONTENT_WIDTH - 90), {
        x: MARGIN_X,
        y: 28,
        size: 8,
        font,
        color: INK_SECONDARY,
      });
      const rightWidth = font.widthOfTextAtSize(footerRight, 8);
      stmtPage.drawText(footerRight, { x: MARGIN_X + CONTENT_WIDTH - rightWidth, y: 28, size: 8, font, color: INK_SECONDARY });
    });
  }

  return pdf;
}

export async function appendContinuationPages(
  targets: readonly PDFDocument[],
  statements: readonly ContinuationStatement[] | undefined,
  options?: RenderContinuationOptions,
): Promise<number> {
  if (!statements || statements.length === 0) return 0;
  const contDoc = await renderContinuationStatements(statements, options);
  const indices = contDoc.getPageIndices();
  for (const target of targets) {
    stampDeterministicPdfMetadata(target, statements[0]?.taxYear ?? 2025);
    const copied = await target.copyPages(contDoc, indices);
    for (const page of copied) target.addPage(page);
  }
  return indices.length;
}
