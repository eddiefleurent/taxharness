import type { PageAuditRecord } from "../../pipeline/types.js";

const HARD_RECEIPT_LABELS: Readonly<Record<string, string>> = {
  NEGATIVE_AMOUNT: "an amount is negative",
  NON_INTEGER_CENTS: "an amount is not a whole number of cents",
  W2_FED_WITHHELD_EXCEEDS_WAGES: "federal withholding is larger than wages",
  W2_SS_TAX_BLANK: "Social Security tax is blank while Social Security wages are present",
  W2_SS_WAGES_BLANK: "Social Security wages are blank while Social Security tax is present",
  W2_MEDICARE_TAX_BLANK: "Medicare tax is blank while Medicare wages are present",
  W2_MEDICARE_WAGES_BLANK_WITH_TAX: "Medicare wages are blank while Medicare tax is present",
  W2_STATE_WITHHELD_EXCEEDS_STATE_WAGES: "state withholding is larger than state wages",
  W2_BOX17_WITHOUT_STATE: "state withholding has no state code",
  DIV_QUALIFIED_EXCEEDS_ORDINARY: "qualified dividends are larger than ordinary dividends",
  DIV_SECTION_199A_EXCEEDS_ORDINARY: "section 199A dividends are larger than ordinary dividends",
  DIV_TREASURY_EXCEEDS_ORDINARY: "Treasury dividends are larger than ordinary dividends",
  LOT_INVALID_TERM: "a sale has no valid short or long term",
  LOT_GAIN_MISMATCH: "a sale gain does not match proceeds minus basis",
  LOT_WASH_EXCEEDS_LOSS: "a wash sale amount is larger than the loss",
  LOT_WASH_ADJUSTMENT_NEGATIVE: "a code W wash sale adjustment is negative",
  LOT_WASH_ADJUSTMENT_MISMATCH: "a code W wash sale adjustment does not match the wash sale column",
  LOT_ADJUSTMENT_WITHOUT_CODE: "a sale adjustment amount is missing an adjustment code",
  LOT_PAGE_COVERAGE_MISMATCH: "the imported sales do not account for the visible 1099-B lots or page totals",
  EVIDENCE_NOT_IN_SOURCE: "a value was not found on the page",
  EVIDENCE_VALUE_MISMATCH: "a value does not match the page",
  EVIDENCE_FOR_BLANK_BOX: "a value was read from a blank box",
  W2_BOX12_CODE_INVALID: "a Box 12 code is not valid",
  W2_BOX12_AMOUNT_INVALID: "a Box 12 amount is not valid",
  FORM_1098_ALL_BOXES_BLANK: "every Form 1098 amount box is blank",
  R_BOX14_WITHOUT_STATE: "state withholding has no state code",
  NEC_BOX5_WITHOUT_STATE: "state withholding has no state code",
  MISC_BOX16_WITHOUT_STATE: "state withholding has no state code",
};

const FALLBACK_HARD_LABEL = "we could not confirm these numbers; please compare this page with your form";

const NOT_READ_REASON = "This page looks like a tax form but was not read. Compare it with your paper form.";

export function reviewReasons(page: PageAuditRecord): string[] {
  const reasons: string[] = page.skippedAsNoise && page.needsHumanReview ? [NOT_READ_REASON] : [];
  if (page.extractionFailure === "unverified_read") {
    reasons.push("This page was read but could not be verified.");
  } else if (page.extractionFailure || page.escalationReasons?.includes("extraction_failed")) {
    reasons.push("This page could not be read.");
  }
  const hardCodes = new Set((page.receipts?.failures ?? []).filter((f) => f.severity === "hard").map((f) => f.code));
  for (const code of hardCodes) reasons.push(HARD_RECEIPT_LABELS[code] ?? FALLBACK_HARD_LABEL);
  if (page.judge?.error) reasons.push("the AI check could not run");
  else if (page.judge && !page.judge.passed) reasons.push("the AI check did not trust the read");
  if (page.keptPayload === "first") {
    reasons.push("Two readers agreed on this page but the final check disagreed. Compare it with your paper form.");
  }
  if (page.secondRead === "rejected") reasons.push("a second read also failed the checks");
  if (page.secondRead === "failed") reasons.push("the second read could not run");
  if (reasons.length === 0 && page.escalationReasons?.includes("extractor_a_failed")) {
    reasons.push("the extractor failed on this page");
  }
  return reasons;
}
