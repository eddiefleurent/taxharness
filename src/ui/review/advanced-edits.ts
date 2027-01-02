import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { ImpactRow } from "./EditorKit.js";
import { listOrUndefined, newRecordId, type Owner, pruned, removeAt, replaceAt, withField } from "./editor-patch.js";

type Draft = TaxReturnInputDraft;
export type PassiveActivityDraft = NonNullable<Draft["passiveActivities"]>[number];
type Form8962Draft = NonNullable<Draft["form8962"]>;
type Form8962Month = NonNullable<Form8962Draft["annual"]>;
type Form2210Draft = NonNullable<Draft["form2210"]>;
export type Form8606Draft = NonNullable<Draft["form8606"]>;
type Form8615Draft = NonNullable<Draft["form8615"]>;
type SiblingGains = NonNullable<Form8615Draft["otherChildrenPreferentialIncome"]>;
export type SiblingField = "otherChildrenNetUnearnedIncomeCents" | keyof SiblingGains;
export type SiblingAmounts = Partial<Record<SiblingField, number>>;
type PassiveKind = NonNullable<PassiveActivityDraft["activityKind"]>;

export const PASSIVE_KINDS: readonly { value: PassiveKind; label: string }[] = [
  { value: "rental", label: "Rental real estate" },
  { value: "royalty", label: "Royalty" },
  { value: "k1_partnership", label: "Partnership (K-1)" },
  { value: "k1_scorp", label: "S corporation (K-1)" },
];

const FORM_2210_DETAIL_KEYS: readonly (keyof Form2210Draft)[] = [
  "priorYearFilingStatus",
  "priorYearJointTaxAllocationRatio",
  "priorYearSpouseSeparateTaxCents",
  "quarterlyEstimatedPaymentsCents",
  "quarterlyWithholdingCents",
  "annualizedTaxCents",
  "quarterlyAnnualizedIncomeCents",
  "scheduleAI",
  "penaltyTiming",
];

export function isPassiveKind(value: string): value is PassiveKind {
  return PASSIVE_KINDS.some((kind) => kind.value === value);
}

function withActivities(input: Draft, activities: readonly PassiveActivityDraft[]): Draft {
  return withField(input, "passiveActivities", listOrUndefined(activities));
}

export function addPassiveActivity(input: Draft): Draft {
  const activities = input.passiveActivities ?? [];
  return withActivities(input, [
    ...activities,
    { id: newRecordId("passive", activities.length), name: `Activity ${activities.length + 1}`, currentIncomeOrLossCents: 0 },
  ]);
}

export function removePassiveActivity(input: Draft, index: number): Draft {
  return withActivities(input, removeAt(input.passiveActivities ?? [], index));
}

export function setPassiveField<F extends keyof PassiveActivityDraft>(
  input: Draft,
  index: number,
  field: F,
  value: PassiveActivityDraft[F] | undefined,
): Draft {
  const activities = input.passiveActivities ?? [];
  const activity = activities[index];
  return activity ? withActivities(input, replaceAt(activities, index, withField(activity, field, value))) : input;
}

export function setMarketplaceCoverage(input: Draft, covered: boolean): Draft {
  if (!covered) return withField(withField(input, "form8962", undefined), "form1095As", undefined);
  return input.form8962
    ? input
    : { ...input, form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 } } };
}

export function setMarketplaceField<F extends Exclude<keyof Form8962Draft, "annual" | "months">>(
  input: Draft,
  field: F,
  value: Form8962Draft[F] | undefined,
): Draft {
  const form = input.form8962;
  return form ? { ...input, form8962: withField(form, field, value) } : input;
}

export function setMarketplaceAnnual(input: Draft, field: keyof Form8962Month, cents: number): Draft {
  const form = input.form8962;
  if (!form) return input;
  const annual: Form8962Month = form.annual ?? { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 };
  return withField({ ...input, form8962: { ...form, annual: { ...annual, [field]: cents } } }, "form1095As", undefined);
}

function isValidForm2210(form: Form2210Draft): boolean {
  return form.priorYearTaxCents !== undefined || (form.priorYearAgiCents ?? 0) !== 0 || form.letIrsCalculatePenalty === true;
}

function updateForm2210<F extends "priorYearTaxCents" | "priorYearAgiCents" | "letIrsCalculatePenalty">(
  input: Draft,
  field: F,
  value: Form2210Draft[F] | undefined,
): Draft {
  const current: Form2210Draft = input.form2210 ?? {};
  const next = withField(current, field, value);
  if (isValidForm2210(next)) return { ...input, form2210: next };
  if (FORM_2210_DETAIL_KEYS.some((key) => next[key] !== undefined)) return input;
  return withField(input, "form2210", undefined);
}

export function setPriorYearTax(input: Draft, cents: number | undefined): Draft {
  return updateForm2210(input, "priorYearTaxCents", cents);
}

export function setForm2210Field<F extends "priorYearAgiCents" | "letIrsCalculatePenalty">(
  input: Draft,
  field: F,
  value: Form2210Draft[F] | undefined,
): Draft {
  return updateForm2210(input, field, value);
}

export function setForm8606Field<F extends keyof Form8606Draft>(
  input: Draft,
  who: Owner,
  field: F,
  value: Form8606Draft[F] | undefined,
): Draft {
  const key = who === "spouse" ? "spouseForm8606" : "form8606";
  const current: Form8606Draft = input[key] ?? {};
  return withField(input, key, pruned(withField(current, field, value)));
}

