export * from "./extracted.js";
export * from "./extracted-1098.js";
export * from "./extracted-tech-investor.js";

export { diffNativePages } from "./native-pdf/native-pdf-diff.js";
export { COUNT_DISPUTE_SHAPES, type CountDisputeShape, sanitizeDisputeKeys } from "./native-pdf/native-pdf-dispute-shape.js";
export { TAX_BEARING_PAGE_KINDS } from "./native-pdf/native-pdf-kind-dispute.js";
export { accountOf, normalizePayerName } from "./native-pdf/native-pdf-lock.js";
export * from "./native-pdf/native-pdf-money.js";
export { FORM_TYPE_LABELS, promoteRecordPageKind } from "./native-pdf/native-pdf-page-kind.js";
export * from "./native-pdf/native-pdf-schema.js";
export * from "./native-pdf/native-pdf-verifier.js";
export { UNTRUSTED_DOC_CLOSE, UNTRUSTED_DOC_OPEN, wrapUntrustedDocument } from "./untrusted.js";

import { normalizePageToCents } from "./native-pdf/native-pdf-money.js";
import { NativePageExtractionSchema } from "./native-pdf/native-pdf-schema.js";
export function parseNativeTranscription(text: string) {
  const wire = NativePageExtractionSchema.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")));
  const normalized = normalizePageToCents(wire);
  const issues = normalized.issues.map((issue) => ({ path: issue.path, code: issue.reason }));
  if (issues.length > 0) throw Object.assign(new Error("Invalid printed amount"), { name: "ZodError", issues });
  return { wire, page: normalized.page };
}
