import { isStructuredFileName } from "./local-ingest-files.js";

export type IngestMode = "append" | "fresh";

export interface CarryforwardUploadStatus {
  kind: "success" | "error";
  message: string;
  warnings?: string[];
}

export function isDeterministicOnlyBatch(files: readonly File[]): boolean {
  return files.length > 0 && files.every((file) => isStructuredFileName(file.name));
}
