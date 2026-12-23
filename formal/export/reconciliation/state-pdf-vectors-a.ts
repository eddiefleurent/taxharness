import type { OfficialStateTemplateKey } from "../../../src/export/acroform-manifest.js";
import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";

export interface StatePdfVector {
  label: string;
  state:
    | "NC"
    | "CA"
    | "NY"
    | "NJ"
    | "VA"
    | "MA"
    | "IL"
    | "PA"
    | "OH"
    | "GA"
    | "MI"
    | "CO"
    | "AZ"
    | "MD"
    | "IN"
    | "WI"
    | "MN"
    | "UT"
    | "IA"
    | "KS"
    | "LA"
    | "KY"
    | "OR"
    | "AR"
    | "ID"
    | "DC"
    | "MT"
    | "NE"
    | "DE"
    | "VT"
    | "MS"
    | "ND"
    | "RI"
    | "AL"
    | "HI"
    | "ME"
    | "MO"
    | "OK";
  expectedTemplates: readonly OfficialStateTemplateKey[];
  draft: TaxReturnInputDraft;
}

export function stateVectorDraft(
  state: StatePdfVector["state"],
  wagesCents: number,
  stateWithheldCents: number,
  estCents: number,
  partYear?: { residency?: "part_year" | "nonresident"; startDate?: string; endDate?: string; residentDays?: number; apportionmentRatio: number },
): TaxReturnInputDraft {
  const residency = partYear?.residency ?? "part_year";
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: `w2-${state.toLowerCase()}`,
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.16),
        state,
        box16StateWagesCents: partYear ? Math.round(wagesCents * partYear.apportionmentRatio) : wagesCents,
        box17StateWithheldCents: stateWithheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: estCents },
    ...(partYear ? { partYearStates: [{ state, ...partYear, residency }] } : {}),
  };
}

