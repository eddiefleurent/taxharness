import {
  IN_COUNTIES,
  type InCounty,
  type MctmtZone,
  MD_COUNTIES,
  type MdCounty,
  type TaxReturnInputDraft,
} from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import {
  FORM_8958_ANCHOR,
  IA_SURTAX_ANCHOR,
  IN_COUNTY_ANCHOR,
  MCTMT_ZONE_ANCHOR,
  MD_COUNTY_ANCHOR,
  NC_SCHEDULE_S_ADDITIONS_ANCHOR,
  NH_EXEMPT_MUNICIPAL_INTEREST_ANCHOR,
  OR_METRO_SHS_RESIDENT_ANCHOR,
  SC_OTHER_ADDITIONS_ANCHOR,
  SC_OTHER_SUBTRACTIONS_ANCHOR,
} from "../shared/review-anchor-registry.js";
import { pruned, setReturnField, withField } from "./editor-patch.js";
import { residencyEntries } from "./multi-state-edits.js";
import { NyLocalFields } from "./NyLocalFields.js";
import { MoneyInput, TextInput } from "./ReviewInputs.js";
import { ChoiceGroup, SelectField } from "./ReviewSelect.js";

interface StateLocalProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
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

function activeStateSet(input: TaxReturnInputDraft): ReadonlySet<string> {
  const entries = residencyEntries(input);
  if (entries.length > 0) return new Set(entries.map((entry) => entry.state));
  return input.state && input.state !== "none" ? new Set([input.state]) : new Set();
}

export function StateLocalFields({ input, result, onChange }: StateLocalProps) {
  const states = activeStateSet(input);
  const showMd = states.has("MD") || input.mdCounty !== undefined;
  const showIn = states.has("IN") || input.inCounty !== undefined;
  const showIa = states.has("IA") || input.iaSchoolDistrictSurtaxRate !== undefined;
  const showNy = states.has("NY") || input.mctmtZone !== undefined || input.nyLocalResidency !== undefined;
  const showOr = states.has("OR") || input.orLocalResidency !== undefined;
  const showNh = states.has("NH") || input.nhExemptMunicipalInterestCents !== undefined;
  const showNc = states.has("NC") || (input.ncScheduleSAdditionsCents ?? 0) !== 0;
  const showSc = states.has("SC") || (input.scOtherAdditionsCents ?? 0) !== 0 || (input.scOtherSubtractionsCents ?? 0) !== 0;
  const showForm8958 = input.filingStatus === "mfs" || input.form8958 !== undefined;

  if (!showMd && !showIn && !showIa && !showNy && !showOr && !showNh && !showNc && !showSc && !showForm8958) return null;

  const mctmtValue = input.mctmtZone ?? input.nyLocalResidency?.mctmtZone ?? "";
  const metroShsValue =
    input.orLocalResidency?.metroShsResident === undefined ? undefined : input.orLocalResidency.metroShsResident ? "yes" : "no";
  const multnomahPfaValue =
    input.orLocalResidency?.multnomahPfaResident === undefined ? undefined : input.orLocalResidency.multnomahPfaResident ? "yes" : "no";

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
        {showNc && (
          <MoneyInput
            id={NC_SCHEDULE_S_ADDITIONS_ANCHOR}
            label="North Carolina Schedule S additions (Form D-400 Schedule S Part A)"
            optional
            value={input.ncScheduleSAdditionsCents}
            onChange={(cents) => onChange(setReturnField(input, "ncScheduleSAdditionsCents", cents))}
          />
        )}
        {showSc && (
          <>
            <MoneyInput
              id={SC_OTHER_ADDITIONS_ANCHOR}
              label="South Carolina other additions (SC1040 lines b / e)"
              optional
              value={input.scOtherAdditionsCents}
              onChange={(cents) => onChange(setReturnField(input, "scOtherAdditionsCents", cents))}
            />
            <MoneyInput
              id={SC_OTHER_SUBTRACTIONS_ANCHOR}
              label="South Carolina other subtractions (SC1040 line h)"
              optional
              value={input.scOtherSubtractionsCents}
              onChange={(cents) => onChange(setReturnField(input, "scOtherSubtractionsCents", cents))}
            />
          </>
        )}
      </div>
      {showNy && <NyLocalFields input={input} result={result} onChange={onChange} />}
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
