import {
  AL_FORM40_AMENDED_FIELDS,
  AR_AR1000F_AMENDED_FIELDS,
  LA_IT540_AMENDED_FIELDS,
  planLaAlArAmendment,
} from "./state-amendment-la-al-ar-maps.js";
import type { StateAmendmentPlanArgs } from "./state-amendment-resident-maps.js";
import {
  HI_N11_AMENDED_FIELDS,
  ID_40_AMENDED_FIELDS,
  NE_1040N_AMENDED_FIELDS,
  planUtIdHiNeAmendment,
  UT_TC40_AMENDED_FIELDS,
} from "./state-amendment-ut-id-hi-ne-maps.js";
import type { OfficialAmendedFormEntry } from "./state-amendment-verify.js";

export {
  AL_FORM40_AMENDED_FIELDS,
  AR_AR1000F_AMENDED_FIELDS,
  HI_N11_AMENDED_FIELDS,
  ID_40_AMENDED_FIELDS,
  LA_IT540_AMENDED_FIELDS,
  NE_1040N_AMENDED_FIELDS,
  UT_TC40_AMENDED_FIELDS,
};

export function planLaAlArUtIdHiNeAmendment(args: StateAmendmentPlanArgs): OfficialAmendedFormEntry[] | undefined {
  return planLaAlArAmendment(args) ?? planUtIdHiNeAmendment(args);
}
