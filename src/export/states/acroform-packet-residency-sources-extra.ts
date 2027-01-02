import { type Fields, type FormSource, type LineSpec, partYearWhen, state } from "../acroform-packet-source-kit.js";
import { RESIDENCY_MARKERS } from "./acroform-packet-state-sources.js";
import { dePitNonFieldForYear } from "./de-acroform-fields.js";
import { VT_IN111_FIELDS } from "./de-vt-field-maps.js";
import { hiN15FieldsForYear } from "./hi-n15-fields.js";
import { ME_1040ME_FIELDS } from "./me-mo-field-maps.js";
import { ND_ND1_FIELDS } from "./nd-ri-field-maps.js";
import { AR_AR1000NR_FIELDS, MS_80205_CHECKBOXES, MS_80205_FIELDS } from "./pynr-ar-ms-field-maps.js";
import { DE_200_02_CHECKBOXES, dePitNonFieldsForYear } from "./pynr-de-field-map.js";
import { ME_1040ME_NR_FIELDS, ND_1NR_CHECKBOXES, ND_1NR_FIELDS, VT_IN113_FIELDS } from "./pynr-me-vt-nd-field-maps.js";
import { RI_1040NR_FIELDS, ri1040nrTextFieldNames } from "./pynr-ri-field-map.js";

function partYear<T extends Fields>(
  code: string,
  key: keyof typeof RESIDENCY_MARKERS,
  fields: T,
  lines: ReadonlyArray<LineSpec<T>>,
  signature: readonly string[] = [],
): FormSource {
  return state(code, key, fields, lines, { residency: partYearWhen(RESIDENCY_MARKERS[key]), signature });
}

export function hiN15Source(taxYear: number): FormSource {
  const base = state("HI", "hi_n15", hiN15FieldsForYear(taxYear), [
    ["35B", "agiColB"],
    ["43", "taxableIncome43"],
    ["Tax", taxYear >= 2026 ? "tax44" : "balance53"],
  ]);
  return { ...base, lines: base.lines.map((line) => (line.line === "35B" ? { ...line, signField: "35Becbm" } : line)) };
}

export function dePitNonSourceForYear(taxYear: number): FormSource {
  const fields = dePitNonFieldsForYear(taxYear);
  const checkboxes = DE_200_02_CHECKBOXES.map((field) => dePitNonFieldForYear(field, taxYear));
  return state(
    "DE",
    "de_200_02",
    fields,
    [
      ["1", "deSourceAgi30a"],
      ["28", "taxLiability43"],
    ],
    { signature: Object.values(fields).filter((field) => !checkboxes.includes(field)) },
  );
}

export const RESIDENCY_FORM_SOURCES_EXTRA: readonly FormSource[] = [
  state("AR", "ar_ar1000nr", AR_AR1000NR_FIELDS, [
    ["Base", "taxableIncome28ColA"],
    ["Full", "netTax38"],
    ["Ratio", "arSourceAgi38A"],
    ["Tax", "apportionedTax38D"],
  ]),
  partYear("ME", "me_1040me", ME_1040ME_FIELDS, [
    ["Base", "taxableIncome"],
    ["Tax", "totalTax"],
  ]),
  state("ME", "me_1040me_nr", ME_1040ME_NR_FIELDS, [
    ["Ratio", "maineIncome1b"],
    ["Full", "maineIncomeTax8"],
  ]),
  partYear("VT", "vt_in111", VT_IN111_FIELDS, [
    ["Base", "taxableIncome"],
    ["Tax", "totalTaxes"],
  ]),
  state("VT", "vt_in113", VT_IN113_FIELDS, [["Ratio", "vtPortionAgi28"]]),
  partYear("ND", "nd_nd1", ND_ND1_FIELDS, [
    ["Base", "ndTaxableIncome"],
    ["Tax", "netTax"],
  ]),
  state(
    "ND",
    "nd_1nr",
    ND_1NR_FIELDS,
    [
      ["Ratio", "ndSourceIncome18"],
      ["Full", "fullYearTax22"],
    ],
    { signature: Object.values(ND_1NR_FIELDS).filter((name) => !ND_1NR_CHECKBOXES.includes(name)) },
  ),
  state(
    "MS",
    "ms_80205",
    MS_80205_FIELDS,
    [
      ["MS AGI", "msAgi13a"],
      ["Taxable", "taxableTaxpayer19A", "taxableSpouse19B"],
      ["Tax", "totalTaxDue25"],
    ],
    { signature: Object.values(MS_80205_FIELDS).filter((name) => !MS_80205_CHECKBOXES.includes(name)) },
  ),
  state(
    "RI",
    "ri_1040nr",
    RI_1040NR_FIELDS,
    [
      ["Base", "taxableIncome"],
      ["Full", "incomeTax"],
      ["Tax", "totalTax16a"],
    ],
    { signature: ri1040nrTextFieldNames() },
  ),
];
