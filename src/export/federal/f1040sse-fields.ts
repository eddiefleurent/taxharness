import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, TaxReturnInput } from "../../tax/core/schemas.js";
import { summarizeNecAndMisc, w2SsWagesTipsAndRrtaCents } from "../../tax/core/self-employment.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { k1SeEarnings, k1SeSources, makeLineMath, type ReturnTaxParams } from "../../tax/index.js";
import type { FormFieldValues } from "../field-format.js";
import { divergence, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const SCHEDULE_SE_FIELDS = {
  line1aFarmProfit: p1("f1_3[0]"),
  line2NetProfit: p1("f1_5[0]"),
  line3Combined: p1("f1_6[0]"),
  line4aNetEarnings: p1("f1_7[0]"),
  line4cCombined: p1("f1_9[0]"),
  line6TotalNetEarnings: p1("f1_12[0]"),
  line8aSsWages: p1("Line8a_ReadOrder[0].f1_14[0]"),
  line8bForm4137SsTips: p1("f1_15[0]"),
  line8cForm8919SsWages: p1("f1_16[0]"),
  line8dTotalWages: p1("f1_17[0]"),
  line9RemainingOasdiBase: p1("f1_18[0]"),
  line10SocialSecurityTax: p1("f1_19[0]"),
  line11MedicareTax: p1("f1_20[0]"),
  line12SelfEmploymentTax: p1("f1_21[0]"),
  line13HalfSeTax: p1("f1_22[0]"),
} as const;

const SCHEDULE_SE_FIELDS_2026 = { ...SCHEDULE_SE_FIELDS, line8aSsWages: p1("f1_14[0]") } as const;

export function scheduleSeFieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? SCHEDULE_SE_FIELDS_2026 : SCHEDULE_SE_FIELDS;
}

interface OwnerSeBreakdown {
  owner: "primary" | "spouse";
  farmProfitCents: number;
  nonfarmProfitCents: number;
  profitCents: number;
  netEarningsCents: number;
  ssWagesCents: number;
  form4137SsTipsCents: number;
  form8919SsWagesCents: number;
  remainingOasdiBaseCents: number;
  oasdiTaxCents: number;
  medicareTaxCents: number;
  seTaxCents: number;
  halfSeTaxCents: number;
}

function computeOwnerSe(
  input: TaxReturnInput,
  owner: "primary" | "spouse",
  farmProfitCents: number,
  nonfarmProfitCents: number,
  params: ReturnTaxParams,
  mode: RoundingMode,
  form4137SsTipsCents: number,
  form8919SsWagesCents: number,
): OwnerSeBreakdown {
  const { line, applyRationalRate } = makeLineMath(mode);
  const profitCents = sumSafeCents([farmProfitCents, nonfarmProfitCents]);
  const ssWagesCents = line(w2SsWagesTipsAndRrtaCents(input.w2s, owner));
  const rawNetEarnings = profitCents > 0 ? applyRationalRate(profitCents, 9235n, 10000n) : 0;
  const hasSeTax = rawNetEarnings >= 400_00;
  const netEarningsCents = hasSeTax ? rawNetEarnings : 0;
  const remainingOasdiBaseCents = positive(
    sumSafeCents([params.federal.oasdiWageBaseCents, -ssWagesCents, -form4137SsTipsCents, -form8919SsWagesCents]),
  );
  const oasdiBaseCents = Math.min(netEarningsCents, remainingOasdiBaseCents);
  const oasdiTaxCents = hasSeTax ? applyRationalRate(oasdiBaseCents, 124n, 1000n) : 0;
  const medicareTaxCents = hasSeTax ? applyRationalRate(netEarningsCents, 29n, 1000n) : 0;
  const seTaxCents = sumSafeCents([oasdiTaxCents, medicareTaxCents]);
  const halfSeTaxCents = hasSeTax ? applyRationalRate(seTaxCents, 1n, 2n) : 0;
  return {
    owner,
    farmProfitCents,
    nonfarmProfitCents,
    profitCents,
    netEarningsCents,
    ssWagesCents,
    form4137SsTipsCents,
    form8919SsWagesCents,
    remainingOasdiBaseCents,
    oasdiTaxCents,
    medicareTaxCents,
    seTaxCents,
    halfSeTaxCents,
  };
}

