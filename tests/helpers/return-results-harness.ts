import { createElement } from "react";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { ReturnResultsSection, type ReturnResultsSectionProps } from "../../src/ui/workbench/ReturnResultsSection.js";
import { type ReturnDocumentValue, WorkbenchProviders, type WorkbenchUiValue } from "../../src/ui/workbench/workspace-context.js";

export type ReturnResultsHarnessProps = Omit<ReturnDocumentValue, "taxInput"> &
  WorkbenchUiValue &
  ReturnResultsSectionProps & { taxInput: TaxReturnInputDraft };

export function ReturnResultsHarness(props: ReturnResultsHarnessProps) {
  const { documentsPanel, crossCheckPanel, filingTrackerPanel, transferLines, waterfallLoader, ...shared } = props;
  const { active, tab, onTabChange, onJump, onAddMissingFiles, queuedFileCount, canProcessNow, onProcessNow, onOpenDocuments } = shared;
  const { deferredCategories, expectedIncomeTypes, onToggleDeferredCategory, ...rest } = shared;
  const { checkedTransferLines, onToggleCheckedTransferLine, onClearCheckedTransferLines } = rest;
  const ui: WorkbenchUiValue = {
    ...{ active, tab, onTabChange, onJump, onAddMissingFiles, queuedFileCount, canProcessNow, onProcessNow, onOpenDocuments },
    ...{ deferredCategories, expectedIncomeTypes, onToggleDeferredCategory },
    ...{ checkedTransferLines, onToggleCheckedTransferLine, onClearCheckedTransferLines },
  };
  const section = createElement(ReturnResultsSection, {
    documentsPanel,
    crossCheckPanel,
    filingTrackerPanel,
    transferLines,
    waterfallLoader,
  });
  return createElement(WorkbenchProviders, { document: shared, ui }, section);
}
