import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { FilingStateCode } from "../../src/tax/states/registry.js";
import type { PeriodValue, PolicyEngineInput } from "./mapper.js";
import { residentDraft } from "./multi-state-pairs.js";
import { LOCAL_TAX_PROFILES, type LocalTaxProfile, type MultiStateVector } from "./multi-state-vector.js";

const WAGES_CENTS = 12_000_000;

const LOCAL = {
  local_nyc: {
    state: "NY",
    inputs: { nyLocalResidency: { nycFullYearResident: true } },
    household: { county_str: "NEW_YORK_COUNTY_NY" },
    variable: "nyc_income_tax",
    citation: "New York Form IT-201, New York City resident tax and credits, lines 47–50 and 69–70a",
  },
  local_yonkers: {
    state: "NY",
    inputs: { nyLocalResidency: { yonkersFullYearResident: true } },
    household: { in_yonkers: true },
    variable: "ny_yonkers_income_tax",
    citation: "New York Form IT-201, Yonkers resident income tax surcharge, line 55",
  },
  local_montgomery_county: {
    state: "MD",
    inputs: { mdCounty: "Montgomery" },
    household: { county_str: "MONTGOMERY_COUNTY_MD" },
    variable: "md_local_income_tax_before_refundable_credits",
    citation: "Maryland Form 502, local income tax, line 28 and Montgomery County rate",
  },
  local_marion_county: {
    state: "IN",
    inputs: { inCounty: "Marion" },
    household: { county_str: "MARION_COUNTY_IN" },
    variable: "in_county_tax",
    citation: "Indiana Schedule CT-40 and Department of Revenue Notice #1, Marion County",
  },
  local_philadelphia: {
    state: "PA",
    inputs: {},
    person: { pa_philadelphia_wage_tax_resident: true, pa_philadelphia_wage_tax_taxable_wages: WAGES_CENTS / 100 },
    variable: "pa_philadelphia_wage_tax",
    citation: "Philadelphia Code § 19-1502, tax on residents' compensation",
    scopeGapReason: "TaxHarness does not model Philadelphia wage tax",
  },
} satisfies Record<
  string,
  {
    state: FilingStateCode;
    inputs: Partial<TaxReturnInputDraft>;
    household?: Record<string, string | boolean>;
    person?: Record<string, number | boolean>;
    variable: string;
    citation: string;
    scopeGapReason?: string;
  }
>;

export function localResidentVectors(states?: ReadonlySet<FilingStateCode>): MultiStateVector[] {
  return LOCAL_TAX_PROFILES.flatMap((profile) => {
    const spec = LOCAL[profile];
    const { state, inputs, variable, citation } = spec;
    if (states && !states.has(state)) return [];
    return ([2025, 2026] as const).map((year) => {
      const draft = { ...residentDraft(state, "single", WAGES_CENTS, 0, state, year), ...inputs };
      return {
        id: `${year}:${state}:single:${profile}`,
        state,
        residency: "full_year",
        profile,
        filingStatus: "single",
        draft,
        residentDraft: draft,
        sourceCents: WAGES_CENTS,
        incomeCents: WAGES_CENTS,
        method: {
          method: { kind: "local_tax", variable, ...("scopeGapReason" in spec ? { scopeGapReason: spec.scopeGapReason } : {}) },
          citation,
        },
        otherStates: [],
        exempt: false,
        localProfile: profile,
      };
    });
  });
}

export function localTaxSituation({ situation, year }: PolicyEngineInput, profile: LocalTaxProfile): PolicyEngineInput["situation"] {
  const spec = LOCAL[profile];
  const periodInputs = (values: Record<string, number | string | boolean>): Record<string, PeriodValue> =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { [year]: value }]));
  return {
    ...situation,
    households: { household: { ...situation.households.household, ...periodInputs("household" in spec ? spec.household : {}) } },
    people: { ...situation.people, primary: { ...situation.people.primary, ...periodInputs("person" in spec ? spec.person : {}) } },
  };
}
