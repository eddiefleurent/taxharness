import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { assessNyLocalDuration } from "../../tax/states/client.js";
import { NYC_FULL_YEAR_RESIDENT_ANCHOR, NYC_UNDER4_CARE_EXPENSES_ANCHOR } from "../shared/review-anchor-registry.js";
import { isJoint, pruned, setReturnField } from "./editor-patch.js";
import { residencyEntries } from "./multi-state-edits.js";
import { MoneyInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField } from "./ReviewSelect.js";

interface NyLocalFieldsProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
}

type NyLocalResidency = NonNullable<TaxReturnInputDraft["nyLocalResidency"]>;
type NyOptionalMoneyField =
  | "nycPartYearTaxableIncomeCents"
  | "nycPartYearNyAgiCents"
  | "nycPartYearFederalAgiCents"
  | "nycUnder4CareExpensesCents"
  | "yonkersPartYearNetStateTaxCents";

const FULL_YEAR_FIELDS: readonly (keyof NyLocalResidency)[] = ["nycFullYearResident", "yonkersFullYearResident"];
const NYC_PART_YEAR_FIELDS: readonly (keyof NyLocalResidency)[] = [
  "nycPartYearResident",
  "nycMonthsResident",
  "nycPartYearTaxableIncomeCents",
  "nycPartYearNyAgiCents",
  "nycPartYearFederalAgiCents",
];
const YONKERS_PART_YEAR_FIELDS: readonly (keyof NyLocalResidency)[] = [
  "yonkersPartYearResident",
  "yonkersMonthsResident",
  "yonkersPartYearNetStateTaxCents",
];

function isValidMonthCount(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return true;
  if (!/^\d+$/.test(trimmed)) return false;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 12;
}

function parseMonthCount(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "" || !/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 12 ? parsed : undefined;
}

