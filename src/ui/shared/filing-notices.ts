import type { PageAuditRecord } from "../../pipeline/types.js";
import type { WarningTarget } from "../../tax/core/engine-warning.js";
import type { EngineWarning } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

interface EngineNotice {
  key: string;
  code: string;
  message: string;
  scope: string;
  target?: WarningTarget;
}

interface EngineNotices {
  blocking: EngineNotice[];
  advisory: EngineNotice[];
}

const FEDERAL_SCOPE = "Federal";
const MULTI_STATE_SCOPE = "Multi-State";
const RETURN_SCOPE = "Return";

export function engineNotices(result: TaxCalculationResult): EngineNotices {
  const stateRows =
    result.stateReturns && result.stateReturns.length > 0
      ? result.stateReturns.map((row) => ({ code: row.code, warnings: row.warnings }))
      : [{ code: result.state.code, warnings: result.state.warnings }];
  const sources = result.warningSources;
  const has = (list: readonly EngineWarning[], code: string, message: string): boolean =>
    list.some((item) => item.code === code && item.message === message);
  const scopeOf = (code: string, message: string): string => {
    const states = stateRows.filter((row) => row.code !== "none" && has(row.warnings, code, message)).map((row) => row.code);
    if (!sources) {
      return states.length > 0 ? states.join(", ") : RETURN_SCOPE;
    }
    const scopes = [
      ...(has(sources.federal, code, message) ? [FEDERAL_SCOPE] : []),
      ...states,
      ...(has(sources.multiState, code, message) ? [MULTI_STATE_SCOPE] : []),
    ];
    return scopes.length > 0 ? scopes.join(", ") : RETURN_SCOPE;
  };
  const seen = new Set<string>();
  const advisory: EngineNotice[] = [];
  for (const item of result.warnings) {
    const identity = `${item.code}\u0000${item.message}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    advisory.push({
      key: `warning-${item.code}-${advisory.length}`,
      code: item.code,
      message: item.message,
      scope: scopeOf(item.code, item.message),
      ...(item.target ? { target: item.target } : {}),
    });
  }
  const blocking = result.invariants.map((item, index) => ({
    key: `invariant-${item.code}-${index}`,
    code: item.code,
    message: item.message,
    scope: "Calculation check",
    ...(item.target ? { target: item.target } : {}),
  }));
  return { blocking, advisory };
}

type LegibilityStatus = "unresolved" | "read_with_care";

interface LegibilityPrompt {
  key: string;
  filename: string;
  pageLabel: string;
  status: LegibilityStatus;
  message: string;
}

const UNRESOLVED_LEGIBILITY =
  "This page was hard to read (it may be blurry, cropped, rotated, or faint). Open it and compare each number with your paper form. If the page is unreadable, upload a clearer scan or type the numbers in 2. Review.";
const SPOT_CHECK = "Spot-check its numbers against your paper form.";

function readWithCareMessage(page: PageAuditRecord): string {
  if (page.escalationReasons?.some((reason) => reason === "extraction_fallback" || reason.includes("fallback"))) {
    return `This page was hard to read and was extracted via a fallback pass. ${SPOT_CHECK}`;
  }
  if (page.escalated && (page.secondRead === "accepted" || page.secondRead === "rejected")) {
    return `This page was hard to read, so it was read with a stronger model and then read a second time. ${SPOT_CHECK}`;
  }
  if (page.escalated) return `This page was hard to read, so it was read with a stronger model. ${SPOT_CHECK}`;
  return `This page was hard to read. ${SPOT_CHECK}`;
}

function isLegibilityFlagged(page: PageAuditRecord): boolean {
  return page.legibilityReview === true;
}

export function legibilityPrompts(audit: readonly PageAuditRecord[]): LegibilityPrompt[] {
  const prompts: LegibilityPrompt[] = [];
  for (const page of audit) {
    if (!isLegibilityFlagged(page)) continue;
    const unresolved = page.needsHumanReview === true || page.extractionFailure !== undefined || page.outcome === "unresolved";
    const pageLabel = page.source?.physicalPage === undefined ? `section ${page.pageIndex + 1}` : `page ${page.source.physicalPage}`;
    prompts.push({
      key: `${page.filename}-${page.pageIndex}`,
      filename: page.filename,
      pageLabel,
      status: unresolved ? "unresolved" : "read_with_care",
      message: unresolved ? UNRESOLVED_LEGIBILITY : readWithCareMessage(page),
    });
  }
  return prompts.sort((left, right) => Number(right.status === "unresolved") - Number(left.status === "unresolved"));
}
