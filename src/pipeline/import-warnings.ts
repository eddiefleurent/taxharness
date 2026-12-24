import type { IngestPipelineResult } from "./types.js";

const MAX_IMPORT_WARNINGS = 500;
const MAX_IMPORT_WARNING_LENGTH = 500;
const OVERFLOW_WARNING_PREFIX = "Additional import warnings were omitted (limit ";

export function pushImportWarning(
  importWarnings: IngestPipelineResult["importWarnings"] | undefined,
  filename: string,
  message: string,
): void {
  if (!importWarnings) return;
  const bounded = message.length > MAX_IMPORT_WARNING_LENGTH ? `${message.slice(0, MAX_IMPORT_WARNING_LENGTH - 3)}...` : message;
  if (importWarnings.length < MAX_IMPORT_WARNINGS) {
    importWarnings.push({ filename, message: bounded });
    return;
  }
  const last = importWarnings[MAX_IMPORT_WARNINGS - 1];
  if (!last?.message.startsWith(OVERFLOW_WARNING_PREFIX)) {
    importWarnings[MAX_IMPORT_WARNINGS - 1] = { filename, message: `${OVERFLOW_WARNING_PREFIX}${MAX_IMPORT_WARNINGS} reached).` };
  }
}
