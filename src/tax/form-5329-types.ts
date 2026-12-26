import type { Form1099R, Form5329ExceptionCode } from "./core/schemas.js";

export interface Form5329ExceptionOption {
  code: Form5329ExceptionCode;
  label: string;
  planScope: "any" | "ira_only" | "employer_only";
}

export const FORM_5329_EXCEPTION_OPTIONS: readonly Form5329ExceptionOption[] = [
  { code: "01", label: "01 — Separation from service after age 55 (or public safety 50 / 25 yrs)", planScope: "employer_only" },
  { code: "02", label: "02 — Substantially equal periodic payments (SEPP)", planScope: "any" },
  { code: "06", label: "06 — Qualified domestic relations order (QDRO)", planScope: "employer_only" },
  { code: "09", label: "09 — First-time homebuyer IRA ($10,000 lifetime)", planScope: "ira_only" },
  { code: "11", label: "11 — Qualified reservist distribution", planScope: "any" },
  { code: "19", label: "19 — Qualified birth or adoption ($5,000 per child)", planScope: "any" },
  { code: "20", label: "20 — Terminal illness distribution", planScope: "any" },
  { code: "21", label: "21 — Corrective distribution of earnings on excess contributions", planScope: "any" },
  { code: "22", label: "22 — Domestic abuse victim distribution (2024+, indexed cap)", planScope: "any" },
  { code: "23", label: "23 — Emergency personal expense ($1,000 annual, 2024+)", planScope: "any" },
  { code: "24", label: "24 — Qualified long-term care premiums (employer plan, 2025+)", planScope: "employer_only" },
];

export interface Form5329FormBreakdown {
  formId: string;
  earlyTaxableCents: number;
  excludedCents: number;
  subjectToTaxCents: number;
  penaltyCents: number;
  exceptionCode?: Form5329ExceptionCode;
  disasterDeferredIncomeCents: number;
}

export interface DisasterShare {
  form: Form1099R;
  taxableCents: number;
  outsideIncomeCents: number;
  paidCents: number;
  costCents: number;
  early: boolean;
  qualifiedCents: number;
}

export interface Form5329DisasterLine {
  paidCents: number;
  qualifiedCents: number;
  qualifiedTaxableCents: number;
  excessTaxableCents: number;
  deferredCents: number;
}

export interface Form5329IncomeExclusions {
  excludedByForm: ReadonlyMap<Form1099R, number | undefined>;
  iraIncomeAfterQcdCents?: number | undefined;
}

export interface Form5329PartOneOwnerResult {
  line1EarlyDistributionsCents: number;
  line2ExcludedAmountCents: number;
  line2ExceptionCode?: string;
  line3SubjectToTaxCents: number;
  line4AdditionalTaxCents: number;
  tenPercentBaseCents: number;
  twentyFivePercentBaseCents: number;
  hasActivity: boolean;
  hasUncodedException: boolean;
  disasterDeferredIncomeCents: number;
  disasterDeferredIraIncomeCents: number;
  disasterDistributionCents: number;
  byFormId: Record<string, Form5329FormBreakdown>;
  disasterLines: Form5329DisasterLine[];
}

export interface Form5329PartNineOwnerResult {
  requiredMinimumDistributionCents: number;
  actualDistributionCents: number;
  rawShortfallCents: number;
  reasonableCauseWaiverCents: number;
  taxableShortfallCents: number;
  timelyCorrectedWithinTwoYears: boolean;
  appliedRatePercent: 10 | 25 | 50;
  line52aCents: number;
  line52bCents: number;
  line53aCents: number;
  line53bCents: number;
  line54aCents: number;
  line54bCents: number;
  line55AdditionalTaxCents: number;
  hasActivity: boolean;
}

export interface Form5329PartThreeOwnerResult {
  line9PriorYearExcessCents: number;
  line10UnusedLimitCents: number;
  line11TaxableDistributionsCents: number;
  line12PriorExcessDistributionsCents: number;
  line13TotalReductionsCents: number;
  line14RemainingPriorExcessCents: number;
  line15CurrentYearExcessCents: number;
  line16TotalExcessCents: number;
  yearEndTraditionalIraValueCents?: number;
  taxableBaseCents: number;
  line17AdditionalTaxCents: number;
  hasActivity: boolean;
}

export interface Form5329PartFourOwnerResult {
  line18PriorYearExcessCents: number;
  line19UnusedLimitCents: number;
  line20RothDistributionsCents: number;
  line21TotalReductionsCents: number;
  line22RemainingPriorExcessCents: number;
  line23CurrentYearExcessCents: number;
  line24TotalExcessCents: number;
  yearEndRothIraValueCents?: number;
  taxableBaseCents: number;
  line25AdditionalTaxCents: number;
  hasActivity: boolean;
}

export interface Form5329OwnerResult {
  owner: "primary" | "spouse";
  partOne: Form5329PartOneOwnerResult;
  partThree: Form5329PartThreeOwnerResult;
  partFour: Form5329PartFourOwnerResult;
  partNine: Form5329PartNineOwnerResult;
  totalTaxCents: number;
  hasActivity: boolean;
}

export interface Form5329Result {
  primary: Form5329OwnerResult;
  spouse?: Form5329OwnerResult;
  totalPartOneTaxCents: number;
  totalPartThreeTaxCents: number;
  totalPartFourTaxCents: number;
  totalPartNineTaxCents: number;
  totalAdditionalTaxCents: number;
  totalDisasterDeferredIncomeCents: number;
  totalDisasterDistributionCents: number;
  primaryDisasterDeferredIraCents: number;
  spouseDisasterDeferredIraCents: number;
}
