import { type MouseEvent, useEffect, useState } from "react";
import type { PdfSource } from "../../pipeline/types.js";
import { usePdfViewer } from "./pdf-viewer-context.js";

export type BrowserPdf = { name: string; url: string; file?: Blob };

export function usePdfSources(files: readonly File[] | undefined): ReadonlyMap<number, BrowserPdf> | undefined {
  const [resolved, setResolved] = useState<{ files: readonly File[]; pdfs: Map<number, BrowserPdf> }>();
  useEffect(() => {
    if (!files) {
      setResolved(undefined);
      return;
    }
    const pdfs = new Map<number, BrowserPdf>();
    for (const [index, file] of files.entries()) {
      if (!/\.pdf$/i.test(file.name)) continue;
      const pdf = file.type === "application/pdf" ? file : file.slice(0, file.size, "application/pdf");
      pdfs.set(index, { name: file.name, url: URL.createObjectURL(pdf), file: pdf });
    }
    setResolved({ files, pdfs });
    return () => {
      for (const { url } of pdfs.values()) URL.revokeObjectURL(url);
    };
  }, [files]);
  return resolved && resolved.files === files ? resolved.pdfs : undefined;
}

export function PdfSourceLink({ source, pdfs }: { source?: PdfSource; pdfs?: ReadonlyMap<number, BrowserPdf> }) {
  const viewer = usePdfViewer();
  if (!pdfs) return null;
  const pdf = source && pdfs.get(source.uploadIndex);
  if (!pdf) return <span className="review-empty">Source link unavailable</span>;
  const page = source.physicalPage;
  const href = page === undefined ? pdf.url : `${pdf.url}#page=${page}`;
  const label = page === undefined ? `Open ${pdf.name}` : `Open ${pdf.name}, page ${page}`;
  if (viewer) {
    function handleClick(event: MouseEvent<HTMLAnchorElement>) {
      if (
        !viewer ||
        !source ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        (event.button !== undefined && event.button !== 0)
      ) {
        return;
      }
      event.preventDefault();
      viewer.openSource(source);
    }
    return (
      <a href={href} onClick={handleClick}>
        {label}
      </a>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}
