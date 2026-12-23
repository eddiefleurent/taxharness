import type { FilingStatus } from "./schemas-forms.js";
import type { TaxYear } from "./tax-year.js";

const d = (dollars: number): number => Math.round(dollars * 100);

export interface PmiPhaseoutParams {
  startCents: number;
  stepCents: number;
  endCents: number;
  stepReductionNumerator: bigint;
  stepReductionDenominator: bigint;
  maxSteps: number;
}

export interface MileageRateParams {
  centsPerMileTenths: number;
  secondHalfCentsPerMileTenths?: number;
  source: string;
}

export interface MealsRateParams {
  rateNum: bigint;
  rateDen: bigint;
  dotRateNum: bigint;
  dotRateDen: bigint;
  restaurantRateNum: bigint;
  restaurantRateDen: bigint;
  source: string;
}

interface Section195Params {
  immediateDeductionCapCents: number;
  phaseoutThresholdCents: number;
  amortizationMonths: number;
  source: string;
}

interface Section172NolParams {
  post2017LimitRateNum: bigint;
  post2017LimitRateDen: bigint;
  pre2018LimitRateNum: bigint;
  pre2018LimitRateDen: bigint;
  source: string;
}

interface Section1256Params {
  shortTermRateNum: bigint;
  shortTermRateDen: bigint;
  longTermRateNum: bigint;
  longTermRateDen: bigint;
  source: string;
}

export interface Form982PrincipalResidenceParams {
  eligible: boolean;
  capCents: Record<FilingStatus, number>;
  source: string;
}

export interface BusinessInvestorYearParams {
  mileage: MileageRateParams;
  meals: MealsRateParams;
  section195: Section195Params;
  section172: Section172NolParams;
  pmiEligible: boolean;
  pmiPhaseout: Record<FilingStatus, PmiPhaseoutParams>;
  section1244CapCents: Record<FilingStatus, number>;
  section1256: Section1256Params;
  form982PrincipalResidence: Form982PrincipalResidenceParams;
}

const SECTION_195_PARAMS: Section195Params = {
  immediateDeductionCapCents: d(5_000),
  phaseoutThresholdCents: d(50_000),
  amortizationMonths: 180,
  source: "IRC 195(b)",
};

const SECTION_172_PARAMS: Section172NolParams = {
  post2017LimitRateNum: 4n,
  post2017LimitRateDen: 5n,
  pre2018LimitRateNum: 1n,
  pre2018LimitRateDen: 1n,
  source: "IRC 172(a)(2)",
};

const SECTION_1256_PARAMS: Section1256Params = {
  shortTermRateNum: 2n,
  shortTermRateDen: 5n,
  longTermRateNum: 3n,
  longTermRateDen: 5n,
  source: "IRC 1256(a)(3)",
};

const SECTION_1244_CAP_CENTS: Record<FilingStatus, number> = { single: d(50_000), hoh: d(50_000), mfs: d(50_000), mfj: d(100_000) };

const FORM_982_PRINCIPAL_RESIDENCE_2022_TO_2025: Form982PrincipalResidenceParams = {
  eligible: true,
  capCents: { single: d(750_000), hoh: d(750_000), mfj: d(750_000), mfs: d(375_000) },
  source: "IRC 108(a)(1)(E), 108(h)(2)",
};

const FORM_982_PRINCIPAL_RESIDENCE_ENDED_2026: Form982PrincipalResidenceParams = {
  eligible: false,
  capCents: { single: 0, hoh: 0, mfj: 0, mfs: 0 },
  source: "IRC 108(a)(1)(E) (expired after 2025)",
};

const pmiBounds = (start: number, step: number, end: number): PmiPhaseoutParams => ({
  startCents: d(start),
  stepCents: d(step),
  endCents: d(end),
  stepReductionNumerator: 1n,
  stepReductionDenominator: 10n,
  maxSteps: 10,
});

