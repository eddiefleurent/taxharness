export const SUPPORTED_ACROFORM_YEARS = [2025] as const;

export function hasOfficialAcroFormTemplates(taxYear: number): boolean {
  return SUPPORTED_ACROFORM_YEARS.some((year) => year === taxYear);
}
