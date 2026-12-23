import {
  SUPPORTING_FORM_KEYS,
  type SupportingFormPlan,
  type SupportingTemplates,
  supportingTemplateKey,
} from "../federal/supporting-forms.js";

export const MAX_SUPPORTING_FORM_PDF_COPIES = 40;
export const MAX_PDF_PACKET_PAGES = 150;

export type PdfPacketLimitKind = "supporting_copies" | "packet_pages";

export class PdfPacketLimitError extends Error {
  readonly kind: PdfPacketLimitKind;
  readonly count: number;
  readonly limit: number;

  constructor(kind: PdfPacketLimitKind, count: number, limit: number) {
    const subject = kind === "supporting_copies" ? "supporting form copies" : "PDF pages";
    super(`PDF filing packet requires ${count} ${subject} (limit ${limit}). Export TXF or the transfer sheet instead.`);
    this.name = "PdfPacketLimitError";
    this.kind = kind;
    this.count = count;
    this.limit = limit;
  }

  toPayload(): { error: "pdf_packet_limit_exceeded"; kind: PdfPacketLimitKind; count: number; limit: number; message: string } {
    return { error: "pdf_packet_limit_exceeded", kind: this.kind, count: this.count, limit: this.limit, message: this.message };
  }
}

function countPlannedSupportingCopies(plan: SupportingFormPlan, templates: SupportingTemplates): number {
  let copies = 0;
  for (const key of SUPPORTING_FORM_KEYS) {
    const entry = plan.attach.find((form) => form.key === key);
    const template = templates[key] ?? templates[supportingTemplateKey(key)];
    if (!entry || !template) continue;
    copies += 1 + (entry.values.extraCopies?.length ?? 0);
  }
  return copies;
}

export function assertMergedPageLimit(pageCount: number): void {
  if (pageCount > MAX_PDF_PACKET_PAGES) {
    throw new PdfPacketLimitError("packet_pages", pageCount, MAX_PDF_PACKET_PAGES);
  }
}

export function assertPacketBudget(plan: SupportingFormPlan, templates: SupportingTemplates): void {
  const supportingCopies = countPlannedSupportingCopies(plan, templates);
  if (supportingCopies > MAX_SUPPORTING_FORM_PDF_COPIES) {
    throw new PdfPacketLimitError("supporting_copies", supportingCopies, MAX_SUPPORTING_FORM_PDF_COPIES);
  }
}
