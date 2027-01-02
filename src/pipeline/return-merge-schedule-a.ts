import { mergeCarryoverLedgers, mergeForeignTaxCreditVintages } from "../tax/carryover-merge.js";
import { sumSafeCents } from "../tax/core/money.js";
import {
  Form2210InputSchema,
  Form8606InputSchema,
  type ScheduleAInput,
  ScheduleAInputSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../tax/core/schemas.js";
import type { MergeWarningEntry } from "./iso-merge.js";

export { type MergeWarningEntry, mergeDraftIso, mergeIso, mergeIsoExercises } from "./iso-merge.js";
export { mergeAcceleratedDeathBenefits, mergeForm982, mergeSpecialFormFields } from "./special-forms-merge.js";

export type ScheduleAMergeStrategy =
  "sum_required" | "sum_optional" | "sum_investment_interest" | "or_optional_bool" | "concat_array" | "adopt_if_absent";

export const SCHEDULE_A_MERGE_STRATEGIES: Record<keyof ScheduleAInput, ScheduleAMergeStrategy> = {
  stateAndLocalTaxesCents: "sum_required",
  niitAllocableStateTaxCents: "sum_optional",
  stateAndLocalGeneralSalesTaxCents: "sum_optional",
  personalPropertyTaxesCents: "sum_optional",
  realEstateTaxesCents: "sum_optional",
  investmentInterest: "sum_investment_interest",
  mortgageInterestCents: "sum_required",
  mortgageInsurancePremiumsCents: "sum_optional",
  mortgageAverageBalanceCents: "sum_optional",
  mortgagePreDec2017AverageBalanceCents: "sum_optional",
  mortgagePostDec2017AverageBalanceCents: "sum_optional",
  mortgagePreDec2017Grandfathered: "or_optional_bool",
  secondHomeBoatOrRv: "adopt_if_absent",
  charitableCashCents: "sum_required",
  charitableNonCashCents: "sum_required",
  medicalExpensesCents: "sum_required",
  gamblingLossesCents: "sum_optional",
  otherItemizedCents: "sum_required",
  otherTaxesCents: "sum_optional",
  foreignEarnedIncomeExclusionCents: "sum_optional",
  foreignHousingExclusionCents: "sum_optional",
  foreignHousingDeductionCents: "sum_optional",
  possessionIncomeExclusionCents: "sum_optional",
  charitableVolunteerMiles: "sum_optional",
  longTermCarePremiums: "concat_array",
  medicalHomeImprovements: "concat_array",
  conservationEasement: "adopt_if_absent",
  charitableGiftAnnuity: "adopt_if_absent",
  residenceRemainder: "adopt_if_absent",
  museumArtGift: "adopt_if_absent",
  lifeInsuranceGift: "adopt_if_absent",
};

const SCHEDULE_A_REQUIRED_CENT_FIELDS = [
  "stateAndLocalTaxesCents",
  "mortgageInterestCents",
  "charitableCashCents",
  "charitableNonCashCents",
  "medicalExpensesCents",
  "otherItemizedCents",
] as const;

const SCHEDULE_A_OPTIONAL_CENT_FIELDS = [
  "niitAllocableStateTaxCents",
  "stateAndLocalGeneralSalesTaxCents",
  "personalPropertyTaxesCents",
  "realEstateTaxesCents",
  "mortgageInsurancePremiumsCents",
  "mortgageAverageBalanceCents",
  "mortgagePreDec2017AverageBalanceCents",
  "mortgagePostDec2017AverageBalanceCents",
  "gamblingLossesCents",
  "otherTaxesCents",
  "foreignEarnedIncomeExclusionCents",
  "foreignHousingExclusionCents",
  "foreignHousingDeductionCents",
  "possessionIncomeExclusionCents",
  "charitableVolunteerMiles",
] as const;

const INVESTMENT_INTEREST_FIELDS = ["expensesCents", "carryforwardCents", "electionCents", "investmentExpensesCents"] as const;

type InvestmentInterestInput = NonNullable<ScheduleAInput["investmentInterest"]>;

function assertScheduleAStrategiesExhaustive(): void {
  const schemaKeys = Object.keys(ScheduleAInputSchema.shape).sort();
  const strategyKeys = Object.keys(SCHEDULE_A_MERGE_STRATEGIES).sort();
  if (schemaKeys.length !== strategyKeys.length || schemaKeys.some((key, index) => key !== strategyKeys[index])) {
    throw new Error("SCHEDULE_A_MERGE_STRATEGIES does not match ScheduleAInputSchema.shape");
  }
}

assertScheduleAStrategiesExhaustive();

function hasInvestmentInterest(value: Partial<InvestmentInterestInput> | undefined): boolean {
  if (!value) return false;
  return INVESTMENT_INTEREST_FIELDS.some((field) => (value[field] ?? 0) > 0);
}

function mergeInvestmentInterest(
  existing: Partial<InvestmentInterestInput> | undefined,
  incoming: Partial<InvestmentInterestInput> | undefined,
): InvestmentInterestInput | undefined {
  if (existing === undefined && incoming === undefined) return undefined;
  return {
    expensesCents: sumSafeCents([existing?.expensesCents ?? 0, incoming?.expensesCents ?? 0]),
    carryforwardCents: sumSafeCents([existing?.carryforwardCents ?? 0, incoming?.carryforwardCents ?? 0]),
    electionCents: sumSafeCents([existing?.electionCents ?? 0, incoming?.electionCents ?? 0]),
    investmentExpensesCents: sumSafeCents([existing?.investmentExpensesCents ?? 0, incoming?.investmentExpensesCents ?? 0]),
  };
}

function hasHealthGivingScheduleA(scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]>): boolean {
  return (
    (scheduleA.longTermCarePremiums?.length ?? 0) > 0 ||
    (scheduleA.medicalHomeImprovements?.length ?? 0) > 0 ||
    scheduleA.conservationEasement !== undefined ||
    scheduleA.charitableGiftAnnuity !== undefined ||
    scheduleA.residenceRemainder !== undefined ||
    scheduleA.museumArtGift !== undefined ||
    scheduleA.lifeInsuranceGift !== undefined
  );
}

