import type { FederalDependent } from "../../tax/core/schemas.js";

const TABLE = "topmostSubform[0].Page1[0].Table_Dependents[0]";

export function prefillForm1040Dependents(
  dependents: readonly FederalDependent[],
  row5Base: number,
  row6Base: number,
  text: Record<string, string>,
  checkboxes: Record<string, boolean>,
): boolean {
  let prefilledCount = 0;
  dependents.slice(0, 4).forEach((dependent, index) => {
    const details = dependent.eicDetails;
    const firstName = details?.firstName?.trim();
    const lastName = details?.lastName?.trim();
    const ssnDigits = details?.ssn?.replace(/[-\s]/g, "").trim();
    const validSsn = ssnDigits && /^\d{9}$/.test(ssnDigits) ? ssnDigits : undefined;
    const relationship = details?.relationship?.trim();
    if (firstName) text[`${TABLE}.Row1[0].f1_${31 + index}[0]`] = firstName;
    if (lastName) text[`${TABLE}.Row2[0].f1_${35 + index}[0]`] = lastName;
    if (validSsn) text[`${TABLE}.Row3[0].f1_${39 + index}[0]`] = validSsn;
    if (relationship) text[`${TABLE}.Row4[0].f1_${43 + index}[0]`] = relationship;
    if (firstName && lastName && validSsn && relationship) prefilledCount += 1;
    if (details?.monthsInUs !== undefined && details.monthsInUs >= 7) {
      const row5 = `${TABLE}.Row5[0].Dependent${index + 1}[0]`;
      checkboxes[`${row5}.c1_${row5Base + index * 2}[0]`] = true;
      checkboxes[`${row5}.c1_${row5Base + index * 2 + 1}[0]`] = true;
    }
    const row6 = `${TABLE}.Row6[0].Dependent${index + 1}[0]`;
    if (details?.studentUnder24 === true) {
      checkboxes[`${row6}.c1_${row6Base + index * 2}[0]`] = true;
    }
    if (dependent.isDisabled === true || details?.disabled === true) {
      checkboxes[`${row6}.c1_${row6Base + index * 2 + 1}[0]`] = true;
    }
  });
  return dependents.length > 0 && dependents.length <= 4 && prefilledCount === dependents.length;
}