export function NyLocalFields({ input, result, onChange }: NyLocalFieldsProps) {
  const nyEntry = residencyEntries(input).find((entry) => entry.state === "NY");
  const nyFullYearAllowed = !nyEntry || nyEntry.residency === "full_year";
  const nyPartYearAllowed = nyEntry?.residency !== "nonresident";
  const nyResultWarnings =
    result?.stateReturns?.find((entry) => entry.code === "NY")?.warnings ?? (result?.state.code === "NY" ? result.state.warnings : []);
  const nycEitcEligible = nyResultWarnings.some(
    (warning) => warning.code === "NY_PART_YEAR_LOCAL_INCOME_REQUIRED" && warning.message.includes("nycPartYearNyAgiCents"),
  );
  const nycCdccRefundableEligible = nyResultWarnings.some(
    (warning) => warning.code === "NY_PART_YEAR_LOCAL_INCOME_REQUIRED" && warning.message.includes("nycPartYearFederalAgiCents"),
  );
  const nyDuration = assessNyLocalDuration({
    taxYear: input.taxYear,
    filingStatus: input.filingStatus,
    qualifyingSurvivingSpouse: input.qualifyingSurvivingSpouse,
    nyStateResidency: nyEntry?.residency,
    nyStateResidentMonths: nyEntry?.residentMonths,
    nyStateResidentDays: nyEntry?.residentDays,
    nyStateStartDate: nyEntry?.startDate,
    nyStateEndDate: nyEntry?.endDate,
    nyLocalResidency: input.nyLocalResidency,
    nycEitcEligible,
    nycCdccRefundableEligible,
  });
  const citiesExclusive = !isJoint(input);
  const local = input.nyLocalResidency;

  function patchNyResidency(set: NyLocalResidency, clear: readonly (keyof NyLocalResidency)[]) {
    const next: NyLocalResidency = { ...input.nyLocalResidency };
    for (const field of clear) Reflect.deleteProperty(next, field);
    onChange(setReturnField(input, "nyLocalResidency", pruned({ ...next, ...set })));
  }

  function setMonths(field: "nycMonthsResident" | "yonkersMonthsResident", text: string) {
    const months = parseMonthCount(text);
    patchNyResidency(months === undefined ? {} : { [field]: months }, [field]);
  }

  function setOptionalCents(field: NyOptionalMoneyField, cents: number | undefined) {
    patchNyResidency(cents === undefined ? {} : { [field]: cents }, [field]);
  }

  const showNycTaxable =
    nyDuration.nycNeedsShortStayIncome || local?.nycMonthsResident === 0 || local?.nycPartYearTaxableIncomeCents !== undefined;
  const showNycNyAgi =
    nyDuration.nycNeedsShortStayNyAgi ||
    local?.nycMonthsResident === 0 ||
    local?.nycPartYearNyAgiCents !== undefined ||
    (result?.federal.earnedIncomeCreditCents ?? 0) > 0 ||
    input.earnedIncomeCredit !== undefined;
  const showNycFederalAgi =
    nyDuration.nycNeedsShortStayFederalAgi ||
    local?.nycPartYearFederalAgiCents !== undefined ||
    (input.dependentCareExpensesCents ?? 0) > 0;
  const hasNycResidency = local?.nycFullYearResident === true || local?.nycPartYearResident === true;
  const showNycUnder4Care =
    hasNycResidency && ((input.dependentCareExpensesCents ?? 0) > 0 || local?.nycUnder4CareExpensesCents !== undefined);

  return (
    <div id={NYC_FULL_YEAR_RESIDENT_ANCHOR} className="multistate-entries" tabIndex={-1}>
      {nyFullYearAllowed && (
        <>
          <CheckboxField
            label="Full-year New York City resident"
            checked={local?.nycFullYearResident === true}
            testId="state-local-nyc-resident"
            onChange={(checked) =>
              patchNyResidency(
                checked ? { nycFullYearResident: true } : {},
                checked
                  ? citiesExclusive
                    ? ["yonkersFullYearResident", ...NYC_PART_YEAR_FIELDS, ...YONKERS_PART_YEAR_FIELDS]
                    : NYC_PART_YEAR_FIELDS
                  : ["nycFullYearResident"],
              )
            }
          />
          <CheckboxField
            label="Full-year Yonkers resident"
            checked={local?.yonkersFullYearResident === true}
            testId="state-local-yonkers-resident"
            onChange={(checked) =>
              patchNyResidency(
                checked ? { yonkersFullYearResident: true } : {},
                checked
                  ? citiesExclusive
                    ? ["nycFullYearResident", ...NYC_PART_YEAR_FIELDS, ...YONKERS_PART_YEAR_FIELDS]
                    : YONKERS_PART_YEAR_FIELDS
                  : ["yonkersFullYearResident"],
              )
            }
          />
        </>
      )}
      {nyPartYearAllowed && (
        <>
          <CheckboxField
            label="Part-year New York City resident"
            checked={local?.nycPartYearResident === true}
            testId="state-local-nyc-part-year"
            onChange={(checked) =>
              patchNyResidency(
                checked ? { nycPartYearResident: true } : {},
                checked ? (citiesExclusive ? FULL_YEAR_FIELDS : ["nycFullYearResident"]) : NYC_PART_YEAR_FIELDS,
              )
            }
          />
          {local?.nycPartYearResident === true && (
            <>
              <TextInput
                id="state-local-nyc-months"
                label="Months lived in New York City (0–12)"
                value={local.nycMonthsResident === undefined ? "" : String(local.nycMonthsResident)}
                optional
                validate={isValidMonthCount}
                error="Enter a whole number from 0 to 12."
                sameValue={(draft) => draft.trim() !== "" && parseMonthCount(draft) === local.nycMonthsResident}
                onChange={(text) => setMonths("nycMonthsResident", text)}
              />
              {showNycTaxable && (
                <MoneyInput
                  id="state-local-nyc-part-year-taxable-income"
                  label="New York City resident-period taxable income (Form IT-360.1 line 47)"
                  optional
                  value={local.nycPartYearTaxableIncomeCents}
                  onChange={(cents) => setOptionalCents("nycPartYearTaxableIncomeCents", cents)}
                />
              )}
              {showNycNyAgi && (
                <MoneyInput
                  id="state-local-nyc-part-year-ny-agi"
                  label="New York City resident-period NY AGI (Form IT-360.1 line 20, col B)"
                  signed
                  optional
                  value={local.nycPartYearNyAgiCents}
                  onChange={(cents) => setOptionalCents("nycPartYearNyAgiCents", cents)}
                />
              )}
              {showNycFederalAgi && (
                <MoneyInput
                  id="state-local-nyc-part-year-federal-agi"
                  label="New York City resident-period federal AGI (Form IT-360.1 line 18, col B)"
                  signed
                  optional
                  value={local.nycPartYearFederalAgiCents}
                  onChange={(cents) => setOptionalCents("nycPartYearFederalAgiCents", cents)}
                />
              )}
            </>
          )}
          <CheckboxField
            label="Part-year Yonkers resident"
            checked={local?.yonkersPartYearResident === true}
            testId="state-local-yonkers-part-year"
            onChange={(checked) =>
              patchNyResidency(
                checked ? { yonkersPartYearResident: true } : {},
                checked ? (citiesExclusive ? FULL_YEAR_FIELDS : ["yonkersFullYearResident"]) : YONKERS_PART_YEAR_FIELDS,
              )
            }
          />
          {local?.yonkersPartYearResident === true && (
            <>
              <TextInput
                id="state-local-yonkers-months"
                label={
                  nyDuration.yonkersHasExplicitAllocation
                    ? "Months lived in Yonkers (0–12, optional with Form IT-360.1 allocation)"
                    : "Months lived in Yonkers (0–12)"
                }
                value={local.yonkersMonthsResident === undefined ? "" : String(local.yonkersMonthsResident)}
                optional
                validate={isValidMonthCount}
                error="Enter a whole number from 0 to 12."
                sameValue={(draft) => draft.trim() !== "" && parseMonthCount(draft) === local.yonkersMonthsResident}
                onChange={(text) => setMonths("yonkersMonthsResident", text)}
              />
              {(nyDuration.yonkersNeedsShortStayAllocation ||
                (local.yonkersMonthsResident === 0 && local.yonkersIncomePercentageBps === undefined) ||
                local.yonkersPartYearNetStateTaxCents !== undefined) && (
                <MoneyInput
                  id="state-local-yonkers-part-year-net-tax"
                  label="Yonkers resident-period net state tax (Form IT-360.1 line 74/75)"
                  optional
                  value={local.yonkersPartYearNetStateTaxCents}
                  onChange={(cents) => setOptionalCents("yonkersPartYearNetStateTaxCents", cents)}
                />
              )}
            </>
          )}
          {nyDuration.warnings.map((warning) => (
            <p key={warning.code} className="field-error" role="alert" data-testid="state-local-ny-duration-error">
              {warning.message}
            </p>
          ))}
        </>
      )}
      {showNycUnder4Care && (
        <MoneyInput
          id={NYC_UNDER4_CARE_EXPENSES_ANCHOR}
          label="New York City child care expenses for children under age 4 (Form IT-216)"
          optional
          value={local?.nycUnder4CareExpensesCents}
          onChange={(cents) => setOptionalCents("nycUnder4CareExpensesCents", cents)}
        />
      )}
    </div>
  );
}
