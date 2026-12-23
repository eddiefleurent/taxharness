type WorkspaceModule = typeof import("./workbench/Workspace.js");

let pendingWorkspace: Promise<WorkspaceModule> | null = null;

export function preloadWorkspace(): Promise<WorkspaceModule> {
  pendingWorkspace ??= import("./workbench/Workspace.js").catch((error) => {
    pendingWorkspace = null;
    throw error;
  });
  return pendingWorkspace;
}

export function startStartupPreload(): void {
  if (typeof window === "undefined") return;
  void preloadWorkspace().catch(() => undefined);
}
