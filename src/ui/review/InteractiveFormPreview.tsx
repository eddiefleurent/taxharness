import { Fragment, useEffect, useId, useMemo, useState } from "react";
import type { FilingLine } from "../../export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { LineProvenance } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { FiledDifference, filedOverlay, type PacketReview, SecondOpinionPanel } from "../amend/SecondOpinionPanel.js";
import { PaginatedFactList } from "../components/PaginatedFactList.js";
import {
  buildTraceIndex,
  mirrorGroups,
  mirrorPreviousValues,
  mirrorRowKey,
  mirrorTrace,
  traceForRow,
  traceRelations,
} from "../shared/form-preview-model.js";
import { formatCents, formatSignedCents } from "../shared/format-cents.js";
import { parseTaxReturnInput } from "../shared/return-parse-cache.js";
import { workspaceTransferLines } from "./transfer-lines.js";
import "./interactive-form-preview.css";

export interface InteractiveFormPreviewProps {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  previousResult?: TaxCalculationResult | null | undefined;
  previousInput?: TaxReturnInputDraft | undefined;
  lines?: readonly FilingLine[] | undefined;
  onInspect?: ((row: FilingLine, trigger: HTMLElement) => boolean) | undefined;
  inspectedTrace?: LineProvenance | null | undefined;
}

