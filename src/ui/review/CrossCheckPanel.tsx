import { type DragEvent, useMemo, useState } from "react";
import { formatUsd } from "../../tax/core/money.js";
import {
  buildSanitizedCrossCheckReport,
  CROSS_CHECK_STATUS_LABELS,
  type CrossCheckStatus,
  compareAgainstFiled1040,
  type Filed1040LineKey,
  type Filed1040Lines,
  parseFiled1040Amount,
  parseFiled1040LinesFromText,
  type TaxReturnResult,
} from "../../tax/index.js";
import { Badge, Button, DataTable } from "../components/primitives.js";
import { useRequestGuard } from "../shared/async-guard.js";

export interface CrossCheckPanelProps {
  result: TaxReturnResult;
  onReportDiff?: (sanitizedJson: string) => void;
  extractPdfText?: (file: File, signal?: AbortSignal) => Promise<string>;
}

type FieldValues = Partial<Record<Filed1040LineKey, string>>;

interface Notice {
  tone: "info" | "error";
  text: string;
}

const STATUS_TONE: Record<CrossCheckStatus, "success" | "accent" | "danger" | "neutral"> = {
  match: "success",
  rounding: "accent",
  mismatch: "danger",
  missing: "neutral",
};

const PDF_UNSUPPORTED =
  "This browser build cannot read PDF text locally. Export the filed return as text, paste its text below, or type the lines.";
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

function isTextFile(file: File): boolean {
  const name = file.name.trim().toLowerCase();
  return name.endsWith(".txt") || name.endsWith(".md") || file.type.startsWith("text/");
}

function isPdfFile(file: File): boolean {
  return file.name.trim().toLowerCase().endsWith(".pdf") || file.type === "application/pdf";
}