function hasIncomingScheduleAUpdate(scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]>): boolean {
  return (
    SCHEDULE_A_REQUIRED_CENT_FIELDS.some((field) => (scheduleA[field] ?? 0) > 0) ||
    SCHEDULE_A_OPTIONAL_CENT_FIELDS.some((field) => (scheduleA[field] ?? 0) > 0) ||
    hasInvestmentInterest(scheduleA.investmentInterest) ||
    scheduleA.secondHomeBoatOrRv !== undefined ||
    scheduleA.mortgagePreDec2017Grandfathered !== undefined ||
    hasHealthGivingScheduleA(scheduleA)
  );
}

export function hasNonSaltScheduleA(scheduleA: TaxReturnInputDraft["scheduleA"]): boolean {
  if (!scheduleA) return false;
  return (
    SCHEDULE_A_REQUIRED_CENT_FIELDS.some((field) => field !== "stateAndLocalTaxesCents" && (scheduleA[field] ?? 0) > 0) ||
    SCHEDULE_A_OPTIONAL_CENT_FIELDS.some((field) => (scheduleA[field] ?? 0) > 0) ||
    hasInvestmentInterest(scheduleA.investmentInterest) ||
    scheduleA.secondHomeBoatOrRv !== undefined ||
    scheduleA.mortgagePreDec2017Grandfathered === true ||
    hasHealthGivingScheduleA(scheduleA)
  );
}

