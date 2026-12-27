import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { TaxReturnInput, W2 } from "./core/schemas.js";
import { form2210EstimatedPaymentsCents } from "./form-2210.js";
import { inferHoldingPeriod, parseDate } from "./holding-period.js";

const SPECIAL_ACQUIRED = /^(various|unknown)$/i;

function daysInCalendarYear(taxYear: number): number {
  return (taxYear % 4 === 0 && taxYear % 100 !== 0) || taxYear % 400 === 0 ? 366 : 365;
}

function parallelOverlapWarnings(input: TaxReturnInput, includedW2s: readonly W2[]): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const w2Box10Total = sumSafeCents(includedW2s.map((w) => w.box10DependentCareBenefitsCents ?? 0));
  if (w2Box10Total > 0 && input.employerDependentCareBenefitsCents > 0) {
    warnings.push({
      code: "PARALLEL_INPUT_OVERLAP_REVIEW",
      message: `Both W-2 Box 10 dependent care benefits (${formatUsd(w2Box10Total)}) and employerDependentCareBenefitsCents (${formatUsd(input.employerDependentCareBenefitsCents)}) are entered and added together on Form 2441. Remove the duplicated amount from employerDependentCareBenefitsCents, or confirm they are separate benefits.`,
      target: { section: "review-section-obbb" },
    });
  }
  const f4137 = input.form4137;
  if (f4137 && (f4137.employers?.length ?? 0) > 0) {
    const singletonTips = sumSafeCents([
      f4137.cashTipsReceivedCents,
      f4137.tipsReportedToEmployerCents,
      f4137.tipsUnder20MonthlyCents,
      f4137.allocatedTipsCents,
    ]);
    if (singletonTips > 0) {
      warnings.push({
        code: "PARALLEL_INPUT_OVERLAP_REVIEW",
        message: `Form 4137 reports both top-level tip fields (${formatUsd(singletonTips)}) and an employers list, which are combined together. Move all employers into form4137.employers and zero the top-level fields, or confirm they represent separate tips.`,
        target: { section: "review-section-tech" },
      });
    }
  }
  return warnings;
}

function capitalLotConsistencyWarnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  input.capitalLots.forEach((lot, index) => {
    if (!includesSpouse && lot.owner === "spouse") return;
    const issues: string[] = [];
    const soldRaw = lot.dateSold?.trim();
    const soldParsed = soldRaw ? parseDate(soldRaw) : undefined;
    if (soldParsed && soldParsed.year !== input.taxYear) {
      issues.push(`sale date is outside tax year ${input.taxYear}`);
    }
    const acquiredRaw = lot.dateAcquired?.trim();
    if (acquiredRaw && !SPECIAL_ACQUIRED.test(acquiredRaw)) {
      const inferred = inferHoldingPeriod(acquiredRaw, soldRaw ?? "");
      if (inferred !== undefined && inferred !== lot.term) {
        issues.push(`term "${lot.term}" disagrees with the holding period implied by its dates (${inferred}-term)`);
      }
    }
    if (lot.costBasisCents < 0) {
      issues.push(`costBasisCents (${formatUsd(lot.costBasisCents)}) is negative`);
    }
    if (issues.length > 0) {
      warnings.push({
        code: "CAPITAL_LOT_CONSISTENCY_REVIEW",
        message: `Capital lot (${lot.id}): ${issues.join("; ")}. Verify against Form 1099-B or confirm that the entry is intentional.`,
        target: { group: "capitalLots", index },
      });
    }
  });
  return warnings;
}

function form8962ConsistencyWarnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const f8962 = input.form8962;
  if (!f8962) return [];
  const warnings: EngineWarning[] = [];
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const spouseExcludedByDependency = input.spouseClaimable === true || input.primaryClaimable === true;
  if (includesSpouse && !params.isQualifyingSurvivingSpouse && !spouseExcludedByDependency && f8962.familySize < 2) {
    warnings.push({
      code: "FORM_8962_MFJ_FAMILY_SIZE_INVALID",
      message:
        "Form 8962 familySize is 1 on a Married Filing Jointly return where neither spouse is claimable as another taxpayer's dependent. Set form8962.familySize to at least 2 (or set spouseClaimable: true if another taxpayer can claim your spouse).",
      target: { section: "review-section-advanced-forms" },
    });
  }
  if (f8962.annual && f8962.months && f8962.months.length > 0) {
    const sumEnroll = sumSafeCents(f8962.months.map((m) => m.enrollmentPremiumsCents));
    const sumSlcsp = sumSafeCents(f8962.months.map((m) => m.slcspCents));
    const sumAptc = sumSafeCents(f8962.months.map((m) => m.aptcCents));
    if (sumEnroll !== f8962.annual.enrollmentPremiumsCents || sumSlcsp !== f8962.annual.slcspCents || sumAptc !== f8962.annual.aptcCents) {
      warnings.push({
        code: "FORM_8962_ANNUAL_MONTHS_MISMATCH",
        message:
          "Form 8962 annual totals disagree with the sum of form8962.months (TaxHarness uses months when provided). Reconcile or remove the unused section, or confirm that months are authoritative.",
        target: { section: "review-section-advanced-forms" },
      });
    }
  }
  const marriage = f8962.alternativeMarriageYear;
  if (marriage?.taxpayerPreMarriageMagiCents !== undefined || marriage?.spousePreMarriageMagiCents !== undefined) {
    warnings.push({
      code: "FORM_8962_PRE_MARRIAGE_MAGI_IGNORED",
      message:
        "Form 8962 Part V uses half of your actual household income, so the separate pre-marriage income amounts saved in this draft are ignored. You can remove them.",
      target: { section: "review-section-advanced-forms" },
    });
  }
  return warnings;
}

function businessAndRentalDetailWarnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const ho = input.homeOffice;
  if (ho && ho.totalHomeSquareFeet !== undefined && ho.totalHomeSquareFeet > 0 && ho.squareFeet > ho.totalHomeSquareFeet) {
    warnings.push({
      code: "FORM_8829_BUSINESS_SQFT_EXCEEDS_HOME",
      message: `Form 8829 business area (${ho.squareFeet} sq ft) exceeds totalHomeSquareFeet (${ho.totalHomeSquareFeet} sq ft). Correct homeOffice.squareFeet or totalHomeSquareFeet.`,
      target: { section: "review-section-breaks" },
    });
  }
  (input.scheduleCBusinesses ?? []).forEach((biz, index) => {
    if (!includesSpouse && biz.owner === "spouse") return;
    if (
      biz.homeTotalSquareFeet !== undefined &&
      biz.homeTotalSquareFeet > 0 &&
      (biz.homeBusinessSquareFeet ?? 0) > biz.homeTotalSquareFeet
    ) {
      warnings.push({
        code: "FORM_8829_BUSINESS_SQFT_EXCEEDS_HOME",
        message: `Schedule C business "${biz.businessName ?? biz.id ?? `#${index + 1}`}" homeBusinessSquareFeet (${biz.homeBusinessSquareFeet}) exceeds homeTotalSquareFeet (${biz.homeTotalSquareFeet}). Correct the square footage fields.`,
        target: { section: "review-section-tech" },
      });
    }
  });
  const maxDays = daysInCalendarYear(input.taxYear);
  (input.scheduleEProperties ?? []).forEach((prop, index) => {
    const totalDays = sumSafeCents([prop.fairRentalDays ?? 0, prop.personalUseDays ?? 0]);
    if (totalDays > maxDays) {
      warnings.push({
        code: "SCHEDULE_E_DAYS_EXCEED_YEAR",
        message: `Schedule E property "${prop.name ?? prop.address ?? prop.id ?? `#${index + 1}`}" reports ${totalDays} combined fairRentalDays and personalUseDays, exceeding ${maxDays} days in ${input.taxYear}. Correct the day counts.`,
        target: { section: "review-section-tech" },
      });
    }
  });
  return warnings;
}

function form1099QAnd2210Warnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  input.form1099Qs.forEach((form, index) => {
    if (!includesSpouse && form.owner === "spouse") return;
    const sum = sumSafeCents([form.box2EarningsCents, form.box3BasisCents]);
    const mismatch =
      form.box2EarningsCents > form.box1GrossDistributionCents || (form.box3BasisCents > 0 && sum !== form.box1GrossDistributionCents);
    if (mismatch) {
      warnings.push({
        code: "FORM_1099Q_BOX_SUM_MISMATCH",
        message: `Form 1099-Q #${index + 1} Box 2 earnings (${formatUsd(form.box2EarningsCents)}) plus Box 3 basis (${formatUsd(form.box3BasisCents)}) does not equal Box 1 gross distribution (${formatUsd(form.box1GrossDistributionCents)}). Verify the boxes against Form 1099-Q or confirm they are accurate.`,
        target: { section: "review-section-tech" },
      });
    }
  });
  const f2210Sum = form2210EstimatedPaymentsCents(input.form2210);
  if (f2210Sum !== undefined && input.fedEstimatedPaymentsCents > 0 && f2210Sum !== input.fedEstimatedPaymentsCents) {
    warnings.push({
      code: "FORM_2210_ESTIMATED_PAYMENTS_MISMATCH",
      message: `Form 2210 estimated payments sum (${formatUsd(f2210Sum)}) disagrees with fedEstimatedPaymentsCents (${formatUsd(input.fedEstimatedPaymentsCents)}); TaxHarness uses the Form 2210 sum on Form 1040 Line 26. Reconcile the two amounts or confirm the Form 2210 payments.`,
      target: { section: "review-section-tech" },
    });
  }
  return warnings;
}

export function totalsDetailWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  return [
    ...parallelOverlapWarnings(input, includedW2s),
    ...capitalLotConsistencyWarnings(input, includesSpouse),
    ...form8962ConsistencyWarnings(input, includesSpouse),
    ...businessAndRentalDetailWarnings(input, includesSpouse),
    ...form1099QAnd2210Warnings(input, includesSpouse),
  ];
}
