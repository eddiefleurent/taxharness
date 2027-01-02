import { mi1040FieldForYear } from "../../export/states/mi-year-amounts.js";
import type { FieldTags } from "./federal-tags.js";
import { STATE_AMENDMENT_IDENTITY_TAGS } from "./state-amendment-tags.js";
import { STATE_IDENTITY_TAGS_AL_IN } from "./state-tags-al-in.js";
import { STATE_IDENTITY_TAGS_KS_NY } from "./state-tags-ks-ny.js";
import { STATE_IDENTITY_TAGS_OH_WI } from "./state-tags-oh-wi.js";

export const STATE_IDENTITY_TAGS: Readonly<Record<string, FieldTags>> = {
  ...STATE_IDENTITY_TAGS_AL_IN,
  ...STATE_IDENTITY_TAGS_KS_NY,
  ...STATE_IDENTITY_TAGS_OH_WI,
  ...STATE_AMENDMENT_IDENTITY_TAGS,
};

function replaceTags(base: FieldTags | undefined, remove: readonly string[], add: FieldTags): FieldTags {
  const removed = new Set(remove);
  return { ...Object.fromEntries(Object.entries(base ?? {}).filter(([key]) => !removed.has(key))), ...add };
}

export const STATE_IDENTITY_TAGS_2026: Readonly<Record<string, FieldTags>> = {
  ca_schx: replaceTags(STATE_IDENTITY_TAGS.ca_schx, ["Sch X Form 1002"], { "Sch X Form 1002_SSN": "ssn" }),
  de_pit_res: {
    PITRES_PrimaryFirstName: "first",
    PITRES_PrimaryLastName: "last",
    PITRES_PrimaryId: "ssn",
    PITRES_SpouseFirstName: "spFirst",
    PITRES_SpouseLastName: "spLast",
    PITRES_SpouseId: "spSsn",
    PITRES_HeaderAddress: "streetApt",
    PITRES_HeaderCity: "city",
    PITRES_HeaderState: "state",
    PITRES_HeaderZip: "zip",
    PITRES_PrimaryName: "name",
    PITRES_PrimaryIdPg2: "ssn",
  },
  de_200_02: {
    PITNON_PrimaryFirstName: "first",
    PITNON_PrimaryLastName: "last",
    PITNON_PrimaryId: "ssn",
    PITNON_SpouseFirstName: "spFirst",
    PITNON_spouseLastName: "spLast",
    PITNON_SpouseId: "spSsn",
    PITNON_taxpayerAddress: "streetApt",
    PITNON_taxpayerCity: "city",
    PITNON_taxpayerState: "state",
    PITNON_taxpayerZipCode: "zip",
    PITNON_tpName: "name",
    PITNON_taxpayerID: "ssn",
  },
  mo_1040: {
    "Primary First Name": "first",
    "Primary last name": "last",
    "Primary SSN- First 3": "ssnA",
    "Primary SSN-middle": "ssnB",
    "Primary SSN- Last": "ssnC",
    "Spouse Last name": "spFirst",
    "spouse last name": "spLast",
    "Spouse SSN-First 3": "spSsnA",
    "Spouse SSN-Middle": "spSsnB",
    "Spouse SSN-Last": "spSsnC",
    Address: "streetApt",
    Ciity: "city",
    State: "state",
    "Zip Code": "zip",
  },
  mi_1040: Object.fromEntries(
    Object.entries(STATE_IDENTITY_TAGS.mi_1040 ?? {}).map(([field, tag]) => [mi1040FieldForYear(field, 2026), tag]),
  ),
  ne_1040n_sch3: replaceTags(STATE_IDENTITY_TAGS.ne_1040n_sch3, ["Text1", "Text2", "Text3"], {
    ssn1_schIII: "ssnA",
    ssn2_schIII: "ssnB",
    ssn3_schIII: "ssnC",
  }),
  md_502: replaceTags(STATE_IDENTITY_TAGS.md_502, ["Enter social security number"], { "Enter your social security number": "ssn" }),
  md_505: replaceTags(STATE_IDENTITY_TAGS.md_505, ["Text Box 3", "Enter last name 1"], {
    "Enter Social Security Number": "ssn",
    "Enter last name": "last",
  }),
};

export function stateIdentityTagsFor(templateKey: string, taxYear?: number): FieldTags | undefined {
  if (taxYear !== undefined && taxYear >= 2026) {
    return STATE_IDENTITY_TAGS_2026[templateKey] ?? STATE_IDENTITY_TAGS[templateKey];
  }
  return STATE_IDENTITY_TAGS[templateKey];
}
