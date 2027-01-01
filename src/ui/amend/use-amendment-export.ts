import { useContext, useState } from "react";
import { type Form1040XExportRequest, requestForm1040XPdfExport, triggerBlobDownload } from "../shared/api.js";
import { useRequestGuard } from "../shared/async-guard.js";
import { ExportScope } from "../shared/export-scope.js";

export function useAmendmentPdfExport() {
  const exportScope = useContext(ExportScope);
  const exportGuard = useRequestGuard();
  const [exportingTarget, setExportingTarget] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  function cancelExport() {
    exportGuard.cancel();
    setExportingTarget(null);
    setExportError(null);
  }

  async function downloadPdf(exportRequest: Form1040XExportRequest, stateCode?: string) {
    const { gen, signal } = exportGuard.start();
    setExportingTarget(stateCode ?? "federal");
    setExportError(null);
    try {
      const outcome = await requestForm1040XPdfExport(exportRequest, signal, stateCode, exportScope);
      if (!exportGuard.isCurrent(gen)) return;
      if (!outcome.ok) {
        setExportError(outcome.error);
        return;
      }
      triggerBlobDownload(outcome.blob, outcome.filename);
    } catch (err) {
      if (!exportGuard.isCurrent(gen)) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      setExportError(
        stateCode
          ? `Could not reach the local server to generate the ${stateCode} amendment packet. Try again.`
          : "Could not reach the local server to generate the Form 1040-X amendment packet. Try again.",
      );
    } finally {
      if (exportGuard.isCurrent(gen)) setExportingTarget(null);
      exportGuard.finish(gen);
    }
  }

  return { exportingTarget, exportError, cancelExport, downloadPdf };
}