function fillScheduleSeCopy(entry: OwnerSeBreakdown, mode: RoundingMode, taxYear: number): FormFieldValues {
  const out = supportingFieldWriter(mode);
  const F = scheduleSeFieldsForYear(taxYear);
  out.nonZero(F.line1aFarmProfit, entry.farmProfitCents);
  out.nonZero(F.line2NetProfit, entry.nonfarmProfitCents);
  out.amount(F.line3Combined, entry.profitCents);
  out.amount(F.line4aNetEarnings, entry.netEarningsCents);
  out.amount(F.line4cCombined, entry.netEarningsCents);
  out.amount(F.line6TotalNetEarnings, entry.netEarningsCents);
  out.nonZero(F.line8aSsWages, entry.ssWagesCents);
  out.nonZero(F.line8bForm4137SsTips, entry.form4137SsTipsCents);
  out.nonZero(F.line8cForm8919SsWages, entry.form8919SsWagesCents);
  out.nonZero(F.line8dTotalWages, sumSafeCents([entry.ssWagesCents, entry.form4137SsTipsCents, entry.form8919SsWagesCents]));
  out.amount(F.line9RemainingOasdiBase, entry.remainingOasdiBaseCents);
  out.amount(F.line10SocialSecurityTax, entry.oasdiTaxCents);
  out.amount(F.line11MedicareTax, entry.medicareTaxCents);
  out.amount(F.line12SelfEmploymentTax, entry.seTaxCents);
  out.amount(F.line13HalfSeTax, entry.halfSeTaxCents);
  const { text, checkboxes, warnings } = out.done();
  return { text, checkboxes, warnings };
}

export function scheduleSeTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.seTaxCents > 0;
}

function computeReturnSeContext(input: TaxReturnInput, result: TaxCalculationResult) {
  const { federal } = result;
  const mode = federal.roundingMode;
  const params = returnParams(input);
  const math = makeLineMath(mode);
  const necMisc = summarizeNecAndMisc(input, params, math);
  const k1Se = k1SeEarnings(input.k1s ?? [], params.includesSpouseWages, math.line);
  const homeOffice = federal.individualBreaks?.form8829;
  const farmOwner = input.scheduleF?.owner ?? "primary";
  const farmProfitCents = federal.scheduleF?.line34NetFarmProfitCents ?? 0;
  const clergyOwner = input.clergyTax?.owner ?? "primary";
  const clergyHousingSeCents = federal.clergyTax?.seHousingAllowanceIncludedCents ?? 0;
  const clergyOptOut = federal.clergyTax?.seExempt === true;
  const exemptProfitCents =
    input.clergyTax?.ministerialScheduleCProfitCents !== undefined ? math.line(input.clergyTax.ministerialScheduleCProfitCents) : undefined;
  const ownerAdjustedProfits = (
    owner: "primary" | "spouse",
    baseProfitCents: number,
  ): { farmProfitCents: number; nonfarmProfitCents: number } => {
    const ownerFarmProfitCents = farmOwner === owner ? farmProfitCents : 0;
    if (clergyOptOut && clergyOwner === owner) {
      if (exemptProfitCents !== undefined) {
        return {
          farmProfitCents: ownerFarmProfitCents,
          nonfarmProfitCents: Math.max(0, sumSafeCents([baseProfitCents, -exemptProfitCents])),
        };
      }
      return { farmProfitCents: 0, nonfarmProfitCents: 0 };
    }
    return {
      farmProfitCents: ownerFarmProfitCents,
      nonfarmProfitCents: sumSafeCents([baseProfitCents, clergyOwner === owner ? clergyHousingSeCents : 0]),
    };
  };
  const primarySeProfitCents = sumSafeCents([
    necMisc.primarySeProfitCents,
    -(federal.form4562?.primaryScheduleCDepreciationCents ?? 0),
    -(homeOffice?.owner === "primary" ? homeOffice.deductionCents : 0),
  ]);
  const spouseSeProfitCents = params.includesSpouseWages
    ? sumSafeCents([
        necMisc.spouseSeProfitCents,
        -(federal.form4562?.spouseScheduleCDepreciationCents ?? 0),
        -(homeOffice?.owner === "spouse" ? homeOffice.deductionCents : 0),
      ])
    : 0;
  const primaryProfits = ownerAdjustedProfits("primary", sumSafeCents([primarySeProfitCents, k1Se.primaryK1SeEarningsCents]));
  const spouseProfits = params.includesSpouseWages
    ? ownerAdjustedProfits("spouse", sumSafeCents([spouseSeProfitCents, k1Se.spouseK1SeEarningsCents]))
    : { farmProfitCents: 0, nonfarmProfitCents: 0 };

  const ssTipsByOwner = (owner: "primary" | "spouse") =>
    federal.form4137?.owners.find((ownerResult) => ownerResult.owner === owner)?.line10SsTaxableTipsCents ?? 0;
  const ssWages8919ByOwner = (owner: "primary" | "spouse") =>
    federal.form8919?.owners.find((ownerResult) => ownerResult.owner === owner)?.line10SsTaxableWagesCents ?? 0;
  const primary = computeOwnerSe(
    input,
    "primary",
    primaryProfits.farmProfitCents,
    primaryProfits.nonfarmProfitCents,
    params,
    mode,
    ssTipsByOwner("primary"),
    ssWages8919ByOwner("primary"),
  );
  const spouse = params.includesSpouseWages
    ? computeOwnerSe(
        input,
        "spouse",
        spouseProfits.farmProfitCents,
        spouseProfits.nonfarmProfitCents,
        params,
        mode,
        ssTipsByOwner("spouse"),
        ssWages8919ByOwner("spouse"),
      )
    : undefined;
  return {
    k1Se,
    primarySeProfitCents,
    spouseSeProfitCents,
    primaryFarmProfitCents: farmOwner === "primary" ? farmProfitCents : 0,
    spouseFarmProfitCents: farmOwner === "spouse" ? farmProfitCents : 0,
    primary,
    spouse,
  };
}

