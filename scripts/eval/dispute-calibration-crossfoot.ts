import { diffNativePages, type NormalizedPage } from "../../src/ai/index.js";
import { computeCalibration, type GroundTruthLabel, type PageTraceRecord } from "./dispute-calibration-lib.js";

export function crossfootFixtures() {
  const traces: PageTraceRecord[] = [];
  const labels: GroundTruthLabel[] = [];
  function page(filename: string, pageNumber: number, expected: number, omitted: number[], source: "1099-b" | "crypto", redacted = false) {
    const formType = source === "crypto" ? "1099-DA" : "1099-B";
    const pageId = `${filename}#${pageNumber}`;
    const rows = Array.from({ length: expected }, (_, i) => ({
      source,
      term: "short" as const,
      description: redacted && i === 2 ? "[REDACTED]" : `Synthetic lot ${i}`,
      proceedsCents: pageNumber * 1000 + i + 1,
      basisCents: 500 + i,
    }));
    const first: NormalizedPage = { pageKind: "tax_form", taxYear: 2025, legibility: "clear", formTypes: [formType], capitalLots: rows };
    const finalPage = { ...first, capitalLots: rows.filter((_, i) => !omitted.includes(i)) };
    const disputes = diffNativePages(first, finalPage);
    traces.push({ firstRead: first, pageId, filename, pageNumber, disputes, escalated: disputes.length > 0, finalPage });
    labels.push({ pageId, formType, recordsExpected: expected });
  }
  for (let i = 1; i <= 4; i++) page(`single-lot-${i}.pdf`, 1, 1, [0], "1099-b");
  page("redacted.pdf", 1, 5, [2], "1099-b", true);
  for (let i = 1; i <= 20; i++) page("consolidated-b.pdf", i, 2, i === 10 ? [1] : [], "1099-b");
  for (let i = 1; i <= 50; i++) page("consolidated-da.pdf", i, 2, i === 25 ? [0, 1] : [], "crypto");
  return { traces, labels };
}

export function checkCrossfootTraces(traces: readonly PageTraceRecord[], labels: readonly GroundTruthLabel[]) {
  const seen = new Set(traces.map((t) => t.pageId));
  if (seen.size !== 75 || traces.length !== 75 || labels.length !== 75 || labels.some((label) => !seen.delete(label.pageId)))
    throw new Error("offline Crossfoot missing or repeated page");
  const { overall } = computeCalibration(traces, labels);
  if (
    overall.recordsExpected !== 149 ||
    overall.recordsExtracted !== 141 ||
    overall.recordsLost !== 8 ||
    overall.agreedPages !== 68 ||
    overall.disputedFields !== 7 ||
    overall.escalatedPages !== 7
  )
    throw new Error(`offline Crossfoot calibration regression: ${JSON.stringify(overall)}`);
}
