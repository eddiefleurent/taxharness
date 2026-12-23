import type { TaxYear } from "../../tax/core/schemas.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { Alert, Button } from "../components/primitives.js";

export function DraftRecoveryBanner({ notice, onDismiss }: { notice: string | null; onDismiss: () => void }) {
  if (!notice) return null;
  return (
    <Alert tone="warning">
      <div className="alert-inline-action" data-testid="draft-recovery-notice">
        <span>{notice}</span>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </Alert>
  );
}

export interface WorkspaceGuardDialogsProps {
  currentYear: TaxYear;
  pendingYear: TaxYear | null;
  onConfirmYearSwitch: () => void;
  onCancelYearSwitch: () => void;
  saveFailed: boolean;
}

export interface WorkspaceDraftGuards {
  savedYears: readonly number[];
  hasPlanningWork: boolean;
  recoveryNotice: string | null;
  onDismissRecoveryNotice: () => void;
  dialogs: WorkspaceGuardDialogsProps;
}

export function WorkspaceGuardDialogs({
  currentYear,
  pendingYear,
  onConfirmYearSwitch,
  onCancelYearSwitch,
  saveFailed,
}: WorkspaceGuardDialogsProps) {
  return (
    <ConfirmDialog
      open={pendingYear !== null}
      title={pendingYear !== null ? `Switch to ${pendingYear} return?` : "Switch tax year?"}
      description={
        saveFailed
          ? `Browser storage is unavailable, so your ${currentYear} changes could not be saved. Switching to ${pendingYear ?? ""} will discard unsaved ${currentYear} changes in this tab.`
          : `You have unsaved ${currentYear} work in this tab. Switching to ${pendingYear ?? ""} will discard unsaved ${currentYear} changes unless you cancel and keep this return on this device first.`
      }
      confirmLabel={pendingYear !== null ? `Discard & switch to ${pendingYear}` : "Discard & switch"}
      onCancel={onCancelYearSwitch}
      onConfirm={onConfirmYearSwitch}
    />
  );
}