export function mergeScheduleA(
  existing: TaxReturnInputDraft["scheduleA"],
  incoming: TaxReturnInputDraft["scheduleA"],
): TaxReturnInputDraft["scheduleA"] {
  if (!incoming) return existing;
  if (!existing) return incoming;
  if (!hasIncomingScheduleAUpdate(incoming)) return existing;
  const next: NonNullable<TaxReturnInputDraft["scheduleA"]> = {};
  for (const field of SCHEDULE_A_REQUIRED_CENT_FIELDS) next[field] = sumSafeCents([existing[field] ?? 0, incoming[field] ?? 0]);
  for (const field of SCHEDULE_A_OPTIONAL_CENT_FIELDS) {
    if (existing[field] !== undefined || incoming[field] !== undefined)
      next[field] = sumSafeCents([existing[field] ?? 0, incoming[field] ?? 0]);
  }
  const investmentInterest = mergeInvestmentInterest(existing.investmentInterest, incoming.investmentInterest);
  if (investmentInterest !== undefined) next.investmentInterest = investmentInterest;
  const secondHomeBoatOrRv = existing.secondHomeBoatOrRv ?? incoming.secondHomeBoatOrRv;
  if (secondHomeBoatOrRv !== undefined) next.secondHomeBoatOrRv = secondHomeBoatOrRv;
  if (existing.mortgagePreDec2017Grandfathered !== undefined || incoming.mortgagePreDec2017Grandfathered !== undefined) {
    next.mortgagePreDec2017Grandfathered = Boolean(existing.mortgagePreDec2017Grandfathered || incoming.mortgagePreDec2017Grandfathered);
  }
  const ltc = [...(existing.longTermCarePremiums ?? []), ...(incoming.longTermCarePremiums ?? [])];
  if (ltc.length > 0) next.longTermCarePremiums = ltc;
  const homeImp = [...(existing.medicalHomeImprovements ?? []), ...(incoming.medicalHomeImprovements ?? [])];
  if (homeImp.length > 0) next.medicalHomeImprovements = homeImp;
  if (existing.conservationEasement ?? incoming.conservationEasement)
    next.conservationEasement = existing.conservationEasement ?? incoming.conservationEasement;
  if (existing.charitableGiftAnnuity ?? incoming.charitableGiftAnnuity)
    next.charitableGiftAnnuity = existing.charitableGiftAnnuity ?? incoming.charitableGiftAnnuity;
  if (existing.residenceRemainder ?? incoming.residenceRemainder)
    next.residenceRemainder = existing.residenceRemainder ?? incoming.residenceRemainder;
  if (existing.museumArtGift ?? incoming.museumArtGift) next.museumArtGift = existing.museumArtGift ?? incoming.museumArtGift;
  if (existing.lifeInsuranceGift ?? incoming.lifeInsuranceGift)
    next.lifeInsuranceGift = existing.lifeInsuranceGift ?? incoming.lifeInsuranceGift;
  return next;
}

const CARRYFORWARD_SCALARS = [
  "priorShortTermLossCarryforwardCents",
  "priorLongTermLossCarryforwardCents",
  "priorQbiLossCarryforwardCents",
  "priorQbiSstbLossCarryforwardCents",
  "priorYearAmtCreditCents",
] as const;

export type CarryforwardMergeKind =
  "scalar_positive" | "form2210_fields" | "form8606_basis" | "nol_carryforward" | "carryover_ledger" | "ftc_vintages";

export const CARRYFORWARD_FIELD_REGISTRY = {
  priorShortTermLossCarryforwardCents: "scalar_positive",
  priorLongTermLossCarryforwardCents: "scalar_positive",
  priorQbiLossCarryforwardCents: "scalar_positive",
  priorQbiSstbLossCarryforwardCents: "scalar_positive",
  priorYearAmtCreditCents: "scalar_positive",
  form2210: "form2210_fields",
  form8606: "form8606_basis",
  spouseForm8606: "form8606_basis",
  nolCarryforward: "nol_carryforward",
  carryoverLedger: "carryover_ledger",
  foreignTaxCreditVintages: "ftc_vintages",
} as const satisfies Record<string, CarryforwardMergeKind>;

export type CarryforwardFieldKey = keyof typeof CARRYFORWARD_FIELD_REGISTRY;

type Form2210Draft = Partial<NonNullable<TaxReturnInputDraft["form2210"]>>;
type CarryforwardDraft = Omit<Partial<TaxReturnInputDraft>, "form2210"> & { form2210?: Form2210Draft };

const FORM_2210_FIELDS = [
  "priorYearTaxCents",
  "priorYearAgiCents",
  "priorYearFilingStatus",
  "priorYearJointTaxAllocationRatio",
  "priorYearSpouseSeparateTaxCents",
  "quarterlyEstimatedPaymentsCents",
  "quarterlyWithholdingCents",
  "annualizedTaxCents",
  "quarterlyAnnualizedIncomeCents",
  "scheduleAI",
  "letIrsCalculatePenalty",
  "penaltyTiming",
] as const satisfies readonly (keyof Form2210Draft)[];

