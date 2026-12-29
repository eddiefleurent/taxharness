export type BoundaryTextMeasure = (text: string, fontSizePt: number) => number;

export interface BoundaryWidgetLike {
  maxLength?: number;
  logicalKeys?: readonly string[];
}

export const BOUNDARY_DOLLAR_SAMPLE = "9,999,999";
export const BOUNDARY_DIGIT_SAMPLE = "9";
export const BOUNDARY_CENTS_SAMPLE = "99";
export const BOUNDARY_COUNT_SAMPLE = "99";
export const BOUNDARY_CODE_SAMPLE = "999";
export const BOUNDARY_RATIO_SAMPLE = "9999";
export const BOUNDARY_STATE_SAMPLE = "WW";

function leafSegment(logicalKey: string): string {
  const withoutIndex = logicalKey.replace(/\[\d+\]$/, "");
  const dot = withoutIndex.lastIndexOf(".");
  return dot >= 0 ? withoutIndex.slice(dot + 1) : withoutIndex;
}

export function classifyLogicalKeyBoundarySample(logicalKey: string): string {
  if (/DIGIT_BOXES/i.test(logicalKey)) return BOUNDARY_DIGIT_SAMPLE;
  const leaf = leafSegment(logicalKey);
  if (/Digit\d*$/i.test(leaf) || /^(?:residencyStatus|filingStatus(?:Code)?|baseRatio|ratioWhole|agiFactorWhole\d*)$/i.test(leaf)) {
    return BOUNDARY_DIGIT_SAMPLE;
  }
  if (/Cents\d*$/i.test(leaf)) return BOUNDARY_CENTS_SAMPLE;
  if (/^(?:state|.*StateAbbrev\d*|.*StateCode)$/i.test(leaf)) return BOUNDARY_STATE_SAMPLE;
  if (/CreditCode$/i.test(leaf)) return BOUNDARY_CODE_SAMPLE;
  if (/(?:Decimal|DecimalRate|Ratio|Frac|Fraction|Percentage|DateYear(?:Col[A-Z])?)$/i.test(leaf)) return BOUNDARY_RATIO_SAMPLE;
  if (
    /Whole\d*$/i.test(leaf) ||
    /Count\d*$/i.test(leaf) ||
    /(?:Month|Day)(?:\d*|Col[A-Z])$/i.test(leaf) ||
    /^(?:taxYear|monthsInUs)$/i.test(leaf) ||
    /^(?:household(?:You|Spouse|Dependents|Total)|dependents[A-Z]|dependsTotal|dependentsPlusBoxes)/i.test(leaf) ||
    /^(?:exemptions|personalExemptions|(?:self|spouse)(?:Regular|Special|Blind|Total)Exemptions?)/i.test(leaf)
  ) {
    return BOUNDARY_COUNT_SAMPLE;
  }
  return BOUNDARY_DOLLAR_SAMPLE;
}

function widestKeySample(keys: readonly string[], measure: BoundaryTextMeasure, size: number): string {
  let widest = classifyLogicalKeyBoundarySample(keys[0] ?? "");
  let widestWidth = measure(widest, size);
  for (let i = 1; i < keys.length; i++) {
    const candidate = classifyLogicalKeyBoundarySample(keys[i] ?? "");
    const width = measure(candidate, size);
    if (width > widestWidth) {
      widest = candidate;
      widestWidth = width;
    }
  }
  return widest;
}

export function boundarySampleForWidget(widget: BoundaryWidgetLike, measure: BoundaryTextMeasure, size: number): string {
  const { maxLength, logicalKeys } = widget;
  if (maxLength === 1) return BOUNDARY_DIGIT_SAMPLE;
  const sample = logicalKeys && logicalKeys.length > 0 ? widestKeySample(logicalKeys, measure, size) : BOUNDARY_DOLLAR_SAMPLE;
  if (!maxLength || sample.length <= maxLength) return sample;
  return sample.replaceAll(",", "").slice(0, maxLength);
}
