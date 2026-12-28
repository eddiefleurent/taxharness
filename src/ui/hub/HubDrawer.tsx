import { useEffect, useId, useRef, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { Button, Dialog } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import { HubDiffPanel } from "./HubDiffPanel.js";
import { HouseholdHeader, ReturnRow } from "./HubReturnRow.js";
import type { HubActiveReturn } from "./hub-client.js";
import type { HubActiveStore } from "./use-hub-sync.js";
import { type HubReturnRow, type HubRollResult, useHubWorkspaces } from "./use-hub-workspaces.js";
import "./hub-drawer.css";

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  capital_loss: "Capital loss carryover",
  wash_sale: "Deferred wash-sale basis",
  foreign_tax_credit: "Foreign tax credit carryover",
  pass_through_basis: "K-1 losses suspended by basis",
  at_risk: "K-1 losses suspended by at-risk limits",
  amt_credit: "Prior-year AMT credit",
  foreign_housing: "Form 2555 housing deduction",
  other: "Other carryovers",
};
const NEW_HOUSEHOLD = "__new__";

interface HubDrawerProps {
  taxInput: TaxReturnInputDraft | null;
  onOpenReturn: (input: TaxReturnInputDraft, active: HubActiveReturn) => void;
  store?: HubActiveStore;
}

