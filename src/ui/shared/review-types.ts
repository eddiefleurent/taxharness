import type { UnreadPage } from "../../tax/core/schemas.js";

export interface CaseAuditAction {
  unreadPages?: UnreadPage[];
  confirmedW2Ids?: string[];
}
