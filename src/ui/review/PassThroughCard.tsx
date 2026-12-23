import { passThroughTransferLines } from "../../tax/pass-through-transfer-lines.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { formatCents } from "../shared/format-cents.js";
import "./pass-through-card.css";

type Federal = TaxCalculationResult["federal"];
type InspectHandler = (form: string, line: string, trigger: HTMLElement) => boolean;
type TransferRow = ReturnType<typeof passThroughTransferLines>[number];

const K1_COLUMNS = [
  ["Gross loss", "Losses reported"],
  ["Basis", "After basis"],
  ["At risk", "After at-risk"],
  ["Passive", "Passive suspended"],
  ["Sch E", "Net to Schedule E"],
  ["SE", "Self-employment"],
  ["QBI", "QBI"],
] as const;

export function InspectableAmount({
  form,
  line,
  label,
  cents,
  onInspect,
}: {
  form: string;
  line: string;
  label: string;
  cents: number;
  onInspect?: InspectHandler;
}) {
  const text = formatCents(cents);
  if (!onInspect) return <span>{text}</span>;
  return (
    <button
      type="button"
      className="summary-inspect-btn pass-through-amount"
      aria-label={`Inspect ${form}, ${label}: ${text}`}
      onClick={(event) => onInspect(form, line, event.currentTarget)}
    >
      {text}
    </button>
  );
}

function groupByForm(rows: readonly TransferRow[]): Map<string, TransferRow[]> {
  const groups = new Map<string, TransferRow[]>();
  for (const row of rows) groups.set(row[0], [...(groups.get(row[0]) ?? []), row]);
  return groups;
}

function K1Table({ rows, onInspect }: { rows: readonly TransferRow[]; onInspect?: InspectHandler }) {
  const groups = [...groupByForm(rows.filter(([form]) => form.startsWith("Schedule K-1 ("))).entries()];
  const ebl = rows.find(([form, line]) => form === "Schedule K-1 waterfall" && line === "EBL");
  if (groups.length === 0) return null;
  return (
    <div className="card review-row" data-testid="k1-waterfall">
      <h4 id="k1-waterfall-title">Schedule K-1 loss limits</h4>
      <p className="efile-note">Each loss passes the basis, at-risk, passive activity and excess business loss limits in that order.</p>
      <div className="table-scroll">
        <table aria-labelledby="k1-waterfall-title">
          <thead>
            <tr>
              <th scope="col">Entity</th>
              {K1_COLUMNS.map(([line, header]) => (
                <th key={line} scope="col">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map(([form, lines]) => (
              <tr key={form} data-testid="k1-waterfall-row">
                <th scope="row">{form.slice("Schedule K-1 (".length, -1)}</th>
                {K1_COLUMNS.map(([line, header]) => {
                  const match = lines.find((row) => row[1] === line);
                  return (
                    <td key={line}>
                      {match ? <InspectableAmount form={form} line={line} label={header} cents={match[3]} onInspect={onInspect} /> : "—"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ebl && (
        <p className="efile-note" data-testid="k1-excess-business-loss">
          <strong>Excess business loss added back on Form 461:</strong>{" "}
          <InspectableAmount form={ebl[0]} line={ebl[1]} label={ebl[2]} cents={ebl[3]} onInspect={onInspect} />
        </p>
      )}
    </div>
  );
}

function Form8801Summary({ rows, onInspect }: { rows: readonly TransferRow[]; onInspect?: InspectHandler }) {
  const lines = rows.filter(([form]) => form === "Form 8801");
  if (lines.length === 0) return null;
  return (
    <div className="card review-row" data-testid="form-8801-summary">
      <h4>Form 8801 minimum tax credit</h4>
      <dl className="pass-through-list">
        {lines.map(([form, line, label, cents]) => (
          <div key={line}>
            <dt>
              {label} <span className="meta">(line {line})</span>
            </dt>
            <dd>
              <InspectableAmount form={form} line={line} label={label} cents={cents} onInspect={onInspect} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function BasisDetails({ rows, onInspect }: { rows: readonly TransferRow[]; onInspect?: InspectHandler }) {
  const groups = [...groupByForm(rows.filter(([form]) => !form.startsWith("Schedule K-1") && form !== "Form 8801")).entries()];
  if (groups.length === 0) return null;
  return (
    <details className="card review-row" data-testid="pass-through-basis-details">
      <summary>Basis and at-risk worksheets ({groups.length})</summary>
      {groups.map(([form, lines]) => (
        <section key={form} aria-label={form}>
          <h5>{form}</h5>
          <dl className="pass-through-list">
            {lines.map(([, line, label, cents]) => (
              <div key={line}>
                <dt>{label}</dt>
                <dd>
                  <InspectableAmount form={form} line={line} label={label} cents={cents} onInspect={onInspect} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </details>
  );
}

export function PassThroughCard({ federal, onInspect }: { federal: Federal; onInspect?: InspectHandler }) {
  const rows = passThroughTransferLines(federal);
  if (rows.length === 0) return null;
  return (
    <section className="review-subsection" aria-labelledby="pass-through-title" data-testid="pass-through-card">
      <div className="review-group-head">
        <div>
          <p className="section-kicker">Pass-through income</p>
          <h3 id="pass-through-title">K-1 loss limits and minimum tax credit</h3>
        </div>
      </div>
      <K1Table rows={rows} onInspect={onInspect} />
      <Form8801Summary rows={rows} onInspect={onInspect} />
      <BasisDetails rows={rows} onInspect={onInspect} />
    </section>
  );
}