function RollPreview({ rolled, onOpen }: { rolled: HubRollResult; onOpen: (id: string) => void }) {
  const rows = Object.entries(rolled.preview.totals).filter(([, cents]) => cents > 0);
  return (
    <section className="hub-preview" aria-labelledby="hub-preview-title" data-testid="hub-roll-preview">
      <h3 id="hub-preview-title">Carryovers into {rolled.preview.targetYear}</h3>
      {rows.length === 0 ? (
        <p>No carryovers came forward from {rolled.preview.sourceYear}.</p>
      ) : (
        <dl className="hub-preview-totals">
          {rows.map(([category, cents]) => (
            <div key={category}>
              <dt>{CATEGORY_LABELS[category] ?? category}</dt>
              <dd>{formatCents(cents)}</dd>
            </div>
          ))}
        </dl>
      )}
      {rolled.preview.warnings.length > 0 && (
        <ul className="hub-preview-warnings">
          {rolled.preview.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <Button variant="primary" size="sm" onClick={() => onOpen(rolled.entry.workspaceId)}>
        Open the {rolled.preview.targetYear} return
      </Button>
    </section>
  );
}

function loopbackPage(): boolean {
  return typeof window !== "undefined" && ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname);
}

export function HubDrawer({ taxInput, onOpenReturn, store }: HubDrawerProps) {
  const [open, setOpen] = useState(false);
  const hub = useHubWorkspaces(open, store);
  const [household, setHousehold] = useState(NEW_HOUSEHOLD);
  const [householdLabel, setHouseholdLabel] = useState("My household");
  const [label, setLabel] = useState("");
  const [rolled, setRolled] = useState<HubRollResult | null>(null);
  const titleId = useId();
  const archivedToggle = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const [comparingId, setComparingId] = useState<string | null>(null);
  const refocusCompare = useRef<string | null>(null);
  useEffect(() => {
    const id = refocusCompare.current;
    if (comparingId !== null || id === null) return;
    refocusCompare.current = null;
    drawer.current?.querySelector<HTMLButtonElement>(`[data-testid="hub-return-${id}"] [data-hub-compare]`)?.focus();
  }, [comparingId]);
  if (!loopbackPage()) return null;
  const households = hub.listing.households;
  const comparingHousehold = households.find((entry) => entry.returns.some((row) => row.workspaceId === comparingId));
  const comparing = comparingHousehold?.returns.find((row) => row.workspaceId === comparingId);
  const closeCompare = () => {
    refocusCompare.current = comparingId;
    setComparingId(null);
  };
  const loadReturn = async (id: string) => {
    if (store && !(await store.confirmLeave())) return;
    const read = await hub.openReturn(id);
    if (!read) return;
    setRolled(null);
    onOpenReturn(read.input, read.active);
    setOpen(false);
  };
  const openReturn = (id: string) => void loadReturn(id);
  const amendAndOpen = (target: HubReturnRow) =>
    void hub.createAmendment(target).then((created) => created && openReturn(created.entry.workspaceId));
  const deleteAndRefocus = (target: HubReturnRow) =>
    void hub.deleteReturn(target).then((deleted) => deleted && archivedToggle.current?.focus());
  const rollAndPreview = async (target: HubReturnRow) => {
    const result = await hub.rollForward(target);
    setRolled(result);
    return result;
  };
  const lineage = hub.active?.lineage;
  const staleCents = lineage?.kind === "rolled_forward" && lineage.stale ? lineage.deltas : [];
  return (
    <>
      <Button variant="outline" size="sm" data-testid="hub-drawer-open" onClick={() => setOpen(true)} aria-haspopup="dialog">
        Returns Hub{hub.active ? `: ${hub.active.label}` : ""}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} labelledBy={titleId} variant="drawer" overlayClassName="hub-drawer-overlay">
        <div className="hub-drawer" data-testid="hub-drawer" ref={drawer}>
          <header className="hub-drawer-header">
            <h2 id={titleId}>Returns Hub</h2>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Close
            </Button>
          </header>
          <p className="hub-drawer-status" role="status" aria-live="polite">
            {hub.availability === "unavailable"
              ? "The Returns Hub needs the local TaxHarness server. Your current return stays in this browser."
              : (hub.message ?? "")}
          </p>
          {staleCents.length > 0 && (
            <div className="hub-stale" role="alert">
              The prior-year return changed after this return was rolled forward. Carryovers now differ:
              <ul>
                {staleCents.map((delta) => (
                  <li key={`${delta.category}-${delta.kind}`}>
                    {CATEGORY_LABELS[delta.category] ?? delta.category}: {formatCents(delta.recordedCents)} →{" "}
                    {formatCents(delta.currentCents)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {hub.availability === "available" && taxInput && (
            <form
              className="hub-save"
              onSubmit={(event) => {
                event.preventDefault();
                const target =
                  household === NEW_HOUSEHOLD
                    ? { householdLabel, label: label || `${taxInput.taxYear} return` }
                    : { householdId: household, label: label || `${taxInput.taxYear} return` };
                void hub.saveCurrent(taxInput, target);
              }}
            >
              <h3>{hub.active ? `Save changes to ${hub.active.label}` : "Save this return to the Hub"}</h3>
              {!hub.active && (
                <>
                  <label>
                    <span className="control-label">Household</span>
                    <select value={household} onChange={(event) => setHousehold(event.target.value)}>
                      {households.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.label}
                        </option>
                      ))}
                      <option value={NEW_HOUSEHOLD}>New household</option>
                    </select>
                  </label>
                  {household === NEW_HOUSEHOLD && (
                    <label>
                      <span className="control-label">Household name</span>
                      <input value={householdLabel} maxLength={120} onChange={(event) => setHouseholdLabel(event.target.value)} />
                    </label>
                  )}
                  <label>
                    <span className="control-label">Return name</span>
                    <input
                      value={label}
                      placeholder={`${taxInput.taxYear} return`}
                      maxLength={120}
                      onChange={(event) => setLabel(event.target.value)}
                    />
                  </label>
                </>
              )}
              <Button type="submit" variant="primary" size="sm" disabled={hub.busy} data-testid="hub-save-current">
                {hub.active ? "Save changes" : "Save to Hub"}
              </Button>
              {hub.active && (
                <Button type="button" variant="ghost" size="sm" onClick={hub.forgetActive}>
                  Save as a new return instead
                </Button>
              )}
            </form>
          )}
          {hub.availability === "available" && (
            <label className="hub-archived-toggle">
              <input
                ref={archivedToggle}
                type="checkbox"
                checked={hub.includeArchived}
                onChange={(event) => hub.setIncludeArchived(event.target.checked)}
              />
              Show archived returns
            </label>
          )}
          {hub.availability === "available" && households.length === 0 && <p>No saved returns yet.</p>}
          {households.map((entry) => (
            <section key={entry.id} className="hub-household" aria-label={entry.label}>
              <HouseholdHeader id={entry.id} label={entry.label} hub={hub} />
              <ul className="hub-returns">
                {entry.returns.map((row) => (
                  <ReturnRow
                    key={row.workspaceId}
                    row={row}
                    hub={{ ...hub, rollForward: rollAndPreview }}
                    onOpen={openReturn}
                    onAmend={amendAndOpen}
                    onDelete={deleteAndRefocus}
                    {...(entry.returns.length > 1 && { onCompare: (target: HubReturnRow) => setComparingId(target.workspaceId) })}
                  />
                ))}
              </ul>
            </section>
          ))}
          {comparing && comparingHousehold && (
            <HubDiffPanel
              key={comparing.workspaceId}
              row={comparing}
              siblings={comparingHousehold.returns}
              hub={hub}
              onClose={closeCompare}
            />
          )}
          {rolled && <RollPreview rolled={rolled} onOpen={openReturn} />}
        </div>
      </Dialog>
    </>
  );
}
