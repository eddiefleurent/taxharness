import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { provisional2026WarningsIf } from "../provisional-params.js";

interface MultnomahPfaRateSchedule {
  readonly lowerNum: number;
  readonly upperNum: number;
  readonly den: number;
}

const OR_MULTNOMAH_PFA_RATES: Record<TaxYear, MultnomahPfaRateSchedule> = {
  2022: { lowerNum: 15, upperNum: 30, den: 1_000 },
  2023: { lowerNum: 15, upperNum: 30, den: 1_000 },
  2024: { lowerNum: 15, upperNum: 30, den: 1_000 },
  2025: { lowerNum: 15, upperNum: 30, den: 1_000 },
  2026: { lowerNum: 15, upperNum: 30, den: 1_000 },
};

export function orLocalThresholdsCents(status: FilingStatus | Pick<TaxReturnInput, "filingStatus" | "qualifyingSurvivingSpouse">): {
  lowerCents: number;
  upperCents: number;
} {
  const filingStatus = typeof status === "string" ? status : status.filingStatus;
  return filingStatus === "mfj" || filingStatus === "hoh"
    ? { lowerCents: d(200_000), upperCents: d(400_000) }
    : { lowerCents: d(125_000), upperCents: d(250_000) };
}

export interface OrLocalTaxResult {
  metroShsCents: number;
  multnomahPfaCents: number;
  totalCents: number;
  specified: boolean;
  warnings: EngineWarning[];
}

export function calculateOrLocalTax(input: TaxReturnInput, taxableIncomeCents: number, math?: LineMath): OrLocalTaxResult {
  const specified = input.orLocalResidency?.metroShsResident !== undefined && input.orLocalResidency?.multnomahPfaResident !== undefined;
  const { lowerCents, upperCents } = orLocalThresholdsCents(input);
  const overLowerCents = Math.max(0, sumSafeCents([taxableIncomeCents, -lowerCents]));
  const overUpperCents = Math.max(0, sumSafeCents([taxableIncomeCents, -upperCents]));
  const bandCents = Math.min(overLowerCents, sumSafeCents([upperCents, -lowerCents]));
  const rate = (cents: number, num: number, den: number): number =>
    math ? math.applyRationalRate(cents, BigInt(num), BigInt(den)) : mulRateHalfUp(cents, num, den);
  const metroShsCents = input.orLocalResidency?.metroShsResident === true ? rate(overLowerCents, 1, 100) : 0;
  const pfaResident = input.orLocalResidency?.multnomahPfaResident === true;
  const pfaRates = OR_MULTNOMAH_PFA_RATES[input.taxYear];
  const multnomahPfaCents = pfaResident
    ? sumSafeCents([rate(bandCents, pfaRates.lowerNum, pfaRates.den), rate(overUpperCents, pfaRates.upperNum, pfaRates.den)])
    : 0;
  const warnings = provisional2026WarningsIf(input.taxYear, pfaResident, "OR_MULTNOMAH_PFA_2026_RATE_REVIEW");
  return { metroShsCents, multnomahPfaCents, totalCents: sumSafeCents([metroShsCents, multnomahPfaCents]), specified, warnings };
}

function orLocalAmountLocation(local: OrLocalTaxResult): string {
  if (local.specified) return "the local amounts are shown separately in localTaxCents.";
  const [calculated, line, unanswered, field] =
    local.metroShsCents > 0
      ? ["Metro Supportive Housing Services", "or-metro-shs", "Multnomah County Preschool for All", "multnomahPfaResident"]
      : ["Multnomah County Preschool for All", "or-multnomah-pfa", "Metro Supportive Housing Services", "metroShsResident"];
  return `only the ${calculated} tax is calculated so far, on state line ${line}. ${unanswered} residency is unanswered, so the combined local total is not final. Set orLocalResidency.${field} to true or false to complete it.`;
}

export function orLocalNotIncludedWarnings(input: TaxReturnInput, local: OrLocalTaxResult, taxableIncomeCents: number): EngineWarning[] {
  return !local.specified && taxableIncomeCents > orLocalThresholdsCents(input).lowerCents
    ? [
        {
          code: "OR_LOCAL_TAX_NOT_INCLUDED",
          message:
            "Portland Metro Supportive Housing Services and Multnomah County Preschool for All local income taxes may apply above the Oregon taxable-income threshold and are not included. Set orLocalResidency: { metroShsResident: true, multnomahPfaResident: true } (or false for each) to calculate them.",
        },
      ]
    : [];
}

export function orLocalSeparateWarnings(local: OrLocalTaxResult): EngineWarning[] {
  return local.totalCents > 0
    ? [
        {
          code: "OR_LOCAL_TAX_SEPARATE_RETURN",
          message: `Portland Metro Supportive Housing Services and Multnomah County Preschool for All taxes are not on Oregon Form OR-40; they are filed separately with the City of Portland Revenue Division. The Form OR-40 amounts here are Oregon state tax only; ${orLocalAmountLocation(local)}`,
        },
      ]
    : [];
}

export function orApportionedLocalState(
  input: TaxReturnInput,
  orTaxableCents: number,
  netTaxCents: number,
  math: LineMath,
): {
  fields: { localTaxCents?: number; warnings: EngineWarning[]; excludeResidentWarningCodes: readonly EngineWarning["code"][] };
  lines: Array<[string, string, number]>;
} {
  const local = calculateOrLocalTax(input, orTaxableCents, math);
  return {
    fields: {
      ...(local.specified ? { localTaxCents: local.totalCents } : {}),
      warnings: orLocalSeparateWarnings(local),
      excludeResidentWarningCodes:
        netTaxCents <= 0 ? ["OR_LOCAL_TAX_SEPARATE_RETURN", "OR_RETIREMENT_INCOME_CREDIT_REVIEW"] : ["OR_LOCAL_TAX_SEPARATE_RETURN"],
    },
    lines: orLocalLineTuples(input, local, true),
  };
}

export function orLocalLineTuples(input: TaxReturnInput, local: OrLocalTaxResult, apportioned: boolean): Array<[string, string, number]> {
  const basis = apportioned ? "on apportioned Oregon taxable income (separate City of Portland return)" : "(1% over threshold)";
  const lines: Array<[string, string, number]> = [];
  if (input.orLocalResidency?.metroShsResident === true) {
    lines.push(["or-metro-shs", `Portland Metro Supportive Housing Services tax ${basis}`, local.metroShsCents]);
  }
  if (input.orLocalResidency?.multnomahPfaResident === true) {
    lines.push([
      "or-multnomah-pfa",
      apportioned
        ? "Multnomah County Preschool for All tax on apportioned Oregon taxable income (separate City of Portland return)"
        : "Multnomah County Preschool for All tax",
      local.multnomahPfaCents,
    ]);
  }
  if (local.specified) {
    lines.push([
      "or-local-total",
      apportioned
        ? "Portland Metro and Multnomah County local taxes on apportioned Oregon taxable income (separate City of Portland Revenue Division returns, not Form OR-40)"
        : "Portland Metro and Multnomah County local taxes (separate City of Portland Revenue Division returns, not Form OR-40)",
      local.totalCents,
    ]);
  }
  return lines;
}
