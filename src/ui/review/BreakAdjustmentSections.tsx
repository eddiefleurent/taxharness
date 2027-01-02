import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/standard-deduction.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { formatCents } from "../shared/format-cents.js";
import { HSA_FORM_8889_ANCHOR, sectionFieldAnchorId } from "../shared/review-anchor-registry.js";
import {
  type HsaCoverage,
  type HsaDraft,
  setHsaCoverage,
  setHsaField,
  setHsaSpouseCoverage,
  setIraField,
  setSectionField,
} from "./break-edits.js";
import { MoneyGrid, type MoneySpec, OwnerField, ResultLine } from "./EditorKit.js";
import { isJoint, type Owner } from "./editor-patch.js";
import { CountInput, MoneyInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";
import { SpouseHsaCleanup } from "./SpouseHsaCleanup.js";

export interface BreakSectionProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
}

const BREAKS = "review-section-breaks";
const COVERAGE_OPTIONS: readonly { value: HsaCoverage; label: string }[] = [
  { value: "none", label: "No HSA coverage" },
  { value: "self", label: "Self-only HDHP" },
  { value: "family", label: "Family HDHP" },
];

function coverageOf(value: string): HsaCoverage {
  return value === "self" || value === "family" ? value : "none";
}

function hsaAgeState(input: TaxReturnInputDraft, hsa: HsaDraft, who: Owner) {
  const spouse = who === "spouse";
  const atLeastAge = spouse ? isSpouseAtLeastAge : isPrimaryAtLeastAge;
  const known = (spouse ? input.spouseAge : input.primaryAge) !== undefined || atLeastAge(input, 65);
  const saved = (spouse ? hsa.spouseAge55OrOlder : hsa.age55OrOlder) === true;
  const over = atLeastAge(input, 55);
  return { checked: over || saved, known, conflict: saved && !over };
}

function HsaAgeField({ input, onChange, hsa, who }: BreakSectionProps & { hsa: HsaDraft; who: Owner }) {
  const spouse = who === "spouse";
  const { checked, known, conflict } = hsaAgeState(input, hsa, who);
  const knownHint = known ? "Set by the age information on this return." : undefined;
  return (
    <CheckboxField
      label={spouse ? "Spouse was 55 or older at year end" : "I was 55 or older at year end"}
      checked={checked}
      disabled={known && !conflict}
      hint={conflict ? "This saved answer conflicts with the age on this return. Uncheck it to clear it." : knownHint}
      testId={`breaks-hsa-${who}-age55`}
      onChange={(next) => onChange(setHsaField(input, spouse ? "spouseAge55OrOlder" : "age55OrOlder", next || undefined))}
    />
  );
}

function HsaPerson({ input, onChange, hsa, who }: BreakSectionProps & { hsa: HsaDraft; who: Owner }) {
  const spouse = who === "spouse";
  const prefix = `breaks-hsa-${who}`;
  return (
    <div className="editor-grid">
      <MoneyInput
        id={`${prefix}-contributions`}
        label={spouse ? "Spouse's HSA contributions outside payroll" : "HSA contributions you made outside payroll"}
        optional
        value={spouse ? hsa.spouseDirectContributionsCents : hsa.directContributionsCents}
        onChange={(cents) => onChange(setHsaField(input, spouse ? "spouseDirectContributionsCents" : "directContributionsCents", cents))}
      />
      <CountInput
        id={`${prefix}-months`}
        label={spouse ? "Spouse's months with HDHP coverage" : "Months with HDHP coverage"}
        max={12}
        value={(spouse ? hsa.spouseEligibleMonths : hsa.eligibleMonths) ?? 12}
        onChange={(months) => onChange(setHsaField(input, spouse ? "spouseEligibleMonths" : "eligibleMonths", months))}
      />
      <HsaAgeField input={input} onChange={onChange} hsa={hsa} who={who} />
    </div>
  );
}

