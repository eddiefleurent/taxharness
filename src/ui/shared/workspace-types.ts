export interface WorkspaceProps {
  visible?: boolean;
  startWithSample?: boolean;
  focusUpload?: boolean;
  focusPlan?: boolean;
  focusKey?: number;
  seedKey?: number;
  ownerId?: string;
  canAutoRestore?: boolean;
  resumeRequested?: boolean;
  onHome: () => void;
  draftSaveDelayMs?: number;
}
