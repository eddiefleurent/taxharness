import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { balanceDeltaLabel, SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { WorkspaceBanners, WorkspaceHeader } from "../../src/ui/workbench/WorkspaceChrome.js";

const noop = () => undefined;
const draftProps = {
  draftOptIn: true,
  onKeepDraftOnDevice: noop,
  onDontKeepDraft: noop,
  onResumeSavedDraft: noop,
  onClearSavedDraft: noop,
  calculating: false,
  exportMode: "summary" as const,
  showFindings: false,
  openFindings: [],
  error: null,
  canRetry: false,
  checkoutNotice: null,
  ingestNotice: null,
  onRetry: noop,
};

function federalReturn(withheld: number) {
  return calculateReturn({
    taxYear: 2025,
    state: "none",
    filingStatus: "single",
    w2s: [{ id: "w2", employer: "Sample", owner: "primary", box1WagesCents: 7_500_000, box2FedWithheldCents: withheld }],
  });
}

describe("return summary and local workspace status", () => {
  it("describes the displayed owed amount moving in either direction", () => {
    const original = federalReturn(2_200);
    const updated = federalReturn(0);
    expect(original.federal.refundOrOwedCents).toBeLessThan(0);
    expect(updated.federal.refundOrOwedCents).toBeLessThan(original.federal.refundOrOwedCents);
    expect(renderToStaticMarkup(<SummaryCards result={updated} previousResult={original} />)).toContain("$22.00 more owed vs. last edit");
    expect(renderToStaticMarkup(<SummaryCards result={original} previousResult={updated} />)).toContain("$22.00 less owed vs. last edit");
  });

  it("distinguishes refund changes from a switch between refund and debt", () => {
    expect(balanceDeltaLabel(2200, 4400)).toMatchObject({ text: "$22.00 less refunded vs. last edit", tone: "danger" });
    expect(balanceDeltaLabel(-1200, 1000)).toMatchObject({ text: "$22.00 worse balance vs. last edit", tone: "danger" });
  });

  it("shows local workspace rather than suggesting browser storage for a held return", () => {
    const header = { state: "none" as const, hasReturn: true, stateCalculated: false, onHome: noop, onLoadSample: noop, onClear: noop };
    const local = renderToStaticMarkup(<WorkspaceHeader {...header} holdsWorkspaceReturn />);
    expect(local).toContain("Local workspace");
    expect(local).not.toContain("Not saved on this device");
    expect(renderToStaticMarkup(<WorkspaceHeader {...header} />)).toContain("Not saved on this device");
    expect(renderToStaticMarkup(<WorkspaceBanners {...draftProps} holdsWorkspaceReturn />)).not.toContain("draft-opt-in");
    expect(renderToStaticMarkup(<WorkspaceBanners {...draftProps} />)).toContain("draft-opt-in");
  });
});
