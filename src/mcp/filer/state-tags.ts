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
