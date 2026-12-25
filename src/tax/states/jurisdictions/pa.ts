import type { EngineWarning } from "../../core/engine-warning.js";
import { d, summarizeNecAndMisc, type TaxReturnInput, taxParamsFor } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import { normalizeBox12Code, type W2 } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  dependentCount,
  federalObligationCents,
  isQss,
  splitRefundableCredits,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { currentYearDispositionGainCents } from "../dispositions.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import { structuredScheduleEStateAmounts } from "../schedule-e-structured.js";
import type { StateModule } from "../types.js";

const PA_RATE = 30_700;

const PA_RECIPROCAL_STATES = new Set(["IN", "MD", "NJ", "OH", "VA", "WV"]);
const PA_TAXABLE_BOX12_CODES = new Set(["D", "E", "F", "G", "S"]);

const PA_LOCAL_WARNING: EngineWarning = {
  code: "PA_LOCAL_EIT_NOT_INCLUDED",
  message: "Pennsylvania local earned income tax is not included. Review the local rate before filing PA-40.",
};

const PA_SP_MFS_WARNING: EngineWarning = {
  code: "PA_SP_MFS_SPOUSE_INCOME_REVIEW",
  message:
    "Pennsylvania Schedule SP for married filing separately requires combined marital eligibility income, including your spouse's income and nontaxable income. Verify eligibility before claiming tax forgiveness.",
};

function paW2CompensationCents(w2: W2): number {
  if (w2.state.trim().toUpperCase() === "PA" && w2.box16StateWagesCents > 0) {
    return w2.box16StateWagesCents;
  }
  const taxableDeferralsCents = sumSafeCents(
    (w2.box12 ?? []).filter((entry) => PA_TAXABLE_BOX12_CODES.has(normalizeBox12Code(entry.code))).map((entry) => entry.amountCents),
  );
  return sumSafeCents([w2.box1WagesCents, taxableDeferralsCents]);
}

function paScheduleSpPct(input: TaxReturnInput, worldwideCents: number): number {
  const marriedClaimant = (input.filingStatus === "mfj" && !isQss(input)) || input.filingStatus === "mfs";
  const spBaseLimitCents = sumSafeCents([d(marriedClaimant ? 13_000 : 6_500), d(9_500) * dependentCount(input)]);
  return worldwideCents <= spBaseLimitCents
    ? 100
    : worldwideCents <= sumSafeCents([spBaseLimitCents, d(2_250)])
      ? 100 - 10 * Math.ceil((worldwideCents - spBaseLimitCents) / d(250))
      : 0;
}

const PA_RECIPROCITY_WARNING: EngineWarning = {
  code: "PA_RECIPROCITY_REVIEW",
  message:
    "Pennsylvania has compensation reciprocity agreements with IN, MD, NJ, OH, VA, and WV. Confirm whether W-2 wages are exempt from PA tax under reciprocity before filing PA-40.",
};

