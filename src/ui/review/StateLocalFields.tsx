import {
  IN_COUNTIES,
  type InCounty,
  type MctmtZone,
  MD_COUNTIES,
  type MdCounty,
  type TaxReturnInputDraft,
} from "../../tax/core/schemas.js";
import { assessNyLocalDuration } from "../../tax/states/client.js";
import {
  FORM_8958_ANCHOR,
  IA_SURTAX_ANCHOR,
  IN_COUNTY_ANCHOR,
  MCTMT_ZONE_ANCHOR,
  MD_COUNTY_ANCHOR,
  NH_EXEMPT_MUNICIPAL_INTEREST_ANCHOR,
  NYC_FULL_YEAR_RESIDENT_ANCHOR,
  OR_METRO_SHS_RESIDENT_ANCHOR,
} from "../shared/review-anchor-registry.js";
import { isJoint, pruned, setReturnField, withField } from "./editor-patch.js";
import { residencyEntries } from "./multi-state-edits.js";
import { MoneyInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField, ChoiceGroup, SelectField } from "./ReviewSelect.js";

interface StateLocalProps {
  input: TaxReturnInputDraft;
  onChange: (next: TaxReturnInputDraft) => void;
}

const MD_OPTIONS = [{ value: "", label: "Not selected" }, ...MD_COUNTIES.map((county) => ({ value: county, label: county }))];
const IN_OPTIONS = [{ value: "", label: "Not selected" }, ...IN_COUNTIES.map((county) => ({ value: county, label: county }))];
const MCTMT_OPTIONS: readonly { value: "" | MctmtZone; label: string }[] = [
  { value: "", label: "Not selected" },
  { value: "zone1", label: "Zone 1 (NYC)" },
  { value: "zone2", label: "Zone 2 (Suburban MCTD)" },
  { value: "none", label: "Outside MCTD (none)" },
];

const MD_COUNTY_SET: ReadonlySet<string> = new Set(MD_COUNTIES);
const IN_COUNTY_SET: ReadonlySet<string> = new Set(IN_COUNTIES);

function isMdCounty(value: string): value is MdCounty {
  return MD_COUNTY_SET.has(value);
}

function isInCounty(value: string): value is InCounty {
  return IN_COUNTY_SET.has(value);
}

function isMctmtZone(value: string): value is MctmtZone {
  return value === "zone1" || value === "zone2" || value === "none";
}

function isValidIaSurtaxRate(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return true;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 0.2;
}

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

function activeStateSet(input: TaxReturnInputDraft): ReadonlySet<string> {
  const entries = residencyEntries(input);
  if (entries.length > 0) return new Set(entries.map((entry) => entry.state));
  return input.state && input.state !== "none" ? new Set([input.state]) : new Set();
}

type NyLocalResidency = NonNullable<TaxReturnInputDraft["nyLocalResidency"]>;

const FULL_YEAR_FIELDS: readonly (keyof NyLocalResidency)[] = ["nycFullYearResident", "yonkersFullYearResident"];
const NYC_PART_YEAR_FIELDS: readonly (keyof NyLocalResidency)[] = [
  "nycPartYearResident",
  "nycMonthsResident",
  "nycPartYearTaxableIncomeCents",
];
const YONKERS_PART_YEAR_FIELDS: readonly (keyof NyLocalResidency)[] = [
  "yonkersPartYearResident",
  "yonkersMonthsResident",
  "yonkersPartYearNetStateTaxCents",
];

