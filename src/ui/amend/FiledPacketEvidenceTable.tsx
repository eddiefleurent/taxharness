import { useId, useState } from "react";
import { TAX_YEARS } from "../../tax/core/schemas.js";
import type { FiledPacketDraft } from "../../tax/index.js";
import { centsToDollarText, parseSignedDollarsToCents } from "./second-opinion-amend-bridge.js";
import "./filed-evidence.css";

type DraftLine = FiledPacketDraft["lines"][number];

function lineName(line: DraftLine): string {
  return `${line.form === "State" ? `${line.state ?? ""} state` : line.form} line ${line.line}`;
}

function keyedLines(lines: readonly DraftLine[]) {
  const seen = new Map<string, number>();
  return lines.map((line, position) => {
    const base = `${line.form}|${line.state ?? ""}|${line.line}|${line.evidence.page}`;
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { line, position, key: `${base}#${occurrence}` };
  });
}

function AmountCell({ line, onChange }: { line: DraftLine; onChange: (cents: number) => void }) {
  const [text, setText] = useState(centsToDollarText(line.amountCents));
  const [invalid, setInvalid] = useState(false);
  return (
    <input
      className="filed-evidence-amount"
      inputMode="decimal"
      aria-label={`Amount for ${lineName(line)} in dollars`}
      aria-invalid={invalid}
      value={text}
      onChange={(event) => {
        const next = event.currentTarget.value;
        setText(next);
        const cents = parseSignedDollarsToCents(next);
        setInvalid(cents === null);
        if (cents !== null) onChange(cents);
      }}
    />
  );
}

export function FiledPacketEvidenceTable({ draft, onChange }: { draft: FiledPacketDraft; onChange: (draft: FiledPacketDraft) => void }) {
  const captionId = useId();
  const [checked, setChecked] = useState(false);
  const update = (lines: DraftLine[]) => {
    setChecked(false);
    onChange({ ...draft, confirmed: false, lines });
  };
  return (
    <section className="filed-evidence" aria-labelledby={captionId} data-testid="filed-evidence">
      <div className="filed-evidence-table-wrap">
        <table className="filed-evidence-table">
          <caption id={captionId}>
            Extracted lines for {draft.taxYear ?? "an unconfirmed year"}. Check each amount against the PDF page before confirming.
          </caption>
          <thead>
            <tr>
              <th scope="col">Line</th>
              <th scope="col">Page</th>
              <th scope="col">Printed label</th>
              <th scope="col">Legibility</th>
              <th scope="col">Amount ($)</th>
              <th scope="col">
                <span className="visually-hidden">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {keyedLines(draft.lines).map(({ line, position: index, key }) => (
              <tr key={key} data-testid="filed-evidence-row">
                <th scope="row">{lineName(line)}</th>
                <td>{line.evidence.page}</td>
                <td>{line.evidence.printedLabel}</td>
                <td>
                  <span className={`filed-evidence-badge filed-evidence-${line.evidence.legibility}`}>
                    {line.evidence.legibility === "clear" ? "Clear" : "Check closely"}
                  </span>
                </td>
                <td>
                  <AmountCell
                    line={line}
                    onChange={(amountCents) => update(draft.lines.map((row, i) => (i === index ? { ...row, amountCents } : row)))}
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost filed-evidence-remove"
                    aria-label={`Remove ${lineName(line)}`}
                    onClick={() => update(draft.lines.filter((_, i) => i !== index))}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!draft.lines.length && <p role="status">No lines are left to compare.</p>}
      {draft.warnings.length > 0 && (
        <ul className="filed-evidence-warnings">
          {draft.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <label className="filed-evidence-confirm">
        <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.currentTarget.checked)} />
        <span>I compared every line above with the filed PDF. Missing lines stay missing; nothing is treated as zero.</span>
      </label>
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        disabled={!checked || !draft.lines.length || draft.taxYear === undefined}
        onClick={() => onChange({ ...draft, confirmed: true })}
      >
        Confirm extracted lines
      </button>
      {draft.taxYear === undefined && (
        <label className="filed-evidence-year">
          Tax year printed on the return
          <select
            value=""
            onChange={(event) => {
              setChecked(false);
              onChange({ ...draft, confirmed: false, taxYear: Number(event.currentTarget.value) });
            }}
          >
            <option value="">Choose the printed year</option>
            {TAX_YEARS.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </label>
      )}
    </section>
  );
}