const PMI_PHASEOUT_2026: Record<FilingStatus, PmiPhaseoutParams> = {
  single: pmiBounds(100_000, 1_000, 109_000),
  hoh: pmiBounds(100_000, 1_000, 109_000),
  mfj: pmiBounds(100_000, 1_000, 109_000),
  mfs: pmiBounds(50_000, 500, 54_500),
};

const STANDARD_MEALS_50: MealsRateParams = {
  rateNum: 1n,
  rateDen: 2n,
  dotRateNum: 4n,
  dotRateDen: 5n,
  restaurantRateNum: 1n,
  restaurantRateDen: 2n,
  source: "IRC 274(n)",
};

export const BUSINESS_INVESTOR_PARAMS: Record<TaxYear, BusinessInvestorYearParams> = {
  2022: {
    mileage: { centsPerMileTenths: 585, secondHalfCentsPerMileTenths: 625, source: "Notice 2022-3 / Ann. 2022-13" },
    meals: {
      rateNum: 1n,
      rateDen: 2n,
      dotRateNum: 4n,
      dotRateDen: 5n,
      restaurantRateNum: 1n,
      restaurantRateDen: 1n,
      source: "IRC 274(n)(2)(D)",
    },
    section195: SECTION_195_PARAMS,
    section172: SECTION_172_PARAMS,
    pmiEligible: false,
    pmiPhaseout: PMI_PHASEOUT_2026,
    section1244CapCents: SECTION_1244_CAP_CENTS,
    section1256: SECTION_1256_PARAMS,
    form982PrincipalResidence: FORM_982_PRINCIPAL_RESIDENCE_2022_TO_2025,
  },
  2023: {
    mileage: { centsPerMileTenths: 655, source: "Notice 2023-3" },
    meals: STANDARD_MEALS_50,
    section195: SECTION_195_PARAMS,
    section172: SECTION_172_PARAMS,
    pmiEligible: false,
    pmiPhaseout: PMI_PHASEOUT_2026,
    section1244CapCents: SECTION_1244_CAP_CENTS,
    section1256: SECTION_1256_PARAMS,
    form982PrincipalResidence: FORM_982_PRINCIPAL_RESIDENCE_2022_TO_2025,
  },
  2024: {
    mileage: { centsPerMileTenths: 670, source: "Notice 2024-8" },
    meals: STANDARD_MEALS_50,
    section195: SECTION_195_PARAMS,
    section172: SECTION_172_PARAMS,
    pmiEligible: false,
    pmiPhaseout: PMI_PHASEOUT_2026,
    section1244CapCents: SECTION_1244_CAP_CENTS,
    section1256: SECTION_1256_PARAMS,
    form982PrincipalResidence: FORM_982_PRINCIPAL_RESIDENCE_2022_TO_2025,
  },
  2025: {
    mileage: { centsPerMileTenths: 700, source: "Notice 2025-5" },
    meals: STANDARD_MEALS_50,
    section195: SECTION_195_PARAMS,
    section172: SECTION_172_PARAMS,
    pmiEligible: false,
    pmiPhaseout: PMI_PHASEOUT_2026,
    section1244CapCents: SECTION_1244_CAP_CENTS,
    section1256: SECTION_1256_PARAMS,
    form982PrincipalResidence: FORM_982_PRINCIPAL_RESIDENCE_2022_TO_2025,
  },
  2026: {
    mileage: { centsPerMileTenths: 725, secondHalfCentsPerMileTenths: 760, source: "Notice 2026-10 / Ann. 2026-11" },
    meals: STANDARD_MEALS_50,
    section195: SECTION_195_PARAMS,
    section172: SECTION_172_PARAMS,
    pmiEligible: true,
    pmiPhaseout: PMI_PHASEOUT_2026,
    section1244CapCents: SECTION_1244_CAP_CENTS,
    section1256: SECTION_1256_PARAMS,
    form982PrincipalResidence: FORM_982_PRINCIPAL_RESIDENCE_ENDED_2026,
  },
};

export function businessInvestorParamsFor(taxYear: TaxYear): BusinessInvestorYearParams {
  return BUSINESS_INVESTOR_PARAMS[taxYear];
}
