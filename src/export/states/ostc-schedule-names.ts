import type { StateResidency } from "../../tax/core/schemas.js";
import {
  type FilingStateCode,
  isPriorityOfficialStateCode,
  type PriorityOfficialStateCode,
  type StateReturnResult,
} from "../../tax/states/client.js";
import { formatIrsDollarString } from "../field-format.js";
import { otherStateCreditCentsOf } from "./state-field-map-kit.js";
import type { StateTemplateSpec } from "./state-pdf-plan.js";

interface OstcAttachment {
  attach: string;
  partYearOrNonresidentAttach?: string;
  mapperWarningCode?: string;
}

const returnOnly = (line: string): OstcAttachment => ({ attach: `documentation for ${line} (no separate credit schedule)` });

const OSTC_ATTACHMENTS: Record<PriorityOfficialStateCode, OstcAttachment> = {
  AL: { attach: "Schedule CR and Schedule OC", mapperWarningCode: "AL_SCHEDULE_CR_OC_REQUIRED" },
  AR: { attach: "Schedule AR1000TC" },
  AZ: { attach: "Form 309" },
  CA: { attach: "Schedule S" },
  CO: { attach: "Form DR 0104CR" },
  DC: { attach: "Schedule U", mapperWarningCode: "DC_SCHEDULE_U_REQUIRED" },
  DE: { attach: "Form PIT-RSS", partYearOrNonresidentAttach: "Form PIT-NNS" },
  GA: returnOnly("Form 500 Line 18"),
  HI: { attach: "Schedule CR", mapperWarningCode: "HI_SCHEDULE_CR_REQUIRED" },
  IA: { attach: "Form IA 130" },
  ID: { attach: "Form 39R", partYearOrNonresidentAttach: "Form 39NR" },
  IL: { attach: "Schedule CR" },
  IN: { attach: "Schedule 6", partYearOrNonresidentAttach: "Schedule G" },
  KS: returnOnly("Form K-40 Line 13"),
  KY: { attach: "Schedule ITC (Section A)" },
  LA: { attach: "Form R-10606" },
  MA: { attach: "Schedule OJC" },
  MD: { attach: "Form 502CR" },
  ME: { attach: "Schedule A and the Worksheet for Credit for Income Tax Paid to Other Jurisdictions" },
  MI: returnOnly("Form MI-1040 Line 18"),
  MN: { attach: "Schedule M1CR (Schedule M1RCR for tax paid to Wisconsin)" },
  MO: { attach: "Form MO-CR" },
  MS: { attach: "Form 80-160" },
  MT: { attach: "Form 2 Schedule III (Part II)" },
  NC: { attach: "Form D-400TC" },
  ND: { attach: "Schedule ND-1CR" },
  NE: { attach: "Nebraska Schedule II" },
  NJ: { attach: "Schedule NJ-COJ" },
  NY: { attach: "Form IT-112-R" },
  OH: { attach: "Ohio Schedule of Credits", mapperWarningCode: "OH_SCHEDULE_OF_CREDITS_VERIFY" },
  OK: { attach: "Form 511-TX", mapperWarningCode: "OK_OTHER_STATE_CREDIT_BUNDLED" },
  OR: { attach: "Schedule OR-ASC (code 802)", partYearOrNonresidentAttach: "Schedule OR-ASC-NP (code 802)" },
  PA: { attach: "PA Schedule G-L" },
  RI: { attach: "RI Schedule II", mapperWarningCode: "RI_SCHEDULE_II_" },
  UT: { attach: "Form TC-40S", mapperWarningCode: "UT_TC40S_REQUIRED" },
  VA: { attach: "Schedule OSC" },
  VT: { attach: "Schedule IN-117" },
  WI: { attach: "Schedule OS" },
};

export function ostcAttachmentName(code: FilingStateCode, residency?: StateResidency): string | undefined {
  if (!isPriorityOfficialStateCode(code)) return undefined;
  const entry = OSTC_ATTACHMENTS[code];
  const partYearOrNonresident = residency !== undefined && residency.residency !== "full_year";
  return (partYearOrNonresident ? entry.partYearOrNonresidentAttach : undefined) ?? entry.attach;
}

export function ostcAttachmentWarning(
  code: PriorityOfficialStateCode,
  stateReturn: StateReturnResult,
  residency: StateResidency | undefined,
  mapperWarnings: readonly string[],
): string | undefined {
  const creditCents = otherStateCreditCentsOf(stateReturn);
  if (creditCents <= 0) return undefined;
  const { mapperWarningCode } = OSTC_ATTACHMENTS[code];
  if (mapperWarningCode && mapperWarnings.some((warning) => warning.startsWith(mapperWarningCode))) return undefined;
  return `${code}_OTHER_STATE_CREDIT_ATTACHMENT_REQUIRED: ${code} credit for income tax paid to another state of $${formatIrsDollarString(creditCents, "wholeDollar")} is claimed on this return; attach ${ostcAttachmentName(code, residency)} and a copy of each other state's return before filing.`;
}

export function withOstcAttachmentWarning(code: PriorityOfficialStateCode, specs: readonly StateTemplateSpec[]): StateTemplateSpec[] {
  if (specs.some((spec) => spec.optionalSchedule === "ostc")) return [...specs];
  return specs.map((spec, index) =>
    index > 0
      ? spec
      : {
          ...spec,
          mapFields: (input, stateReturn, result, residency) => {
            const values = spec.mapFields(input, stateReturn, result, residency);
            const warning = ostcAttachmentWarning(code, stateReturn, residency, values.warnings);
            return warning ? { ...values, warnings: [...values.warnings, warning] } : values;
          },
        },
  );
}
