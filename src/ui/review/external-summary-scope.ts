import { createContext } from "react";

interface ExternalSummaryScopeValue {
  hubWorkspaceId?: string | undefined;
  onSwitchToWholeDollars?: () => void;
}

export const ExternalSummaryScope = createContext<ExternalSummaryScopeValue>({});
