import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { FederalDependent, TaxReturnInput, TaxReturnInputDraft, TaxYear } from "../../core/schemas.js";
import { applyMillionths, exemptionCount } from "../brackets.js";
import type { StateFederalContext, StateReturnLine } from "../types.js";
import { mdLocalCreditRateMillionths } from "./md-local-rates.js";

const MD_POVERTY_BASE_CENTS: Record<TaxYear, { one: number; eachExtra: number }> = {
  2022: { one: d(13_590), eachExtra: d(4_720) },
  2023: { one: d(14_580), eachExtra: d(5_140) },
  2024: { one: d(15_060), eachExtra: d(5_380) },
  2025: { one: d(15_650), eachExtra: d(5_500) },
  2026: { one: d(15_960), eachExtra: d(5_680) },
};

interface MdPovertyLevel {
  earnedIncomeCents: number;
  residentQualifies: boolean;
  nonresidentQualifies: boolean;
}

export function isMdDependentTaxpayer(input: Pick<TaxReturnInputDraft, "filingStatus" | "primaryClaimable">): boolean {
  return input.filingStatus === "single" && input.primaryClaimable === true;
}

export function mdPovertyLevel(input: TaxReturnInput, federal: StateFederalContext, additionsCents: number): MdPovertyLevel {
  const earnedIncomeCents = sumSafeCents([
    federal.wagesCents,
    Math.max(0, federal.primarySeProfitCents ?? 0),
    Math.max(0, federal.spouseSeProfitCents ?? 0),
  ]);
  const { one, eachExtra } = MD_POVERTY_BASE_CENTS[input.taxYear];
  const guidelineCents = sumSafeCents([one, eachExtra * Math.max(0, exemptionCount(input) - 1)]);
  const testedCents = Math.max(earnedIncomeCents, sumSafeCents([federal.agiCents, additionsCents]));
  const canClaim = earnedIncomeCents > 0 && !isMdDependentTaxpayer(input);
  return {
    earnedIncomeCents,
    residentQualifies: canClaim && testedCents < guidelineCents,
    nonresidentQualifies: canClaim && testedCents <= guidelineCents,
  };
}

interface MdLocalCreditsInput {
  input: TaxReturnInput;
  poverty: MdPovertyLevel;
  federalEicCents: number;
  taxableIncomeCents: number;
  grossLocalTaxCents: number;
  largeSchedule: boolean;
  math: LineMath;
  povertyProrationFactor?: Rational;
}

interface MdLocalCreditsResult {
  localEitcCents: number;
  localPovertyCreditCents: number;
  netLocalTaxCents: number;
}

export function computeMdLocalCredits(params: MdLocalCreditsInput): MdLocalCreditsResult {
  const { input, poverty, federalEicCents, taxableIncomeCents, grossLocalTaxCents, largeSchedule, math, povertyProrationFactor } = params;
  if (grossLocalTaxCents <= 0) {
    return { localEitcCents: 0, localPovertyCreditCents: 0, netLocalTaxCents: 0 };
  }
  const rateMillionths = mdLocalCreditRateMillionths(input, taxableIncomeCents, largeSchedule);
  const rawLocalEitcCents = federalEicCents > 0 && rateMillionths > 0 ? applyMillionths(federalEicCents, rateMillionths * 10, math) : 0;
  const localEitcCents = Math.min(grossLocalTaxCents, rawLocalEitcCents);
  const afterEitcCents = Math.max(0, sumSafeCents([grossLocalTaxCents, -localEitcCents]));
  const unproratedPovertyCents = poverty.residentQualifies ? applyMillionths(poverty.earnedIncomeCents, rateMillionths, math) : 0;
  const rawPovertyCents =
    povertyProrationFactor && unproratedPovertyCents > 0
      ? math.applyRationalRate(unproratedPovertyCents, povertyProrationFactor.num, povertyProrationFactor.den)
      : unproratedPovertyCents;
  const localPovertyCreditCents = Math.min(afterEitcCents, rawPovertyCents);
  const netLocalTaxCents = Math.max(0, sumSafeCents([afterEitcCents, -localPovertyCreditCents]));
  return { localEitcCents, localPovertyCreditCents, netLocalTaxCents };
}

