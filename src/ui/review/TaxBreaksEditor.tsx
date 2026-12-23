import { useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { AdjustmentSections, type BreakSectionProps, HsaFields } from "./BreakAdjustmentSections.js";
import { CreditSections, hasCreditInput } from "./BreakCreditSections.js";
import { breaksImpact, validateBreaks } from "./break-edits.js";
import { announceRows, EditorSection, ImpactTiles, IssueList } from "./EditorKit.js";

function hasAdjustmentInput(input: TaxReturnInputDraft): boolean {
  return [input.iraDeduction, input.studentLoanInterest, input.educatorExpenses, input.seHealthInsurance, input.seRetirement].some(
    (value) => value !== undefined,
  );
}

export function TaxBreaksEditor(props: BreakSectionProps) {
  const { input, result } = props;
  const [initiallyOpen] = useState(() => ({
    hsa: input.hsa !== undefined,
    adjustments: hasAdjustmentInput(input),
    credits: hasCreditInput(input),
  }));
  const impact = breaksImpact(result);
  const issues = validateBreaks(input);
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
      </EditorSection>
      <p className="field-hint">
        Depreciation (Form 4562), installment sales, like-kind exchanges, the mortgage credit certificate, canceled debt and loss
        carryforwards are edited in the JSON inspector below.
      </p>
      <IssueList issues={issues} testId="breaks-issues" />
    </section>
  );
}
