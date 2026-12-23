import type { FilingReadiness } from "../../tax/index.js";
import type { ReviewQueueItem } from "./review-queue.js";

type NextActionKind = "blocking" | "import" | "review" | "ready";
type NextActionStatus = "Draft" | "Review" | "Ready";

export interface NextAction {
  kind: NextActionKind;
  statusLabel: NextActionStatus;
  headline: string;
  ctaLabel: string;
  count: number;
}

interface DeriveNextActionInput {
  queueItems: readonly ReviewQueueItem[];
  readiness: FilingReadiness | null;
  queuedFileCount: number;
  clueCount: number;
}

export function deriveNextAction({ queueItems, readiness, queuedFileCount, clueCount }: DeriveNextActionInput): NextAction {
  const blockingItems = queueItems.filter((item) => item.category === "blocking");
  const isDraft = readiness?.status === "draft";

  if (blockingItems.length > 0 || isDraft) {
    const count = blockingItems.length > 0 ? blockingItems.length : Math.max(readiness?.reasons.length ?? 0, 1);
    const headline =
      blockingItems.length === 1
        ? (blockingItems[0]?.message ?? "Fix 1 blocking item before filing")
        : blockingItems.length > 1
          ? `Fix ${blockingItems.length} blocking items before filing`
          : (readiness?.reasons[0]?.message ?? "Review remaining items before filing");
    return { kind: "blocking", statusLabel: "Draft", headline, ctaLabel: "Fix now", count };
  }

  if (queuedFileCount > 0) {
    return {
      kind: "import",
      statusLabel: "Review",
      headline: `${queuedFileCount} ${queuedFileCount === 1 ? "document" : "documents"} ready to read`,
      ctaLabel: "Import",
      count: queuedFileCount,
    };
  }

  const advisoryCount = queueItems.length;
  if (clueCount > 0 || advisoryCount > 0) {
    const total = advisoryCount + clueCount;
    const headline =
      advisoryCount > 0 && clueCount > 0
        ? `${total} items to review (${advisoryCount} ${advisoryCount === 1 ? "notice" : "notices"}, ${clueCount} ${clueCount === 1 ? "clue" : "clues"})`
        : advisoryCount > 0
          ? `${advisoryCount} ${advisoryCount === 1 ? "notice" : "notices"} to review`
          : `${clueCount} possible missing ${clueCount === 1 ? "document" : "documents"}`;
    return { kind: "review", statusLabel: "Review", headline, ctaLabel: "Review", count: total };
  }

  return {
    kind: "ready",
    statusLabel: "Ready",
    headline: "Ready — compare numbers with your filer or export your packet",
    ctaLabel: "Open transfer sheet",
    count: 0,
  };
}
