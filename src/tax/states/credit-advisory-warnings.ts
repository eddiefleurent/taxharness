import type { EngineWarning } from "../core/engine-warning.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../core/index.js";
import { sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput, TaxYear } from "../core/schemas.js";
import { dependentCount, filerCount, isJointSpouseReturn, isQss, seniorCount } from "./brackets.js";
import { dayOfYear, parseIsoDate } from "./move-dates.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

const ME_LIM = [
  [55_000, 86_250, 0],
  [57_500, 92_500, 0],
  [61_250, 97_500, 100_000],
  [63_750, 101_250, 102_500],
  [65_000, 103_750, 105_000],
] as const;
const RI_LIM = [35_000, 37_870, 39_275, 40_730, 41_425] as const;
const MA_LIM = [
  [64_000, 80_000, 96_000],
  [69_000, 86_000, 103_000],
  [72_000, 91_000, 109_000],
  [75_000, 94_000, 112_000],
  [77_000, 96_000, 115_000],
] as const;

const yi = (y: TaxYear) => y - 2022;
const ent = (input: TaxReturnInput, code: FilingStateCode) => input.partYearStates?.find((e) => e.state === code);
const res = (input: TaxReturnInput, code: FilingStateCode) => ent(input, code)?.residency ?? "full_year";

function hasMonths(e: StateResidency | undefined, y: TaxYear, m: number, minD: number): boolean {
  if (!e || e.residency === "full_year") return true;
  if (e.residency === "nonresident") return false;
  if (e.residentMonths !== undefined) return e.residentMonths >= m;
  let days = e.residentDays;
  if (days === undefined && e.startDate && e.endDate) {
    const s = parseIsoDate(e.startDate);
    const t = parseIsoDate(e.endDate);
    if (s && t && s.year === y && t.year === y) {
      const sd = dayOfYear(e.startDate);
      const ed = dayOfYear(e.endDate);
      if (sd !== null && ed !== null && ed >= sd) days = ed - sd + 1;
    }
  }
  return days === undefined || days >= minD;
}

const atAge = (i: TaxReturnInput, a: number) =>
  isPrimaryAtLeastAge(i, a) ||
  (a <= 65 && isPrimaryAtLeastAge(i, 65)) ||
  (isJointSpouseReturn(i) && (isSpouseAtLeastAge(i, a) || (a <= 65 && isSpouseAtLeastAge(i, 65))));

const disabled = (i: TaxReturnInput) =>
  i.scheduleR?.primaryDisabled === true || (isJointSpouseReturn(i) && i.scheduleR?.spouseDisabled === true);

const exemptInt = (i: TaxReturnInput) =>
  sumSafeCents([...i.form1099Ints.map((f) => f.box8TaxExemptInterestCents), ...i.form1099Divs.map((f) => f.exemptInterestDividendsCents)]);

const hhCents = (i: TaxReturnInput, f: StateFederalContext, base: number) =>
  sumSafeCents([
    Math.max(0, base),
    Math.max(0, sumSafeCents([f.socialSecurityGrossCents ?? 0, -(f.socialSecurityTaxableCents ?? 0)])),
    exemptInt(i),
  ]);

const notCalc = (text: string) => `${text} is not calculated; review eligibility.`;

export function orRetirementIncomeCreditWarnings(i: TaxReturnInput, f: StateFederalContext, taxCents: number): EngineWarning[] {
  if (taxCents <= 0 || !atAge(i, 62)) return [];
  const j = isJointSpouseReturn(i);
  const ret = Math.max(
    f.taxableIraAndPensionCents ?? 0,
    sumSafeCents([
      Math.max(0, f.primaryTaxableNonIraPensionCents ?? 0),
      Math.max(0, f.primaryTaxableIraDistributionCents ?? 0),
      j ? Math.max(0, f.spouseTaxableNonIraPensionCents ?? 0) : 0,
      j ? Math.max(0, f.spouseTaxableIraDistributionCents ?? 0) : 0,
    ]),
  );
  if (ret <= 0) return [];
  const agiExclSs = Math.max(0, sumSafeCents([f.agiCents, -(f.socialSecurityTaxableCents ?? 0)]));
  if (sumSafeCents([agiExclSs, exemptInt(i)]) >= d(j ? 45_000 : 22_500) || (f.socialSecurityGrossCents ?? 0) >= d(j ? 15_000 : 7_500))
    return [];
  return [
    {
      code: "OR_RETIREMENT_INCOME_CREDIT_REVIEW",
      message: notCalc("Oregon Retirement Income Credit (code 811, ORS 316.157; household <$22,500/$45,000, SS <$7,500/$15,000)"),
    },
  ];
}

export function mePropertyTaxFairnessWarnings(i: TaxReturnInput, f: StateFederalContext): EngineWarning[] {
  if (res(i, "ME") === "nonresident" || i.filingStatus === "mfs") return [];
  const row = ME_LIM[yi(i.taxYear)];
  if (!row) return [];
  const base = i.filingStatus === "single" || isQss(i) ? row[0] : row[1];
  const lim = d(seniorCount(i) > 0 && row[2] > 0 ? row[2] : base);
  if (hhCents(i, f, f.totalIncomeCents ?? f.agiCents) > lim) return [];
  return [
    {
      code: "ME_PROPERTY_TAX_FAIRNESS_CREDIT_REVIEW",
      message: notCalc("Maine Property Tax Fairness Credit (Schedule PTFC/STFC, 36 M.R.S. § 5219-KK)"),
    },
  ];
}

