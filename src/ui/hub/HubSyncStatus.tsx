import { useEffect } from "react";
import { Alert, Badge, Button, useLiveAnnouncer } from "../components/primitives.js";
import type { HubSyncView } from "./use-hub-sync.js";

const STATUS_TEXT = {
  filed: { label: "Filed — save manually", detail: "Use Save changes in the Returns Hub to update this filed return.", tone: "warning" },
  saved: { label: "Saved", detail: "Every edit is saved to the Returns Hub.", tone: "neutral" },
  saving: { label: "Saving…", detail: "Saving your latest edits to the Returns Hub.", tone: "neutral" },
  remote: { label: "Synced from MCP", detail: "Loaded a newer revision saved by TaxHarness MCP or another tab.", tone: "accent" },
  conflict: { label: "Conflict — reload or keep mine", detail: "This return also changed outside this tab.", tone: "warning" },
  blocked: { label: "Not saved — fix invalid entries", detail: "Edits save once every entry is valid.", tone: "warning" },
  retrying: { label: "Not saved — retrying", detail: "The Returns Hub did not answer. Your edits stay in this tab.", tone: "warning" },
  missing: { label: "Not saved — removed from Hub", detail: "This return is no longer in the Returns Hub.", tone: "warning" },
} as const;
const ANNOUNCED = new Set<HubSyncView["status"]>(["filed", "remote", "blocked", "retrying", "missing"]);

export function HubSyncBadge({ hub }: { hub: Pick<HubSyncView, "active" | "status"> }) {
  const announce = useLiveAnnouncer();
  const { status, active } = hub;
  useEffect(() => {
    if (ANNOUNCED.has(status)) announce(`${STATUS_TEXT[status].label}. ${STATUS_TEXT[status].detail}`);
  }, [status, announce]);
  if (!active) return null;
  const { label, detail, tone } = STATUS_TEXT[status];
  return (
    <Badge tone={tone} className="workspace-draft-status" data-testid="hub-sync-status" data-status={status} title={detail}>
      {label}
    </Badge>
  );
}

export function HubConflictBanner({ hub }: { hub: Pick<HubSyncView, "active" | "status" | "reloadLatest" | "keepMine"> }) {
  if (!hub.active || hub.status !== "conflict") return null;
  return (
    <Alert tone="warning">
      <div className="sample-replace-confirm" data-testid="hub-conflict">
        <span>
          {hub.active.label} changed in the Returns Hub while you had unsaved edits. Nothing was overwritten. Reload the latest version, or
          keep yours and save it as the newest revision.
        </span>
        <div className="sample-replace-actions">
          <Button size="sm" variant="outline" onClick={hub.reloadLatest}>
            Reload latest
          </Button>
          <Button size="sm" variant="primary" onClick={hub.keepMine}>
            Keep mine
          </Button>
        </div>
      </div>
    </Alert>
  );
}
