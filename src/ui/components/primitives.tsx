import { type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useRef } from "react";
import { AlertIcon, CheckIcon } from "./icons.js";

export { Field, fieldDescribedBy } from "./Field.js";
export { LiveAnnouncerProvider, useLiveAnnouncer } from "./LiveAnnouncer.js";
export { Badge, Button, FieldGroup, type FieldGroupProps } from "./ui-primitives.js";

export function Card({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={["card", className].filter(Boolean).join(" ")} {...props} />;
}

type AlertTone = "info" | "success" | "warning" | "danger";

export function Alert({ tone = "info", title, id, children }: { tone?: AlertTone; title?: string; id?: string; children: ReactNode }) {
  return (
    <div id={id} className={`alert alert-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <span className="alert-icon" aria-hidden="true">
        {tone === "success" ? <CheckIcon size={16} /> : <AlertIcon size={16} />}
      </span>
      <div className="alert-body">
        {title && <p className="alert-title">{title}</p>}
        {children}
      </div>
    </div>
  );
}

export { Dialog } from "./Dialog.js";

export interface TabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  panel: ReactNode;
  onPrefetch?: () => void;
}

interface TabsProps<T extends string = string> {
  idPrefix: string;
  label: string;
  items: readonly TabItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  listClassName?: string;
  panelClassName?: string;
  between?: ReactNode;
  unmountInactive?: boolean;
}

export function Tabs<T extends string = string>({
  idPrefix,
  label,
  items,
  activeId,
  onSelect,
  listClassName = "",
  panelClassName = "",
  between,
  unmountInactive = false,
}: TabsProps<T>) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (items.length === 0) return;
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = items.length - 1;
    if (nextIndex === -1) return;
    event.preventDefault();
    const target = items[nextIndex];
    if (!target) return;
    onSelect(target.id);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <>
      <div className={["tabs", listClassName].filter(Boolean).join(" ")} role="tablist" aria-label={label}>
        {items.map((item, index) => {
          const active = item.id === activeId;
          return (
            <button
              key={item.id}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`${idPrefix}-tab-${item.id}`}
              aria-selected={active}
              aria-controls={`${idPrefix}-panel-${item.id}`}
              tabIndex={active ? 0 : -1}
              className={active ? "active" : ""}
              onClick={() => onSelect(item.id)}
              onPointerEnter={item.onPrefetch}
              onFocus={item.onPrefetch}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {between}
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <div
            key={item.id}
            id={`${idPrefix}-panel-${item.id}`}
            role="tabpanel"
            aria-labelledby={`${idPrefix}-tab-${item.id}`}
            className={panelClassName || undefined}
            hidden={!active}
          >
            {!unmountInactive || active ? item.panel : null}
          </div>
        );
      })}
    </>
  );
}

interface DataTableColumn {
  key: string;
  label: ReactNode;
  className?: string;
}

interface DataTableProps {
  caption: string;
  captionHidden?: boolean;
  columns: readonly DataTableColumn[];
  colGroupSpan?: number;
  wrapRegionLabel?: string;
  tableClassName?: string;
  testId?: string;
  footer?: ReactNode;
  children: ReactNode;
}

export function DataTable({
  caption,
  captionHidden = true,
  columns,
  colGroupSpan,
  wrapRegionLabel,
  tableClassName,
  testId,
  footer,
  children,
}: DataTableProps) {
  const table = (
    <table className={tableClassName} data-testid={testId}>
      <caption className={captionHidden ? "visually-hidden" : undefined}>{caption}</caption>
      {colGroupSpan !== undefined && <colgroup span={colGroupSpan} />}
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col" className={column.className}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
      {footer && <tfoot>{footer}</tfoot>}
    </table>
  );
  if (wrapRegionLabel) {
    return (
      <section className="table-wrap" aria-label={wrapRegionLabel} tabIndex={0}>
        {table}
      </section>
    );
  }
  return <div className="table-wrap">{table}</div>;
}
