export const UNTRUSTED_DOC_OPEN = "<untrusted_document>";
export const UNTRUSTED_DOC_CLOSE = "</untrusted_document>";

const UNTRUSTED_TAG_RE = /<\s*\/?\s*untrusted_document\b[^>]*>?/gi;

export function wrapUntrustedDocument(text: string): string {
  const safe = text.replace(UNTRUSTED_TAG_RE, (m) => m.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
  return `${UNTRUSTED_DOC_OPEN}\n${safe}\n${UNTRUSTED_DOC_CLOSE}`;
}

export function isFields(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
