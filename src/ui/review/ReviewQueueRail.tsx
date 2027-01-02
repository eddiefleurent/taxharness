import type { ComponentProps } from "react";
import { Button } from "../components/primitives.js";
import { PdfSourceLink } from "../shared/PdfSourceLink.js";
import type { ConfirmedWarningItem, ReviewQueueItem } from "./review-queue.js";

export function ReviewQueueRail({
  id,
  items,
  confirmedWarnings = [],
  activeIndex,
  pdfs,
  onSelect,
  onPrevious,
  onNext,
  onConfirmFinding,
  onConfirmWarning,
  onUnconfirmWarning,
  onConfirmW2Owner,
  onCorrectSpouseOwners,
  onSwitchToWholeDollars,
}: {
  id?: string;
  items: readonly ReviewQueueItem[];
  confirmedWarnings?: readonly ConfirmedWarningItem[];
  activeIndex: number;
  pdfs?: ComponentProps<typeof PdfSourceLink>["pdfs"];
  onSelect: (index: number) => void;
  onPrevious: () => void;
  onNext: () => void;
  onConfirmFinding: (key: string, context: string) => void;
  onConfirmWarning?: (code: string) => void;
  onUnconfirmWarning?: (code: string) => void;
  onConfirmW2Owner: (w2Index: number, owner: "primary" | "spouse") => void;
  onCorrectSpouseOwners?: () => void;
  onSwitchToWholeDollars?: () => void;
}) {
  if (items.length === 0 && confirmedWarnings.length === 0) return null;

  const clampedIndex = items.length > 0 ? Math.min(Math.max(activeIndex, 0), items.length - 1) : 0;

  return (
    <aside id={id} className="review-queue-rail" aria-label="Review queue" data-testid="review-queue-rail">
      <div className="review-queue-rail-head">
        <h3 className="review-queue-rail-title" aria-live="polite" aria-atomic="true">
          {items.length > 0 ? `Review Queue · ${clampedIndex + 1} of ${items.length}` : "Review Queue · All clear"}
        </h3>
        {items.length > 0 && (
          <nav className="review-queue-rail-nav" aria-label="Review queue navigation">
            <Button
              variant="outline"
              size="sm"
              disabled={items.length <= 1}
              data-testid="review-queue-prev"
              aria-label="Previous review item"
              onClick={onPrevious}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={items.length <= 1}
              data-testid="review-queue-next"
              aria-label="Next review item"
              onClick={onNext}
            >
              Next
            </Button>
          </nav>
        )}
      </div>

      {items.length > 0 && (
        <ul className="review-queue-list" aria-label="Review items">
          {items.map((item, index) => {
            const isActive = index === clampedIndex;
            const itemClass = `review-queue-item is-${item.category}${isActive ? " is-active" : ""}`;
            const itemLabel = `${item.scope ? `${item.scope}: ` : ""}${item.message}`;
            const findingKey = item.findingKey;
            const findingContext = item.findingContext;
            const confirmWarningCode = item.confirmWarningCode;
            const confirmLabel = item.confirmLabel ?? "Confirm as accurate";
            const ownerConfirmW2Index = item.ownerConfirmW2Index;
            const hasWarningConfirm = Boolean(item.confirmable && confirmWarningCode && onConfirmWarning);
            const hasFindingConfirm = Boolean(item.confirmable && findingKey && findingContext);
            return (
              <li
                key={item.id}
                className={itemClass}
                aria-current={isActive ? "true" : undefined}
                data-queue-category={item.category}
                data-notice-code={item.code}
              >
                <div className="review-queue-item-head">
                  <span className={`review-queue-tag is-${item.category}`}>{item.severityLabel}</span>
                  {item.scope && <span className="review-queue-scope">{item.scope}</span>}
                  {item.anchor && (
                    <button
                      type="button"
                      className={`review-queue-fix is-${item.category}`}
                      data-testid={`review-queue-fix-${index}`}
                      aria-label={`Fix field: ${itemLabel}`}
                      onClick={() => onSelect(index)}
                    >
                      Fix field
                    </button>
                  )}
                </div>
                <p className="review-queue-item-msg">{item.message}</p>
                {(item.sources?.length ||
                  hasFindingConfirm ||
                  hasWarningConfirm ||
                  item.ownerConfirmW2Index !== undefined ||
                  (item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN" && onCorrectSpouseOwners) ||
                  item.manualStepCode ||
                  (item.code === "CENTS_ESTIMATE" && onSwitchToWholeDollars)) && (
                  <div className="review-queue-item-actions">
                    {item.sources?.map((source) => (
                      <PdfSourceLink key={`${source.uploadIndex}-${source.physicalPage ?? "none"}`} source={source} pdfs={pdfs} />
                    ))}
                    {hasWarningConfirm && confirmWarningCode && onConfirmWarning && (
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid={`review-queue-confirm-${confirmWarningCode}`}
                        aria-label={`${confirmLabel}: ${itemLabel}`}
                        onClick={() => onConfirmWarning(confirmWarningCode)}
                      >
                        {confirmLabel}
                      </Button>
                    )}
                    {hasFindingConfirm && findingKey && findingContext && (
                      <button
                        type="button"
                        className="review-queue-inline-action"
                        aria-label={`Mark checked: ${itemLabel}`}
                        onClick={() => onConfirmFinding(findingKey, findingContext)}
                      >
                        Mark checked
                      </button>
                    )}
                    {ownerConfirmW2Index !== undefined && (
                      <div className="review-queue-owner-actions">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Confirm as primary: ${itemLabel}`}
                          onClick={() => onConfirmW2Owner(ownerConfirmW2Index, "primary")}
                        >
                          Confirm as primary
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Confirm as spouse: ${itemLabel}`}
                          onClick={() => onConfirmW2Owner(ownerConfirmW2Index, "spouse")}
                        >
                          Confirm as spouse
                        </Button>
                      </div>
                    )}
                    {item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN" && onCorrectSpouseOwners && (
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid="review-queue-correct-spouse-owners"
                        aria-label={`Correct spouse owners to primary: ${itemLabel}`}
                        onClick={onCorrectSpouseOwners}
                      >
                        Correct spouse owners to primary
                      </Button>
                    )}
                    {item.code === "CENTS_ESTIMATE" && onSwitchToWholeDollars && (
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid="review-queue-switch-whole-dollars"
                        aria-label={`Switch to Whole dollars: ${itemLabel}`}
                        onClick={onSwitchToWholeDollars}
                      >
                        Switch to Whole dollars
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {confirmedWarnings.length > 0 && (
        <details open className="review-queue-confirmed" data-testid="confirmed-warnings-section">
          <summary className="review-queue-confirmed-summary">Confirmed warnings ({confirmedWarnings.length})</summary>
          <ul className="review-queue-confirmed-list" aria-label="Confirmed warnings">
            {confirmedWarnings.map((entry) => (
              <li key={entry.code} className="review-queue-confirmed-item" data-confirmed-code={entry.code}>
                <span className="review-queue-confirmed-label">{entry.label}</span>
                {onUnconfirmWarning && entry.canUnconfirm !== false && (
                  <button
                    type="button"
                    className="review-queue-unconfirm"
                    data-testid={`review-queue-unconfirm-${entry.code}`}
                    aria-label={`Unconfirm: ${entry.label}`}
                    onClick={() => onUnconfirmWarning(entry.code)}
                  >
                    Unconfirm
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  );
}
