import { type ReactNode, useState } from "react";
import { Button } from "./primitives.js";

export const FACT_PAGE_SIZE = 50;

export function PaginatedFactList<T>({
  items,
  getKey,
  renderItem,
  className,
  dataSection,
  pageSize = FACT_PAGE_SIZE,
}: {
  items: readonly T[];
  getKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  className?: string;
  dataSection?: string;
  pageSize?: number;
}) {
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const [trackedItems, setTrackedItems] = useState(items);
  if (trackedItems !== items) {
    setTrackedItems(items);
    setVisibleCount(pageSize);
  }

  const shownCount = Math.min(visibleCount, items.length);
  const visible = items.length > pageSize ? items.slice(0, shownCount) : items;
  const remaining = items.length - shownCount;

  return (
    <>
      <ul className={className} data-section={dataSection}>
        {visible.map((item) => (
          <li key={getKey(item)}>{renderItem(item)}</li>
        ))}
      </ul>
      {items.length > pageSize && (
        <div className="provenance-pagination">
          <span className="provenance-pagination-count" data-testid="fact-pagination-count">
            Showing {shownCount.toLocaleString()} of {items.length.toLocaleString()} facts
          </span>
          {remaining > 0 && (
            <Button variant="outline" size="sm" onClick={() => setVisibleCount((current) => Math.min(items.length, current + pageSize))}>
              Show more ({remaining.toLocaleString()} remaining)
            </Button>
          )}
        </div>
      )}
    </>
  );
}
