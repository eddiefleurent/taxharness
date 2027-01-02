import { mi1040FieldForYear } from "../../export/states/mi-year-amounts.js";
import type { FieldTags } from "./federal-tags.js";

const IN_MFS_SPOUSE: FieldTags = { "Spouse SSN 1": "spSsnA", "Spouse SSN 2": "spSsnB", "Spouse SSN 3": "spSsnC" };

const CA_MFS_SPOUSE = (prefix: string, nameField: string): FieldTags => ({ [`${prefix}_1012`]: "spSsn", [nameField]: "spName" });

const WI_MFS_SPOUSE = (lastNameField: string, firstNameField: string): FieldTags => ({
  sss3: "spSsnA",
  sss2: "spSsnB",
  sss4: "spSsnC",
  [lastNameField]: "spLast",
  [firstNameField]: "spFirst",
});

const NJ_MFS_SPOUSE: FieldTags = {
  undefined_7: "spd0",
  undefined_8: "spd1",
  "Enter spousesCU partners SSN": "spd2",
  Text31: "spd3",
  Text32: "spd4",
  Text33: "spd5",
  Text34: "spd6",
  Text35: "spd7",
  Text36: "spd8",
};

export const STATE_MFS_SHARED_SPOUSE_KEYS: ReadonlySet<string> = new Set([
  "ar_ar1000f",
  "ar_ar1000nr",
  "az_140",
  "az_140nr",
  "az_140py",
  "co_dr0104",
  "dc_d40",
  "de_200_02",
  "de_pit_res",
  "ga_500",
  "ia_1040",
  "ia_126",
  "id_40",
  "id_43",
  "il_1040",
  "ks_k40",
  "ks_s_partb",
  "ma_form1",
  "ma_form1_nrpy",
  "me_1040me",
  "mn_m1nr",
  "mo_1040",
  "mo_nri",
  "ms_80105",
  "ms_80205",
  "mt_form2",
  "nd_1nr",
  "nd_nd1",
  "or_40",
  "or_40n",
  "or_40p",
  "pa_40",
  "ri_1040nr",
  "ri_ri1040",
  "ut_tc40",
  "vt_in111",
]);

export const STATE_MFS_SPOUSE_TAGS: Readonly<Record<string, FieldTags>> = {
  ca_540: CA_MFS_SPOUSE("540_form", "540_form_1037"),
  ca_540nr: CA_MFS_SPOUSE("540NR_form", "540NR_form_1030"),
  hi_n11: { p1_ssn_s: "spSsn", p1_name4_s: "spLast4", "3_name": "spName" },
  in_it40: IN_MFS_SPOUSE,
  in_it40pnr: IN_MFS_SPOUSE,
  ky_740: { "740SpouseSSN": "spSsn", "740SFS4SpouseName": "spName" },
  ky_740np: { "740NPSpouseSSN": "spSsn" },
  la_it540: { SPOSSN: "spSsn" },
  la_it540b: { SPOSSN: "spSsn" },
  md_502: {
    "Enter spouse's social security number if filing married separately": "spSsn",
    "Enter Spouse's First Name": "spFirst",
    "Enter Spouse's last name": "spLast",
  },
  md_505: {
    "Enter spouse's Social Security number ": "spSsn",
    "Enter spouse's first name 1": "spFirst",
    "Enter spouse's last name 1": "spLast",
  },
  md_502x: { "Text Field 6": "spSsn", "Text Field 10": "spFirst", "Text Field 12": "spLast" },
  mi_1040: { SpSSN1: "spSsnA", SpSSN2: "spSsnB", SpSSN3: "spSsnC", "Line 7c Spouse Name": "spName" },
  mn_m1: { Enterspousename: "spName", EnterspouseSocialSecuritynumber: "spSsn" },
  nc_d400: { y_d400wf_sname2: "spName", y_d400wf_sssn2: "spSsn" },
  ne_1040n: { "Spouse's SSN": "spSsn", "Full Name": "spName" },
  nj_1040: NJ_MFS_SPOUSE,
  ny_it201: { Spouse_SSN: "spSsn" },
  ny_it203: { "Spouse's SSN": "spSsn" },
  oh_it1040: { SP_SSN_SEP: "spSsn" },
  ok_511: { "Status 3a": "spName", "Status 3b": "spSsn" },
  va_760: { "Spouse SSN": "spSsn", "Spouse Name_2": "spName" },
  va_760py: { "Spouse's SSN": "spSsn", "Spouse's Name": "spName" },
  va_763: { "Spouses Social Security Number": "spSsn", "Spouse's Name Filing Status 3 or 4": "spName" },
  wi_form1: WI_MFS_SPOUSE("lastname", "firstname"),
  wi_form1npr: WI_MFS_SPOUSE("legallname", "legalfname"),
};

const STATE_MFS_SPOUSE_TAGS_2026: Readonly<Record<string, FieldTags>> = {
  ok_511: { "Status 3a Married Filing Separate Name": "spName", "Status 3b Married Filing Separate Social Security Number": "spSsn" },
};

const miMfsTags2026 = Object.fromEntries(
  Object.entries(STATE_MFS_SPOUSE_TAGS.mi_1040 ?? {}).map(([field, tag]) => [mi1040FieldForYear(field, 2026), tag]),
);

export function stateMfsSpouseTagsFor(templateKey: string, taxYear?: number): FieldTags | undefined {
  if (templateKey === "mi_1040" && taxYear === 2026) return miMfsTags2026;
  if (taxYear !== undefined && taxYear >= 2026 && STATE_MFS_SPOUSE_TAGS_2026[templateKey]) {
    return STATE_MFS_SPOUSE_TAGS_2026[templateKey];
  }
  return STATE_MFS_SPOUSE_TAGS[templateKey];
}