export function siblingAmounts(form: Form8615Draft): SiblingAmounts {
  return { otherChildrenNetUnearnedIncomeCents: form.otherChildrenNetUnearnedIncomeCents, ...form.otherChildrenPreferentialIncome };
}

export function siblingErrors(amounts: SiblingAmounts): Partial<Record<SiblingField, string>> {
  const { otherChildrenNetUnearnedIncomeCents: line7 = 0, qualifiedDividendsCents = 0, netCapitalGainCents = 0 } = amounts;
  const { rate28GainCents = 0, unrecapturedSection1250GainCents = 0 } = amounts;
  const errors: Partial<Record<SiblingField, string>> = {};
  if (sumSafeCents([qualifiedDividendsCents, netCapitalGainCents]) > line7)
    errors.otherChildrenNetUnearnedIncomeCents = "Must be at least the qualified dividends plus the net capital gain.";
  if (amounts.netCapitalGainCents !== undefined && sumSafeCents([rate28GainCents, unrecapturedSection1250GainCents]) > netCapitalGainCents)
    errors.netCapitalGainCents = "Must be at least the 28% rate gain plus the unrecaptured section 1250 gain.";
  return errors;
}

export function setSiblingAmounts(input: Draft, amounts: SiblingAmounts): Draft | null {
  const { otherChildrenNetUnearnedIncomeCents, ...gains } = amounts;
  const { qualifiedDividendsCents, netCapitalGainCents, rate28GainCents, unrecapturedSection1250GainCents } = gains;
  const form = withField(input.form8615 ?? {}, "otherChildrenNetUnearnedIncomeCents", otherChildrenNetUnearnedIncomeCents);
  if (Object.keys(siblingErrors(amounts)).length > 0) return null;
  if (Object.values(gains).every((cents) => cents === undefined))
    return { ...input, form8615: withField(form, "otherChildrenPreferentialIncome", undefined) };
  if (qualifiedDividendsCents === undefined || netCapitalGainCents === undefined) return null;
  if (rate28GainCents === undefined || unrecapturedSection1250GainCents === undefined) return null;
  const entered = { qualifiedDividendsCents, netCapitalGainCents, rate28GainCents, unrecapturedSection1250GainCents };
  return { ...input, form8615: { ...form, otherChildrenPreferentialIncome: entered } };
}

export function slipForeignTaxCents(input: Draft): number {
  return sumSafeCents([
    ...(input.form1099Divs ?? []).map((slip) => slip.box7ForeignTaxPaidCents ?? 0),
    ...(input.form1099Ints ?? []).map((slip) => slip.box6ForeignTaxPaidCents ?? 0),
  ]);
}

export function privateActivityBondCents(input: Draft): number {
  return sumSafeCents([
    input.privateActivityBondInterestCents ?? 0,
    ...(input.form1099Ints ?? []).map((slip) => slip.box9PrivateActivityBondInterestCents ?? 0),
    ...(input.form1099Divs ?? []).map((slip) => slip.box13SpecifiedPrivateActivityBondInterestCents ?? 0),
  ]);
}

export function advancedImpact(result: TaxCalculationResult | null | undefined): ImpactRow[] | null {
  if (!result) return null;
  const federal = result.federal;
  return [
    { key: "ftc", label: "Foreign tax credit", cents: federal.foreignTaxCreditCents },
    { key: "passive-disallowed", label: "Passive loss not allowed", cents: federal.passiveLossDisallowedCents },
    { key: "ptc", label: "Net premium tax credit", cents: federal.netPremiumTaxCreditCents },
    { key: "aptc-repayment", label: "Excess advance credit repaid", cents: federal.excessAptcRepaymentCents },
  ];
}

export function techImpact(result: TaxCalculationResult | null | undefined): ImpactRow[] | null {
  if (!result) return null;
  const federal = result.federal;
  return [
    { key: "amt", label: "Alternative minimum tax", cents: federal.amtCents },
    { key: "amt-credit", label: "Prior-year AMT credit used", cents: federal.priorYearAmtCreditUsedCents },
    { key: "penalty", label: "Estimated tax penalty", cents: federal.form2210?.estimatedPenaltyCents ?? 0 },
    { key: "total-tax", label: "Total tax", cents: federal.totalTaxCents },
  ];
}

export function safeHarborText(result: TaxCalculationResult | null | undefined): string | null {
  const form = result?.federal.form2210;
  if (!form) return null;
  if (form.safeHarborMet) return "Safe harbor met: no estimated tax penalty applies.";
  if (form.letIrsCalculatePenalty) return "Safe harbor not met. The IRS will figure the penalty and send a bill.";
  return form.estimatedPenaltyCents === undefined
    ? "Safe harbor not met. Choose IRS billing below, or enter dated payments in the JSON inspector to compute the penalty."
    : "Safe harbor not met. The penalty is computed from your dated payments.";
}

export function validateAdvanced(input: Draft): string[] {
  const annual = input.form8962?.annual;
  return annual && annual.aptcCents > 0 && annual.enrollmentPremiumsCents === 0
    ? ["Form 1095-A shows advance credit payments but no enrollment premiums."]
    : [];
}

export function validateTech(input: Draft): string[] {
  return (input.privateActivityBondExcludedCents ?? 0) > privateActivityBondCents(input)
    ? ["The excluded private activity bond interest is more than the bond interest on this return."]
    : [];
}
