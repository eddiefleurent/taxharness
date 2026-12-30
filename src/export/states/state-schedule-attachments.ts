import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { otherStateCreditCentsOf, stateLineCents } from "./state-field-map-kit.js";

const MA_SCHEDULE_HC_REQUIRED = {
  code: "MA_SCHEDULE_HC_REQUIRED",
  message: "Complete and attach Massachusetts Schedule HC (Health Care Information) with Form 1.",
} as const;

export const maScheduleHcWarning = (): string => `${MA_SCHEDULE_HC_REQUIRED.code}: ${MA_SCHEDULE_HC_REQUIRED.message}`;

export function md502SuCodes(s: StateReturnResult): string[] {
  return s.lines.flatMap((row) => (row.line.startsWith("502SU ") && row.amountCents > 0 ? [row.line.slice("502SU ".length)] : []));
}

export function coSubtractionsCents(s: StateReturnResult): number {
  return (
    stateLineCents(s, "PN 11") ??
    sumSafeCents(["2", "DR 0104AD 1", "2a", "DR 0104AD 4/6", "DR 0104AD 11", "DR 0104AD 12"].map((line) => stateLineCents(s, line) ?? 0))
  );
}

export function mnRefundableCreditsCents(s: StateReturnResult): number {
  const line = (n: string): number | undefined => stateLineCents(s, n);
  const taxCents = sumSafeCents([line("M1NR 32") ?? line("10") ?? line("7") ?? 0, line("M1MT") ?? 0, line("M1NI 12") ?? line("8") ?? 0]);
  const afterNonrefundableCents = Math.max(0, sumSafeCents([taxCents, -(line("M1MA") ?? 0), -otherStateCreditCentsOf(s)]));
  return sumSafeCents([Math.max(0, sumSafeCents([afterNonrefundableCents, -s.totalTaxCents])), s.refundableCreditsCents ?? 0]);
}

export function stateScheduleAttachments(
  s: StateReturnResult,
  input: TaxReturnInputDraft | undefined,
): { code: string; message: string }[] {
  const items = [];
  if (s.code === "MA" && s.formName === "Form 1")
    items.push({ code: MA_SCHEDULE_HC_REQUIRED.code, message: MA_SCHEDULE_HC_REQUIRED.message });
  if (s.code === "MD") {
    if (md502SuCodes(s).length > 0)
      items.push({ code: "MD_FORM_502SU_REQUIRED", message: "Complete and attach Form 502SU for Form 502 line 13 subtractions." });
    if (s.amountOwedCents > 0)
      items.push({
        code: "MD_FORM_PV_REQUIRED",
        message: "Complete Form PV payment voucher and enclose it with your check or money order for the Maryland balance due.",
      });
  }
  if (s.code === "CO" && coSubtractionsCents(s) > 0)
    items.push({ code: "CO_DR_0104AD_REQUIRED", message: "Complete and attach DR 0104AD for DR 0104 line 11 subtractions." });
  if (s.code === "MN" && mnRefundableCreditsCents(s) > 0)
    items.push({
      code: "MN_SCHEDULE_M1REF_REQUIRED",
      message: "Complete and attach Schedule M1REF for Form M1 line 22 refundable credits.",
    });
  if (s.code === "GA" && (stateLineCents(s, "20") ?? 0) > 0)
    items.push({ code: "GA_FORM_IND_CR_REQUIRED", message: "Complete and attach Form IND-CR for Form 500 line 20 credits." });
  if (s.code === "IL") {
    if ((stateLineCents(s, "16") ?? 0) > 0)
      items.push({ code: "IL_SCHEDULE_ICR_REQUIRED", message: "Complete and attach Schedule ICR for IL-1040 line 16." });
    if ((stateLineCents(s, "17") ?? 0) > 0)
      items.push({ code: "IL_SCHEDULE_1299_C_REQUIRED", message: "Complete and attach Schedule 1299-C for IL-1040 line 17." });
    if (s.withholdingCents > 0)
      items.push({ code: "IL_SCHEDULE_IL_WIT_REQUIRED", message: "Complete and attach Schedule IL-WIT for IL-1040 line 25." });
  }
  if (
    s.code === "PA" &&
    ((input?.scheduleEProperties?.length ?? 0) > 0 ||
      (input?.scheduleEOrdinaryIncomeCents ?? 0) !== 0 ||
      (stateLineCents(s, "6-E") ?? 0) !== 0)
  )
    items.push({
      code: "PA_SCHEDULE_E_REQUIRED",
      message: "Attach PA Schedule E or an eligible adjusted federal Schedule E for PA-40 line 6.",
    });
  return items;
}
