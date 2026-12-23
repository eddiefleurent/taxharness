import { internationalTransferLines } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { formatCents } from "../shared/format-cents.js";
import { InspectableAmount } from "./PassThroughCard.js";
import "./pass-through-card.css";

type Federal = TaxCalculationResult["federal"];
type InspectHandler = (form: string, line: string, trigger: HTMLElement) => boolean;
type TransferRow = ReturnType<typeof internationalTransferLines>[number];

const BASKET_COLUMNS = [
  ["17", "Net foreign income"],
  ["21", "Limitation"],
  ["35 (Sch 3 L1)", "Credit allowed"],
  ["Carryfwd", "Carried forward"],
] as const;

function groupByForm(rows: readonly TransferRow[]): [string, TransferRow[]][] {
  const groups = new Map<string, TransferRow[]>();
  for (const row of rows) groups.set(row[0], [...(groups.get(row[0]) ?? []), row]);
  return [...groups.entries()];
}

function BasketTable({ rows, onInspect }: { rows: readonly TransferRow[]; onInspect?: InspectHandler }) {
  const groups = groupByForm(rows.filter(([form]) => form.startsWith("Form 1116")));
  if (groups.length === 0) return null;
  return (
    <div className="card review-row" data-testid="form-1116-baskets">
      <h4 id="form-1116-baskets-title">Foreign tax credit by category</h4>
      <p className="efile-note">Each category has its own limit; unused tax carries back one year and forward ten.</p>
      <div className="table-scroll">
        <table aria-labelledby="form-1116-baskets-title">
          <thead>
            <tr>
              <th scope="col">Form 1116</th>
              {BASKET_COLUMNS.map(([line, header]) => (
                <th key={line} scope="col">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map(([form, lines]) => (
              <tr key={form} data-testid="form-1116-basket-row">
                <th scope="row">{form}</th>
                {BASKET_COLUMNS.map(([line, header]) => {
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
    </div>
  );
}

function FormList({
  title,
  testId,
  rows,
  onInspect,
}: {
  title: string;
  testId: string;
  rows: readonly TransferRow[];
  onInspect?: InspectHandler;
}) {
  const groups = groupByForm(rows);
  if (groups.length === 0) return null;
  return (
    <div className="card review-row" data-testid={testId}>
      <h4>{title}</h4>
      {groups.map(([form, lines]) => (
        <section key={form} aria-label={form}>
          <h5>{form}</h5>
          <dl className="pass-through-list">
            {lines.map(([, line, label, cents]) => (
              <div key={line}>
                <dt>
                  {label} {/^\d/.test(line) && <span className="meta">(line {line})</span>}
                </dt>
                <dd>
                  <InspectableAmount form={form} line={line} label={label} cents={cents} onInspect={onInspect} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

function ForeignAccountStatus({ federal }: { federal: Federal }) {
  const r = federal.foreignAssets;
  if (!r) return null;
  const answer = (value: boolean) => (value ? "Yes" : "No");
  return (
    <div className="card review-row" data-testid="foreign-account-status">
      <h4>Foreign accounts and assets</h4>
      <dl className="pass-through-list">
        <div>
          <dt>Form 8938 required</dt>
          <dd>
            {answer(r.form8938.required)}{" "}
            <span className="meta">
              (over {formatCents(r.form8938.yearEndThresholdCents)} at year end or {formatCents(r.form8938.anyTimeThresholdCents)} at any
              time{r.form8938.livesAbroad ? ", living abroad" : ""})
            </span>
          </dd>
        </div>
        <div>
          <dt>FinCEN Form 114 (FBAR) required</dt>
          <dd>{answer(r.scheduleB.line7aFbarRequired)}</dd>
        </div>
        <div>
          <dt>Schedule B, line 7a foreign account</dt>
          <dd>{answer(r.scheduleB.line7aAccount)}</dd>
        </div>
        {r.scheduleB.line7bCountryCodes.length > 0 && (
          <div>
            <dt>Schedule B, line 7b countries</dt>
            <dd>{r.scheduleB.line7bCountryCodes.join(", ")}</dd>
          </div>
        )}
        <div>
          <dt>Schedule B, line 8 foreign trust</dt>
          <dd>{answer(r.scheduleB.line8ForeignTrust)}</dd>
        </div>
      </dl>
    </div>
  );
}

export function InternationalCard({ federal, onInspect }: { federal: Federal; onInspect?: InspectHandler }) {
  const rows = internationalTransferLines(federal);
  if (rows.length === 0 && !federal.foreignAssets) return null;
  return (
    <section className="review-subsection" aria-labelledby="international-title" data-testid="international-card">
      <div className="review-group-head">
        <div>
          <p className="section-kicker">International</p>
          <h3 id="international-title">Foreign tax credit, foreign earned income and foreign accounts</h3>
        </div>
      </div>
      <BasketTable rows={rows} onInspect={onInspect} />
      <FormList
        title="Foreign earned income (Form 2555)"
        testId="form-2555-summary"
        rows={rows.filter(([form]) => form.startsWith("Form 2555"))}
        onInspect={onInspect}
      />
      <ForeignAccountStatus federal={federal} />
      <FormList
        title="Foreign asset totals"
        testId="foreign-asset-totals"
        rows={rows.filter(([form]) => form.startsWith("Form 8938") || form.startsWith("FinCEN 114"))}
        onInspect={onInspect}
      />
    </section>
  );
}
