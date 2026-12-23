import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../joint-spouse.js";
import { specialTaxStateOutput } from "../tier-zero.js";
import type { StateFederalContext, StateModule, StateReturnLine } from "../types.js";
import { crossStateW2Warnings } from "../warnings.js";

export const NH_INTEREST_DIVIDENDS_TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024];

export const NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS = { single: d(2_400), joint: d(4_800) } as const;

export const NH_SENIOR_BLIND_EXEMPTION_CENTS = d(1_200);

export const NH_INTEREST_DIVIDENDS_RATES: Partial<Record<TaxYear, number>> = { 2022: 5, 2023: 4, 2024: 3 };

export function nhMunicipalInterestCents(input: TaxReturnInput): number {
  const joint = isJointSpouseReturn(input);
  const ints = joint ? input.form1099Ints : input.form1099Ints.filter((form) => form.owner !== "spouse");
  const divs = joint ? input.form1099Divs : input.form1099Divs.filter((form) => form.owner !== "spouse");
  return sumSafeCents([
    ...ints.map((form) => form.box8TaxExemptInterestCents),
    ...divs.map((form) => form.exemptInterestDividendsCents ?? 0),
  ]);
}

export function nhInterestDividendsIncomeCents(input: TaxReturnInput, federal?: StateFederalContext): number {
  const joint = isJointSpouseReturn(input);
  const ints = joint ? input.form1099Ints : input.form1099Ints.filter((form) => form.owner !== "spouse");
  const divs = joint ? input.form1099Divs : input.form1099Divs.filter((form) => form.owner !== "spouse");
  const grossCents = sumSafeCents([
    ...ints.flatMap((form) => [form.box1InterestCents, form.box8TaxExemptInterestCents]),
    ...divs.flatMap((form) => [form.box1aOrdinaryDividendsCents, form.exemptInterestDividendsCents ?? 0]),
  ]);
  const municipalCents = nhMunicipalInterestCents(input);
  const exemptMunicipalCents = Math.min(municipalCents, Math.max(0, input.nhExemptMunicipalInterestCents ?? 0));
  const treasuryDividendsCents = federal
    ? Math.min(grossCents, Math.max(0, federal.usTreasuryDividendCents))
    : Math.min(grossCents, sumSafeCents(divs.map((form) => form.usTreasuryDividendCents ?? 0)));
  return Math.max(0, sumSafeCents([grossCents, -treasuryDividendsCents, -exemptMunicipalCents]));
}

export function nhSeniorBlindExemptionCents(input: TaxReturnInput): number {
  let count = 0;
  if ((input.primaryAge ?? 0) >= 65) count++;
  if (input.primaryBlind === true) count++;
  if (isJointSpouseReturn(input)) {
    if ((input.spouseAge ?? 0) >= 65) count++;
    if (input.spouseBlind === true) count++;
  }
  return count * NH_SENIOR_BLIND_EXEMPTION_CENTS;
}

interface NhInterestDividendsResult {
  incomeCents: number;
  exemptionCents: number;
  seniorBlindExemptionCents: number;
  taxableCents: number;
  ratePercent: number;
  taxCents: number;
}

export function calculateNhInterestDividendsTax(
  input: TaxReturnInput,
  federal?: StateFederalContext,
  math?: LineMath,
): NhInterestDividendsResult {
  const incomeCents = nhInterestDividendsIncomeCents(input, federal);
  const baseExemptionCents = isJointSpouseReturn(input)
    ? NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.joint
    : NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.single;
  const seniorBlindExemptionCents = nhSeniorBlindExemptionCents(input);
  const exemptionCents = sumSafeCents([baseExemptionCents, seniorBlindExemptionCents]);
  const taxableCents = Math.max(0, sumSafeCents([incomeCents, -exemptionCents]));
  const ratePercent = NH_INTEREST_DIVIDENDS_RATES[input.taxYear] ?? 0;
  const taxCents = math ? math.applyRationalRate(taxableCents, BigInt(ratePercent), 100n) : mulRateHalfUp(taxableCents, ratePercent, 100);
  return { incomeCents, exemptionCents, seniorBlindExemptionCents, taxableCents, ratePercent, taxCents };
}

export function newHampshireInterestDividendsWarnings(input: TaxReturnInput, federal?: StateFederalContext): EngineWarning[] {
  if (input.state !== "NH" || !NH_INTEREST_DIVIDENDS_TAX_YEARS.includes(input.taxYear)) return [];
  if (nhMunicipalInterestCents(input) <= 0 || input.nhExemptMunicipalInterestCents !== undefined) return [];
  const baseExemptionCents = isJointSpouseReturn(input)
    ? NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.joint
    : NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.single;
  const fullExemptionCents = sumSafeCents([baseExemptionCents, nhSeniorBlindExemptionCents(input)]);
  const incomeCents = nhInterestDividendsIncomeCents(input, federal);
  if (incomeCents <= fullExemptionCents) return [];
  return [
    {
      code: "NH_INTEREST_DIVIDENDS_TAX",
      message: `New Hampshire's interest and dividends tax may apply for ${input.taxYear}. This check excludes direct U.S. Treasury interest and includes Form 1099-INT Box 8. Review the bond issuers because out-of-state municipal bond interest is taxable; set nhExemptMunicipalInterestCents to clear this warning.`,
    },
  ];
}

export const NH_STATE_MODULE: StateModule<"NH"> = {
  code: "NH",
  calculate(input, federal, math) {
    const line = math.line;
    const scoped = input.state === "NH" ? input : { ...input, state: "NH" as const };
    const warnings: EngineWarning[] = [...crossStateW2Warnings(scoped), ...newHampshireInterestDividendsWarnings(scoped, federal)];
    const estimatedPaymentsCents = line(input.stateEstimatedPaymentsCents?.NH ?? 0);
    let computedTaxCents = 0;
    let taxableIncomeCents = 0;
    let formName: string | null = null;
    let lines: StateReturnLine[] = [];
    if (NH_INTEREST_DIVIDENDS_TAX_YEARS.includes(input.taxYear)) {
      const nh = calculateNhInterestDividendsTax(input, federal, math);
      computedTaxCents = nh.taxCents;
      taxableIncomeCents = nh.taxableCents;
      formName = "Form DP-10";
      lines = [
        { line: "dp10-income", label: "New Hampshire interest and dividends income (DP-10)", amountCents: line(nh.incomeCents) },
        { line: "dp10-exemption", label: "New Hampshire interest and dividends exemption", amountCents: line(nh.exemptionCents) },
        { line: "dp10-taxable", label: "New Hampshire taxable interest and dividends", amountCents: line(nh.taxableCents) },
        { line: "dp10-tax", label: `New Hampshire interest and dividends tax (${nh.ratePercent}%)`, amountCents: line(nh.taxCents) },
      ];
    }
    return specialTaxStateOutput({
      code: "NH",
      formName,
      taxableIncomeCents,
      computedTaxCents,
      estimatedPaymentsCents,
      lines,
      warnings,
      line,
    });
  },
};
