import { createContext, useMemo } from "react";

export interface HubExportScope {
  workspaceId: string;
  flush: () => Promise<unknown>;
}

export const ExportScope = createContext<HubExportScope | null>(null);

export function useHubExportScope(workspaceId: string | undefined, flush: () => Promise<unknown>): HubExportScope | null {
  return useMemo(() => (workspaceId ? { workspaceId, flush: () => flush() } : null), [workspaceId, flush]);
}

export async function scopedExportPath(path: string, scope: HubExportScope | null): Promise<string> {
  if (scope === null) return path;
  await scope.flush();
  return `${path}${path.includes("?") ? "&" : "?"}workspace=${encodeURIComponent(scope.workspaceId)}`;
}

export const HUB_EXPORT_ERRORS: Readonly<Record<string, string>> = {
  not_found: "Export was blocked because this return is no longer in the Returns Hub. Open it again and retry.",
  sidecar_corrupt: "Export was blocked because this return's saved review records could not be read.",
  hub_unavailable: "Export was blocked because the Returns Hub could not check this return for open document reviews.",
  hub_busy: "The Returns Hub is busy with another change. Try again in a moment.",
};
