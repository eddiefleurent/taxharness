import type { ComponentProps } from "react";
import type { PageAuditRecord } from "../../pipeline/types.js";
import { DataTable } from "../components/primitives.js";
import { PdfSourceLink } from "../shared/PdfSourceLink.js";

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function extractedPageCount(audit: readonly PageAuditRecord[]): number {
  return audit.filter((record) => record.recordsExtracted > 0).length;
}

export function AuditTable({
  audit,
  totalCostUsd,
  pdfs,
}: {
  audit: readonly PageAuditRecord[];
  totalCostUsd: number | null;
  pdfs?: ComponentProps<typeof PdfSourceLink>["pdfs"];
}) {
  const skipped = audit.filter((record) => record.skippedAsNoise).length;
  return (
    <div className="table-block">
      <div className="table-toolbar">
        <p>
          {audit.length === 0
            ? "Structured imports and the sample parse with plain code. No page went to a model."
            : `${audit.length} pages triaged · ${skipped} skipped as filler · ${extractedPageCount(audit)} extracted`}
        </p>
      </div>
      <DataTable
        caption="Document processing log"
        wrapRegionLabel="Document processing log"
        columns={[
          { key: "file", label: "File / Extraction section" },
          { key: "formType", label: "Form type" },
          { key: "escalation", label: "Route" },
          { key: "model", label: "Processed by" },
          { key: "cost", label: "Cost", className: "num" },
        ]}
      >
        {audit.length === 0 ? (
          <tr>
            <td colSpan={5} className="table-empty">
              No AI pages processed (sample or CSV-only run).
            </td>
          </tr>
        ) : (
          audit.map((record) => (
            <tr key={`${record.filename}-${record.pageIndex}`} className={record.skippedAsNoise ? "is-zero" : undefined}>
              <th scope="row">
                {record.filename} <span className="td-sub">#{record.pageIndex + 1}</span>
                {pdfs && (
                  <div>
                    <PdfSourceLink source={record.source} pdfs={pdfs} />
                  </div>
                )}
              </th>
              <td className="td-mono">
                {record.triage.formType} <span className="td-sub">{percent(record.triage.formTypeConfidence)}</span>
              </td>
              <td className="td-mono">{record.triage.route}</td>
              <td className="td-mono">{record.skippedAsNoise ? "skipped (noise)" : record.modelUsed}</td>
              <td className="num">${record.totalCostUsd.toFixed(5)}</td>
            </tr>
          ))
        )}
      </DataTable>
      <p className="table-foot">Model cost this run: ${(totalCostUsd ?? 0).toFixed(4)}</p>
    </div>
  );
}
