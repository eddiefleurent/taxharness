import { useEffect, useState } from "react";
import type { FilingReadiness } from "../../tax/index.js";
import { Button } from "../components/primitives.js";
import { REVIEW_JUMP_MISSED_EVENT, REVIEW_JUMP_SUCCEEDED_EVENT } from "../shared/review-targets.js";
import { deriveNextAction, type NextAction } from "./next-action.js";
import type { ReviewQueueItem } from "./review-queue.js";

interface NextActionBarProps {
  queueItems: readonly ReviewQueueItem[];
  confirmedCount?: number;
  readiness: FilingReadiness | null;
  queuedFileCount: number;
  clueCount: number;
  isReviewTab: boolean;
  railOpen: boolean;
  railId?: string;
  onAction: (action: NextAction) => void;
  onToggleGuidedReview: () => void;
  onConfirmWarning?: (code: string) => void;
  onSwitchToWholeDollars?: () => void;
}

export function NextActionBar({
  queueItems,
  confirmedCount = 0,
  readiness,
  queuedFileCount,
  clueCount,
  isReviewTab,
  railOpen,
  railId,
  onAction,
  onToggleGuidedReview,
  onConfirmWarning,
  onSwitchToWholeDollars,
}: NextActionBarProps) {
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);

  useEffect(() => {
    function onMissed() {
      setJumpNotice(
        "This item has no quick-edit field. Fix it in the JSON inspector on the Review tab or through your MCP client; it stays in the queue.",
      );
    }
    function onSucceeded() {
      setJumpNotice(null);
    }
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, onMissed);
    window.addEventListener(REVIEW_JUMP_SUCCEEDED_EVENT, onSucceeded);
    return () => {
      window.removeEventListener(REVIEW_JUMP_MISSED_EVENT, onMissed);
      window.removeEventListener(REVIEW_JUMP_SUCCEEDED_EVENT, onSucceeded);
    };
  }, []);

  useEffect(() => {
    if (!isReviewTab) setJumpNotice(null);
  }, [isReviewTab]);

  const action = deriveNextAction({ queueItems, readiness, queuedFileCount, clueCount });
  const guidedOpen = isReviewTab && railOpen;
  const reasons = readiness?.reasons ?? [];
  const centsBlocked =
    reasons.some((reason) => reason.code === "CENTS_ESTIMATE") || queueItems.some((item) => item.code === "CENTS_ESTIMATE");

  return (
    <section className={`next-action-bar is-${action.kind}`} aria-label="Next action" data-testid="next-action-bar">
      <div className="next-action-bar-main">
        <span className={`next-action-badge is-${action.kind}`} data-testid="next-action-badge">
          {action.statusLabel}
        </span>
        <p className="next-action-headline" role="status" aria-live="polite" data-testid="next-action-headline">
          {action.headline}
        </p>
      </div>
      <div className="next-action-bar-actions">
        {reasons.length > 0 && (
          <details className="readiness-details" data-testid="next-action-details">
            <summary>Details</summary>
            <div className="readiness-details-body">
              {reasons.map((reason) => {
                const confirmLabel = reason.confirmLabel ?? "Confirm as accurate";
                return (
                  <div key={reason.code + reason.message} className="readiness-details-reason">
                    <p>{reason.message}</p>
                    {reason.confirmable && onConfirmWarning && (
                      <Button
                        variant="outline"
                        size="sm"
                        data-testid={`next-action-confirm-${reason.code}`}
                        aria-label={`${confirmLabel}: ${reason.message}`}
                        onClick={() => onConfirmWarning(reason.code)}
                      >
                        {confirmLabel}
                      </Button>
                    )}
                  </div>
                );
              })}
              <p>Exports unlock once blocking items are resolved in 2. Review.</p>
            </div>
          </details>
        )}
        {centsBlocked && onSwitchToWholeDollars && (
          <Button variant="secondary" size="sm" data-testid="switch-to-whole-dollars" onClick={onSwitchToWholeDollars}>
            Switch to Whole dollars
          </Button>
        )}
        {(queueItems.length > 0 || confirmedCount > 0) && (
          <Button
            variant={guidedOpen ? "primary" : "secondary"}
            size="sm"
            data-testid="review-queue-toggle"
            aria-expanded={guidedOpen}
            aria-controls={guidedOpen && railId ? railId : undefined}
            onClick={onToggleGuidedReview}
          >
            {guidedOpen ? "Guided review open" : "Start guided review"}
          </Button>
        )}
        <Button variant="primary" size="sm" data-testid="next-action-cta" onClick={() => onAction(action)}>
          {action.ctaLabel}
        </Button>
      </div>
      {jumpNotice && (
        <div className="review-queue-jump-status" role="alert" data-testid="review-queue-jump-status">
          <span>{jumpNotice}</span>
          <Button
            variant="ghost"
            size="sm"
            data-testid="review-queue-jump-dismiss"
            aria-label="Dismiss jump notice"
            onClick={() => setJumpNotice(null)}
          >
            Dismiss
          </Button>
        </div>
      )}
    </section>
  );
}
