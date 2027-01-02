import { federal, stateTemplates } from "../../config/forms-2025.manifest.json";
import { federal as federal2026, stateTemplates as stateTemplates2026 } from "../../config/forms-2026.manifest.json";
import { sumSafeCents } from "../tax/core/money.js";
import type { StateCode, TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import { PROVISIONAL_2026_PARAMS, type ProvisionalParamEntry, unconfirmedProvisionalParamsFor } from "../tax/states/provisional-params.js";
import { hasOfficialAcroFormTemplates } from "./acroform-years.js";
import { isScheduleDTriggered, scheduleDForm8949Lots } from "./federal/capital-form-amounts.js";
import { type AttachableFederalFormKey, FEDERAL_ATTACHMENT_ORDER, isCoreAttachedFormKey } from "./federal/irs-attachment-order.js";
import { supportingTemplateKey, triggeredSupportingForms } from "./federal/supporting-forms.js";
import { parseExportInput } from "./parse-export-input.js";
import { otherStateCreditCentsOf } from "./states/state-field-map-kit.js";
import { planStatePdfExportMetadata } from "./states/state-pdf-plan.js";

export type TemplateStatus2026 = "awaiting_irs_release" | "awaiting_state_release" | "worksheet_only" | "verified";

export type MappingStatus2026 = "pending" | "mapped" | "verified";

export type FallbackMode2026 = "transfer_sheet" | "state_worksheet";

export interface FormReadinessEntry2026 {
  readonly formKey: string;
  readonly jurisdiction: string;
  readonly templateStatus: TemplateStatus2026;
  readonly mappingStatus: MappingStatus2026;
  readonly draftReadbackCovered: boolean;
  readonly officialReadbackVerified: boolean;
  readonly fallbackMode: FallbackMode2026;
  readonly supportedScenarios: readonly string[];
}

export interface ReadinessSummary2026 {
  readonly taxYear: 2026;
  readonly acroFormReady: boolean;
  readonly totalForms: number;
  readonly formsByTemplateStatus: Readonly<Record<TemplateStatus2026, number>>;
  readonly formsByMappingStatus: Readonly<Record<MappingStatus2026, number>>;
  readonly draftReadbackCoveredCount: number;
  readonly officialReadbackVerifiedCount: number;
  readonly blockingFormCount: number;
  readonly stateParameters: {
    readonly total: number;
    readonly confirmedCount: number;
    readonly blockingCount: number;
    readonly confirmed: readonly ProvisionalParamEntry[];
    readonly blocking: readonly ProvisionalParamEntry[];
  };
  readonly blockingItemsCount: number;
}

interface UsableFallback2026 {
  readonly federal: "transfer_sheet";
  readonly states: ReadonlyArray<{ readonly code: StateCode; readonly mode: "state_worksheet" | "none" }>;
}

export interface ExportReadiness2026 {
  readonly officialPacketReady: boolean;
  readonly missingOfficialForms: readonly string[];
  readonly provisionalStateParams: readonly ProvisionalParamEntry[];
  readonly usableFallback: UsableFallback2026;
}

interface Return2026Readiness extends ExportReadiness2026 {
  readonly requiredForms: readonly FormReadinessEntry2026[];
}

const MAPPED_2026_FORM_KEYS = new Set<string>([
  "f1040",
  "f1040sb",
  "f1040sd",
  "f1040s8",
  "f1040sei",
  "f1040s1",
  "f1040s1a",
  "f1040s2",
  "f1040s3",
  "f1040sc",
  "f1040se",
  "f1040sf",
  "f1040sh",
  "f1040sj",
  "f1040sr",
  "f1040sse",
  "f1116",
  "f2106",
  "f2441",
  "f2555",
  "f3903",
  "f4137",
  "f461",
  "f4684",
  "f4952",
  "f5329",
  "f5695",
  "f6251",
  "f6252",
  "f6781",
  "f7206",
  "f8283",
  "f8396",
  "f8582",
  "f8606",
  "f8801",
  "f8815",
  "f8824",
  "f8829",
  "f8839",
  "f8853",
  "f8863",
  "f8880",
  "f8889",
  "f8915f",
  "f8919",
  "f8958",
  "f8959",
  "f8960",
  "f8962",
  "f8995",
  "f8995a",
  "f982",
  "f1040v",
  "f1040x",
  "nj_1040",
  "nj_1040nr",
  "va_760",
  "va_760py",
  "va_763",
]);

const STAGED_2026_FEDERAL_KEYS = new Set<string>([
  ...Object.keys(federal2026.core),
  ...Object.keys(federal2026.supporting),
  ...Object.keys(federal2026.paymentVoucher),
  ...Object.keys(federal2026.amendment),
]);

const STAGED_2026_STATE_KEYS = new Set<string>([
  ...Object.keys(stateTemplates2026.official),
  ...Object.keys(stateTemplates2026.creditSchedules),
  ...Object.keys(stateTemplates2026.amendment),
]);

const FULL_YEAR_PACKET_KEYS = new Set<string>(stateTemplates.packetSources.fullYear);
const RESIDENCY_PACKET_KEYS = new Set<string>(stateTemplates.packetSources.residency);

const STATE_RETURN_FORM_KEYS: Readonly<Partial<Record<StateCode, readonly [string, string, string]>>> = {
  AL: ["al_40", "al_40", "al_40nr"],
  AR: ["ar_ar1000f", "ar_ar1000nr", "ar_ar1000nr"],
  AZ: ["az_140", "az_140py", "az_140nr"],
  CA: ["ca_540", "ca_540nr", "ca_540nr"],
  CO: ["co_dr0104", "co_dr0104+co_dr0104pn", "co_dr0104+co_dr0104pn"],
  DC: ["dc_d40", "dc_d40", "dc_d40b"],
  DE: ["de_pit_res", "de_200_02", "de_200_02"],
  GA: ["ga_500", "ga_500", "ga_500"],
  HI: ["hi_n11", "hi_n15", "hi_n15"],
  IA: ["ia_1040", "ia_1040+ia_126", "ia_1040+ia_126"],
  ID: ["id_40", "id_43", "id_43"],
  IL: ["il_1040", "il_1040+il_schedule_nr", "il_1040+il_schedule_nr"],
  IN: ["in_it40", "in_it40pnr", "in_it40pnr"],
  KS: ["ks_k40", "ks_k40+ks_s_partb", "ks_k40+ks_s_partb"],
  KY: ["ky_740", "ky_740np", "ky_740np"],
  LA: ["la_it540", "la_it540b", "la_it540b"],
  MA: ["ma_form1", "ma_form1_nrpy", "ma_form1_nrpy"],
  MD: ["md_502", "md_502", "md_505"],
  ME: ["me_1040me", "me_1040me+me_1040me_nr", "me_1040me+me_1040me_nr"],
  MI: ["mi_1040", "mi_1040+mi_schnr", "mi_1040+mi_schnr"],
  MN: ["mn_m1", "mn_m1+mn_m1nr", "mn_m1+mn_m1nr"],
  MO: ["mo_1040", "mo_1040+mo_nri", "mo_1040+mo_nri"],
  MS: ["ms_80105", "ms_80205", "ms_80205"],
  MT: ["mt_form2", "mt_form2", "mt_form2"],
  NC: ["nc_d400", "nc_d400+nc_d400_pn", "nc_d400+nc_d400_pn"],
  ND: ["nd_nd1", "nd_nd1+nd_1nr", "nd_nd1+nd_1nr"],
  NE: ["ne_1040n", "ne_1040n+ne_1040n_sch3", "ne_1040n+ne_1040n_sch3"],
  NJ: ["nj_1040", "nj_1040", "nj_1040nr"],
  NY: ["ny_it201", "ny_it203", "ny_it203"],
  OH: ["oh_it1040", "oh_it1040+oh_itnrc", "oh_it1040+oh_itnrc"],
  OK: ["ok_511", "ok_511nr", "ok_511nr"],
  OR: ["or_40", "or_40p", "or_40n"],
  PA: ["pa_40", "pa_40+pa_nrh", "pa_40+pa_nrh"],
  RI: ["ri_ri1040", "ri_1040nr", "ri_1040nr"],
  UT: ["ut_tc40", "ut_tc40+ut_tc40b", "ut_tc40+ut_tc40b"],
  VA: ["va_760", "va_760py", "va_763"],
  VT: ["vt_in111", "vt_in111+vt_in113", "vt_in111+vt_in113"],
  WI: ["wi_form1", "wi_form1npr", "wi_form1npr"],
};

const OTHER_STATE_CREDIT_FORM_KEYS: Readonly<Partial<Record<StateCode, string>>> = { CA: "ca_540_s", NY: "ny_it112r" };

function stateScenariosFor(formKey: string, category: "official" | "credit_schedule" | "amendment"): readonly string[] {
  if (category === "amendment") return ["state_amendment_worksheet"] as const;
  if (category === "credit_schedule") return ["state_other_state_credit_worksheet"] as const;
  const scenarios: string[] = [];
  if (FULL_YEAR_PACKET_KEYS.has(formKey)) scenarios.push("state_full_year_worksheet");
  if (RESIDENCY_PACKET_KEYS.has(formKey)) scenarios.push("state_part_year_or_nonresident_worksheet");
  if (scenarios.length === 0) scenarios.push("state_worksheet");
  return scenarios;
}

function federalEntry(formKey: string, scenarios: readonly string[]): FormReadinessEntry2026 {
  const staged = STAGED_2026_FEDERAL_KEYS.has(formKey);
  const mapped = MAPPED_2026_FORM_KEYS.has(formKey);
  return {
    formKey,
    jurisdiction: "federal",
    templateStatus: staged ? "worksheet_only" : "awaiting_irs_release",
    mappingStatus: mapped ? "mapped" : "pending",
    draftReadbackCovered: staged && mapped,
    officialReadbackVerified: false,
    fallbackMode: "transfer_sheet",
    supportedScenarios: scenarios,
  };
}

function stateEntry(formKey: string, jurisdiction: string, category: "official" | "credit_schedule" | "amendment"): FormReadinessEntry2026 {
  const staged = STAGED_2026_STATE_KEYS.has(formKey);
  const mapped = MAPPED_2026_FORM_KEYS.has(formKey);
  return {
    formKey,
    jurisdiction,
    templateStatus: staged ? "worksheet_only" : "awaiting_state_release",
    mappingStatus: mapped ? "mapped" : "pending",
    draftReadbackCovered: staged && mapped,
    officialReadbackVerified: false,
    fallbackMode: "state_worksheet",
    supportedScenarios: stateScenariosFor(formKey, category),
  };
}

export function build2026ReadinessMatrix(): readonly FormReadinessEntry2026[] {
  const entries: FormReadinessEntry2026[] = [];

  for (const formKey of Object.keys(federal.core)) {
    entries.push(federalEntry(formKey, ["federal_transfer_sheet", "federal_core"]));
  }
  for (const formKey of Object.keys(federal.supporting)) {
    entries.push(federalEntry(formKey, ["federal_transfer_sheet", "federal_supporting"]));
  }
  for (const formKey of Object.keys(federal.paymentVoucher)) {
    entries.push(federalEntry(formKey, ["federal_transfer_sheet", "federal_payment_voucher"]));
  }
  for (const formKey of Object.keys(federal.amendment)) {
    entries.push(federalEntry(formKey, ["federal_transfer_sheet", "federal_amendment"]));
  }
  for (const [formKey, stateCode] of Object.entries(stateTemplates.official)) {
    entries.push(stateEntry(formKey, stateCode, "official"));
  }
  for (const [formKey, stateCode] of Object.entries(stateTemplates.creditSchedules)) {
    entries.push(stateEntry(formKey, stateCode, "credit_schedule"));
  }
  for (const [formKey, stateCode] of Object.entries(stateTemplates.amendment)) {
    entries.push(stateEntry(formKey, stateCode, "amendment"));
  }

  return entries;
}

export const READINESS_MATRIX_2026: readonly FormReadinessEntry2026[] = build2026ReadinessMatrix();

function isBlockingOfficialExport(entry: FormReadinessEntry2026): boolean {
  return entry.templateStatus !== "verified" || entry.mappingStatus !== "verified" || !entry.officialReadbackVerified;
}

export function summarize2026Readiness(
  matrix: readonly FormReadinessEntry2026[] = READINESS_MATRIX_2026,
  provisionalParams: Readonly<Record<string, ProvisionalParamEntry>> = PROVISIONAL_2026_PARAMS,
): ReadinessSummary2026 {
  const formsByTemplateStatus: Record<TemplateStatus2026, number> = {
    awaiting_irs_release: 0,
    awaiting_state_release: 0,
    worksheet_only: 0,
    verified: 0,
  };
  const formsByMappingStatus: Record<MappingStatus2026, number> = { pending: 0, mapped: 0, verified: 0 };
  let draftReadbackCoveredCount = 0;
  let officialReadbackVerifiedCount = 0;
  let blockingFormCount = 0;

  for (const entry of matrix) {
    formsByTemplateStatus[entry.templateStatus] += 1;
    formsByMappingStatus[entry.mappingStatus] += 1;
    if (entry.draftReadbackCovered) {
      draftReadbackCoveredCount += 1;
    }
    if (entry.officialReadbackVerified) {
      officialReadbackVerifiedCount += 1;
    }
    if (isBlockingOfficialExport(entry)) {
      blockingFormCount += 1;
    }
  }

  const allParams = Object.values(provisionalParams).filter((entry) => entry.taxYear === 2026);
  const confirmed = allParams.filter((entry) => entry.status === "confirmed");
  const blocking = allParams.filter((entry) => entry.status !== "confirmed");

  return {
    taxYear: 2026,
    acroFormReady: hasOfficialAcroFormTemplates(2026),
    totalForms: matrix.length,
    formsByTemplateStatus,
    formsByMappingStatus,
    draftReadbackCoveredCount,
    officialReadbackVerifiedCount,
    blockingFormCount,
    stateParameters: { total: allParams.length, confirmedCount: confirmed.length, blockingCount: blocking.length, confirmed, blocking },
    blockingItemsCount: blockingFormCount + blocking.length,
  };
}

const MATRIX_2026_BY_KEY = new Map(READINESS_MATRIX_2026.map((entry) => [entry.formKey, entry]));

const SCHEDULE_B_FILING_THRESHOLD_CENTS = 150_000;

function scheduleBRequired({ federal }: TaxCalculationResult): boolean {
  const excludedBondInterestCents = federal.form8815?.appliedExclusionCents ?? 0;
  const foreignAccounts = federal.foreignAssets?.scheduleB;
  return (
    sumSafeCents([federal.taxableInterestCents, excludedBondInterestCents]) > SCHEDULE_B_FILING_THRESHOLD_CENTS ||
    federal.ordinaryDividendsCents > SCHEDULE_B_FILING_THRESHOLD_CENTS ||
    excludedBondInterestCents > 0 ||
    foreignAccounts?.line7aAccount === true ||
    foreignAccounts?.line8ForeignTrust === true
  );
}

function requiredFederalEntries(rawInput: TaxReturnInputDraft, result: TaxCalculationResult): FormReadinessEntry2026[] {
  const input = parseExportInput(rawInput);
  const triggered = new Set<AttachableFederalFormKey>(
    triggeredSupportingForms(input, result, { parsedInput: input, includeUnsupportedYears: true }),
  );
  if (scheduleBRequired(result)) triggered.add("f1040sb");
  if (isScheduleDTriggered(input, result)) triggered.add("f1040sd");
  if (scheduleDForm8949Lots(input, result.federal).length > 0) triggered.add("f8949");
  if (result.federal.dependentCredits.schedule8812) triggered.add("f1040s8");
  const templateKeys = FEDERAL_ATTACHMENT_ORDER.filter((key) => triggered.has(key)).map((key) =>
    isCoreAttachedFormKey(key) ? key : supportingTemplateKey(key),
  );
  return [...new Set(["f1040", ...templateKeys])].map(
    (key) => MATRIX_2026_BY_KEY.get(key) ?? federalEntry(key, ["federal_transfer_sheet"]),
  );
}

function requiredStateEntries(input: TaxReturnInputDraft, result: TaxCalculationResult): FormReadinessEntry2026[] {
  return planStatePdfExportMetadata(input, result).flatMap((plan) => {
    if (plan.code === "IN" && plan.stateReturn.formName === "Form IT-40RNR") {
      return [stateEntry("in_it40rnr", plan.code, "official")];
    }
    const [fullYear, partYear, nonresident] = STATE_RETURN_FORM_KEYS[plan.code] ?? [];
    const residency = plan.residency?.residency;
    const returnKeys = residency === "part_year" ? partYear : residency === "nonresident" ? nonresident : fullYear;
    const creditKey = otherStateCreditCentsOf(plan.stateReturn) > 0 ? OTHER_STATE_CREDIT_FORM_KEYS[plan.code] : undefined;
    return [...(returnKeys?.split("+") ?? []), ...(creditKey ? [creditKey] : [])].map(
      (key) => MATRIX_2026_BY_KEY.get(key) ?? stateEntry(key, plan.code, "official"),
    );
  });
}

export function evaluateReturn2026Readiness(input: TaxReturnInputDraft, result: TaxCalculationResult): Return2026Readiness {
  if (input.taxYear !== 2026) {
    throw new Error(`2026 readiness can only evaluate a 2026 return, got tax year ${input.taxYear}.`);
  }
  const requiredForms = [...requiredFederalEntries(input, result), ...requiredStateEntries(input, result)];
  const stateReturns = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns : [result.state];
  const states = stateReturns.flatMap((entry) =>
    entry.code === "none" ? [] : [{ code: entry.code, mode: entry.status === "calculated" ? "state_worksheet" : "none" } as const],
  );
  return {
    requiredForms,
    missingOfficialForms: requiredForms.filter(isBlockingOfficialExport).map((entry) => entry.formKey),
    provisionalStateParams: states.flatMap(({ code }) => unconfirmedProvisionalParamsFor(code, 2026)),
    usableFallback: { federal: "transfer_sheet", states },
    officialPacketReady: hasOfficialAcroFormTemplates(2026) && requiredForms.every((entry) => entry.officialReadbackVerified),
  };
}
