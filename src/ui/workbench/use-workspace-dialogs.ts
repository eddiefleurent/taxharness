import { useEffect, useState } from "react";

interface WorkspaceDialogsOptions {
  visible: boolean;
  initialSampleReplace: boolean;
}

export function useWorkspaceDialogs({ visible, initialSampleReplace }: WorkspaceDialogsOptions) {
  const [confirmSampleReplace, setConfirmSampleReplace] = useState(initialSampleReplace);
  useEffect(() => {
    if (visible) return;
    setConfirmSampleReplace(false);
  }, [visible]);
  return { confirmSampleReplace, setConfirmSampleReplace };
}
