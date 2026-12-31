import type { AttachedIrsForms } from "./attached-irs-forms.js";
import { formatUsd } from "./core/money.js";
import type { TaxCalculationResult } from "./results.js";

interface InternationalFilingStep {
  code: string;
  message: string;
}

type Federal = TaxCalculationResult["federal"];

const yesNo = (value: boolean) => (value ? "Yes" : "No");

export function internationalFilingSteps(federal: Federal, attached?: AttachedIrsForms): InternationalFilingStep[] {
  const steps: InternationalFilingStep[] = [];
  const f2555 = federal.form2555;
  if (f2555) {
    const isAttached =
      attached?.has("f2555") === true && !f2555.people.some((person) => !person.qualifies && person.housingDeductionCents > 0);
    steps.push({
      code: "FORM_2555_ATTACHMENT_REQUIRED",
      message: `${isAttached ? "Complete Part I (foreign address, employer, and tax home) and either Part II or Part III (residence or presence details) on the attached Form 2555" : "Complete and attach a Form 2555"} for each person claiming the exclusion: ${formatUsd(f2555.netExclusionCents)} on Schedule 1, line 8d and ${formatUsd(f2555.housingDeductionCents)} of housing deduction on line 24j.`,
    });
  }
  const assets = federal.foreignAssets;
  if (!assets) return steps;
  if (assets.form8938.required)
    steps.push({
      code: "FORM_8938_ATTACHMENT_REQUIRED",
      message: `Complete and attach Form 8938: specified foreign financial assets were ${formatUsd(assets.form8938.yearEndValueCents)} at year end and ${formatUsd(assets.form8938.maxValueCents)} at their highest.`,
    });
  const b = assets.scheduleB;
  if (b.line7aAccount || b.line8ForeignTrust)
    steps.push({
      code: "SCHEDULE_B_PART_III_ANSWERS",
      message: `Schedule B, Part III: line 7a foreign account ${yesNo(b.line7aAccount)}, FinCEN Form 114 required ${yesNo(b.line7aFbarRequired)}${b.line7bCountryCodes.length > 0 ? `, line 7b countries ${b.line7bCountryCodes.join(", ")}` : ""}, line 8 foreign trust ${yesNo(b.line8ForeignTrust)}.`,
    });
  const fbarPeople = [...(assets.fbar.primaryRequired ? ["the taxpayer"] : []), ...(assets.fbar.spouseRequired ? ["the spouse"] : [])];
  if (fbarPeople.length > 0)
    steps.push({
      code: "FINCEN_114_SEPARATE_FILING",
      message: `File FinCEN Form 114 for ${fbarPeople.join(" and ")} through the BSA E-Filing System by April 15 (automatic extension to October 15). It is not attached to the tax return.`,
    });
  return steps;
}
