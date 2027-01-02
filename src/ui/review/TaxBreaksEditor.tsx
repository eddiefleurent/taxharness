import { useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import {
  FORM_1099Q_ANCHOR,
  HOUSEHOLD_EDUCATION_SECTION_ID,
  INVOLUNTARY_CONVERSION_ANCHOR,
  SCHEDULE_H_ANCHOR,
} from "../shared/review-anchor-registry.js";
import { AdjustmentSections, type BreakSectionProps } from "./BreakAdjustmentSections.js";
import { CreditSections, hasCreditInput } from "./BreakCreditSections.js";
import { breaksImpact, validateBreaks } from "./break-edits.js";
import { announceRows, EditorSection, ImpactTiles, IssueList } from "./EditorKit.js";
import { HsaFields } from "./HsaSection.js";

function hasAdjustmentInput(input: TaxReturnInputDraft): boolean {
  return [input.iraDeduction, input.studentLoanInterest, input.educatorExpenses, input.seHealthInsurance, input.seRetirement].some(
    (value) => value !== undefined,
  );
}

function hasHouseholdEducationInput(input: TaxReturnInputDraft): boolean {
  return input.scheduleH !== undefined || (input.form1099Qs?.length ?? 0) > 0;
}

export function TaxBreaksEditor(props: BreakSectionProps) {
  const { input, result } = props;
  const [initiallyOpen] = useState(() => ({
    hsa: input.hsa !== undefined,
    adjustments: hasAdjustmentInput(input),
    credits: hasCreditInput(input) || input.involuntaryConversion !== undefined,
    householdEducation: hasHouseholdEducationInput(input),
  }));
  const impact = breaksImpact(result);
  const issues = validateBreaks(input);
  const form1099QCount = input.form1099Qs?.length ?? 0;
  return (
    <section
      id="review-section-breaks"
      className="editor-panel"
      tabIndex={-1}
      aria-labelledby="tax-breaks-editor-title"
      data-testid="tax-breaks-editor"
    >
      <h3 id="tax-breaks-editor-title">Tax breaks and credits</h3>
      {impact && <ImpactTiles rows={impact} testId="breaks-impact" announce={announceRows(impact)} />}
      <EditorSection id="tax-breaks-hsa" title="Health savings account" open={initiallyOpen.hsa} testId="breaks-group-hsa">
        <HsaFields {...props} />
      </EditorSection>
      <EditorSection
        id="tax-breaks-adjustments"
        title="Adjustments to income"
        open={initiallyOpen.adjustments}
        testId="breaks-group-adjustments"
      >
        <AdjustmentSections {...props} />
      </EditorSection>
      <EditorSection id="tax-breaks-credits" title="Credits and losses" open={initiallyOpen.credits} testId="breaks-group-credits">
        <CreditSections {...props} />
        <fieldset id={INVOLUNTARY_CONVERSION_ANCHOR} className="editor-group" tabIndex={-1} data-testid="breaks-involuntary-conversion">
          <legend>Involuntary conversions (IRC section 1033)</legend>
          <p className="field-hint">
            {input.involuntaryConversion
              ? "Involuntary conversion details are entered on this return. Review replacement deadlines and property fields in the JSON inspector below."
              : "No involuntary conversion (section 1033) deferral entered. Add involuntaryConversion in the JSON inspector below if applicable."}
          </p>
        </fieldset>
      </EditorSection>
      <EditorSection
        id={HOUSEHOLD_EDUCATION_SECTION_ID}
        title="Household employment and education distributions"
        open={initiallyOpen.householdEducation}
        testId="breaks-group-household-education"
      >
        <fieldset id={SCHEDULE_H_ANCHOR} className="editor-group" tabIndex={-1} data-testid="household-schedule-h">
          <legend>Household employment taxes (Schedule H)</legend>
          <p className="field-hint">
            {input.scheduleH
              ? "Schedule H household employment wages are entered on this return. Review or edit scheduleH in the JSON inspector below."
              : "No Schedule H household employment taxes entered. Add scheduleH in the JSON inspector below if applicable."}
          </p>
        </fieldset>
        <fieldset id={FORM_1099Q_ANCHOR} className="editor-group" tabIndex={-1} data-testid="household-form-1099q">
          <legend>Education savings distributions (Form 1099-Q)</legend>
          <p className="field-hint">
            {form1099QCount > 0
              ? `${form1099QCount} Form 1099-Q distribution${form1099QCount === 1 ? "" : "s"} entered. Review or edit form1099Qs in the JSON inspector below.`
              : "No Form 1099-Q distributions entered. Add form1099Qs in the JSON inspector below if applicable."}
          </p>
        </fieldset>
      </EditorSection>
      <p className="field-hint">
        Depreciation (Form 4562), installment sales, like-kind exchanges, the mortgage credit certificate, canceled debt and loss
        carryforwards are edited in the JSON inspector below.
      </p>
      <IssueList issues={issues} testId="breaks-issues" />
    </section>
  );
}