export function HsaFields({ input, result, onChange }: BreakSectionProps) {
  const hsa = input.hsa;
  const slips = input.form1099SAs ?? [];
  const grossCents = sumSafeCents(slips.map((slip) => slip.box1GrossDistributionCents));
  const hsaResult = result?.federal.hsa;
  return (
    <fieldset id={HSA_FORM_8889_ANCHOR} className="editor-group" tabIndex={-1} data-testid="breaks-hsa">
      <legend>Health savings account (Form 8889)</legend>
      <div className="editor-grid">
        <SelectField
          label="Your HSA coverage"
          value={hsa?.coverage ?? "none"}
          options={COVERAGE_OPTIONS}
          testId="breaks-hsa-coverage"
          onChange={(value) => onChange(setHsaCoverage(input, coverageOf(value)))}
        />
        {isJoint(input) && (
          <SelectField
            label="Spouse's HSA coverage"
            value={hsa?.spouseCoverage ?? "none"}
            options={COVERAGE_OPTIONS}
            testId="breaks-hsa-spouse-coverage"
            onChange={(value) => onChange(setHsaSpouseCoverage(input, coverageOf(value)))}
          />
        )}
      </div>
      {hsa?.coverage && <HsaPerson input={input} onChange={onChange} hsa={hsa} who="primary" />}
      {hsa?.spouseCoverage && isJoint(input) && <HsaPerson input={input} onChange={onChange} hsa={hsa} who="spouse" />}
      {hsa && !hsa.spouseCoverage && isJoint(input) && hsaAgeState(input, hsa, "spouse").conflict && (
        <HsaAgeField input={input} onChange={onChange} hsa={hsa} who="spouse" />
      )}
      {hsa?.coverage && (
        <CheckboxField
          label="I use the last-month rule (eligible on December 1)"
          checked={hsa.lastMonthRule === true}
          testId="breaks-hsa-last-month"
          onChange={(checked) => onChange(setHsaField(input, "lastMonthRule", checked || undefined))}
        />
      )}
      <p className="field-hint" data-testid="breaks-hsa-distributions">
        {slips.length === 0
          ? "No Form 1099-SA distributions on this return."
          : `${slips.length} Form 1099-SA distribution${slips.length === 1 ? "" : "s"} totaling ${formatCents(grossCents)}. Edit them with the info-return slips.`}
      </p>
      <SpouseHsaCleanup {...{ input, result, onChange }} />
      <ResultLine label="HSA deduction" cents={hsaResult?.deductionCents} testId="breaks-result-hsa" />
      <ResultLine label="Taxable HSA distributions" cents={hsaResult?.taxableIncomeCents || undefined} testId="breaks-result-hsa-taxable" />
    </fieldset>
  );
}

type IraMoneyField = "traditionalContributionCents" | "rothContributionCents";
type LoanField = "interestPaidCents" | "spouseInterestPaidCents";

const IRA_FIELDS: Record<Owner, MoneySpec<IraMoneyField>> = {
  primary: [
    ["traditionalContributionCents", "Traditional IRA contributions"],
    ["rothContributionCents", "Roth IRA contributions"],
  ],
  spouse: [
    ["traditionalContributionCents", "Spouse's traditional IRA contributions"],
    ["rothContributionCents", "Spouse's Roth IRA contributions"],
  ],
};
const STUDENT_LOAN_SINGLE: MoneySpec<LoanField> = [["interestPaidCents", "Student loan interest you paid"]];
const STUDENT_LOAN_JOINT: MoneySpec<LoanField> = [
  ...STUDENT_LOAN_SINGLE,
  ["spouseInterestPaidCents", "Student loan interest your spouse paid"],
];

function IraFields({ input, result, onChange }: BreakSectionProps) {
  const people: readonly Owner[] = isJoint(input) ? ["primary", "spouse"] : ["primary"];
  return (
    <fieldset id={sectionFieldAnchorId(BREAKS, "iraDeduction")} className="editor-group" tabIndex={-1} data-testid="breaks-ira">
      <legend>IRA contributions (Schedule 1 line 20)</legend>
      {people.map((who) => {
        const person = input.iraDeduction?.[who];
        const w2Covered = (input.w2s ?? []).some((w2) => w2.owner === who && w2.box13?.retirementPlan === true);
        const explicitCovered =
          person?.coveredByWorkplacePlan === true || (who === "spouse" && input.iraDeduction?.spouseCoveredByWorkplacePlan === true);
        const explicitFalse =
          !explicitCovered &&
          (person?.coveredByWorkplacePlan === false || (who === "spouse" && input.iraDeduction?.spouseCoveredByWorkplacePlan === false));
        const hint = w2Covered
          ? explicitFalse
            ? "W-2 Box 13 Retirement plan is checked and overrides the unchecked setting; update the W-2 if checked in error."
            : "Checked from W-2 Box 13 (Retirement plan)."
          : undefined;
        return (
          <div key={who} className="editor-grid">
            <MoneyGrid
              prefix={`breaks-ira-${who}`}
              fields={IRA_FIELDS[who]}
              values={person}
              onSet={(field, cents) => onChange(setIraField(input, who, field, cents))}
            />
            <CheckboxField
              label={
                who === "spouse" ? "Spouse was covered by a workplace retirement plan" : "I was covered by a workplace retirement plan"
              }
              checked={explicitCovered || w2Covered}
              hint={hint}
              testId={`breaks-ira-${who}-covered`}
              onChange={(checked) => onChange(setIraField(input, who, "coveredByWorkplacePlan", checked || undefined))}
            />
          </div>
        );
      })}
      <ResultLine
        label="IRA deduction"
        cents={result?.federal.individualBreaks?.iraDeduction?.deductionCents ?? (result ? 0 : undefined)}
        testId="breaks-result-ira"
      />
    </fieldset>
  );
}