export const STATE_PDF_VECTORS_PART_A: readonly StatePdfVector[] = [
  { label: "state-nc-full", state: "NC", expectedTemplates: ["nc_d400"], draft: stateVectorDraft("NC", 11_000_000, 400_000, 50_000) },
  {
    label: "state-nc-part-year",
    state: "NC",
    expectedTemplates: ["nc_d400", "nc_d400_pn"],
    draft: stateVectorDraft("NC", 11_000_000, 200_000, 25_000, {
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  { label: "state-ca-full", state: "CA", expectedTemplates: ["ca_540"], draft: stateVectorDraft("CA", 12_500_000, 650_000, 100_000) },
  {
    label: "state-ca-part-year",
    state: "CA",
    expectedTemplates: ["ca_540nr"],
    draft: stateVectorDraft("CA", 12_500_000, 320_000, 50_000, {
      startDate: "2025-07-01",
      endDate: "2025-12-31",
      residentDays: 184,
      apportionmentRatio: 0.50411,
    }),
  },
  { label: "state-ny-full", state: "NY", expectedTemplates: ["ny_it201"], draft: stateVectorDraft("NY", 13_000_000, 600_000, 50_000) },
  {
    label: "state-ca-credit-schedule",
    state: "CA",
    expectedTemplates: ["ca_540", "ca_540_s"],
    draft: {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Corp",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 2_000_000,
          state: "CA",
          box16StateWagesCents: 12_000_000,
          box17StateWithheldCents: 700_000,
        },
        {
          id: "w-ny",
          owner: "primary",
          employer: "NY Corp",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 1_400_000,
          state: "NY",
          box16StateWagesCents: 8_000_000,
          box17StateWithheldCents: 450_000,
        },
      ],
      partYearStates: [
        { state: "CA", residency: "full_year", apportionmentRatio: 1 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 8_000_000, doubleTaxedIncomeCents: 8_000_000 },
      ],
    },
  },
  {
    label: "state-ny-credit-schedule",
    state: "NY",
    expectedTemplates: ["ny_it201", "ny_it112r"],
    draft: {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w-ny",
          owner: "primary",
          employer: "NY Corp",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_800_000,
          state: "NY",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 600_000,
        },
        {
          id: "w-nj",
          owner: "primary",
          employer: "NJ Corp",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_800_000,
          state: "NJ",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 500_000,
        },
      ],
      partYearStates: [
        { state: "NY", residency: "full_year", apportionmentRatio: 1 },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000, doubleTaxedIncomeCents: 10_000_000 },
      ],
    },
  },
  {
    label: "state-ny-part-year",
    state: "NY",
    expectedTemplates: ["ny_it203"],
    draft: stateVectorDraft("NY", 13_000_000, 300_000, 40_000, {
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-nj-full",
    state: "NJ",
    expectedTemplates: ["nj_1040"],
    draft: {
      ...stateVectorDraft("NJ", 11_500_000, 450_000, 40_000),
      form1099Divs: [
        {
          id: "div-nj-treasury",
          payer: "Synthetic Brokerage",
          box1aOrdinaryDividendsCents: 2_000_000,
          box1bQualifiedDividendsCents: 0,
          usTreasuryDividendCents: 500_000,
        },
      ],
    },
  },
  { label: "state-va-full", state: "VA", expectedTemplates: ["va_760"], draft: stateVectorDraft("VA", 10_500_000, 480_000, 30_000) },
  { label: "state-ma-full", state: "MA", expectedTemplates: ["ma_form1"], draft: stateVectorDraft("MA", 12_000_000, 520_000, 40_000) },
  { label: "state-il-full", state: "IL", expectedTemplates: ["il_1040"], draft: stateVectorDraft("IL", 11_000_000, 600_000, 50_000) },
  { label: "state-pa-full", state: "PA", expectedTemplates: ["pa_40"], draft: stateVectorDraft("PA", 10_500_000, 480_000, 30_000) },
  { label: "state-oh-full", state: "OH", expectedTemplates: ["oh_it1040"], draft: stateVectorDraft("OH", 11_000_000, 400_000, 50_000) },
  { label: "state-ga-full", state: "GA", expectedTemplates: ["ga_500"], draft: stateVectorDraft("GA", 11_000_000, 700_000, 50_000) },
  { label: "state-mi-full", state: "MI", expectedTemplates: ["mi_1040"], draft: stateVectorDraft("MI", 11_000_000, 600_000, 50_000) },
  { label: "state-co-full", state: "CO", expectedTemplates: ["co_dr0104"], draft: stateVectorDraft("CO", 11_000_000, 400_000, 50_000) },
  { label: "state-az-full", state: "AZ", expectedTemplates: ["az_140"], draft: stateVectorDraft("AZ", 11_000_000, 400_000, 50_000) },
  {
    label: "state-md-full",
    state: "MD",
    expectedTemplates: ["md_502"],
    draft: { ...stateVectorDraft("MD", 11_000_000, 400_000, 50_000), mdCounty: "Montgomery" },
  },
  {
    label: "state-in-full",
    state: "IN",
    expectedTemplates: ["in_it40"],
    draft: { ...stateVectorDraft("IN", 11_000_000, 400_000, 50_000), inCounty: "Marion" },
  },
  {
    label: "state-nj-part-year",
    state: "NJ",
    expectedTemplates: ["nj_1040"],
    draft: stateVectorDraft("NJ", 11_500_000, 240_000, 20_000, {
      residency: "part_year",
      startDate: "2025-07-01",
      endDate: "2025-12-31",
      residentDays: 184,
      apportionmentRatio: 0.50411,
    }),
  },
  {
    label: "state-nj-nonresident",
    state: "NJ",
    expectedTemplates: ["nj_1040nr"],
    draft: stateVectorDraft("NJ", 11_500_000, 220_000, 20_000, {
      residency: "nonresident",
      apportionmentRatio: 0.45,
    }),
  },
  {
    label: "state-md-part-year",
    state: "MD",
    expectedTemplates: ["md_502"],
    draft: {
      ...stateVectorDraft("MD", 10_000_000, 250_000, 20_000, {
        residency: "part_year",
        startDate: "2025-07-01",
        endDate: "2025-12-31",
        residentDays: 184,
        apportionmentRatio: 0.5,
      }),
      mdCounty: "Montgomery",
    },
  },
  {
    label: "state-va-part-year",
    state: "VA",
    expectedTemplates: ["va_760py"],
    draft: stateVectorDraft("VA", 10_500_000, 240_000, 15_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-va-nonresident",
    state: "VA",
    expectedTemplates: ["va_763"],
    draft: stateVectorDraft("VA", 10_500_000, 210_000, 15_000, {
      residency: "nonresident",
      apportionmentRatio: 0.42,
    }),
  },
  {
    label: "state-ma-part-year",
    state: "MA",
    expectedTemplates: ["ma_form1_nrpy"],
    draft: stateVectorDraft("MA", 12_000_000, 260_000, 20_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-il-part-year",
    state: "IL",
    expectedTemplates: ["il_1040", "il_schedule_nr"],
    draft: stateVectorDraft("IL", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  { label: "state-wi-full", state: "WI", expectedTemplates: ["wi_form1"], draft: stateVectorDraft("WI", 11_000_000, 500_000, 50_000) },
  { label: "state-mn-full", state: "MN", expectedTemplates: ["mn_m1"], draft: stateVectorDraft("MN", 11_000_000, 600_000, 50_000) },
  { label: "state-ut-full", state: "UT", expectedTemplates: ["ut_tc40"], draft: stateVectorDraft("UT", 11_000_000, 450_000, 50_000) },
  { label: "state-ia-full", state: "IA", expectedTemplates: ["ia_1040"], draft: stateVectorDraft("IA", 11_000_000, 400_000, 50_000) },
  { label: "state-ks-full", state: "KS", expectedTemplates: ["ks_k40"], draft: stateVectorDraft("KS", 11_000_000, 500_000, 50_000) },
  { label: "state-la-full", state: "LA", expectedTemplates: ["la_it540"], draft: stateVectorDraft("LA", 11_000_000, 300_000, 40_000) },
  { label: "state-ky-full", state: "KY", expectedTemplates: ["ky_740"], draft: stateVectorDraft("KY", 11_000_000, 400_000, 50_000) },
  { label: "state-or-full", state: "OR", expectedTemplates: ["or_40"], draft: stateVectorDraft("OR", 11_000_000, 750_000, 50_000) },
  { label: "state-ar-full", state: "AR", expectedTemplates: ["ar_ar1000f"], draft: stateVectorDraft("AR", 11_000_000, 350_000, 40_000) },
  { label: "state-id-full", state: "ID", expectedTemplates: ["id_40"], draft: stateVectorDraft("ID", 11_000_000, 450_000, 50_000) },
  { label: "state-dc-full", state: "DC", expectedTemplates: ["dc_d40"], draft: stateVectorDraft("DC", 11_000_000, 450_000, 50_000) },
  { label: "state-mt-full", state: "MT", expectedTemplates: ["mt_form2"], draft: stateVectorDraft("MT", 11_000_000, 450_000, 50_000) },
  {
    label: "state-md-nonresident",
    state: "MD",
    expectedTemplates: ["md_505"],
    draft: stateVectorDraft("MD", 11_000_000, 220_000, 20_000, { residency: "nonresident", apportionmentRatio: 0.45 }),
  },
  {
    label: "state-az-part-year",
    state: "AZ",
    expectedTemplates: ["az_140py"],
    draft: stateVectorDraft("AZ", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-az-nonresident",
    state: "AZ",
    expectedTemplates: ["az_140nr"],
    draft: stateVectorDraft("AZ", 11_000_000, 280_000, 25_000, { residency: "nonresident", apportionmentRatio: 0.42 }),
  },
  { label: "state-ne-full", state: "NE", expectedTemplates: ["ne_1040n"], draft: stateVectorDraft("NE", 11_000_000, 450_000, 50_000) },
  {
    label: "state-ky-part-year",
    state: "KY",
    expectedTemplates: ["ky_740np"],
    draft: stateVectorDraft("KY", 11_000_000, 200_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-in-part-year",
    state: "IN",
    expectedTemplates: ["in_it40pnr"],
    draft: {
      ...stateVectorDraft("IN", 11_000_000, 200_000, 25_000, {
        residency: "part_year",
        startDate: "2025-01-01",
        endDate: "2025-06-30",
        residentDays: 181,
        apportionmentRatio: 0.49589,
      }),
      inCounty: "Marion",
    },
  },
  {
    label: "state-wi-part-year",
    state: "WI",
    expectedTemplates: ["wi_form1npr"],
    draft: stateVectorDraft("WI", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-mn-part-year",
    state: "MN",
    expectedTemplates: ["mn_m1", "mn_m1nr"],
    draft: stateVectorDraft("MN", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  { label: "state-de-full", state: "DE", expectedTemplates: ["de_pit_res"], draft: stateVectorDraft("DE", 11_000_000, 450_000, 50_000) },
  { label: "state-vt-full", state: "VT", expectedTemplates: ["vt_in111"], draft: stateVectorDraft("VT", 11_000_000, 450_000, 50_000) },
  { label: "state-ms-full", state: "MS", expectedTemplates: ["ms_80105"], draft: stateVectorDraft("MS", 11_000_000, 450_000, 50_000) },
  { label: "state-nd-full", state: "ND", expectedTemplates: ["nd_nd1"], draft: stateVectorDraft("ND", 11_000_000, 450_000, 50_000) },
  { label: "state-ri-full", state: "RI", expectedTemplates: ["ri_ri1040"], draft: stateVectorDraft("RI", 11_000_000, 450_000, 50_000) },
  { label: "state-al-full", state: "AL", expectedTemplates: ["al_40"], draft: stateVectorDraft("AL", 11_000_000, 450_000, 50_000) },
  { label: "state-hi-full", state: "HI", expectedTemplates: ["hi_n11"], draft: stateVectorDraft("HI", 11_000_000, 450_000, 50_000) },
  { label: "state-me-full", state: "ME", expectedTemplates: ["me_1040me"], draft: stateVectorDraft("ME", 11_000_000, 450_000, 50_000) },
  { label: "state-mo-full", state: "MO", expectedTemplates: ["mo_1040"], draft: stateVectorDraft("MO", 11_000_000, 450_000, 50_000) },
  { label: "state-ok-full", state: "OK", expectedTemplates: ["ok_511"], draft: stateVectorDraft("OK", 11_000_000, 450_000, 50_000) },
  {
    label: "state-ut-part-year",
    state: "UT",
    expectedTemplates: ["ut_tc40", "ut_tc40b"],
    draft: stateVectorDraft("UT", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-pa-part-year",
    state: "PA",
    expectedTemplates: ["pa_40", "pa_nrh"],
    draft: stateVectorDraft("PA", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-co-part-year",
    state: "CO",
    expectedTemplates: ["co_dr0104", "co_dr0104pn"],
    draft: stateVectorDraft("CO", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-or-part-year",
    state: "OR",
    expectedTemplates: ["or_40p"],
    draft: stateVectorDraft("OR", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-or-nonresident",
    state: "OR",
    expectedTemplates: ["or_40n"],
    draft: stateVectorDraft("OR", 11_000_000, 300_000, 25_000, { residency: "nonresident", apportionmentRatio: 0.49589 }),
  },
  {
    label: "state-oh-part-year",
    state: "OH",
    expectedTemplates: ["oh_it1040", "oh_itnrc"],
    draft: stateVectorDraft("OH", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-ga-part-year",
    state: "GA",
    expectedTemplates: ["ga_500"],
    draft: stateVectorDraft("GA", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-mi-part-year",
    state: "MI",
    expectedTemplates: ["mi_1040", "mi_schnr"],
    draft: stateVectorDraft("MI", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-dc-part-year",
    state: "DC",
    expectedTemplates: ["dc_d40"],
    draft: stateVectorDraft("DC", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-dc-nonresident",
    state: "DC",
    expectedTemplates: ["dc_d40b"],
    draft: stateVectorDraft("DC", 11_000_000, 300_000, 25_000, { residency: "nonresident", apportionmentRatio: 0.49589 }),
  },
  {
    label: "state-mo-part-year",
    state: "MO",
    expectedTemplates: ["mo_1040", "mo_nri"],
    draft: stateVectorDraft("MO", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },
  {
    label: "state-al-nonresident",
    state: "AL",
    expectedTemplates: ["al_40nr"],
    draft: stateVectorDraft("AL", 11_000_000, 300_000, 25_000, { residency: "nonresident", apportionmentRatio: 0.49589 }),
  },
  {
    label: "state-la-part-year",
    state: "LA",
    expectedTemplates: ["la_it540b"],
    draft: stateVectorDraft("LA", 11_000_000, 300_000, 25_000, {
      residency: "part_year",
      startDate: "2025-01-01",
      endDate: "2025-06-30",
      residentDays: 181,
      apportionmentRatio: 0.49589,
    }),
  },

];