function centsToField(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

function fieldsFromLines(lines: Filed1040Lines): FieldValues {
  const fields: FieldValues = {};
  for (const [key, value] of Object.entries(lines)) {
    if (key !== "taxYear" && typeof value === "number") Reflect.set(fields, key, centsToField(value));
  }
  return fields;
}

function filedFromFields(fields: FieldValues, taxYear: number | undefined): Filed1040Lines {
  const filed: Filed1040Lines = taxYear === undefined ? {} : { taxYear };
  for (const [key, raw] of Object.entries(fields)) {
    const cents = parseFiled1040Amount(raw ?? "");
    if (cents !== undefined) Reflect.set(filed, key, cents);
  }
  return filed;
}

function formatDiff(diffCents: number | null): string {
  if (diffCents === null) return "—";
  return `${diffCents > 0 ? "+" : ""}${formatUsd(diffCents)}`;
}

function isInvalidFiledAmount(raw: string): boolean {
  return raw.trim() !== "" && parseFiled1040Amount(raw) === undefined;
}

export function CrossCheckPanel({ result, onReportDiff, extractPdfText }: CrossCheckPanelProps) {
  const guard = useRequestGuard();
  const [fields, setFields] = useState<FieldValues>({});
  const [filedTaxYear, setFiledTaxYear] = useState<number | undefined>(undefined);
  const [pasted, setPasted] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dragging, setDragging] = useState(false);

  const filed = useMemo(() => filedFromFields(fields, filedTaxYear), [fields, filedTaxYear]);
  const report = useMemo(() => compareAgainstFiled1040(result, filed), [result, filed]);
  const { summary } = report;
  const entered = report.rows.length - summary.missingCount;
  const invalidCount = report.rows.filter((row) => isInvalidFiledAmount(fields[row.key] ?? "")).length;
  const actionsDisabled = entered === 0 || invalidCount > 0;
  const invalidHintId = "cross-check-invalid-hint";

  function applyText(text: string, source: string): void {
    guard.cancel();
    setFields({});
    setFiledTaxYear(undefined);
    const parsed = parseFiled1040LinesFromText(text);
    const next = fieldsFromLines(parsed);
    const count = Object.keys(next).length;
    if (count === 0) {
      setNotice({
        tone: "error",
        text: `${source}: no Form 1040 lines were recognized. Paste the whole return text (or at least three labeled lines), or type the values.`,
      });
      return;
    }
    setFields(next);
    setFiledTaxYear(parsed.taxYear);
    setNotice({
      tone: "info",
      text: `${source}: filled ${count} line${count === 1 ? "" : "s"} locally. Review them before trusting the comparison.`,
    });
  }

  async function readFile(file: File): Promise<void> {
    const { gen, signal } = guard.start();
    setFields({});
    setFiledTaxYear(undefined);
    try {
      if (isTextFile(file)) {
        if (file.size > MAX_TEXT_FILE_BYTES) {
          setNotice({ tone: "error", text: `${file.name}: text file exceeds the 2 MB local cross-check limit.` });
          return;
        }
        const text = await file.text();
        if (guard.isCurrent(gen)) applyText(text, file.name);
        return;
      }
      if (isPdfFile(file)) {
        if (!extractPdfText) return setNotice({ tone: "error", text: `${file.name}: ${PDF_UNSUPPORTED}` });
        setNotice({ tone: "info", text: `Reading ${file.name} locally…` });
        const text = await extractPdfText(file, signal);
        if (!guard.isCurrent(gen)) return;
        if (text.trim() === "") {
          setNotice({
            tone: "error",
            text: `${file.name}: no readable text was found in this PDF. Paste the 1040 text below, or type the lines.`,
          });
          return;
        }
        return applyText(text, file.name);
      }
      setNotice({ tone: "error", text: `${file.name}: drop a filed 1040 as .pdf, .txt, or .md.` });
    } catch (error) {
      if (!guard.isCurrent(gen)) return;
      if (isPdfFile(file)) {
        const detail =
          error instanceof Error && error.message.trim() !== ""
            ? error.message
            : "could not read PDF text locally. Paste the 1040 text below, or type the lines.";
        setNotice({ tone: "error", text: `${file.name}: ${detail}` });
        return;
      }
      setNotice({ tone: "error", text: `Could not read ${file.name}.` });
    } finally {
      guard.finish(gen);
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void readFile(file);
  }

  function sanitizedJson(): string {
    return JSON.stringify(buildSanitizedCrossCheckReport(result, filed, report), null, 2);
  }

  async function copyDiff(): Promise<void> {
    try {
      await navigator.clipboard.writeText(sanitizedJson());
      setNotice({ tone: "info", text: "Sanitized diff copied. It contains only line numbers and dollar amounts." });
    } catch {
      setNotice({ tone: "error", text: "Could not copy to the clipboard." });
    }
  }

  const status =
    entered === 0
      ? "Not started"
      : summary.mismatchCount > 0
        ? `${summary.mismatchCount} mismatch${summary.mismatchCount === 1 ? "" : "es"}`
        : "No differences on entered lines";

  return (
    <details id="cross-check-1040" className="cross-check-details" data-testid="cross-check-panel">
      <summary>
        <span className="review-section-title">Cross-check against a filed 1040</span>
        <Badge tone={summary.mismatchCount > 0 ? "danger" : entered > 0 ? "accent" : "neutral"}>{status}</Badge>
      </summary>
      <div className="review-section-body">
        <p>
          Quick check of selected 1040 lines only. Imports replace earlier values. For typed schedule and state comparisons, open Second
          Opinion in the form preview. Everything happens in your browser: no upload, no model call.
        </p>
        <div
          className={dragging ? "cross-check-drop cross-check-drop-active" : "cross-check-drop"}
          data-testid="cross-check-drop"
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <label>
            Filed 1040 file (.pdf, .txt, .md){" "}
            <input
              type="file"
              accept=".pdf,.txt,.md,text/plain,text/markdown,application/pdf"
              data-testid="cross-check-file"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void readFile(file);
                event.currentTarget.value = "";
              }}
            />
          </label>
          <label>
            Or paste the 1040 text{" "}
            <textarea rows={3} value={pasted} data-testid="cross-check-paste" onChange={(event) => setPasted(event.currentTarget.value)} />
          </label>
          <Button size="sm" disabled={pasted.trim() === ""} onClick={() => applyText(pasted, "Pasted text")}>
            Fill from pasted text
          </Button>
        </div>
        {notice && (
          <p role={notice.tone === "error" ? "alert" : "status"} data-testid="cross-check-notice">
            {notice.text}
          </p>
        )}
        {entered > 0 && filedTaxYear === undefined && (
          <p role="status">Year unknown. Verify the tax year before relying on this quick check.</p>
        )}
        {report.taxYearMismatch && (
          <p role="alert" data-testid="cross-check-year-warning">
            The filed 1040 looks like tax year {report.filedTaxYear}, but this return is {report.taxYear}.
          </p>
        )}
        <DataTable
          caption="TaxHarness versus filed Form 1040"
          wrapRegionLabel="TaxHarness versus filed Form 1040"
          testId="cross-check-table"
          columns={[
            { key: "line", label: "Form 1040 Line" },
            { key: "taxharness", label: "TaxHarness" },
            { key: "filed", label: "Filed 1040" },
            { key: "diff", label: "Difference" },
            { key: "status", label: "Status" },
          ]}
        >
          {report.rows.map((row) => {
            const raw = fields[row.key] ?? "";
            const invalid = isInvalidFiledAmount(raw);
            const errorId = `cross-check-error-${row.line}`;
            return (
              <tr key={row.key} data-testid={`cross-check-row-${row.line}`}>
                <th scope="row">
                  {row.line} {row.label}
                </th>
                <td>{formatUsd(row.taxHarnessCents)}</td>
                <td>
                  <input
                    inputMode="decimal"
                    value={raw}
                    placeholder="$"
                    aria-label={`Filed Form 1040 line ${row.line}`}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? errorId : undefined}
                    data-testid={`cross-check-input-${row.line}`}
                    onChange={(event) => {
                      guard.cancel();
                      const value = event.currentTarget.value;
                      setFields((current) => ({ ...current, [row.key]: value }));
                    }}
                  />
                  {invalid && (
                    <p id={errorId} className="field-error" role="alert">
                      Enter a dollar amount.
                    </p>
                  )}
                </td>
                <td data-testid={`cross-check-diff-${row.line}`}>{formatDiff(row.diffCents)}</td>
                <td>
                  <Badge tone={invalid ? "danger" : STATUS_TONE[row.status]}>
                    {invalid ? "Invalid" : CROSS_CHECK_STATUS_LABELS[row.status]}
                  </Badge>
                </td>
              </tr>
            );
          })}
        </DataTable>
        <p data-testid="cross-check-summary">
          {summary.matchedCount} match · {summary.roundingCount} rounding · {summary.mismatchCount} mismatch · {summary.missingCount} not
          entered
          {entered > 0 && ` · largest gap ${formatUsd(summary.maxAbsDiffCents)}`}
        </p>
        <p>A gap can mean either side is wrong. Check the source documents before amending anything.</p>
        <p id={invalidHintId} className="field-error" role="status" data-testid="cross-check-invalid-hint">
          {invalidCount > 0
            ? `Fix ${invalidCount} invalid line${invalidCount === 1 ? "" : "s"} before ${onReportDiff ? "copying or reporting" : "copying"}.`
            : ""}
        </p>
        <div className="cross-check-actions">
          <Button
            size="sm"
            disabled={actionsDisabled}
            aria-describedby={invalidCount > 0 ? invalidHintId : undefined}
            onClick={() => void copyDiff()}
          >
            Copy sanitized diff
          </Button>
          {onReportDiff && (
            <Button
              size="sm"
              variant="outline"
              disabled={actionsDisabled}
              aria-describedby={invalidCount > 0 ? invalidHintId : undefined}
              onClick={() => onReportDiff(sanitizedJson())}
            >
              Report this diff
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={entered === 0 && invalidCount === 0}
            onClick={() => {
              guard.cancel();
              setFields({});
              setFiledTaxYear(undefined);
              setPasted("");
              setNotice(null);
            }}
          >
            Clear
          </Button>
        </div>
      </div>
    </details>
  );
}
