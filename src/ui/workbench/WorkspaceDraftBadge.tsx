import { Badge } from "../components/primitives.js";

function formatSavedLabel(lastSavedAt: string): string {
  const parsed = Date.parse(lastSavedAt);
  if (Number.isNaN(parsed)) return "Saved on this device";
  const time = new Date(parsed).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `Saved on this device at ${time}`;
}

export function WorkspaceDraftBadge({
  local,
  persisted,
  lastSavedAt,
  hasPendingSave = false,
}: {
  local: boolean;
  persisted: boolean;
  lastSavedAt: string | null;
  hasPendingSave?: boolean;
}) {
  if (local) {
    return (
      <Badge tone="neutral" role="status" data-testid="local-workspace-badge">
        Local workspace
      </Badge>
    );
  }
  const text = persisted ? "Saved on this device" : "Not saved on this device";
  const label = persisted ? (hasPendingSave ? "Saving changes on this device" : lastSavedAt ? formatSavedLabel(lastSavedAt) : text) : text;
  return (
    <Badge
      tone="neutral"
      className="workspace-draft-status"
      role="status"
      data-testid={persisted ? "draft-saved-badge" : "draft-unsaved-badge"}
      data-saving={persisted && hasPendingSave ? "true" : undefined}
      title={label}
      aria-label={label}
    >
      {text}
    </Badge>
  );
}
