import type { TaxYear } from "./tax-year.js";

const d = (dollars: number): number => dollars * 100;

interface LtcAgeTierCaps {
  age40OrUnderCents: number;
  age41To50Cents: number;
  age51To60Cents: number;
  age61To70Cents: number;
  ageOver70Cents: number;
}

export type AbleJurisdiction = "contiguous" | "alaska" | "hawaii";

interface AblePovertyLineCaps {
  contiguousCents: number;
  alaskaCents: number;
  hawaiiCents: number;
}

interface HealthGivingYearParams {
  sources: { revenueProcedure: string; retirementNotice: string; hhsPovertyYear: number };
  ltcAgeCaps: LtcAgeTierCaps;
  acceleratedDeathBenefitDailyPerDiemCapCents: number;
  qcdSplitInterestCapCents: number;
  volunteerMileageRateCentsPerMile: number;
  ableAnnualBaseCapCents: number;
  ablePovertyLine: AblePovertyLineCaps;
}

const VOLUNTEER_MILEAGE_RATE_CENTS = 14;

export const HEALTH_GIVING_PARAMS: Record<TaxYear, HealthGivingYearParams> = {
  2022: {
    sources: { revenueProcedure: "Rev. Proc. 2021-45", retirementNotice: "Notice 2021-61", hhsPovertyYear: 2021 },
    ltcAgeCaps: {
      age40OrUnderCents: d(450),
      age41To50Cents: d(850),
      age51To60Cents: d(1_690),
      age61To70Cents: d(4_510),
      ageOver70Cents: d(5_640),
    },
    acceleratedDeathBenefitDailyPerDiemCapCents: d(390),
    qcdSplitInterestCapCents: 0,
    volunteerMileageRateCentsPerMile: VOLUNTEER_MILEAGE_RATE_CENTS,
    ableAnnualBaseCapCents: d(16_000),
    ablePovertyLine: { contiguousCents: d(12_880), alaskaCents: d(16_090), hawaiiCents: d(14_820) },
  },
  2023: {
    sources: { revenueProcedure: "Rev. Proc. 2022-38", retirementNotice: "Notice 2022-55", hhsPovertyYear: 2022 },
    ltcAgeCaps: {
      age40OrUnderCents: d(480),
      age41To50Cents: d(890),
      age51To60Cents: d(1_790),
      age61To70Cents: d(4_770),
      ageOver70Cents: d(5_960),
    },
    acceleratedDeathBenefitDailyPerDiemCapCents: d(420),
    qcdSplitInterestCapCents: d(50_000),
    volunteerMileageRateCentsPerMile: VOLUNTEER_MILEAGE_RATE_CENTS,
    ableAnnualBaseCapCents: d(17_000),
    ablePovertyLine: { contiguousCents: d(13_590), alaskaCents: d(16_990), hawaiiCents: d(15_630) },
  },
  2024: {
    sources: { revenueProcedure: "Rev. Proc. 2023-34", retirementNotice: "Notice 2023-75", hhsPovertyYear: 2023 },
    ltcAgeCaps: {
      age40OrUnderCents: d(470),
      age41To50Cents: d(880),
      age51To60Cents: d(1_760),
      age61To70Cents: d(4_710),
      ageOver70Cents: d(5_880),
    },
    acceleratedDeathBenefitDailyPerDiemCapCents: d(410),
    qcdSplitInterestCapCents: d(53_000),
    volunteerMileageRateCentsPerMile: VOLUNTEER_MILEAGE_RATE_CENTS,
    ableAnnualBaseCapCents: d(18_000),
    ablePovertyLine: { contiguousCents: d(14_580), alaskaCents: d(18_210), hawaiiCents: d(16_770) },
  },
  2025: {
    sources: { revenueProcedure: "Rev. Proc. 2024-40", retirementNotice: "Notice 2024-80", hhsPovertyYear: 2024 },
    ltcAgeCaps: {
      age40OrUnderCents: d(480),
      age41To50Cents: d(900),
      age51To60Cents: d(1_800),
      age61To70Cents: d(4_810),
      ageOver70Cents: d(6_020),
    },
    acceleratedDeathBenefitDailyPerDiemCapCents: d(420),
    qcdSplitInterestCapCents: d(54_000),
    volunteerMileageRateCentsPerMile: VOLUNTEER_MILEAGE_RATE_CENTS,
    ableAnnualBaseCapCents: d(19_000),
    ablePovertyLine: { contiguousCents: d(15_060), alaskaCents: d(18_810), hawaiiCents: d(17_310) },
  },
  2026: {
    sources: { revenueProcedure: "Rev. Proc. 2025-32", retirementNotice: "Notice 2025-67", hhsPovertyYear: 2025 },
    ltcAgeCaps: {
      age40OrUnderCents: d(500),
      age41To50Cents: d(930),
      age51To60Cents: d(1_860),
      age61To70Cents: d(4_960),
      ageOver70Cents: d(6_200),
    },
    acceleratedDeathBenefitDailyPerDiemCapCents: d(430),
    qcdSplitInterestCapCents: d(55_000),
    volunteerMileageRateCentsPerMile: VOLUNTEER_MILEAGE_RATE_CENTS,
    ableAnnualBaseCapCents: d(19_000),
    ablePovertyLine: { contiguousCents: d(15_650), alaskaCents: d(19_550), hawaiiCents: d(17_990) },
  },
};

export function healthGivingParamsFor(taxYear: TaxYear): HealthGivingYearParams {
  return HEALTH_GIVING_PARAMS[taxYear];
}
