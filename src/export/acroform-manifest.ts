import { federal, stateTemplates } from "../../config/forms-2025.manifest.json";
import { federal as federal2026, stateTemplates as stateTemplates2026 } from "../../config/forms-2026.manifest.json";

function recordKeys<T extends Record<string, unknown>>(record: T): readonly (keyof T & string)[] {
  const isKey = (value: string): value is keyof T & string => Object.hasOwn(record, value);
  return Object.keys(record).filter(isKey);
}

export const CORE_IRS_FORM_KEYS = recordKeys(federal.core);
export const SUPPORTING_IRS_FORM_TEMPLATE_KEYS = recordKeys(federal.supporting);
export const PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS = recordKeys(federal.paymentVoucher);
export const AMENDMENT_IRS_FORM_TEMPLATE_KEYS = recordKeys(federal.amendment);
export const AMENDMENT_STATE_FORM_TEMPLATE_KEYS = recordKeys(stateTemplates.amendment);
export const OFFICIAL_IRS_FORM_TEMPLATE_KEYS = [...CORE_IRS_FORM_KEYS, ...SUPPORTING_IRS_FORM_TEMPLATE_KEYS] as const;
export const OFFICIAL_STATE_FORM_TEMPLATE_KEYS = recordKeys(stateTemplates.official);
export const CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS = recordKeys(stateTemplates.creditSchedules);
export const STATE_FULL_YEAR_PACKET_KEYS: readonly string[] = stateTemplates.packetSources.fullYear;
export const RESIDENCY_PACKET_SOURCE_KEYS: readonly string[] = stateTemplates.packetSources.residency;

export type BaseOfficialStateTemplateKey = keyof typeof stateTemplates.official;
export type CreditScheduleStateTemplateKey = keyof typeof stateTemplates.creditSchedules;
export type OfficialStateTemplateKey = BaseOfficialStateTemplateKey | CreditScheduleStateTemplateKey;
export type AmendmentStateTemplateKey = keyof typeof stateTemplates.amendment;

interface YearAcroFormTemplateSet {
  core: readonly string[];
  supporting: readonly string[];
  paymentVoucher: readonly string[];
  amendment: readonly string[];
  stateOfficial: readonly string[];
  stateCreditSchedules: readonly string[];
  stateAmendment: readonly string[];
}

const YEAR_ACROFORM_TEMPLATES: Readonly<Record<number, YearAcroFormTemplateSet>> = {
  2025: {
    core: CORE_IRS_FORM_KEYS,
    supporting: SUPPORTING_IRS_FORM_TEMPLATE_KEYS,
    paymentVoucher: PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
    amendment: AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
    stateOfficial: OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
    stateCreditSchedules: CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
    stateAmendment: AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  },
  2026: {
    core: recordKeys(federal2026.core),
    supporting: recordKeys(federal2026.supporting),
    paymentVoucher: recordKeys(federal2026.paymentVoucher),
    amendment: recordKeys(federal2026.amendment),
    stateOfficial: recordKeys(stateTemplates2026.official),
    stateCreditSchedules: recordKeys(stateTemplates2026.creditSchedules),
    stateAmendment: recordKeys(stateTemplates2026.amendment),
  },
};

export function acroFormTemplatesForYear(taxYear: number): YearAcroFormTemplateSet | undefined {
  return YEAR_ACROFORM_TEMPLATES[taxYear];
}

export function hasFormTemplateForYear(taxYear: number, key: string): boolean {
  const templates = YEAR_ACROFORM_TEMPLATES[taxYear];
  if (!templates) return false;
  return (
    templates.core.includes(key) ||
    templates.supporting.includes(key) ||
    templates.paymentVoucher.includes(key) ||
    templates.amendment.includes(key) ||
    templates.stateOfficial.includes(key) ||
    templates.stateCreditSchedules.includes(key) ||
    templates.stateAmendment.includes(key)
  );
}
