import { SOLD_ALIASES } from "../../parsers/broker-dialect-aliases.js";
import { columnsFor, PROCEEDS_HEADER_SET } from "../../parsers/broker-dialect-columns.js";
import { normalizeHeader } from "../../parsers/broker-dialect-headers.js";
import type { IngestDocument } from "../../pipeline/types.js";

export const FILED_RETURN_PDF_HINT =
  "If this is an already-filed 2025 or 2026 Form 1040 exported by TaxHarness as a filled AcroForm PDF, compare it directly with taxharness_second_opinion({ packetPdfPath }) plus your workspace or input; for other returns, triage pages with pdfPages and pass a typed packet.";

const ACQUISITION_HISTORY_HINT =
  "This file looks like purchase/acquisition history, not sales. Supply these purchases as capitalAcquisitions (id, broker, description, quantity, dateAcquired, costBasisCents) on the return input, then match them to sales with taxharness_fill_wallet_basis.";

const ACQUISITION_HEADER = /acqui|purchase|bought|buydate/;
const GENERIC_TIME_HEADERS = new Set(["datetime", "timestamp", "timestamputc"]);
const SALE_DATE_HEADERS = new Set(SOLD_ALIASES.filter((alias) => !GENERIC_TIME_HEADERS.has(alias)));
const HEADER_SCAN_LINES = 20;
const HEADER_SCAN_BYTES = 16_384;

function isAcquisitionHeader(line: string): boolean {
  const cells = line.split(/[,;\t]/).map((cell) => cell.replaceAll('"', "").trim());
  const headers = cells.map(normalizeHeader);
  const columns = columnsFor(cells);
  if (headers.some((header) => SALE_DATE_HEADERS.has(header) || PROCEEDS_HEADER_SET.has(header))) return false;
  return headers.some((header) => ACQUISITION_HEADER.test(header)) && (columns.quantity >= 0 || columns.basis >= 0);
}

export function looksLikeAcquisitionHistory(doc: IngestDocument): boolean {
  if (doc.mimeType !== "text/csv") return false;
  const head = typeof doc.content === "string" ? doc.content : new TextDecoder().decode(doc.content.subarray(0, HEADER_SCAN_BYTES));
  return head.slice(0, HEADER_SCAN_BYTES).split(/\r?\n/, HEADER_SCAN_LINES).some(isAcquisitionHeader);
}

export function withAcquisitionHint(message: string, applies: boolean): string {
  return applies && message.includes("missing required columns") ? `${message}. ${ACQUISITION_HISTORY_HINT}` : message;
}
