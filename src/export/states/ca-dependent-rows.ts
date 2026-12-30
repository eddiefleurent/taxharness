import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";

type CaDependentIdentitySlot = readonly [firstNameField: string, lastNameField: string, ssnField: string, relationshipField: string];

export const CA_540_DEPENDENT_SLOTS: readonly CaDependentIdentitySlot[] = [
  ["540_form_2003", "540_form_2004", "540_form_2005", "540_form_2006"],
  ["540_form_2007", "540_form_2008", "540_form_2009", "540_form_2010"],
  ["540_form_2011", "540_form_2012", "540_form_2013", "540_form_2014"],
];

export const CA_540NR_DEPENDENT_SLOTS: readonly CaDependentIdentitySlot[] = [
  ["540NR_form_1040", "540NR_form_1041", "540NR_form_1042", "540NR_form_1043"],
  ["540NR_form_1044", "540NR_form_1045", "540NR_form_1046", "540NR_form_1047"],
  ["540NR_form_1048", "540NR_form_1049", "540NR_form_1050", "540NR_form_1051"],
];

function formatCaDependentSsn(raw?: string): string | undefined {
  const digits = raw?.replace(/[-\s]/g, "").trim();
  if (!digits || !/^\d{9}$/.test(digits)) return undefined;
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

interface CaDependentIdentityRows {
  pairs: Array<readonly [string, string]>;
  warnings: string[];
}

export function caDependentIdentityRows(input: TaxReturnInputDraft, slots: readonly CaDependentIdentitySlot[]): CaDependentIdentityRows {
  const dependents = input.federalDependentCredits?.dependents ?? [];
  const pairs: Array<readonly [string, string]> = [];
  let incompleteRows = 0;
  dependents.slice(0, slots.length).forEach((dependent, index) => {
    const slot = slots[index];
    if (!slot) return;
    const details = dependent.eicDetails;
    const [firstNameField, lastNameField, ssnField, relationshipField] = slot;
    const firstName = details?.firstName?.trim();
    const lastName = details?.lastName?.trim();
    const ssn = formatCaDependentSsn(details?.ssn);
    const relationship = details?.relationship?.trim();
    if (firstName) pairs.push([firstNameField, firstName]);
    if (lastName) pairs.push([lastNameField, lastName]);
    if (ssn) pairs.push([ssnField, ssn]);
    if (relationship) pairs.push([relationshipField, relationship]);
    if (!firstName || !lastName || !ssn || !relationship) incompleteRows += 1;
  });
  const warnings: string[] = [];
  if (dependents.length > slots.length) {
    warnings.push(
      `CA_DEPENDENT_ROWS_OVERFLOW: The California return PDF has ${slots.length} dependent detail rows, so ${dependents.length - slots.length} additional dependent(s) are not entered on the form; complete the additional dependent identity rows on the printed form before filing.`,
    );
  }
  if (incompleteRows > 0) {
    warnings.push(
      `CA_DEPENDENT_ROWS_INCOMPLETE: California dependent exemption data is present but ${incompleteRows} dependent identity row(s) are missing a first name, last name, valid SSN, or relationship on the PDF; complete the missing dependent details on the printed form before filing.`,
    );
  }
  return { pairs, warnings };
}
