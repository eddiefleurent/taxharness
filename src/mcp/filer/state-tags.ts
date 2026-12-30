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