export function StateLocalFields({ input, onChange }: StateLocalProps) {
  const states = activeStateSet(input);
  const showMd = states.has("MD") || input.mdCounty !== undefined;
  const showIn = states.has("IN") || input.inCounty !== undefined;
  const showIa = states.has("IA") || input.iaSchoolDistrictSurtaxRate !== undefined;
  const showNy = states.has("NY") || input.mctmtZone !== undefined || input.nyLocalResidency !== undefined;
  const showOr = states.has("OR") || input.orLocalResidency !== undefined;
  const showNh = states.has("NH") || input.nhExemptMunicipalInterestCents !== undefined;
  const showForm8958 = input.filingStatus === "mfs" || input.form8958 !== undefined;

  if (!showMd && !showIn && !showIa && !showNy && !showOr && !showNh && !showForm8958) return null;

  const nyEntry = residencyEntries(input).find((entry) => entry.state === "NY");
  const nyFullYearAllowed = !nyEntry || nyEntry.residency === "full_year";
  const nyPartYearAllowed = nyEntry?.residency !== "nonresident";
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
  });
  const citiesExclusive = !isJoint(input);
  const mctmtValue = input.mctmtZone ?? input.nyLocalResidency?.mctmtZone ?? "";
  const metroShsValue =
    input.orLocalResidency?.metroShsResident === undefined ? undefined : input.orLocalResidency.metroShsResident ? "yes" : "no";
  const multnomahPfaValue =
    input.orLocalResidency?.multnomahPfaResident === undefined ? undefined : input.orLocalResidency.multnomahPfaResident ? "yes" : "no";

  function patchNyResidency(set: NyLocalResidency, clear: readonly (keyof NyLocalResidency)[]) {
    const next: NyLocalResidency = { ...input.nyLocalResidency };
    for (const field of clear) Reflect.deleteProperty(next, field);
    onChange(setReturnField(input, "nyLocalResidency", pruned({ ...next, ...set })));
  }

  function setMonths(field: "nycMonthsResident" | "yonkersMonthsResident", text: string) {
    const months = parseMonthCount(text);
    patchNyResidency(months === undefined ? {} : { [field]: months }, [field]);
  }

  function setOptionalCents(field: "nycPartYearTaxableIncomeCents" | "yonkersPartYearNetStateTaxCents", cents: number | undefined) {
    patchNyResidency(cents === undefined ? {} : { [field]: cents }, [field]);
  }

  function setMctmtZone(value: string) {
    const zone = isMctmtZone(value) ? value : undefined;
    const withTop = setReturnField(input, "mctmtZone", zone);
    const nextNy = pruned(withField(withTop.nyLocalResidency ?? {}, "mctmtZone", zone));
    onChange(setReturnField(withTop, "nyLocalResidency", nextNy));
  }

  function setOrField(field: "metroShsResident" | "multnomahPfaResident", choice: string) {
    const nextOr = pruned(withField(input.orLocalResidency ?? {}, field, choice === "yes"));
    onChange(setReturnField(input, "orLocalResidency", nextOr));
  }

  return (
    <fieldset className="multistate-ostc" data-testid="state-local-tax-fields">
      <legend>State and local tax details</legend>
      <div className="multistate-grid">
        {showMd && (
          <SelectField
            id={MD_COUNTY_ANCHOR}
            label="Maryland county or Baltimore City"
            value={input.mdCounty ?? ""}
            options={MD_OPTIONS}
            testId="state-local-md-county"
            onChange={(value) => onChange(setReturnField(input, "mdCounty", isMdCounty(value) ? value : undefined))}
          />
        )}
        {showIn && (
          <SelectField
            id={IN_COUNTY_ANCHOR}
            label="Indiana county of residence (Jan 1)"
            value={input.inCounty ?? ""}
            options={IN_OPTIONS}
            testId="state-local-in-county"
            onChange={(value) => onChange(setReturnField(input, "inCounty", isInCounty(value) ? value : undefined))}
          />
        )}
        {showIa && (
          <TextInput
            id={IA_SURTAX_ANCHOR}
            label="Iowa school district surtax rate (decimal, e.g. 0.05 or 0)"
            value={input.iaSchoolDistrictSurtaxRate === undefined ? "" : String(input.iaSchoolDistrictSurtaxRate)}
            optional
            validate={isValidIaSurtaxRate}
            error="Enter a decimal rate between 0 and 0.20 (for example 0.05 for 5%)."
            sameValue={(draft) => draft.trim() !== "" && Number(draft) === input.iaSchoolDistrictSurtaxRate}
            onChange={(text) =>
              onChange(setReturnField(input, "iaSchoolDistrictSurtaxRate", text.trim() === "" ? undefined : Number(text.trim())))
            }
          />
        )}
        {showNy && (
          <SelectField
            id={MCTMT_ZONE_ANCHOR}
            label="New York MCTMT zone (self-employment)"
            value={mctmtValue}
            options={MCTMT_OPTIONS}
            testId="state-local-mctmt-zone"
            onChange={setMctmtZone}
          />
        )}
        {showNh && (
          <MoneyInput
            id={NH_EXEMPT_MUNICIPAL_INTEREST_ANCHOR}
            label="New Hampshire-exempt municipal bond interest"
            optional
            value={input.nhExemptMunicipalInterestCents}
            onChange={(cents) => onChange(setReturnField(input, "nhExemptMunicipalInterestCents", cents))}
          />
        )}
      </div>
      {showNy && (
        <div id={NYC_FULL_YEAR_RESIDENT_ANCHOR} className="multistate-entries" tabIndex={-1}>
          {nyFullYearAllowed && (
            <>
              <CheckboxField
                label="Full-year New York City resident"
                checked={input.nyLocalResidency?.nycFullYearResident === true}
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
                checked={input.nyLocalResidency?.yonkersFullYearResident === true}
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
                checked={input.nyLocalResidency?.nycPartYearResident === true}
                testId="state-local-nyc-part-year"
                onChange={(checked) =>
                  patchNyResidency(
                    checked ? { nycPartYearResident: true } : {},
                    checked ? (citiesExclusive ? FULL_YEAR_FIELDS : ["nycFullYearResident"]) : NYC_PART_YEAR_FIELDS,
                  )
                }
              />
              {input.nyLocalResidency?.nycPartYearResident === true && (
                <>
                  <TextInput
                    id="state-local-nyc-months"
                    label="Months lived in New York City (0–12)"
                    value={input.nyLocalResidency.nycMonthsResident === undefined ? "" : String(input.nyLocalResidency.nycMonthsResident)}
                    optional
                    validate={isValidMonthCount}
                    error="Enter a whole number from 0 to 12."
                    sameValue={(draft) => draft.trim() !== "" && parseMonthCount(draft) === input.nyLocalResidency?.nycMonthsResident}
                    onChange={(text) => setMonths("nycMonthsResident", text)}
                  />
                  {(nyDuration.nycNeedsShortStayIncome ||
                    input.nyLocalResidency.nycMonthsResident === 0 ||
                    input.nyLocalResidency.nycPartYearTaxableIncomeCents !== undefined) && (
                    <MoneyInput
                      id="state-local-nyc-part-year-taxable-income"
                      label="New York City resident-period taxable income (Form IT-360.1 line 47)"
                      optional
                      value={input.nyLocalResidency.nycPartYearTaxableIncomeCents}
                      onChange={(cents) => setOptionalCents("nycPartYearTaxableIncomeCents", cents)}
                    />
                  )}
                </>
              )}
              <CheckboxField
                label="Part-year Yonkers resident"
                checked={input.nyLocalResidency?.yonkersPartYearResident === true}
                testId="state-local-yonkers-part-year"
                onChange={(checked) =>
                  patchNyResidency(
                    checked ? { yonkersPartYearResident: true } : {},
                    checked ? (citiesExclusive ? FULL_YEAR_FIELDS : ["yonkersFullYearResident"]) : YONKERS_PART_YEAR_FIELDS,
                  )
                }
              />
              {input.nyLocalResidency?.yonkersPartYearResident === true && (
                <>
                  <TextInput
                    id="state-local-yonkers-months"
                    label={
                      nyDuration.yonkersHasExplicitAllocation
                        ? "Months lived in Yonkers (0–12, optional with Form IT-360.1 allocation)"
                        : "Months lived in Yonkers (0–12)"
                    }
                    value={
                      input.nyLocalResidency.yonkersMonthsResident === undefined ? "" : String(input.nyLocalResidency.yonkersMonthsResident)
                    }
                    optional
                    validate={isValidMonthCount}
                    error="Enter a whole number from 0 to 12."
                    sameValue={(draft) => draft.trim() !== "" && parseMonthCount(draft) === input.nyLocalResidency?.yonkersMonthsResident}
                    onChange={(text) => setMonths("yonkersMonthsResident", text)}
                  />
                  {(nyDuration.yonkersNeedsShortStayAllocation ||
                    (input.nyLocalResidency.yonkersMonthsResident === 0 &&
                      input.nyLocalResidency.yonkersIncomePercentageBps === undefined) ||
                    input.nyLocalResidency.yonkersPartYearNetStateTaxCents !== undefined) && (
                    <MoneyInput
                      id="state-local-yonkers-part-year-net-tax"
                      label="Yonkers resident-period net state tax (Form IT-360.1 line 74/75)"
                      optional
                      value={input.nyLocalResidency.yonkersPartYearNetStateTaxCents}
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
        </div>
      )}
      {showOr && (
        <>
          <ChoiceGroup
            id={OR_METRO_SHS_RESIDENT_ANCHOR}
            legend="Did you live in the Oregon Portland Metro Supportive Housing Services (SHS) district?"
            value={metroShsValue}
            testId="state-local-or-metro-shs"
            options={[
              { value: "yes", label: "Yes" },
              { value: "no", label: "No" },
            ]}
            onChange={(choice) => setOrField("metroShsResident", choice)}
          />
          <ChoiceGroup
            legend="Did you live in Multnomah County, Oregon (Preschool for All tax)?"
            value={multnomahPfaValue}
            testId="state-local-or-multnomah-pfa"
            options={[
              { value: "yes", label: "Yes" },
              { value: "no", label: "No" },
            ]}
            onChange={(choice) => setOrField("multnomahPfaResident", choice)}
          />
        </>
      )}
      {showForm8958 && (
        <fieldset id={FORM_8958_ANCHOR} className="multistate-ostc" tabIndex={-1} data-testid="state-local-form8958">
          <legend>Community property allocation (Form 8958)</legend>
          <p className="field-hint">
            {input.form8958
              ? "Form 8958 community property allocations are present on this return. Review or adjust them in the JSON inspector below."
              : "Married filing separately in a community property state requires Form 8958 allocation details. Add form8958 in the JSON inspector below."}
          </p>
        </fieldset>
      )}
    </fieldset>
  );
}
