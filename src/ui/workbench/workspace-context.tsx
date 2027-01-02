import { type ComponentProps, createContext, type ReactNode, useContext } from "react";
import type { PageAuditRecord, RecordSources } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { FilingReadiness, PriorYearReturnSummary } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import type { ReturnImportWarnings } from "../draft/return-state.js";
import type { JsonDraftController } from "../draft/use-json-draft.js";
import { ExportScope, type HubExportScope } from "../shared/export-scope.js";
import type { PdfSourceLink } from "../shared/PdfSourceLink.js";
import type { ReviewFinding } from "../shared/review-findings.js";
import type { CaseAuditAction } from "../shared/review-types.js";

export type WorkspaceTab = "documents" | "review" | "results" | "file" | "plan";

export interface ReturnDocumentValue {
  taxInput: TaxReturnInputDraft | null;
  result: TaxCalculationResult | null;
  previousResult?: TaxCalculationResult | null;
  previousInput?: TaxReturnInputDraft | undefined;
  readiness: FilingReadiness | null;
  reviewVersion: number;
  openFindings: readonly ReviewFinding[];
  audit: readonly PageAuditRecord[];
  importWarnings: ReturnImportWarnings;
  records?: RecordSources;
  pdfs?: ComponentProps<typeof PdfSourceLink>["pdfs"];
  totalCostUsd: number | null;
  priorSummary?: PriorYearReturnSummary | null;
  onChange: (next: TaxReturnInputDraft) => void;
  onOptionsChange: (change: Partial<ReturnOptions>) => void;
  onConfirmFinding: (key: string, context: string) => void;
  onAudit: (action: CaseAuditAction) => void;
  onServerReadiness?: (readiness: FilingReadiness, submittedInput?: TaxReturnInputDraft, epoch?: number) => void;
  serverReadinessEpoch?: number;
  jsonDraft?: JsonDraftController;
}

export interface WorkbenchUiValue {
  active?: boolean;
  hubWorkspaceId?: string | undefined;
  exportScope?: HubExportScope | null;
  tab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  onJump: (anchor: string) => void;
  deferredCategories?: readonly string[];
  expectedIncomeTypes?: readonly string[];
  onToggleDeferredCategory?: (categoryId: string) => void;
  checkedTransferLines?: readonly string[];
  onToggleCheckedTransferLine?: (key: string) => void;
  onClearCheckedTransferLines?: () => void;
  queuedFileCount?: number;
  canProcessNow?: boolean;
  onProcessNow?: () => void;
  onOpenDocuments?: () => void;
  onAddMissingFiles: (files: File[]) => void;
}

const ReturnDocumentContext = createContext<ReturnDocumentValue | null>(null);
const WorkbenchUiContext = createContext<WorkbenchUiValue | null>(null);

export function WorkbenchProviders({
  document,
  ui,
  children,
}: {
  document: ReturnDocumentValue;
  ui: WorkbenchUiValue;
  children?: ReactNode;
}) {
  return (
    <ReturnDocumentContext.Provider value={document}>
      <WorkbenchUiContext.Provider value={ui}>
        <ExportScope.Provider value={ui.exportScope ?? null}>{children}</ExportScope.Provider>
      </WorkbenchUiContext.Provider>
    </ReturnDocumentContext.Provider>
  );
}

export function useReturnDocument(): ReturnDocumentValue {
  const value = useContext(ReturnDocumentContext);
  if (value === null) throw new Error("useReturnDocument must be used inside WorkbenchProviders");
  return value;
}

export function useWorkbenchUi(): WorkbenchUiValue {
  const value = useContext(WorkbenchUiContext);
  if (value === null) throw new Error("useWorkbenchUi must be used inside WorkbenchProviders");
  return value;
}
