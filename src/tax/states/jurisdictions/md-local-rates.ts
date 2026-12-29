import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { rateToRational, roundRationalHalfUpToCents } from "../../core/money.js";
import type { MdCounty, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { applyMillionths, computeProgressiveTaxCents } from "../brackets.js";

export const MD_LOCAL_INCOME_TAX_WARNING: EngineWarning = {
  code: "MD_LOCAL_INCOME_TAX_NOT_INCLUDED",
  message:
    'Maryland also requires local income tax for your county or Baltimore City. Set mdCounty (e.g. "Montgomery", "Baltimore City") to calculate Form 502 line 28 local tax.',
};

const MD_FLAT_RATES_2025: Record<Exclude<MdCounty, "Anne Arundel" | "Frederick">, number> = {
  Allegany: 30_300,
  "Baltimore City": 32_000,
  "Baltimore County": 32_000,
  Calvert: 32_000,
  Caroline: 32_000,
  Carroll: 30_300,
  Cecil: 27_400,
  Charles: 30_300,
  Dorchester: 33_000,
  Garrett: 26_500,
  Harford: 30_600,
  Howard: 32_000,
  Kent: 32_000,
  Montgomery: 32_000,
  "Prince George's": 32_000,
  "Queen Anne's": 32_000,
  "St. Mary's": 32_000,
  Somerset: 32_000,
  Talbot: 24_000,
  Washington: 29_500,
  Wicomico: 32_000,
  Worcester: 22_500,
};

const MD_FLAT_OVERRIDES: Partial<Record<TaxYear, Partial<Record<MdCounty, number>>>> = {
  2022: { Allegany: 30_500, Calvert: 30_000, Cecil: 30_000, Dorchester: 32_000, "St. Mary's": 31_000, Washington: 30_000 },
  2023: { Calvert: 30_000, Cecil: 28_000, Dorchester: 32_000, "St. Mary's": 30_000 },
  2024: { Calvert: 30_000, Cecil: 27_500, Dorchester: 32_000, "St. Mary's": 30_000 },
  2026: { Allegany: 32_000, Kent: 33_000 },
};

const ANNE_ARUNDEL_SINGLE_BRACKETS = [50_000, 400_000];
const ANNE_ARUNDEL_JOINT_BRACKETS = [75_000, 480_000];
const ANNE_ARUNDEL_2023_BRACKETS = [50_000];
const ANNE_ARUNDEL_2023_RATES = [27_000, 28_100];
const ANNE_ARUNDEL_2024_RATES = [27_000, 28_100, 32_000];
const ANNE_ARUNDEL_CREDIT_RATE = 27_000;
const ANNE_ARUNDEL_2025_RATES = [27_000, 29_400, 32_000];

const FREDERICK_SINGLE_BRACKETS = [25_000, 50_000, 150_000];
const FREDERICK_JOINT_BRACKETS = [25_000, 100_000, 250_000];
const FREDERICK_RATES = [22_500, 27_500, 29_600, 32_000];

function mdLocalFlatRateMillionths(county: MdCounty, taxYear: TaxYear): number | undefined {
  if (county === "Anne Arundel") return taxYear === 2022 ? 28_100 : undefined;
  if (county === "Frederick") return taxYear === 2022 ? 29_600 : undefined;
  return MD_FLAT_OVERRIDES[taxYear]?.[county] ?? MD_FLAT_RATES_2025[county];
}

export function mdFrederickRateMillionths(taxableIncomeCents: number, largeSchedule: boolean, taxYear: TaxYear): number {
  if (taxYear === 2022) return 29_600;
  if (taxYear === 2023) return taxableIncomeCents <= d(largeSchedule ? 100_000 : 50_000) ? 27_500 : 29_600;
  const thresholds = largeSchedule ? FREDERICK_JOINT_BRACKETS : FREDERICK_SINGLE_BRACKETS;
  for (const [index, thresholdDollars] of thresholds.entries()) {
    if (taxableIncomeCents <= d(thresholdDollars)) return FREDERICK_RATES[index] ?? 32_000;
  }
  return FREDERICK_RATES[thresholds.length] ?? 32_000;
}

function mdOverrideRateMillionths(input: Pick<TaxReturnInput, "mdLocalTaxRateOverride">): number | undefined {
  if (input.mdLocalTaxRateOverride === undefined || input.mdLocalTaxRateOverride <= 0) return undefined;
  const overrideRate = rateToRational(input.mdLocalTaxRateOverride);
  return roundRationalHalfUpToCents(overrideRate.num * 1_000_000n, overrideRate.den);
}

export function mdLocalTaxRateDigits(
  input: Pick<TaxReturnInput, "mdCounty" | "mdLocalTaxRateOverride" | "taxYear">,
  taxableIncomeCents: number,
  largeSchedule: boolean,
): string | undefined {
  const county = input.mdCounty;
  const rateMillionths =
    mdOverrideRateMillionths(input) ??
    (county === undefined
      ? undefined
      : (mdLocalFlatRateMillionths(county, input.taxYear) ??
        (county === "Frederick" ? mdFrederickRateMillionths(taxableIncomeCents, largeSchedule, input.taxYear) : undefined)));
  if (rateMillionths === undefined || rateMillionths >= 100_000) return undefined;
  return String(rateMillionths)
    .padStart(6, "0")
    .slice(1)
    .replace(/^(\d{3}\d*?)0*$/, "$1");
}

export function mdLocalCreditRateMillionths(input: TaxReturnInput, taxableIncomeCents: number, largeSchedule: boolean): number {
  const overrideMillionths = mdOverrideRateMillionths(input);
  if (overrideMillionths !== undefined) return overrideMillionths;
  if (!input.mdCounty) return 0;
  const flatRate = mdLocalFlatRateMillionths(input.mdCounty, input.taxYear);
  if (flatRate !== undefined) return flatRate;
  if (input.mdCounty === "Anne Arundel") return ANNE_ARUNDEL_CREDIT_RATE;
  return mdFrederickRateMillionths(taxableIncomeCents, largeSchedule, input.taxYear);
}

export function mdLocalTaxCents(
  input: TaxReturnInput,
  taxableIncomeCents: number,
  largeSchedule: boolean,
  math: LineMath,
): { localTaxCents: number; label: string } | undefined {
  const overrideMillionths = mdOverrideRateMillionths(input);
  if (overrideMillionths !== undefined) {
    const localTaxCents = taxableIncomeCents > 0 ? applyMillionths(taxableIncomeCents, overrideMillionths, math) : 0;
    const pct = (overrideMillionths / 10_000).toFixed(2);
    const name = input.mdCounty ? `${input.mdCounty} override` : "override";
    return { localTaxCents, label: `Maryland local income tax (${name}, ${pct}%)` };
  }
  const county = input.mdCounty;
  if (!county) return undefined;
  const flatRate = mdLocalFlatRateMillionths(county, input.taxYear);
  if (flatRate !== undefined) {
    const localTaxCents = taxableIncomeCents > 0 ? applyMillionths(taxableIncomeCents, flatRate, math) : 0;
    return { localTaxCents, label: `Maryland local income tax (${county}, ${(flatRate / 10_000).toFixed(2)}%)` };
  }
  if (county === "Anne Arundel") {
    const statusBrackets = largeSchedule ? ANNE_ARUNDEL_JOINT_BRACKETS : ANNE_ARUNDEL_SINGLE_BRACKETS;
    const [brackets, rates] =
      input.taxYear === 2023
        ? [ANNE_ARUNDEL_2023_BRACKETS, ANNE_ARUNDEL_2023_RATES]
        : [statusBrackets, input.taxYear === 2024 ? ANNE_ARUNDEL_2024_RATES : ANNE_ARUNDEL_2025_RATES];
    const localTaxCents = taxableIncomeCents > 0 ? computeProgressiveTaxCents(taxableIncomeCents, brackets, rates, input.roundingMode) : 0;
    return { localTaxCents, label: "Maryland local income tax (Anne Arundel, graduated)" };
  }
  const rateMillionths = mdFrederickRateMillionths(taxableIncomeCents, largeSchedule, input.taxYear);
  const localTaxCents = taxableIncomeCents > 0 ? applyMillionths(taxableIncomeCents, rateMillionths, math) : 0;
  return { localTaxCents, label: `Maryland local income tax (Frederick, ${(rateMillionths / 10_000).toFixed(2)}%)` };
}
