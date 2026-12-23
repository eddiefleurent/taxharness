import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import type { PdfSource } from "../../pipeline/types.js";

export type MobileSheetSize = "half" | "full";

export interface FocusedPdfSource {
  source: PdfSource;
  seq: number;
}

interface PdfViewerContextValue {
  open: boolean;
  focusedSource: FocusedPdfSource | null;
  openViewer: () => void;
  closeViewer: () => void;
  toggleViewer: () => void;
  openSource: (source: PdfSource) => void;
  clearFocusedSource: () => void;
}

const PdfViewerContext = createContext<PdfViewerContextValue | null>(null);

export function PdfViewerProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [focusedSource, setFocusedSource] = useState<FocusedPdfSource | null>(null);

  const openViewer = useCallback(() => setOpen(true), []);
  const closeViewer = useCallback(() => setOpen(false), []);
  const toggleViewer = useCallback(() => setOpen((current) => !current), []);
  const openSource = useCallback((source: PdfSource) => {
    setFocusedSource((current) => ({
      source: { uploadIndex: source.uploadIndex, physicalPage: source.physicalPage ?? 1 },
      seq: (current?.seq ?? 0) + 1,
    }));
    setOpen(true);
  }, []);
  const clearFocusedSource = useCallback(() => setFocusedSource(null), []);

  const value = useMemo<PdfViewerContextValue>(
    () => ({ open, focusedSource, openViewer, closeViewer, toggleViewer, openSource, clearFocusedSource }),
    [open, focusedSource, openViewer, closeViewer, toggleViewer, openSource, clearFocusedSource],
  );

  return <PdfViewerContext.Provider value={value}>{children}</PdfViewerContext.Provider>;
}

export function usePdfViewer(): PdfViewerContextValue | null {
  return useContext(PdfViewerContext);
}
