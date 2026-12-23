import { type ReactNode, useMemo, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { LineProvenance } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { PaginatedFactList } from "../components/PaginatedFactList.js";
import { Button } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import { getCachedReturnProvenance, parseTaxReturnInput } from "../shared/return-parse-cache.js";
import { withholdingReviewTargets } from "../shared/withholding-review-targets.js";

export interface ProvenanceInspection {
  line: string;
  editor?: string | undefined;
  requestId?: number | undefined;
  onBack: () => void;
  onEdit: (anchor: string) => void;
}

function InspectionActions({ inspection, lines }: { inspection: ProvenanceInspection; lines: LineProvenance[] }) {
  const targets =
    inspection.line === "25d"
      ? withholdingReviewTargets(lines)
      : inspection.editor
        ? [{ anchor: inspection.editor, label: "Review inputs" }]
        : [];
  return (
    <div className="tax-waterfall-selection">
      {targets.map(({ anchor, label }) => (
        <Button key={anchor} variant="outline" size="sm" onClick={() => inspection.onEdit(anchor)}>
          {label}
        </Button>
      ))}
      <Button variant="ghost" size="sm" onClick={inspection.onBack}>
        Back to waterfall
      </Button>
    </div>
  );
}

const lineName = (line: LineProvenance) => `${line.form} · ${/^\d/.test(line.line) ? `Line ${line.line}` : line.line}`;

function ProvenanceLine({
  line,
  group,
  targeted = false,
  targetedRequestId,
  actions,
  onInspectDrawer,
}: {
  line: LineProvenance;
  group: string;
  targeted?: boolean;
  targetedRequestId?: number | undefined;
  actions?: ReactNode;
  onInspectDrawer?: ((line: LineProvenance, trigger: HTMLElement) => boolean) | undefined;
}) {
  const [open, setOpen] = useState(targeted);
  const [lastRequestId, setLastRequestId] = useState(targetedRequestId);
  if (targeted && targetedRequestId !== lastRequestId) {
    setLastRequestId(targetedRequestId);
    setOpen(true);
  } else if (!targeted && lastRequestId !== undefined) {
    setLastRequestId(undefined);
  }

  return (
    <li>
      <details
        className="provenance-line"
        data-testid={`provenance-${group}-${line.form}-${line.line}`}
        open={open}
        onToggle={(event) => {
          const next = event.currentTarget.open;
          if (next !== open) setOpen(next);
        }}
      >
        <summary>
          <span className="provenance-line-name">
            <span className="receipt-line">{lineName(line)}</span>
            <span className="receipt-label">{line.label}</span>
          </span>
          <span className="receipt-amount">{formatCents(line.amountCents)}</span>
        </summary>
        {open && (
          <div className="provenance-body">
            {actions}
            {onInspectDrawer && (
              <div className="tax-waterfall-selection">
                <Button variant="outline" size="sm" onClick={(event) => onInspectDrawer(line, event.currentTarget)}>
                  Inspect in drawer
                </Button>
              </div>
            )}
            <section aria-label="Given">
              <h4>Given</h4>
              {line.given.length === 0 ? (
                <p className="provenance-none">No document facts feed this line.</p>
              ) : (
                <PaginatedFactList
                  items={line.given}
                  getKey={(fact) => fact.id}
                  className="provenance-list"
                  dataSection="given"
                  renderItem={(fact) => (
                    <>
                      <span>
                        {fact.label}
                        <span className="receipt-step-statute">{fact.source}</span>
                        {fact.summary && <span className="receipt-citation"> {fact.summary}</span>}
                      </span>
                      {fact.amountCents !== undefined && <span className="receipt-step-amount">{formatCents(fact.amountCents)}</span>}
                    </>
                  )}
                />
              )}
            </section>
            <section aria-label="Assuming">
              <h4>Assuming</h4>
              {line.assumed.length === 0 ? (
                <p className="provenance-none">No defaults assumed.</p>
              ) : (
                <ul className="provenance-list" data-section="assumed">
                  {line.assumed.map((a) => (
                    <li key={a.id}>
                      <span>
                        {a.statement}
                        <span className="receipt-citation"> {a.reason}</span>
                      </span>
                      {a.amountCents !== undefined && <span className="receipt-step-amount">{formatCents(a.amountCents)}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section aria-label="Steps">
              <h4>Steps</h4>
              <ol className="provenance-list" data-section="steps">
                {line.steps.map((step) => (
                  <li key={step.id}>
                    <span>
                      {step.statement}
                      <span className="receipt-step-statute">{step.citation}</span>
                    </span>
                    <span className="receipt-step-amount">{formatCents(step.amountCents)}</span>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </details>
    </li>
  );
}

function Group({
  title,
  group,
  lines,
  inspection,
  onInspectDrawer,
}: {
  title: string;
  group: string;
  lines: LineProvenance[];
  inspection?: ProvenanceInspection | null | undefined;
  onInspectDrawer?: ((line: LineProvenance, trigger: HTMLElement) => boolean) | undefined;
}) {
  if (lines.length === 0) return null;
  return (
    <div className="provenance-group" data-testid={`provenance-group-${group}`}>
      <h3 className="provenance-title">{title}</h3>
      <ul className="receipt-list">
        {lines.map((line) => {
          const isTargeted = inspection?.line === line.line;
          return (
            <ProvenanceLine
              key={`${line.form}-${line.line}`}
              line={line}
              group={group}
              targeted={isTargeted}
              targetedRequestId={isTargeted ? inspection?.requestId : undefined}
              actions={isTargeted && inspection ? <InspectionActions inspection={inspection} lines={lines} /> : null}
              onInspectDrawer={onInspectDrawer}
            />
          );
        })}
      </ul>
    </div>
  );
}

export function LineProvenanceInspector({
  input,
  result,
  inspection,
  onInspectDrawer,
}: {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  inspection?: ProvenanceInspection | null | undefined;
  onInspectDrawer?: ((line: LineProvenance, trigger: HTMLElement) => boolean) | undefined;
}) {
  const provenance = useMemo(() => {
    const parsed = parseTaxReturnInput(input);
    return parsed.success ? getCachedReturnProvenance(parsed.data, result) : null;
  }, [input, result]);
  if (!provenance) return null;
  return (
    <div className="provenance-inspector" data-testid="line-provenance-inspector">
      <h3 className="provenance-title">Inspect a line: what it was given, assumed and derived from</h3>
      <p className="receipts-intro">
        Open any line to see the document facts it was given, the zero defaults assumed where a document is absent, and the cited steps that
        reach its amount.
      </p>
      <Group title="Form 1040" group="federal" lines={provenance.federal} inspection={inspection} onInspectDrawer={onInspectDrawer} />
      {Object.entries(provenance.states).map(([code, lines]) => (
        <Group key={code} title={`${code} state return`} group={code} lines={lines} onInspectDrawer={onInspectDrawer} />
      ))}
    </div>
  );
}
