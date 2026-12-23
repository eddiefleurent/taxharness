import { TAX_DISCLAIMER } from "../../export/transfer-sheet.js";

export function WorkspaceFooter() {
  return (
    <footer className="workspace-footer">
      <span>{`TaxHarness runs locally. ${TAX_DISCLAIMER}`}</span>
      <a href="https://github.com/eddiefleurent/taxharness" target="_blank" rel="noopener noreferrer">
        AGPL-3.0-only · Source
      </a>
    </footer>
  );
}
