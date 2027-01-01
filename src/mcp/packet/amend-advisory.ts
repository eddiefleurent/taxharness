const CORE_ADVISORY = "One or both calculations have unresolved warnings; review them before relying on this draft.";
const CLIENT_ADVISORY = "Review the notices on the original and corrected returns for any action that applies to this amendment.";

export function clarifyAmendmentAdvisory(warnings: readonly string[]): string[] {
  return warnings.map((warning) => (warning === CORE_ADVISORY ? CLIENT_ADVISORY : warning));
}
