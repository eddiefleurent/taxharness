import { useEffect, useId, useRef, useState } from "react";
import { Badge, Button } from "../components/primitives.js";
import type { HubReturnRow, useHubWorkspaces } from "./use-hub-workspaces.js";

type HubApi = ReturnType<typeof useHubWorkspaces>;
const STATUS_TONE = { draft: "neutral", ready: "accent", filed: "success", amended: "warning" } as const;
const STATUS_LABELS = { draft: "Draft", ready: "Ready to file", filed: "Filed", amended: "Amended" } as const;
const STATUSES = ["draft", "ready", "filed", "amended"] as const;

function isStatus(value: string): value is HubReturnRow["status"] {
  return STATUSES.some((status) => status === value);
}

function useFocusWhenClosed(open: boolean) {
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return trigger;
}

function RenameForm({
  initial,
  label,
  saveLabel,
  busy,
  onSave,
  onCancel,
}: {
  initial: string;
  label: string;
  saveLabel: string;
  busy: boolean;
  onSave: (value: string) => Promise<unknown>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <form
      className="hub-rename"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(value.trim()).then((saved) => saved && onCancel());
      }}
    >
      <label>
        <span className="control-label">{label}</span>
        <input ref={field} value={value} maxLength={120} onChange={(event) => setValue(event.target.value)} />
      </label>
      <Button size="sm" variant="primary" type="submit" disabled={busy || value.trim().length === 0}>
        {saveLabel}
      </Button>
      <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

export function HouseholdHeader({ id, label, hub }: { id: string; label: string; hub: HubApi }) {
  const [renaming, setRenaming] = useState(false);
  const trigger = useFocusWhenClosed(renaming);
  if (renaming) {
    return (
      <RenameForm
        initial={label}
        label="Household name"
        saveLabel="Save household name"
        busy={hub.busy}
        onSave={(next) => hub.renameHousehold(id, next)}
        onCancel={() => setRenaming(false)}
      />
    );
  }
  return (
    <div className="hub-household-header">
      <h3>{label}</h3>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        disabled={hub.busy}
        onClick={() => setRenaming(true)}
        aria-label={`Rename household ${label}`}
      >
        Rename household
      </Button>
    </div>
  );
}

function DeleteControl({ row, hub, onDelete }: { row: HubReturnRow; hub: HubApi; onDelete: (row: HubReturnRow) => void }) {
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useFocusWhenClosed(confirming);
  const questionId = useId();
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);
  if (!confirming) {
    return (
      <Button ref={deleteRef} size="sm" variant="outline" disabled={hub.busy} onClick={() => setConfirming(true)}>
        Delete
      </Button>
    );
  }
  return (
    <span className="hub-delete-confirm">
      <span id={questionId}>Delete {row.label} and its saved history?</span>
      <Button ref={confirmRef} size="sm" variant="danger" disabled={hub.busy} aria-describedby={questionId} onClick={() => onDelete(row)}>
        Delete permanently
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
        Keep it
      </Button>
    </span>
  );
}

export function ReturnRow({
  row,
  hub,
  onOpen,
  onAmend,
  onDelete,
  onCompare,
}: {
  row: HubReturnRow;
  hub: HubApi;
  onOpen: (id: string) => void;
  onAmend: (row: HubReturnRow) => void;
  onDelete: (row: HubReturnRow) => void;
  onCompare?: (row: HubReturnRow) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const renameTrigger = useFocusWhenClosed(renaming);
  const nameId = useId();
  const statusId = useId();
  const archived = row.archivedAt !== undefined;
  const amendable = !archived && (row.status === "filed" || row.status === "amended");
  return (
    <li className="hub-return" data-testid={`hub-return-${row.workspaceId}`}>
      <div className="hub-return-title">
        <span id={nameId}>
          {row.taxYear} · {row.label}
        </span>
        <Badge tone={STATUS_TONE[row.status]}>{row.status}</Badge>
        {archived && <Badge tone="neutral">archived</Badge>}
        {row.amendedFrom !== undefined && <Badge tone="accent">amendment</Badge>}
        {row.state !== undefined && row.state !== "workspace" && <Badge tone="danger">{row.state}</Badge>}
      </div>
      {renaming ? (
        <RenameForm
          initial={row.label}
          label="New name"
          saveLabel="Save name"
          busy={hub.busy}
          onSave={(label) => hub.updateReturn(row, { label })}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <fieldset className="hub-return-actions" aria-labelledby={nameId}>
          <label className="hub-status" htmlFor={statusId}>
            <span className="control-label">Status</span>
            <select
              id={statusId}
              value={row.status}
              disabled={hub.busy}
              onChange={(event) => {
                const status = event.target.value;
                if (isStatus(status) && status !== row.status) void hub.updateReturn(row, { status });
              }}
            >
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" variant="primary" disabled={hub.busy || archived} onClick={() => onOpen(row.workspaceId)}>
            Open
          </Button>
          <Button ref={renameTrigger} size="sm" variant="ghost" disabled={hub.busy} onClick={() => setRenaming(true)}>
            Rename
          </Button>
          <Button size="sm" variant="ghost" disabled={hub.busy} onClick={() => void hub.updateReturn(row, { archived: !archived })}>
            {archived ? "Restore" : "Archive"}
          </Button>
          {!archived && (
            <Button size="sm" variant="outline" disabled={hub.busy} onClick={() => void hub.rollForward(row)}>
              Roll forward to {row.taxYear + 1}
            </Button>
          )}
          {onCompare && (
            <Button size="sm" variant="outline" data-hub-compare="" disabled={hub.busy} onClick={() => onCompare(row)}>
              Compare
            </Button>
          )}
          {amendable && (
            <Button size="sm" variant="outline" disabled={hub.busy} onClick={() => onAmend(row)}>
              Create amendment
            </Button>
          )}
          {archived && <DeleteControl row={row} hub={hub} onDelete={onDelete} />}
        </fieldset>
      )}
    </li>
  );
}
