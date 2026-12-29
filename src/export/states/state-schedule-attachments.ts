import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { stateLineCents } from "./state-field-map-kit.js";

export function stateScheduleAttachments(
  s: StateReturnResult,
  input: TaxReturnInputDraft | undefined,
): { code: string; message: string }[] {
  const items = [];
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
      (stateLineCents(s, "6") ?? 0) !== 0 ||
      (stateLineCents(s, "6-E") ?? 0) !== 0)
  )
    items.push({
      code: "PA_SCHEDULE_E_REQUIRED",
      message: "Attach PA Schedule E or an eligible adjusted federal Schedule E for PA-40 line 6.",
    });
  return items;
}
