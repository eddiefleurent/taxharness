import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../components/primitives.js";
import { formatCents, formatSignedCents } from "../shared/format-cents.js";
import type { HubReturnDiff, HubReturnRow, useHubWorkspaces } from "./use-hub-workspaces.js";

type HubApi = ReturnType<typeof useHubWorkspaces>;

function defaultCompareTarget(row: HubReturnRow, siblings: readonly HubReturnRow[]): string | undefined {
  const others = siblings.filter((other) => other.workspaceId !== row.workspaceId);
  const parent = [row.amendedFrom, row.rolledForwardFrom].find((id) => id !== undefined && others.some((o) => o.workspaceId === id));
  return parent ?? others.find((other) => other.taxYear === row.taxYear - 1)?.workspaceId ?? others[0]?.workspaceId;
}

const describe = (row: HubReturnRow | undefined) => (row ? `${row.taxYear} · ${row.label}` : "another return");

export function HubDiffPanel({
  row,
  siblings,
  hub,
  onClose,
}: {
  row: HubReturnRow;
  siblings: readonly HubReturnRow[];
  hub: HubApi;
  onClose: () => void;
}) {
  const others = siblings.filter((other) => other.workspaceId !== row.workspaceId);
  const [against, setAgainst] = useState(() => defaultCompareTarget(row, siblings) ?? "");
  const [diff, setDiff] = useState<HubReturnDiff | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const selectId = useId();
  const latest = useRef(0);
  const { compareReturns } = hub;
  const rowId = row.workspaceId;
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    if (!against) return;
    const ticket = latest.current + 1;
    latest.current = ticket;
    setDiff(null);
    void compareReturns(rowId, against).then((result) => {
      if (latest.current === ticket) setDiff(result);
    });
  }, [against, rowId, compareReturns]);
  const before = others.find((other) => other.workspaceId === against);
  return (
    <section className="hub-diff" aria-labelledby={headingId} data-testid="hub-diff">
      <h3 id={headingId} ref={heading} tabIndex={-1}>
        Compare {describe(row)}
      </h3>
      <label htmlFor={selectId}>
        <span className="control-label">Compare with</span>
        <select id={selectId} value={against} onChange={(event) => setAgainst(event.target.value)}>
          {others.map((other) => (
            <option key={other.workspaceId} value={other.workspaceId}>
              {describe(other)}
            </option>
          ))}
        </select>
      </label>
      {diff && (
        <>
          <p role="status">{diff.changed === 0 ? "No lines changed." : `${diff.changed} of ${diff.lines.length} lines changed.`}</p>
          <div className="hub-table-wrap">
            <table className="hub-diff-table">
              <caption>
                Before: {describe(before)}. After: {describe(row)}.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Before</th>
                  <th scope="col">After</th>
                  <th scope="col">Change</th>
                </tr>
              </thead>
              <tbody>
                {diff.lines.map((line) => (
                  <tr key={line.key} className={line.deltaCents === 0 ? undefined : "hub-diff-changed"}>
                    <th scope="row">{line.label}</th>
                    <td>{formatCents(line.beforeCents)}</td>
                    <td>{formatCents(line.afterCents)}</td>
                    <td>{line.deltaCents === 0 ? "No change" : formatSignedCents(line.deltaCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Button variant="ghost" size="sm" onClick={onClose}>
        Close comparison
      </Button>
    </section>
  );
}