function assertForm2210FieldsExhaustive(): void {
  const schemaKeys = Object.keys(Form2210InputSchema.shape).sort((a, b) => a.localeCompare(b));
  const fieldKeys = [...FORM_2210_FIELDS].sort((a, b) => a.localeCompare(b));
  if (schemaKeys.length !== fieldKeys.length || schemaKeys.some((key, index) => key !== fieldKeys[index])) {
    throw new Error("FORM_2210_FIELDS does not match Form2210InputSchema.shape");
  }
}

assertForm2210FieldsExhaustive();

function mergeForm8606Basis(
  existing: TaxReturnInputDraft["form8606"],
  incoming: TaxReturnInputDraft["form8606"],
): TaxReturnInputDraft["form8606"] {
  if (!incoming) return undefined;
  if (existing === undefined) return incoming;
  const incomingBasis = incoming.priorBasisCents ?? 0;
  return incomingBasis > 0 && (existing.priorBasisCents ?? 0) === 0 ? { ...existing, priorBasisCents: incomingBasis } : undefined;
}

function copyMissingForm2210Field<K extends keyof Form2210Draft>(target: Form2210Draft, source: Form2210Draft, key: K): boolean {
  const value = source[key];
  if (value === undefined || target[key] !== undefined) return false;
  target[key] = structuredClone(value);
  return true;
}

function mergeForm2210(existing: Form2210Draft | undefined, incoming: Form2210Draft | undefined): Form2210Draft | undefined {
  if (!incoming) return undefined;
  const next: Form2210Draft = existing === undefined ? {} : structuredClone(existing);
  let changed = false;
  for (const field of FORM_2210_FIELDS) {
    if (copyMissingForm2210Field(next, incoming, field)) changed = true;
  }
  return changed ? next : undefined;
}

export function mergeCarryforwardFields(
  existing: Partial<TaxReturnInputDraft>,
  incoming: Partial<TaxReturnInputDraft>,
  onWarning?: (warning: MergeWarningEntry) => void,
): Partial<TaxReturnInputDraft>;
export function mergeCarryforwardFields(
  existing: CarryforwardDraft,
  incoming: CarryforwardDraft,
  onWarning?: (warning: MergeWarningEntry) => void,
): CarryforwardDraft;
export function mergeCarryforwardFields(
  existing: CarryforwardDraft,
  incoming: CarryforwardDraft,
  onWarning?: (warning: MergeWarningEntry) => void,
): CarryforwardDraft {
  const next: CarryforwardDraft = {};
  for (const field of CARRYFORWARD_SCALARS) {
    const value = incoming[field];
    if (typeof value === "number" && value > 0 && (existing[field] ?? 0) === 0) next[field] = value;
  }
  const form2210 = mergeForm2210(existing.form2210, incoming.form2210);
  if (form2210) next.form2210 = form2210;
  const form8606 = mergeForm8606Basis(existing.form8606, incoming.form8606);
  if (form8606) next.form8606 = form8606;
  const spouseForm8606 = mergeForm8606Basis(existing.spouseForm8606, incoming.spouseForm8606);
  if (spouseForm8606) next.spouseForm8606 = spouseForm8606;
  const inPost = incoming.nolCarryforward?.post2017CarryforwardCents ?? 0;
  const inPre = incoming.nolCarryforward?.pre2018CarryforwardCents ?? 0;
  if (incoming.nolCarryforward && (inPost > 0 || inPre > 0)) {
    const exPost = existing.nolCarryforward?.post2017CarryforwardCents ?? 0;
    const exPre = existing.nolCarryforward?.pre2018CarryforwardCents ?? 0;
    const post2017CarryforwardCents = exPost > 0 ? exPost : inPost;
    const pre2018CarryforwardCents = exPre > 0 ? exPre : inPre;
    if (!existing.nolCarryforward || post2017CarryforwardCents !== exPost || pre2018CarryforwardCents !== exPre) {
      next.nolCarryforward = { post2017CarryforwardCents, pre2018CarryforwardCents };
    }
  }
  const ledgerMerge = mergeCarryoverLedgers(existing.carryoverLedger, incoming.carryoverLedger, { policy: "keep_existing" });
  if (ledgerMerge.changed && ledgerMerge.ledger) next.carryoverLedger = ledgerMerge.ledger;
  for (const message of ledgerMerge.warnings) onWarning?.({ filename: "Carryover Ledger", message });
  const vintageMerge = mergeForeignTaxCreditVintages(existing.foreignTaxCreditVintages, incoming.foreignTaxCreditVintages, {
    policy: "keep_existing",
  });
  if (vintageMerge.changed && vintageMerge.vintages) next.foreignTaxCreditVintages = vintageMerge.vintages;
  for (const message of vintageMerge.warnings) onWarning?.({ filename: "Foreign Tax Credit", message });
  return next;
}

