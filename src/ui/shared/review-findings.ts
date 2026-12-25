import type { PageAuditRecord, PdfSource, RecordSources } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { isW2Jurisdiction } from "../../tax/index.js";
import { reviewReasons } from "./review-reasons.js";
import { buildRecordAnchorIndex, lookupRecordAnchor, recordAnchorId } from "./review-targets.js";

export interface ReviewFinding {
  key: string;
  message: string;
  context: string;
  confirmable?: boolean;
  source?: PdfSource;
  anchor?: string;
}

export function reviewFindingsForW2s(
  w2s: TaxReturnInputDraft["w2s"],
  audit: readonly PageAuditRecord[],
  sources?: RecordSources,
): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const rows = w2s ?? [];
  for (const [index, row] of rows.entries()) {
    if (row.ownerUncertain)
      findings.push({
        key: `w2-${index}-owner`,
        message: `Confirm the owner of W-2 ${index + 1}.`,
        context: JSON.stringify(row),
        source: sources?.w2s?.[index],
        anchor: recordAnchorId("w2s", index),
      });
    if (row.box17StateWithheldCents && !isW2Jurisdiction(row.state))
      findings.push({
        key: `w2-${index}-state`,
        message: `Enter the state printed in Box 15 of W-2 ${index + 1}.`,
        context: JSON.stringify(row),
        source: sources?.w2s?.[index],
        anchor: recordAnchorId("w2s", index),
      });
  }
  const anchorIndex = sources && audit.length > 0 ? buildRecordAnchorIndex(sources) : undefined;
  let w2sContext: string | null = null;
  for (const [index, page] of audit.entries()) {
    const location =
      page.source?.physicalPage === undefined ? `extraction section ${page.pageIndex + 1}` : `page ${page.source.physicalPage}`;
    const label = `${page.filename}, ${location}`;
    const countOnly =
      !page.extractionFailure &&
      page.triage?.formType === "w2" &&
      page.recordsExtracted > 0 &&
      !page.receipts?.hardFail &&
      !page.judge?.error &&
      !!page.judge?.checks?.some((check) => check.id === "record_count_correct" && !check.passed) &&
      page.judge.checks.every((check) => check.passed || check.id === "record_count_correct") &&
      !page.finalJudge?.error &&
      (!page.finalJudge || page.finalJudge.passed) &&
      !page.disagreements?.length;
    if (countOnly) {
      w2sContext ??= JSON.stringify(rows);
      findings.push({
        key: `page-${index}-count`,
        message: `${label}: spot check that every W-2 on this page was imported.`,
        context: w2sContext,
        confirmable: true,
        source: page.source,
        anchor: lookupRecordAnchor(anchorIndex, page.source),
      });
    } else if (page.needsHumanReview || (page.recordsExtracted === 0 && page.outcome !== "nothing_to_import")) {
      findings.push({
        key: `page-${index}-unresolved`,
        message: `${label}: historical import finding: ${reviewReasons(page).join("; ") || "check the original page; no records were imported"}.`,
        context: JSON.stringify(page),
        source: page.source,
        anchor: lookupRecordAnchor(anchorIndex, page.source),
      });
    }
  }
  return findings;
}
