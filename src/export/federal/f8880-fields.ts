import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { makeLineMath } from "../../tax/index.js";
import { divergence, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const row = (bodyRow: number, field: number) => p1(`Table_Ln1-6[0].BodyRow${bodyRow}[0].f1_${field}[0]`);

export const FORM_8880_FIELDS = {
  line1Primary: row(1, 3),
  line1Spouse: row(1, 4),
  line2Primary: row(2, 5),
  line2Spouse: row(2, 6),
  line3Primary: row(3, 7),
  line3Spouse: row(3, 8),
  line4Primary: row(4, 9),
  line4Spouse: row(4, 10),
  line5Primary: row(5, 11),
  line5Spouse: row(5, 12),
  line6Primary: row(6, 13),
  line6Spouse: row(6, 14),
  line7CombinedBase: p1("f1_15[0]"),
  line8Agi: p1("f1_16[0]"),
  line9DecimalRate: p1("f1_17[0]"),
  line10TentativeCredit: p1("f1_18[0]"),
  line11TaxLimit: p1("f1_19[0]"),
  line12Credit: p1("f1_20[0]"),
} as const;

export function form8880Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (result.federal.individualBreaks?.saversCredit?.creditCents ?? 0) > 0;
}

export function mapForm8880Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const savers = federal.individualBreaks?.saversCredit;
  if (!savers || savers.creditCents <= 0) return out.done();

  const F = FORM_8880_FIELDS;
  const params = returnParams(input);
  const { line } = makeLineMath(federal.roundingMode);

  const primary = input.saversCredit?.primary;
  if (primary && !primary.ineligible) {
    const contrib = line(primary.contributionsCents);
    const dist = line(primary.distributionsCents);
    const net = positive(sumSafeCents([contrib, -dist]));
    out.nonZero(F.line1Primary, contrib);
    out.amount(F.line3Primary, contrib);
    out.nonZero(F.line4Primary, dist);
    out.amount(F.line5Primary, net);
    out.amount(F.line6Primary, savers.primaryContributionBaseCents);
  }

  const spouse = params.includesSpouseWages ? input.saversCredit?.spouse : undefined;
  if (spouse && !spouse.ineligible) {
    const contrib = line(spouse.contributionsCents);
    const dist = line(spouse.distributionsCents);
    const net = positive(sumSafeCents([contrib, -dist]));
    out.nonZero(F.line1Spouse, contrib);
    out.amount(F.line3Spouse, contrib);
    out.nonZero(F.line4Spouse, dist);
    out.amount(F.line5Spouse, net);
    out.amount(F.line6Spouse, savers.spouseContributionBaseCents);
  }

  out.amount(F.line7CombinedBase, savers.contributionBaseCents);
  out.amount(F.line8Agi, savers.agiCents);
  out.note(F.line9DecimalRate, String(savers.ratePercent / 10));
  out.amount(F.line10TentativeCredit, savers.tentativeCreditCents);
  out.amount(F.line11TaxLimit, savers.taxLimitCents);
  out.amount(F.line12Credit, savers.creditCents);

  if (Math.min(savers.tentativeCreditCents, savers.taxLimitCents) !== savers.creditCents) {
    out.diverge(divergence("FORM_8880_MISMATCH", "Form 8880", "line 12 does not equal the Saver's Credit on Schedule 3, line 4."));
  }
  return out.done();
}