export const PA_STATE_MODULE: StateModule<"PA"> = {
  code: "PA",
  calculate: (input, federal, math) => {
    const compensationCents = input.w2s.length > 0 ? math.line(sumSafeCents(input.w2s.map(paW2CompensationCents))) : federal.wagesCents;
    const muni = stateMuniInterestSummary(input, "PA", math);
    const taxableInterestCents = math.line(
      sumSafeCents([...input.form1099Ints.map((form) => form.box1InterestCents), muni.taxableIntCents]),
    );
    const dividendCents = taxableAfter(
      sumSafeCents([federal.ordinaryDividendsCents, muni.taxableDivCents]),
      math.line(federal.usTreasuryDividendCents),
    );
    const imported = summarizeNecAndMisc(
      input,
      taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true),
      math,
    );
    const businessCents = Math.max(0, imported.scheduleCNetProfitCents);
    const gainCents = currentYearDispositionGainCents(input, math);
    const structuredScheduleE = structuredScheduleEStateAmounts(input, math);
    const scheduleECents = math.line(
      sumSafeCents([
        Math.max(0, sumSafeCents([input.scheduleEOrdinaryIncomeCents, imported.miscScheduleECents])),
        Math.max(0, sumSafeCents([structuredScheduleE.k1PartnershipCents, structuredScheduleE.k1SCorpCents])),
        Math.max(0, structuredScheduleE.rentalNetCents),
      ]),
    );
    const otherCents = Math.max(0, imported.otherIncomeCents);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "PA", math);
    const grossIncomeCents = sumSafeCents([
      compensationCents,
      taxableInterestCents,
      dividendCents,
      businessCents,
      gainCents,
      scheduleECents,
      otherCents,
      ptetAddbackCents,
    ]);
    const taxableIncomeCents = taxableAfter(grossIncomeCents, federal.hsaDeductionCents ?? 0);
    const taxBeforeCreditsCents = computeFlatTaxCents(taxableIncomeCents, PA_RATE, input.roundingMode);
    const treasuryCents = federalObligationCents(input, federal.usTreasuryDividendCents, math);
    const spEligibilityCents = sumSafeCents([
      grossIncomeCents,
      muni.inStateExemptInterestCents,
      treasuryCents,
      federal.homeSaleExcludedGainCents ?? 0,
      input.form8815?.nontaxableEducationalBenefitsCents ?? 0,
    ]);
    const spPct = paScheduleSpPct(input, spEligibilityCents);
    const taxForgivenessCents = spPct > 0 ? math.applyRationalRate(taxBeforeCreditsCents, BigInt(spPct), 100n) : 0;
    const cdccBaseCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
    const cdccRate = input.taxYear >= 2024 ? 100n : 30n;
    const cdccCents = math.applyRationalRate(cdccBaseCents, cdccRate, 100n);
    const wptcCents = input.taxYear >= 2025 ? math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 10n, 100n) : 0;
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      Math.max(0, sumSafeCents([taxBeforeCreditsCents, -taxForgivenessCents])),
      sumSafeCents([cdccCents, wptcCents]),
    );
    const hasReciprocalPartner =
      PA_RECIPROCAL_STATES.has(input.state) ||
      (input.partYearStates ?? []).some((entry) => PA_RECIPROCAL_STATES.has(entry.state)) ||
      input.w2s.some((w2) => PA_RECIPROCAL_STATES.has(w2.state.trim().toUpperCase()));
    const warnings: EngineWarning[] = [
      PA_LOCAL_WARNING,
      ...(hasReciprocalPartner ? [PA_RECIPROCITY_WARNING] : []),
      ...muni.muniInterestWarnings,
      ...(input.filingStatus === "mfs" && taxForgivenessCents > 0 ? [PA_SP_MFS_WARNING] : []),
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "PA",
      formName: "PA-40",
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      warnings,
      lines: stateLines([
        ["1", "Compensation", compensationCents],
        ["2", "Taxable interest", taxableInterestCents],
        ["3", "Dividends", dividendCents],
        ["4", "Net business profit", businessCents],
        ["5", "Net gains", gainCents],
        ["6", "Net rents, royalties, and pass-through income", scheduleECents],
        ["8", "Other taxable income (Form 1099-MISC boxes 3 and 8)", otherCents],
        ...(ptetAddbackCents > 0
          ? [["PTET-OOS-ADD", "Pennsylvania out-of-state PTET federal deduction add-back", ptetAddbackCents] as const]
          : []),
        ["11", "Pennsylvania taxable income", taxableIncomeCents],
        ["12", "Pennsylvania income tax (3.07%)", totalTaxCents],
      ]),
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => taxableIncomeCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const paTaxableCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : prorate(taxableIncomeCents);
          const paTaxBeforeForgivenessCents = computeFlatTaxCents(paTaxableCents, PA_RATE, input.roundingMode);
          const spPct = paScheduleSpPct(input, spEligibilityCents);
          const taxForgivenessCents = spPct > 0 ? math.applyRationalRate(paTaxBeforeForgivenessCents, BigInt(spPct), 100n) : 0;
          const paTaxAfterForgivenessCents = Math.max(0, sumSafeCents([paTaxBeforeForgivenessCents, -taxForgivenessCents]));
          const pyCdccCents = entry.residency === "part_year" ? cdccCents : 0;
          const pyWptcCents = entry.residency === "part_year" ? wptcCents : 0;
          const {
            totalTaxCents: paTaxCents,
            refundableCreditsCents: paRefundableCreditsCents,
            ostcEligibleTaxCents: paOstcEligibleTaxCents,
            absorbedRefundableCreditsCents: paAbsorbedRefundableCents,
          } = splitRefundableCredits(paTaxAfterForgivenessCents, sumSafeCents([pyCdccCents, pyWptcCents]));
          return {
            formName: "PA-40 (Schedule NRH)",
            taxableIncomeCents: paTaxableCents,
            totalTaxCents: paTaxCents,
            ostcEligibleTaxCents: paOstcEligibleTaxCents,
            ...(paRefundableCreditsCents > 0 ? { refundableCreditsCents: paRefundableCreditsCents } : {}),
            ...(paAbsorbedRefundableCents > 0 ? { absorbedRefundableCreditsCents: paAbsorbedRefundableCents } : {}),
            paymentLines: { withholding: "13", estimated: "15", refund: "30", owed: "27" },
            lines: stateLines([
              ["11", "Total Pennsylvania taxable income (all sources)", taxableIncomeCents],
              ["NRH", `Pennsylvania-source taxable income (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(4)})`, paTaxableCents],
              ["12", "Pennsylvania income tax (3.07%)", paTaxCents],
              ...(taxForgivenessCents > 0 ? [["SP", `Schedule SP tax forgiveness (${spPct}%)`, taxForgivenessCents] as const] : []),
              ...(pyCdccCents > 0 ? [["DC", "Pennsylvania child and dependent care enhancement tax credit", pyCdccCents] as const] : []),
              ...(pyWptcCents > 0
                ? [["WPTC", "Pennsylvania Working Pennsylvanians Tax Credit (10% of federal EITC)", pyWptcCents] as const]
                : []),
            ]),
          };
        },
      },
    };
  },
};
