import { useSyncExternalStore } from "react";
import { type FiledPacket, type FiledPacketDraft, FiledPacketSchema, type SecondOpinionReport } from "../../tax/index.js";

type AmendReason = "income" | "deductions" | "credits" | "payments" | "other";

interface AmendmentBaselineLine {
  form: string;
  line: string;
  state?: string | undefined;
  filedCents: number;
  workspaceCents: number | null;
}

export interface AmendmentDraft {
  id: number;
  taxYear: number;
  paidCents?: number;
  overpaymentCents?: number;
  reason?: AmendReason;
  originalInputJson?: string;
  baselineLines: AmendmentBaselineLine[];
}

const INCOME_FORMS = new Set(["Schedule 1", "Schedule B", "Schedule C", "Schedule D", "Schedule E", "Form 8949"]);
const INCOME_1040 = /^(?:1[a-z]?|2[ab]|3[ab]|4[ab]|5[ab]|6[ab]|7a?|8|9|10|11a?)$/;
const DEDUCTION_1040 = /^(?:12[a-e]?|13[ab]?|14|15)$/;
const CREDIT_1040 = /^(?:19|20|21|27[a-c]?|28|29|31)$/;
const PAYMENT_1040 = /^(?:25[a-d]|26|32|33)$/;

function categoryOf(form: string, line: string | null): AmendReason {
  if (INCOME_FORMS.has(form)) return "income";
  if (form === "Schedule A") return "deductions";
  if (form === "Schedule 3") return "credits";
  if (form !== "Form 1040" || line === null) return "other";
  if (INCOME_1040.test(line)) return "income";
  if (DEDUCTION_1040.test(line)) return "deductions";
  if (CREDIT_1040.test(line)) return "credits";
  if (PAYMENT_1040.test(line)) return "payments";
  return "other";
}

function actionableRows(report: SecondOpinionReport) {
  return report.rows.filter(
    (row) => row.status !== "match" && row.status !== "not_compared" && row.deltaCents !== null && row.deltaCents !== 0,
  );
}

let nextId = 1;

export function amendmentDraftFromSecondOpinion(report: SecondOpinionReport, packet: FiledPacket): AmendmentDraft | null {
  const rows = actionableRows(report);
  if (!rows.length || report.filedTaxYear !== report.taxYear) return null;
  const filed = (line: string) => {
    const matches = packet.lines.filter((row) => row.form === "Form 1040" && row.line === line);
    return matches.length === 1 ? matches[0]?.amountCents : undefined;
  };
  const paid = filed("37");
  const overpaid = filed("34");
  const categories = new Set(rows.map((row) => categoryOf(row.form, row.line)));
  const [only] = categories;
  return {
    id: nextId++,
    taxYear: report.taxYear,
    ...(paid !== undefined && paid >= 0 && { paidCents: paid }),
    ...(overpaid !== undefined && overpaid >= 0 && { overpaymentCents: overpaid }),
    reason: categories.size === 1 && only ? only : "other",
    ...(packet.input && packet.inputsConfirmed && { originalInputJson: JSON.stringify(packet.input) }),
    baselineLines: rows.map((row) => ({
      form: row.form,
      line: row.line ?? "",
      ...(row.state && { state: row.state }),
      filedCents: row.filedCents,
      workspaceCents: row.workspaceCents,
    })),
  };
}

export function packetFromConfirmedDraft(draft: FiledPacketDraft): FiledPacket | null {
  if (!draft.confirmed || !draft.lines.length || draft.taxYear === undefined) return null;
  const parsed = FiledPacketSchema.safeParse({ taxYear: draft.taxYear, lines: draft.lines });
  return parsed.success ? parsed.data : null;
}

export function parseSignedDollarsToCents(raw: string): number | null {
  const text = raw.trim().replace(/[$,\s]/g, "");
  const match = /^(-)?(\d{1,13})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] && cents ? -cents : cents;
}

export function centsToDollarText(cents: number): string {
  const negative = cents < 0;
  const magnitude = Math.abs(cents);
  return `${negative ? "-" : ""}${Math.floor(magnitude / 100)}.${String(magnitude % 100).padStart(2, "0")}`;
}

let handed: AmendmentDraft | null = null;
const listeners = new Set<() => void>();

export function publishAmendmentDraft(draft: AmendmentDraft | null): void {
  handed = draft;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAmendmentHandoff(): AmendmentDraft | null {
  return useSyncExternalStore(
    subscribe,
    () => handed,
    () => null,
  );
}
