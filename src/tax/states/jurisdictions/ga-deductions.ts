import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  dependentCount,
  federalSaltCapCents,
  filerCount,
  isQss,
  optionalScheduleA,
  seniorCount,
  stateItemizedDeductionCents,
} from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const GA_SALT_CAP_CENTS: Record<FilingStatus, number> = { single: d(10_000), hoh: d(10_000), mfj: d(10_000), mfs: d(5_000) };

const GA_529_CAP_PER_BENEFICIARY_CENTS: Record<FilingStatus, number> = { single: d(4_000), hoh: d(4_000), mfj: d(8_000), mfs: d(4_000) };

const GA_PRE_2024_FILER_EXEMPTION: Record<FilingStatus, number> = { single: d(2_700), hoh: d(2_700), mfj: d(7_400), mfs: d(3_700) };

const GA_PRE_2024_ADDITIONAL_STANDARD_CENTS = d(1_300);

export function gaDeductionCents(year: TaxYear, status: FilingStatus): number {
  if (year >= 2026) return d(status === "mfj" ? 30_000 : 15_000);
  if (year >= 2024) return d(status === "mfj" ? 24_000 : 12_000);
  if (status === "mfj") return d(7_100);
  if (status === "mfs") return d(3_550);
  return d(5_400);
}

export function gaAdditionalStandardDeductionCents(input: TaxReturnInput): number {
  if (input.taxYear >= 2024) return 0;
  const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
  return GA_PRE_2024_ADDITIONAL_STANDARD_CENTS * (seniorCount(input) + blindCount);
}

export function gaExemptionCents(input: TaxReturnInput): number {
  const { taxYear, filingStatus } = input;
  const perDep = taxYear >= 2026 ? d(5_000) : taxYear >= 2024 ? d(4_000) : d(3_000);
  const depCents = perDep * dependentCount(input);
  if (taxYear >= 2024) return depCents;
  return sumSafeCents([GA_PRE_2024_FILER_EXEMPTION[isQss(input) ? "hoh" : filingStatus], depCents]);
}

interface GaItemizedDeductionDetail {
  federalItemizedCents: number;
  adjustmentCents: number;
  gaItemizedCents: number;
}

export function gaItemizedDeductionDetail(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): GaItemizedDeductionDetail {
  const sch = optionalScheduleA(input, federal);
  if (!sch) return { federalItemizedCents: 0, adjustmentCents: 0, gaItemizedCents: 0 };
  const nonSaltCents = stateItemizedDeductionCents(input, federal.agiCents, {
    federal,
    math,
    includeRealEstateTaxes: false,
    includeStateAndLocalTaxes: false,
    includeCasualtyAndTheftLosses: true,
  });
  const rawSaltCents = sumSafeCents([
    Math.max(0, math.line(sch.realEstateTaxesCents ?? 0)),
    Math.max(0, math.line(sch.stateAndLocalTaxesCents), math.line(sch.stateAndLocalGeneralSalesTaxCents ?? 0)),
    Math.max(0, math.line(sch.personalPropertyTaxesCents ?? 0)),
  ]);
  const fedSaltCapCents = federalSaltCapCents(input, federal.agiCents, math);
  const gaSaltCapCents = GA_SALT_CAP_CENTS[input.filingStatus];
  const federalItemizedCents = sumSafeCents([nonSaltCents, Math.min(rawSaltCents, fedSaltCapCents)]);
  const gaItemizedCents = sumSafeCents([nonSaltCents, Math.min(rawSaltCents, gaSaltCapCents)]);
  const adjustmentCents = Math.max(0, sumSafeCents([federalItemizedCents, -gaItemizedCents]));
  return { federalItemizedCents, adjustmentCents, gaItemizedCents };
}

export const GA_LINE_20_CREDITS = {
  care: {
    lineLabel: "IND-CR child and dependent care credit",
    receiptName: "child and dependent care credit",
    statute: "O.C.G.A. § 48-7-29.10",
  },
  youngChild: { lineLabel: "IND-CR young child credit", receiptName: "young child credit", statute: "O.C.G.A. § 48-7-29.27" },
  combined: {
    lineLabel: "IND-CR child and dependent care and young child credits",
    receiptName: "child and dependent care and young child credits",
    statute: "O.C.G.A. §§ 48-7-29.10, 48-7-29.27",
  },
} as const;

export function gaLine20Credit(careCents: number, youngChildCents: number) {
  if (youngChildCents <= 0) return GA_LINE_20_CREDITS.care;
  return careCents > 0 ? GA_LINE_20_CREDITS.combined : GA_LINE_20_CREDITS.youngChild;
}

export function gaYoungChildCreditCents(input: TaxReturnInput): number {
  if (input.taxYear < 2026) return 0;
  const dependents = input.federalDependentCredits?.dependents ?? [];
  return d(250) * dependents.filter((dep) => dep.age !== undefined && dep.age < 6).length;
}

export function ga529DeductionCents(input: TaxReturnInput, math: LineMath): number {
  const capCents = GA_529_CAP_PER_BENEFICIARY_CENTS[isQss(input) ? "hoh" : input.filingStatus];
  const entries = input.ga529Contributions;
  if (entries && entries.length > 0) {
    const namedTotals = new Map<string, number>();
    const unnamed: number[] = [];
    for (const entry of entries) {
      const amount = Math.max(0, math.line(entry.amountCents));
      const key = entry.beneficiaryName?.trim().toLowerCase();
      if (key) {
        namedTotals.set(key, sumSafeCents([namedTotals.get(key) ?? 0, amount]));
      } else {
        unnamed.push(amount);
      }
    }
    const capped = [...namedTotals.values(), ...unnamed].map((amount) => Math.min(capCents, amount));
    return sumSafeCents(capped);
  }
  return Math.min(capCents, Math.max(0, math.line(input.ga529ContributionCents ?? 0)));
}

export function gaLowIncomeCreditPerExemptionCents(agiCents: number): number {
  if (agiCents < d(6_000)) return d(26);
  if (agiCents < d(8_000)) return d(20);
  if (agiCents < d(10_000)) return d(14);
  if (agiCents < d(15_000)) return d(8);
  if (agiCents < d(20_000)) return d(5);
  return 0;
}

export function gaTipsOvertimeExclusionCents(input: TaxReturnInput): number {
  if (input.taxYear < 2026 || input.taxYear > 2028) return 0;
  const rawOvertime =
    (input.obbbDeductions?.qualifiedOvertimeCents ?? 0) > 0
      ? (input.obbbDeductions?.qualifiedOvertimeCents ?? 0)
      : sumSafeCents([
          input.obbbDeductions?.primaryQualifiedOvertimeCents ?? 0,
          input.filingStatus === "mfj" && !isQss(input) ? (input.obbbDeductions?.spouseQualifiedOvertimeCents ?? 0) : 0,
        ]);
  return sumSafeCents([
    Math.min(d(1_750), Math.max(0, input.obbbDeductions?.qualifiedTipsCents ?? 0)),
    Math.min(d(1_750), Math.max(0, rawOvertime)),
  ]);
}
