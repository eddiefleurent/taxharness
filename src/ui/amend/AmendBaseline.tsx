import { formatUsd } from "../../tax/core/money.js";
import type { AmendmentDraft } from "./second-opinion-amend-bridge.js";

export function AmendBaseline({ draft }: { draft: AmendmentDraft }) {
  return (
    <section className="amend-intro" data-testid="amend-baseline" aria-label="Differences found by Second Opinion">
      <p>
        Second Opinion found these differences. Amounts above came from the filed lines you confirmed: line 16 uses filed Form 1040 line 37
        and line 18 uses line 34. Check that they match what was actually paid and refunded.
      </p>
      <ul>
        {draft.baselineLines.map((row) => (
          <li key={`${row.form}|${row.state ?? ""}|${row.line}`}>
            {row.state ?? row.form} line {row.line}: filed {formatUsd(row.filedCents)}
            {row.workspaceCents !== null && <> · this workspace {formatUsd(row.workspaceCents)}</>}
          </li>
        ))}
      </ul>
    </section>
  );
}
