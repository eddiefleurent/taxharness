const STRUCTURED_DOC_EXT = /\.(?:csv|txf|xlsx?|json)$/i;
const ZIP_EXT = /\.zip$/i;

export function isStructuredFileName(filename: string): boolean {
  return STRUCTURED_DOC_EXT.test(filename.trim());
}

export function isZipFileName(filename: string): boolean {
  return ZIP_EXT.test(filename.trim());
}

function isLocalIngestFileName(filename: string): boolean {
  return isStructuredFileName(filename) || isZipFileName(filename);
}

export function hasLocalIngestCandidateBatch(files: readonly File[]): boolean {
  return files.length > 0 && files.every((file) => isLocalIngestFileName(file.name));
}
