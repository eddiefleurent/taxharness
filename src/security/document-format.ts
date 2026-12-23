export const DOCUMENT_TYPES = {
  pdf: "application/pdf",
  csv: "text/csv",
  txf: "application/x-txf",
  zip: "application/zip",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;

export type IngestMimeType = (typeof DOCUMENT_TYPES)[keyof typeof DOCUMENT_TYPES];

export function documentMimeType(filename: string): IngestMimeType | undefined {
  const extension = /\.([^./]+)$/.exec(filename.toLowerCase())?.[1] ?? "";
  const entry = Object.entries(DOCUMENT_TYPES).find(([key]) => key === extension);
  return entry?.[1];
}

export const PAGE_BREAK_PATTERN = String.raw`\f|(?:\r?\n){2}---[ \t]*(?:Page[ \t]*\d+[ \t]*)?---(?:\r?\n){2,}`;
