import type { ReactNode } from "react";
import { formatCents } from "../shared/format-cents.js";
import type { Owner } from "./editor-patch.js";
import { MoneyInput } from "./ReviewInputs.js";
import { SelectField } from "./ReviewSelect.js";
import "./editor-kit.css";

export type MoneySpec<F extends string> = readonly (readonly [F, string])[];

export interface ImpactRow {
  key: string;
  label: string;
  cents: number;
}

export function ImpactTiles({ rows, testId, announce }: { rows: readonly ImpactRow[]; testId: string; announce: string }) {
  return (
    <>
      <dl className="editor-tiles" data-testid={testId}>
        {rows.map((row) => (
          <div key={row.key} data-testid={`${testId}-${row.key}`} data-cents={row.cents}>
            <dt>{row.label}</dt>
            <dd>{formatCents(row.cents)}</dd>
          </div>
        ))}
      </dl>
      <p className="visually-hidden" aria-live="polite">
        {announce}
      </p>
    </>
  );
}

export function keyedRows<T>(items: readonly T[], prefix: string, idOf?: (item: T) => string | undefined) {
  return items.map((item, index) => ({ item, index, key: idOf?.(item) ?? `${prefix}-${index}` }));
}

export function announceRows(rows: readonly ImpactRow[]): string {
  return rows.map((row) => `${row.label} ${formatCents(row.cents)}`).join(", ");
}

export function ResultLine({ label, cents, testId }: { label: string; cents: number | undefined; testId: string }) {
  if (cents === undefined) return null;
  return (
    <p className="editor-result">
      <span>{label}:</span>
      <output data-testid={testId} data-cents={cents}>
        {formatCents(cents)}
      </output>
    </p>
  );
}

export function EditorSection({
  id,
  title,
  open,
  testId,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <details id={id} className="editor-section" open={open} data-testid={testId}>
      <summary>{title}</summary>
      <div className="editor-section-body">{children}</div>
    </details>
  );
}

export function MoneyGrid<F extends string>({
  prefix,
  fields,
  values,
  onSet,
}: {
  prefix: string;
  fields: MoneySpec<F>;
  values: Partial<Record<F, number>> | undefined;
  onSet: (field: F, cents: number | undefined) => void;
}) {
  return (
    <div className="editor-grid">
      {fields.map(([field, label]) => (
        <MoneyInput
          key={field}
          id={`${prefix}-${field}`}
          label={label}
          optional
          value={values?.[field]}
          onChange={(cents) => onSet(field, cents)}
        />
      ))}
    </div>
  );
}

export function OwnerField({ label, owner, onSelect }: { label: string; owner: Owner | undefined; onSelect: (owner: Owner) => void }) {
  return (
    <SelectField
      label={label}
      value={owner ?? "primary"}
      options={[
        { value: "primary", label: "Me" },
        { value: "spouse", label: "My spouse" },
      ]}
      onChange={(value) => onSelect(value === "spouse" ? "spouse" : "primary")}
    />
  );
}

export function IssueList({ issues, testId }: { issues: readonly string[]; testId: string }) {
  if (issues.length === 0) return null;
  return (
    <ul className="field-error editor-issues" role="alert" data-testid={testId}>
      {issues.map((issue) => (
        <li key={issue}>{issue}</li>
      ))}
    </ul>
  );
}