function StudentLoanFields({ input, result, onChange }: BreakSectionProps) {
  const loan = input.studentLoanInterest;
  return (
    <fieldset
      id={sectionFieldAnchorId(BREAKS, "studentLoanInterest")}
      className="editor-group"
      tabIndex={-1}
      data-testid="breaks-student-loan"
    >
      <legend>Student loan interest (Schedule 1 line 21)</legend>
      <p className="field-hint">Form 1098-E slips already count. Enter interest paid without a 1098-E here.</p>
      <MoneyGrid
        prefix="breaks-student-loan"
        fields={isJoint(input) ? STUDENT_LOAN_JOINT : STUDENT_LOAN_SINGLE}
        values={loan}
        onSet={(field, cents) => onChange(setSectionField(input, "studentLoanInterest", field, cents))}
      />
      <ResultLine
        label="Student loan interest deduction"
        cents={result?.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? (result ? 0 : undefined)}
        testId="breaks-result-student-loan"
      />
    </fieldset>
  );
}

function EducatorFields({ input, result, onChange }: BreakSectionProps) {
  const educator = input.educatorExpenses;
  const people: readonly Owner[] = isJoint(input) ? ["primary", "spouse"] : ["primary"];
  return (
    <fieldset id={sectionFieldAnchorId(BREAKS, "educatorExpenses")} className="editor-group" tabIndex={-1} data-testid="breaks-educator">
      <legend>Educator expenses (Schedule 1 line 11)</legend>
      {people.map((who) => {
        const spouse = who === "spouse";
        const eligibleField = spouse ? "spouseEligibleEducator" : "primaryEligibleEducator";
        return (
          <div key={who} className="editor-grid">
            <MoneyInput
              id={`breaks-educator-${who}`}
              label={spouse ? "Classroom expenses your spouse paid" : "Classroom expenses you paid"}
              optional
              value={spouse ? educator?.spouseExpensesCents : educator?.primaryExpensesCents}
              onChange={(cents) =>
                onChange(setSectionField(input, "educatorExpenses", spouse ? "spouseExpensesCents" : "primaryExpensesCents", cents))
              }
            />
            <CheckboxField
              label={spouse ? "Spouse was a K-12 educator for 900+ hours" : "I was a K-12 educator for 900+ hours"}
              checked={educator?.[eligibleField] !== false}
              testId={`breaks-educator-${who}-eligible`}
              onChange={(checked) => onChange(setSectionField(input, "educatorExpenses", eligibleField, checked ? undefined : false))}
            />
          </div>
        );
      })}
      <ResultLine
        label="Educator expense deduction"
        cents={result?.federal.individualBreaks?.educatorExpenses?.deductionCents ?? (result ? 0 : undefined)}
        testId="breaks-result-educator"
      />
    </fieldset>
  );
}