function parseForm8606(value: unknown): TaxReturnInputDraft["form8606"] {
  const parsed = Form8606InputSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  if (typeof value === "object" && value !== null && "priorBasisCents" in value && typeof value.priorBasisCents === "number") {
    return { priorBasisCents: value.priorBasisCents };
  }
  return undefined;
}

export function mergeFileKeys(
  existing: readonly string[],
  incoming: readonly string[],
): { fileKeys: string[]; uploadMap: number[]; filesAdded: number } {
  const fileKeys = [...existing];
  const at = new Map(existing.map((key, index) => [key, index] as const));
  const uploadMap = incoming.map((key) => {
    const known = at.get(key);
    if (known !== undefined) return known;
    at.set(key, fileKeys.length);
    fileKeys.push(key);
    return fileKeys.length - 1;
  });
  return { fileKeys, uploadMap, filesAdded: fileKeys.length - existing.length };
}

function parseForm2210(value: unknown): Form2210Draft | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Form2210Draft = {};
  const read = <K extends keyof Form2210Draft>(
    key: K,
    schema: { safeParse(v: unknown): { success: true; data: Form2210Draft[K] } | { success: false } },
  ): void => {
    if (!(key in value)) return;
    const raw: unknown = Reflect.get(value, key);
    if (raw === undefined) return;
    const parsed = schema.safeParse(raw);
    if (parsed.success && parsed.data !== undefined) out[key] = structuredClone(parsed.data);
  };
  const s = Form2210InputSchema.shape;
  read("priorYearTaxCents", s.priorYearTaxCents);
  read("priorYearAgiCents", s.priorYearAgiCents);
  read("priorYearFilingStatus", s.priorYearFilingStatus);
  read("priorYearJointTaxAllocationRatio", s.priorYearJointTaxAllocationRatio);
  read("priorYearSpouseSeparateTaxCents", s.priorYearSpouseSeparateTaxCents);
  read("quarterlyEstimatedPaymentsCents", s.quarterlyEstimatedPaymentsCents);
  read("quarterlyWithholdingCents", s.quarterlyWithholdingCents);
  read("annualizedTaxCents", s.annualizedTaxCents);
  read("quarterlyAnnualizedIncomeCents", s.quarterlyAnnualizedIncomeCents);
  read("scheduleAI", s.scheduleAI);
  read("letIrsCalculatePenalty", s.letIrsCalculatePenalty);
  read("penaltyTiming", s.penaltyTiming);
  return Object.keys(out).length > 0 ? out : undefined;
}

export function extractCarryforwardDraft(raw: Readonly<Record<string, unknown>>): CarryforwardDraft {
  const out: CarryforwardDraft = {};
  for (const field of CARRYFORWARD_SCALARS) {
    const value = raw[field];
    if (typeof value === "number") out[field] = value;
  }
  const form2210 = parseForm2210(raw.form2210);
  if (form2210) out.form2210 = form2210;
  const form8606 = parseForm8606(raw.form8606);
  if (form8606) out.form8606 = form8606;
  const spouseForm8606 = parseForm8606(raw.spouseForm8606);
  if (spouseForm8606) out.spouseForm8606 = spouseForm8606;
  const nolParsed = TaxReturnInputSchema.shape.nolCarryforward.safeParse(raw.nolCarryforward);
  if (nolParsed.success && nolParsed.data !== undefined) out.nolCarryforward = nolParsed.data;
  const ledgerParsed = TaxReturnInputSchema.shape.carryoverLedger.safeParse(raw.carryoverLedger);
  if (ledgerParsed.success && ledgerParsed.data !== undefined) out.carryoverLedger = ledgerParsed.data;
  const ftcParsed = TaxReturnInputSchema.shape.foreignTaxCreditVintages.safeParse(raw.foreignTaxCreditVintages);
  if (ftcParsed.success && ftcParsed.data !== undefined) out.foreignTaxCreditVintages = ftcParsed.data;
  return out;
}