export function wvPropertyTaxReliefWarnings(
  i: TaxReturnInput,
  f: StateFederalContext,
  fpg: { base1: number; perExtra: number },
): EngineWarning[] {
  if (res(i, "WV") === "nonresident") return [];
  if (f.agiCents > d(fpg.base1 + fpg.perExtra * (Math.max(1, filerCount(i) + dependentCount(i)) - 1)) * 3) return [];
  return [
    {
      code: "WV_PROPERTY_TAX_RELIEF_REVIEW",
      message: notCalc("West Virginia property tax relief (Schedule HEPTC-1 <=300% FPG / Form SCTC-A <=150% FPG)"),
    },
  ];
}

export function riPropertyTaxReliefWarnings(i: TaxReturnInput, f: StateFederalContext): EngineWarning[] {
  if (res(i, "RI") !== "full_year" || (seniorCount(i) <= 0 && !disabled(i))) return [];
  if (hhCents(i, f, f.agiCents) > d(RI_LIM[yi(i.taxYear)] ?? 0)) return [];
  return [
    {
      code: "RI_PROPERTY_TAX_RELIEF_REVIEW",
      message: notCalc("Rhode Island Property Tax Relief Credit (Form RI-1040H, R.I. Gen. Laws § 44-33; due April 15)"),
    },
  ];
}

export function moPropertyTaxCreditWarnings(i: TaxReturnInput, f: StateFederalContext): EngineWarning[] {
  if (res(i, "MO") !== "full_year") return [];
  if (seniorCount(i) <= 0 && !disabled(i) && !(isQss(i) && atAge(i, 60))) return [];
  const j = isJointSpouseReturn(i);
  if (hhCents(i, f, f.agiCents) > d(i.taxYear === 2026 ? (j ? 53_800 : 42_200) : j ? 34_000 : 30_000)) return [];
  return [
    { code: "MO_PROPERTY_TAX_CREDIT_REVIEW", message: notCalc("Missouri Property Tax Credit (MO-PTS/MO-PTC, RSMo §§ 135.010–135.035)") },
  ];
}

export function mtElderlyHomeownerRenterWarnings(i: TaxReturnInput, f: StateFederalContext): EngineWarning[] {
  if (!hasMonths(ent(i, "MT"), i.taxYear, 9, 273) || !atAge(i, 62) || hhCents(i, f, f.agiCents) >= d(45_000)) return [];
  return [
    {
      code: "MT_ELDERLY_HOMEOWNER_RENTER_CREDIT_REVIEW",
      message: notCalc("Montana Elderly Homeowner/Renter Credit (Schedule 2EC, MCA §§ 15-30-2337–2341; <$45,000)"),
    },
  ];
}

export function maSeniorCircuitBreakerWarnings(i: TaxReturnInput, f: StateFederalContext, maAgi: number): EngineWarning[] {
  if (res(i, "MA") === "nonresident") return [];
  const st = isQss(i) ? "single" : i.filingStatus;
  if (st === "mfs" || seniorCount(i) <= 0) return [];
  if (i.primaryClaimable === true && (!isJointSpouseReturn(i) || i.spouseClaimable === true)) return [];
  const row = MA_LIM[yi(i.taxYear)];
  if (!row) return [];
  const lim = st === "mfj" ? row[2] : st === "hoh" ? row[1] : row[0];
  if (sumSafeCents([Math.max(0, maAgi), f.socialSecurityGrossCents ?? 0, exemptInt(i)]) > d(lim)) return [];
  return [
    {
      code: "MA_SENIOR_CIRCUIT_BREAKER_REVIEW",
      message: notCalc("Massachusetts Senior Circuit Breaker Credit (Schedule CB, M.G.L. c. 62, § 6(k))"),
    },
  ];
}

export function coSeniorHousingCreditWarnings(i: TaxReturnInput, f: StateFederalContext): EngineWarning[] {
  if ((i.taxYear !== 2022 && i.taxYear !== 2024) || res(i, "CO") === "nonresident" || seniorCount(i) <= 0) return [];
  const lim = d(i.taxYear === 2024 && isJointSpouseReturn(i) ? 125_000 : 75_000);
  if (f.agiCents > lim) return [];
  const cap = i.taxYear === 2024 ? "$800" : "$1,000";
  return [
    {
      code: "CO_SENIOR_HOUSING_CREDIT_REVIEW",
      message: notCalc(`Colorado Senior Housing Credit (DR 0104CR, C.R.S. § 39-22-544; up to ${cap} if no Senior Property Tax Exemption)`),
    },
  ];
}

export function inElderlyCreditWarnings(i: TaxReturnInput, f: StateFederalContext): EngineWarning[] {
  if (!hasMonths(ent(i, "IN"), i.taxYear, 6, 181) || seniorCount(i) <= 0) return [];
  if ((i.filingStatus === "mfs" && i.mfsLivedApartAllYear === false) || f.agiCents >= d(10_000)) return [];
  return [
    {
      code: "IN_ELDERLY_CREDIT_REVIEW",
      message: notCalc("Indiana Unified Tax Credit for the Elderly (IT-40 Schedule 5 / SC-40, IC 6-3-3-9; AGI <$10,000)"),
    },
  ];
}