function TraceDetail({ trace, relations }: { trace?: LineProvenance | undefined; relations: ReturnType<typeof traceRelations> | null }) {
  if (!trace || !relations) return <p>This amount is available, but a line-by-line trace isn’t available for this entry yet.</p>;
  const lists = [
    { label: "Contributing lines", lines: relations.upstream },
    { label: "Affected lines", lines: relations.downstream },
  ];
  return (
    <>
      {relations.facts.length > 0 && (
        <section>
          <h4>Source inputs</h4>
          <PaginatedFactList
            items={relations.facts}
            getKey={(fact) => fact.id}
            renderItem={(fact) => (
              <>
                {fact.label}
                {fact.summary ? ` · ${fact.summary}` : ""}
                {fact.amountCents === undefined ? "" : ` · ${formatCents(fact.amountCents)}`}
              </>
            )}
          />
        </section>
      )}
      {lists.map(({ label, lines }) => (
        <section key={label}>
          <h4>{label}</h4>
          {lines.length ? (
            <ul>
              {lines.map((line) => (
                <li key={line.steps.at(-1)?.id}>
                  {line.form} · {line.line} · {line.label}
                </li>
              ))}
            </ul>
          ) : (
            <p>No linked lines in the current calculation trace.</p>
          )}
        </section>
      ))}
      {trace.steps.length > 0 && (
        <section>
          <h4>Calculation</h4>
          <ol>
            {trace.steps.map((step) => (
              <li key={step.id}>
                {step.statement} · {formatCents(step.amountCents)} <small>{step.citation}</small>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

export default function InteractiveFormPreview({
  input,
  result,
  previousResult,
  previousInput,
  lines,
  onInspect,
  inspectedTrace,
}: InteractiveFormPreviewProps) {
  const id = useId();
  const [review, setReview] = useState<PacketReview | null>(null);
  const report = review?.result === result ? review.report : undefined;
  const [form, setForm] = useState("Form 1040");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [expired, setExpired] = useState<TaxCalculationResult | null>(null);
  useEffect(() => {
    if (!previousResult) return;
    const timeout = window.setTimeout(() => setExpired(result), 6000);
    return () => window.clearTimeout(timeout);
  }, [previousResult, result]);

  const parsed = useMemo(() => parseTaxReturnInput(input), [input]);
  const resolvedLines = useMemo(() => lines ?? workspaceTransferLines(result, input.state ?? null), [lines, result, input.state]);
  const includeForm8949 = form === "Form 8949";
  const groups = useMemo(
    () => mirrorGroups(result, parsed.success ? parsed.data : undefined, [...resolvedLines], { includeForm8949 }),
    [includeForm8949, resolvedLines, parsed, result],
  );
  const usesSharedDrawer = onInspect !== undefined;
  const needsTrace = selectedKey !== null || Boolean(inspectedTrace);
  const traces = useMemo(() => (needsTrace && parsed.success ? mirrorTrace(parsed.data, result) : []), [needsTrace, parsed, result]);
  const traceIndex = useMemo(() => buildTraceIndex(traces), [traces]);
  const priorValues = useMemo(() => {
    if (!previousResult) return new Map<string, number>();
    const prior = previousInput && parseTaxReturnInput(previousInput);
    return mirrorPreviousValues(
      result.federal.taxYear,
      parsed.success ? parsed.data : undefined,
      previousResult,
      prior?.success ? prior.data : undefined,
      { includeForm8949 },
    );
  }, [includeForm8949, parsed, previousInput, previousResult, result.federal.taxYear]);
  const group = groups.find((item) => item.form === form) ?? groups[0];
  if (!group) return <p>There are no calculated forms to preview yet.</p>;
  const selected = !usesSharedDrawer && selectedKey ? group.entries.find((row) => mirrorRowKey(row) === selectedKey) : undefined;
  const selectedTrace = usesSharedDrawer ? (inspectedTrace ?? undefined) : selected ? traceForRow(selected, traceIndex) : undefined;
  const relations = selectedTrace ? traceRelations(selectedTrace, traces) : null;
  const upstreamSet = relations ? new Set(relations.upstream) : null;
  const downstreamSet = relations ? new Set(relations.downstream) : null;

  return (
    <div className="form-preview" data-testid="interactive-form-preview">
      <p className="form-preview-intro">Live calculation preview, not a filing copy. Only supported calculated lines are shown.</p>
      {parsed.success && <SecondOpinionPanel input={parsed.data} result={result} report={report} onReport={setReview} />}
      <label className="form-preview-picker" htmlFor={`${id}-form`}>
        Return or schedule
        <select
          id={`${id}-form`}
          value={group.form}
          onChange={(event) => {
            setForm(event.currentTarget.value);
            setSelectedKey(null);
          }}
        >
          {groups.map(({ form }) => (
            <option key={form}>{form}</option>
          ))}
        </select>
      </label>
      <section className="form-preview-sheet" aria-labelledby={`${id}-heading`}>
        <header>
          <div>
            <span>{group.state ? "State return" : "Federal return"}</span>
            <h3 id={`${id}-heading`}>{group.form}</h3>
          </div>
          <strong>{result.federal.taxYear}</strong>
        </header>
        <table>
          <thead>
            <tr>
              <th scope="col">Line</th>
              <th scope="col">Description</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            {group.form === "Form 8949" &&
              report?.rows
                .filter((row) => row.form === "Form 8949" && row.workspaceCents !== null && row.status !== "not_compared")
                .map((row) => (
                  <tr key={row.line} data-testid="audited-8949-box-total">
                    <td>{row.line}</td>
                    <th scope="row">Box total across all pages</th>
                    <td className="form-preview-value">
                      {row.workspaceCents !== null && formatCents(row.workspaceCents)}
                      <FiledDifference row={row} />
                    </td>
                  </tr>
                ))}
            {group.entries.map((row, index) => {
              const key = mirrorRowKey(row);
              const trace = needsTrace ? traceForRow(row, traceIndex) : undefined;
              const isInspected = Boolean(
                usesSharedDrawer && selectedTrace && trace && trace.form === selectedTrace.form && trace.line === selectedTrace.line,
              );
              const relation = trace && upstreamSet?.has(trace) ? "Contributing" : trace && downstreamSet?.has(trace) ? "Affected" : null;
              const prior = priorValues.get(key);
              const delta = expired === result || prior === undefined ? 0 : row.amountCents - prior;
              const expanded = selectedKey === key;
              const panel = `${id}-trace-${index}`;
              return (
                <Fragment key={key}>
                  <tr data-relation={relation ?? undefined} className={isInspected ? "is-inspected" : undefined}>
                    <td>{row.line || "—"}</td>
                    <th scope="row">
                      <button
                        type="button"
                        aria-expanded={isInspected || expanded}
                        aria-controls={expanded ? panel : undefined}
                        onClick={(event) => {
                          if (onInspect?.(row, event.currentTarget)) {
                            setSelectedKey(null);
                            return;
                          }
                          setSelectedKey(expanded ? null : key);
                        }}
                      >
                        {row.label}
                      </button>
                      {relation && <small className="form-preview-relation">{relation}</small>}
                    </th>
                    <td className="form-preview-value">
                      {formatCents(row.amountCents)}
                      <FiledDifference row={filedOverlay(row, report, result)} />
                      {delta !== 0 && (
                        <small className="form-preview-delta">
                          {formatSignedCents(delta)}
                          <span className="visually-hidden"> since the last edit</span>
                        </small>
                      )}
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="form-preview-trace">
                      <td colSpan={3} id={panel}>
                        <TraceDetail trace={trace} relations={trace && trace === selectedTrace ? relations : null} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
