import { z } from "zod";
import { deriveForm8962Coverage, reconcilePatchedForm1095As } from "../pipeline/return-merge.js";
import { isRecord } from "../tax/core/guards.js";
import { Form1095ASchema } from "../tax/core/schemas.js";

function form8962CoverageChanged(before: unknown, after: unknown): boolean {
  const beforeRec = isRecord(before) ? before : undefined;
  const afterRec = isRecord(after) ? after : undefined;
  if (beforeRec === undefined && afterRec === undefined) return false;
  if ((beforeRec === undefined) !== (afterRec === undefined)) return true;
  return (
    JSON.stringify(beforeRec?.months ?? null) !== JSON.stringify(afterRec?.months ?? null) ||
    JSON.stringify(beforeRec?.annual ?? null) !== JSON.stringify(afterRec?.annual ?? null)
  );
}

function hasManualForm8962Elections(form8962: Record<string, unknown>): boolean {
  return (
    form8962.sharedPolicyAllocation === true ||
    (Array.isArray(form8962.sharedPolicyAllocations) && form8962.sharedPolicyAllocations.length > 0) ||
    form8962.alternativeMarriageCalculation === true ||
    form8962.alternativeMarriageYear !== undefined ||
    form8962.mfsDomesticAbuseOrAbandonmentException === true ||
    (typeof form8962.dependentModifiedAgiCents === "number" && form8962.dependentModifiedAgiCents > 0)
  );
}

function syncForm8962FromPatched1095As(base: Record<string, unknown>, input: Record<string, unknown>): void {
  const existing8962 = isRecord(input.form8962) ? input.form8962 : undefined;
  const parsed = z.array(Form1095ASchema).safeParse(input.form1095As ?? []);
  if (!parsed.success) return;
  const baseParsed = z.array(Form1095ASchema).safeParse(base.form1095As ?? []);
  const reconciled = reconcilePatchedForm1095As(baseParsed.success ? baseParsed.data : [], parsed.data);
  if (Array.isArray(input.form1095As) && reconciled.length !== parsed.data.length) input.form1095As = reconciled;
  const coverage = deriveForm8962Coverage(reconciled, () => undefined);
  if (coverage) {
    const defaults: Record<string, unknown> = {
      familySize: input.filingStatus === "mfj" || input.filingStatus === "hoh" ? 2 : 1,
      region: input.state === "AK" ? "alaska" : input.state === "HI" ? "hawaii" : "contiguous",
    };
    const { months: _months, annual: _annual, ...preserved } = existing8962 ?? defaults;
    input.form8962 = { ...preserved, ...coverage };
    return;
  }
  if (!existing8962) return;
  if (hasManualForm8962Elections(existing8962)) {
    const { months: _months, annual: _annual, ...preserved } = existing8962;
    input.form8962 = preserved;
  } else delete input.form8962;
}

export function reconcileForm8962Edits(base: Record<string, unknown>, input: Record<string, unknown>, touched1095As: boolean): void {
  const coverageChanged = form8962CoverageChanged(base.form8962, input.form8962);
  if (!touched1095As && Array.isArray(input.form1095As) && coverageChanged) delete input.form1095As;
  else if (touched1095As && !coverageChanged) syncForm8962FromPatched1095As(base, input);
}
