import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/standard-deduction.js";
import { formatCents } from "../shared/format-cents.js";
import { HSA_FORM_8889_ANCHOR } from "../shared/review-anchor-registry.js";
import type { BreakSectionProps } from "./BreakAdjustmentSections.js";
import { type HsaCoverage, type HsaDraft, setHsaCoverage, setHsaField, setHsaSpouseCoverage } from "./break-edits.js";
import { ResultLine } from "./EditorKit.js";
import { isJoint, type Owner } from "./editor-patch.js";
import { CountInput, MoneyInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";
import { SpouseHsaCleanup } from "./SpouseHsaCleanup.js";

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

function HsaDirectContributionField({ input, onChange, hsa, who }: BreakSectionProps & { hsa: HsaDraft; who: Owner }) {
  const spouse = who === "spouse";
  const prefix = `breaks-hsa-${who}`;
  return (
    <MoneyInput
      id={`${prefix}-contributions`}
      label={spouse ? "Spouse's HSA contributions outside payroll" : "HSA contributions you made outside payroll"}
      optional
      value={spouse ? hsa.spouseDirectContributionsCents : hsa.directContributionsCents}
      onChange={(cents) => onChange(setHsaField(input, spouse ? "spouseDirectContributionsCents" : "directContributionsCents", cents))}
    />
  );
}

function HsaPerson({ input, onChange, hsa, who }: BreakSectionProps & { hsa: HsaDraft; who: Owner }) {
  const spouse = who === "spouse";
  const prefix = `breaks-hsa-${who}`;
  return (
    <div className="editor-grid">
      <HsaDirectContributionField input={input} onChange={onChange} hsa={hsa} who={who} />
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
  const hasPrimaryCoverage = hsa?.coverage === "self" || hsa?.coverage === "family";
  const hasSpouseCoverage = isJoint(input) && (hsa?.spouseCoverage === "self" || hsa?.spouseCoverage === "family");
  const showUncoveredPrimaryDirect = Boolean(hsa && !hasPrimaryCoverage && (hsa.directContributionsCents ?? 0) > 0);
  const showUncoveredPrimaryAgeConflict = Boolean(hsa && !hasPrimaryCoverage && hsaAgeState(input, hsa, "primary").conflict);
  const showUncoveredSpouseDirect = Boolean(hsa && !hasSpouseCoverage && isJoint(input) && (hsa.spouseDirectContributionsCents ?? 0) > 0);
  const showUncoveredSpouseAgeConflict = Boolean(hsa && !hasSpouseCoverage && isJoint(input) && hsaAgeState(input, hsa, "spouse").conflict);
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
      {hsa && hasPrimaryCoverage && <HsaPerson input={input} onChange={onChange} hsa={hsa} who="primary" />}
      {hsa && (showUncoveredPrimaryDirect || showUncoveredPrimaryAgeConflict) && (
        <div className="editor-grid">
          {showUncoveredPrimaryDirect && <HsaDirectContributionField input={input} onChange={onChange} hsa={hsa} who="primary" />}
          {showUncoveredPrimaryAgeConflict && <HsaAgeField input={input} onChange={onChange} hsa={hsa} who="primary" />}
        </div>
      )}
      {hsa && hasSpouseCoverage && <HsaPerson input={input} onChange={onChange} hsa={hsa} who="spouse" />}
      {hsa && (showUncoveredSpouseDirect || showUncoveredSpouseAgeConflict) && (
        <div className="editor-grid">
          {showUncoveredSpouseDirect && <HsaDirectContributionField input={input} onChange={onChange} hsa={hsa} who="spouse" />}
          {showUncoveredSpouseAgeConflict && <HsaAgeField input={input} onChange={onChange} hsa={hsa} who="spouse" />}
        </div>
      )}
      {hsa && hasPrimaryCoverage && (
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