function SelfEmployedFields({ input, result, onChange }: BreakSectionProps) {
  const health = input.seHealthInsurance;
  const plan = input.seRetirement;
  const breaks = result?.federal.individualBreaks;
  const fallback = result ? 0 : undefined;
  const planOwner = plan?.owner ?? input.scheduleCOwner ?? "primary";
  const sponsorOptions = (input.scheduleCBusinesses ?? [])
    .filter((b) => (isJoint(input) ? (b.owner ?? "primary") === planOwner : (b.owner ?? "primary") !== "spouse"))
    .map((b, idx) => ({
      value: b.id ?? b.businessName ?? "",
      label: b.businessName ?? b.principalBusiness ?? b.id ?? `Business ${idx + 1}`,
    }))
    .filter((opt) => opt.value.length > 0);
  return (
    <>
      <fieldset
        id={sectionFieldAnchorId(BREAKS, "seHealthInsurance")}
        className="editor-group"
        tabIndex={-1}
        data-testid="breaks-se-health"
      >
        <legend>Self-employed health insurance (Schedule 1 line 17)</legend>
        <div className="editor-grid">
          <MoneyInput
            id="breaks-se-health-premiums"
            label="Health insurance premiums you paid"
            optional
            value={health?.premiumsPaidCents}
            onChange={(cents) => onChange(setSectionField(input, "seHealthInsurance", "premiumsPaidCents", cents))}
          />
          {isJoint(input) && (
            <OwnerField
              label="Whose business pays the plan"
              owner={health?.owner}
              onSelect={(owner) => onChange(setSectionField(input, "seHealthInsurance", "owner", owner))}
            />
          )}
        </div>
        <CheckboxField
          label="I could have joined an employer-subsidized health plan"
          checked={health?.employerSubsidizedPlanEligible === true}
          testId="breaks-se-health-subsidized"
          onChange={(checked) =>
            onChange(setSectionField(input, "seHealthInsurance", "employerSubsidizedPlanEligible", checked || undefined))
          }
        />
        <ResultLine
          label="Health insurance deduction"
          cents={breaks?.seHealthInsurance?.deductionCents ?? fallback}
          testId="breaks-result-se-health"
        />
      </fieldset>
      <fieldset id={sectionFieldAnchorId(BREAKS, "seRetirement")} className="editor-group" tabIndex={-1} data-testid="breaks-se-retirement">
        <legend>SEP-IRA or solo 401(k) (Schedule 1 line 16)</legend>
        <div className="editor-grid">
          <SelectField
            label="Plan type"
            value={plan?.planType ?? "sep_ira"}
            options={[
              { value: "sep_ira", label: "SEP-IRA" },
              { value: "solo_401k", label: "Solo 401(k)" },
            ]}
            testId="breaks-se-retirement-plan"
            onChange={(value) =>
              onChange(setSectionField(input, "seRetirement", "planType", value === "solo_401k" ? "solo_401k" : undefined))
            }
          />
          <MoneyInput
            id="breaks-se-retirement-employer"
            label="Employer (profit-sharing) contribution"
            optional
            value={plan?.employerContributionCents}
            onChange={(cents) => onChange(setSectionField(input, "seRetirement", "employerContributionCents", cents))}
          />
          {plan?.planType === "solo_401k" && (
            <MoneyInput
              id="breaks-se-retirement-deferral"
              label="Employee elective deferrals"
              optional
              value={plan.employeeDeferralCents}
              onChange={(cents) => onChange(setSectionField(input, "seRetirement", "employeeDeferralCents", cents))}
            />
          )}
          {isJoint(input) && (
            <OwnerField
              label="Whose business sponsors the plan"
              owner={plan?.owner}
              onSelect={(owner) => {
                const next = setSectionField(input, "seRetirement", "owner", owner);
                const nextOwner = owner ?? input.scheduleCOwner ?? "primary";
                const ref = next.seRetirement?.scheduleCBusinessId;
                const valid =
                  !ref ||
                  (next.scheduleCBusinesses ?? []).some(
                    (b) => (b.owner ?? "primary") === nextOwner && (b.id === ref || b.businessName === ref),
                  );
                onChange(valid ? next : setSectionField(next, "seRetirement", "scheduleCBusinessId", undefined));
              }}
            />
          )}
          {sponsorOptions.length > 0 && (
            <SelectField
              label="Sponsoring Schedule C business"
              value={plan?.scheduleCBusinessId ?? ""}
              options={[{ value: "", label: "All businesses (combined SE earnings)" }, ...sponsorOptions]}
              testId="breaks-se-retirement-business"
              onChange={(value) => onChange(setSectionField(input, "seRetirement", "scheduleCBusinessId", value || undefined))}
            />
          )}
        </div>
        <ResultLine
          label="Retirement plan deduction"
          cents={breaks?.seRetirement?.deductionCents ?? fallback}
          testId="breaks-result-se-retirement"
        />
      </fieldset>
    </>
  );
}

export function AdjustmentSections(props: BreakSectionProps) {
  return (
    <>
      <IraFields {...props} />
      <StudentLoanFields {...props} />
      <EducatorFields {...props} />
      <SelfEmployedFields {...props} />
    </>
  );
}