export function k1DeductibleHalfSeTaxCentsForReturn(input: TaxReturnInput, result: TaxCalculationResult): number {
  if (result.federal.deductibleHalfSeTaxCents <= 0) return 0;
  const ctx = computeReturnSeContext(input, result);
  if (ctx.k1Se.primaryK1SeEarningsCents <= 0 && ctx.k1Se.spouseK1SeEarningsCents <= 0) return 0;
  return k1SeSources(
    { primaryDeductibleHalfSeTaxCents: ctx.primary.halfSeTaxCents, spouseDeductibleHalfSeTaxCents: ctx.spouse?.halfSeTaxCents ?? 0 },
    ctx.k1Se,
    {
      primarySeProfitCents: ctx.primarySeProfitCents,
      spouseSeProfitCents: ctx.spouseSeProfitCents,
      primaryFarmProfitCents: ctx.primaryFarmProfitCents,
      spouseFarmProfitCents: ctx.spouseFarmProfitCents,
    },
  ).k1DeductibleHalfSeTaxCents;
}

export function mapScheduleSeFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  if (federal.seTaxCents <= 0) return out.done();

  const ctx = computeReturnSeContext(input, result);
  const owners = [ctx.primary, ...(ctx.spouse ? [ctx.spouse] : [])].filter((entry) => entry.seTaxCents > 0);

  if (owners.length === 0) return out.done();
  const primaryOwner = owners[0];
  if (!primaryOwner) return out.done();
  const primaryCopy = fillScheduleSeCopy(primaryOwner, mode, federal.taxYear);
  const extraCopies = owners
    .slice(1)
    .map((entry) => ({ suffix: entry.owner, label: "Schedule SE (Spouse)", values: fillScheduleSeCopy(entry, mode, federal.taxYear) }));

  const combinedTax = sumSafeCents(owners.map((entry) => entry.seTaxCents));
  const combinedHalf = sumSafeCents(owners.map((entry) => entry.halfSeTaxCents));
  const done: SupportingFormFields = { ...primaryCopy, manualSteps: [], ...(extraCopies.length > 0 && { extraCopies }) };
  if (combinedTax !== federal.seTaxCents || combinedHalf !== federal.deductibleHalfSeTaxCents) {
    done.divergence = divergence(
      "SCHEDULE_SE_MISMATCH",
      "Schedule SE",
      "lines 12 and 13 do not equal the self-employment tax on Schedule 2, line 4 and Schedule 1, line 15.",
    );
  }
  return done;
}
