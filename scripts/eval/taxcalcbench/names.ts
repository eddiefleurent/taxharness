import { type HouseholdNames, parse1040Names } from "../../../tests/helpers/parse-1040-names.js";
import { extractPdfPagesLocal } from "../../dev/pdf-local.js";

export type { HouseholdNames };
export { parse1040Names };

export async function householdNamesFromPdf(bytes: Uint8Array): Promise<HouseholdNames> {
  const pages = await extractPdfPagesLocal(bytes);
  return parse1040Names(pages.join("\n"));
}