export function mdLocalCreditLines(
  localTax: { localTaxCents: number; label: string },
  localCredits: MdLocalCreditsResult,
): Array<{ line: string; label: string; amountCents: number }> {
  return [
    { line: "28", label: localTax.label, amountCents: localTax.localTaxCents },
    ...(localCredits.localEitcCents > 0
      ? [{ line: "29", label: "Maryland local earned income credit", amountCents: localCredits.localEitcCents }]
      : []),
    ...(localCredits.localPovertyCreditCents > 0
      ? [{ line: "30", label: "Maryland local poverty level credit", amountCents: localCredits.localPovertyCreditCents }]
      : []),
    ...(localCredits.localEitcCents > 0 || localCredits.localPovertyCreditCents > 0
      ? [{ line: "33", label: "Maryland local tax after credits", amountCents: localCredits.netLocalTaxCents }]
      : []),
  ];
}

const MD_PAYMENT_LINES = new Set(["41", "est", "47", "50"]);

export function formatMdForm502OtherStateCreditLines(params: {
  formName: string;
  baseLines: StateReturnLine[];
  creditCents: number;
  creditStatesLabel: string;
  localTaxCents?: number;
}): { lines: StateReturnLine[]; localTaxCents?: number } | undefined {
  if (params.formName !== "Form 502" || params.creditCents <= 0) return undefined;
  const body = params.baseLines.filter((item) => !MD_PAYMENT_LINES.has(item.line));
  const lineCents = (num: string): number | undefined => body.find((item) => item.line === num)?.amountCents;
  const stateBeforeOstcCents = Math.max(0, lineCents("27") ?? 0);
  const hasLocalTax = params.localTaxCents !== undefined || lineCents("28") !== undefined;
  const localBeforeOstcCents = Math.max(0, params.localTaxCents ?? lineCents("33") ?? lineCents("28") ?? 0);
  const stateOstcCents = Math.min(stateBeforeOstcCents, params.creditCents);
  const localOstcCents = Math.min(localBeforeOstcCents, Math.max(0, sumSafeCents([params.creditCents, -stateOstcCents])));
  const netStateTaxCents = Math.max(0, sumSafeCents([stateBeforeOstcCents, -stateOstcCents]));
  const netLocalTaxCents = Math.max(0, sumSafeCents([localBeforeOstcCents, -localOstcCents]));
  const totalTax34Cents = sumSafeCents([netStateTaxCents, netLocalTaxCents]);
  const stateIndex = body.findIndex((item) => item.line === "27");
  const beforeState = stateIndex >= 0 ? body.slice(0, stateIndex) : body;
  const afterState = stateIndex >= 0 ? body.slice(stateIndex + 1) : [];
  const localLines = afterState.filter((item) => item.line === "28" || item.line === "29" || item.line === "30");
  const trailingLines = afterState.filter(
    (item) =>
      item.line !== "28" && item.line !== "29" && item.line !== "30" && item.line !== "31" && item.line !== "33" && item.line !== "34",
  );
  const lines: StateReturnLine[] = [
    ...beforeState,
    ...(stateOstcCents > 0
      ? [{ line: "24", label: `Other-state tax credit (${params.creditStatesLabel}, Form 502CR state)`, amountCents: stateOstcCents }]
      : []),
    { line: "27", label: "Maryland total state tax", amountCents: netStateTaxCents },
    ...localLines,
    ...(localOstcCents > 0
      ? [{ line: "31", label: `Local other-state tax credit (${params.creditStatesLabel}, Form 502CR local)`, amountCents: localOstcCents }]
      : []),
    ...(hasLocalTax ? [{ line: "33", label: "Maryland local tax after credits", amountCents: netLocalTaxCents }] : []),
    { line: "34", label: "Total Maryland and local tax", amountCents: totalTax34Cents },
    ...trailingLines,
  ];
  return { lines, ...(params.localTaxCents !== undefined ? { localTaxCents: netLocalTaxCents } : {}) };
}

