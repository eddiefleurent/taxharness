import { useMemo, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { buildCalculationReceipts, type CalculationReceipt, type LineProvenance } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Badge } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import { LineProvenanceInspector, type ProvenanceInspection } from "./LineProvenanceInspector.js";

const TIERS = {
  statutory_exact: { label: "Statutory", tone: "success" },
  worksheet_verified: { label: "Worksheet-verified", tone: "accent" },
  estimate: { label: "Estimate", tone: "warning" },
} as const;

function ReceiptCard({ receipt }: { receipt: CalculationReceipt }) {
  const tier = TIERS[receipt.evidenceTier];
  return (
    <li className="receipt" data-testid={`receipt-${receipt.id}`}>
      <div className="receipt-head">
        <div>
          <div className="receipt-line">
            {receipt.form} · {receipt.line === "Tax summary" ? receipt.line : `Line ${receipt.line}`}
          </div>
          <div className="receipt-label">{receipt.label}</div>
        </div>
        <div className="receipt-amount">{formatCents(receipt.amountCents)}</div>
      </div>
      <div className="receipt-meta">
        <Badge tone={tier.tone}>{tier.label}</Badge>
        <span className="receipt-citation">{receipt.citation}</span>
      </div>
      {receipt.steps.length > 0 && (
        <ol className="receipt-steps" aria-label={`${receipt.label} math`}>
          {receipt.steps.map((step) => (
            <li key={`${step.label}-${step.statute ?? ""}-${step.amountCents}`}>
              <span className="receipt-step-main">
                <span>{step.label}</span>
                {step.statute && <span className="receipt-step-statute">{step.statute}</span>}
              </span>
              <span className="receipt-step-amount">{formatCents(step.amountCents)}</span>
            </li>
          ))}
        </ol>
      )}
      {receipt.notes.length > 0 && (
        <ul className="receipt-notes">
          {receipt.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function CalculationReceiptsBody({
  input,
  result,
  inspection,
  onInspectDrawer,
}: {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  inspection?: ProvenanceInspection | null;
  onInspectDrawer?: ((line: LineProvenance, trigger: HTMLElement) => boolean) | undefined;
}) {
  const bundle = useMemo(() => buildCalculationReceipts(input, result), [input, result]);
  return (
    <>
      <p className="receipts-intro">
        Each of the {bundle.receipts.length} lines below shows the sums TaxHarness used for {bundle.taxYear}, with the rule it follows.
        Amounts come from the same deterministic engine as your totals.
      </p>
      <ul className="receipt-list">
        {bundle.receipts.map((receipt) => (
          <ReceiptCard key={receipt.id} receipt={receipt} />
        ))}
      </ul>
      <LineProvenanceInspector input={input} result={result} inspection={inspection} onInspectDrawer={onInspectDrawer} />
    </>
  );
}

export function CalculationReceiptsDrawer({
  input,
  result,
  inspection,
  open,
  onOpenChange,
  onInspectDrawer,
}: {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  inspection?: ProvenanceInspection | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onInspectDrawer?: ((line: LineProvenance, trigger: HTMLElement) => boolean) | undefined;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;

  function handleOpenChange(next: boolean) {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  }

  return (
    <details
      className="receipts-drawer"
      data-testid="receipts-drawer"
      open={isOpen}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next !== isOpen) handleOpenChange(next);
      }}
    >
      <summary>
        <span className="review-section-title">Show calculation math &amp; IRS citations</span>
        <Badge>{result.federal.taxYear} math</Badge>
      </summary>
      {isOpen && <CalculationReceiptsBody input={input} result={result} inspection={inspection} onInspectDrawer={onInspectDrawer} />}
    </details>
  );
}
