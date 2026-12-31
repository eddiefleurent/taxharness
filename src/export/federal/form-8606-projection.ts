import type { Federal1040Result } from "../../tax/engine.js";

interface Form8606ProjectionEntry {
  readonly form: "Form 8606" | "Form 8606 (Spouse)";
  readonly line: "18" | "14";
  readonly transferLabel: string;
  readonly filingPlanLabel: string;
  readonly amountCents: number;
}

export function projectForm8606Entries(federal: Federal1040Result): Form8606ProjectionEntry[] {
  const entries: Form8606ProjectionEntry[] = [];
  const append = (form: "Form 8606" | "Form 8606 (Spouse)", form8606: NonNullable<Federal1040Result["form8606"]>) => {
    if (form8606.rothConversionCents > 0) {
      entries.push({
        form,
        line: "18",
        transferLabel: "Taxable Roth IRA conversion (pro-rata)",
        filingPlanLabel: `${form} Taxable conversion`,
        amountCents: form8606.taxableConversionCents,
      });
    }
    entries.push({
      form,
      line: "14",
      transferLabel: "Nondeductible IRA basis carryforward",
      filingPlanLabel: `${form} Nondeductible IRA basis carryforward`,
      amountCents: form8606.remainingBasisCarryforwardCents,
    });
  };
  if (federal.form8606) append("Form 8606", federal.form8606);
  if (federal.spouseForm8606) append("Form 8606 (Spouse)", federal.spouseForm8606);
  return entries;
}