export function mdChildTaxCreditFacts(
  input: TaxReturnInput,
  federal: Pick<StateFederalContext, "agiCents" | "childTaxCreditAndOdcCents">,
): { cents: number; disabilityClaim: boolean } {
  const federalAgiCents = federal.agiCents;
  const ageOf = (dep: FederalDependent) =>
    dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
  const qualified = (input.federalDependentCredits?.dependents ?? []).filter((dep) => {
    const disabled = dep.isDisabled === true || dep.eicDetails?.disabled === true;
    const age = ageOf(dep);
    return dep.tin !== "none" && age !== undefined && age >= 0 && ((input.taxYear >= 2023 && age < 6) || (age < 17 && disabled));
  });
  const disabilityClaim = qualified.some(
    (dep) => (ageOf(dep) ?? 0) >= 6 && (ageOf(dep) ?? 0) < 17 && (dep.isDisabled === true || dep.eicDetails?.disabled === true),
  );
  if (federalAgiCents < 0 || qualified.length <= 0) return { cents: 0, disabilityClaim: false };
  if (input.taxYear === 2022) {
    const creditCents = federalAgiCents <= d(6_000) ? d(500) * qualified.length : 0;
    return { cents: Math.max(0, sumSafeCents([creditCents, -(federal.childTaxCreditAndOdcCents ?? 0)])), disabilityClaim };
  }
  if (input.taxYear < 2025 && federalAgiCents > d(15_000)) return { cents: 0, disabilityClaim: false };
  if (input.taxYear < 2025) return { cents: d(500) * qualified.length, disabilityClaim };
  const step = BigInt(d(1_000));
  const steps = federalAgiCents <= d(15_000) ? 0 : Number((BigInt(sumSafeCents([federalAgiCents, -d(15_000)])) + step - 1n) / step);
  return { cents: Math.max(0, sumSafeCents([d(500), -d(50) * steps])) * qualified.length, disabilityClaim };
}

export function mdDependentCareQualifyingPersons(input: TaxReturnInput): number {
  return input.dependentCareQualifyingPersons ?? Math.min(2, input.federalDependentCredits?.dependents?.length ?? 0);
}

export function mdDependentCareSubtractionCents(
  input: TaxReturnInput,
  federal: {
    childAndDependentCareTentativeCreditCents?: number;
    childAndDependentCareCreditCents?: number;
    form2441EligibleExpensesCents?: number;
  },
): number {
  const eligible = (federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0) > 0;
  const baseCents = federal.form2441EligibleExpensesCents ?? input.dependentCareExpensesCents ?? 0;
  if (!eligible || baseCents <= 0) return 0;
  const persons = mdDependentCareQualifyingPersons(input);
  if (persons <= 0) return 0;
  return Math.min(baseCents, d(persons >= 2 ? 6_000 : 3_000));
}

export const MD_RESIDENT_TABLE_CEILING_CENTS = d(100_000);
export const MD_NONRESIDENT_TABLE_CEILING_CENTS = d(50_000);

export function mdTableMidpointCents(taxableIncomeCents: number, ceilingCents: number): number {
  if (taxableIncomeCents <= 0) return 0;
  if (taxableIncomeCents >= ceilingCents) return taxableIncomeCents;
  if (taxableIncomeCents < d(50)) return 0;
  if (taxableIncomeCents < d(75)) return 6_250;
  if (taxableIncomeCents < d(100)) return 8_750;
  return sumSafeCents([taxableIncomeCents - (taxableIncomeCents % d(50)), 2_500]);
}
