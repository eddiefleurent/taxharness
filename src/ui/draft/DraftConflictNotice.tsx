import { Alert, Button } from "../components/primitives.js";

export function DraftConflictNotice({ visible, canKeep = false }: { visible: boolean; canKeep?: boolean }) {
  if (!visible) return null;
  return (
    <Alert tone="info">
      <span data-testid="draft-owner-conflict">
        {canKeep
          ? "A saved return already exists on this device. Resume it to replace this workspace, or replace the saved return with this workspace to keep the current work."
          : "A saved return already exists on this device. Resume it to replace this workspace, or clear the saved return to keep this workspace open in this tab."}
      </span>
    </Alert>
  );
}

export function SavedDraftPrompt({
  onResume,
  onClear,
  conflict = false,
}: {
  onResume: () => void;
  onClear: () => void;
  conflict?: boolean;
}) {
  return (
    <Alert tone="info">
      <div className="sample-replace-confirm" data-testid="resume-saved-draft">
        <span>
          {conflict
            ? "A saved return already exists on this device. Clearing removes only the saved copy and keeps this workspace open; resuming replaces this workspace."
            : "A saved return exists on this device. Resume it only if it is yours."}
        </span>
        <div className="sample-replace-actions">
          <Button size="sm" variant="outline" onClick={onClear}>
            {conflict ? "Clear saved return, keep workspace" : "Clear saved return"}
          </Button>
          <Button size="sm" variant="primary" onClick={onResume}>
            Resume saved return
          </Button>
        </div>
      </div>
    </Alert>
  );
}
