import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { medicareWagesForW2 } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { makeLineMath } from "../../tax/index.js";
import { lineRound } from "../field-format.js";
import {
  divergence,
  includedW2s,
  minus,
  positive,
  returnParams,
  type SupportingFormFields,
  supportingFieldWriter,
} from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const FORM_8959_2026_FIELDS = {
  line1MedicareWages: p1(3),
  line2Form4137Tips: p1(4),
  line3Form8919Wages: p1(5),
  line4TotalWages: p1(6),
  line5Threshold: p1(7),
  line6Excess: p1(8),
  line7WageTax: p1(9),
  line8RrtaCompensation: p1(10),
  line9RrtaThreshold: p1(11),
  line10RrtaExcess: p1(12),
  line11RrtaTax: p1(13),
  line12TotalWageAndRrtaTax: p1(14),
  line13SelfEmploymentIncome: p1(15),
  line14Threshold: p1(16),
  line15Wages: p1(17),
  line16RemainingThreshold: p1(18),
  line17Excess: p1(19),
  line18SelfEmploymentTax: p1(20),
  line19MedicareWithheld: p1(21),
  line20MedicareWages: p1(22),
  line21RegularWithholding: p1(23),
  line22AdditionalWithholding: p1(24),
  line24TotalWithholding: p1(26),
} as const;

interface AdditionalMedicareSplit {
  w2WagesCents: number;
  rrtaCompensationCents: number;
  form4137Line6Cents: number;
  form8919Line6Cents: number;
  wagesCents: number;
  thresholdCents: number;
  wageExcessCents: number;
  wageTaxCents: number;
  rrtaExcessCents: number;
  rrtaTaxCents: number;
  totalWageAndRrtaTaxCents: number;
  seRemainingThresholdCents: number;
  seExcessCents: number;
  seTaxCents: number;
}

export function computeAdditionalMedicareSplit(input: TaxReturnInput, result: TaxCalculationResult): AdditionalMedicareSplit {
  const { federal } = result;
  const mode = federal.roundingMode;
  const math = makeLineMath(mode);
  const params = returnParams(input);
  const w2s = includedW2s(input);
  const w2WagesCents = lineRound(sumSafeCents(w2s.map(medicareWagesForW2)), mode);
  const rrtaCompensationCents = lineRound(sumSafeCents(w2s.map((w2) => w2.rrtaCompensationCents ?? 0)), mode);
  const form4137Line6Cents = federal.form4137?.medicareTaxableTipsCents ?? 0;
  const form8919Line6Cents = federal.form8919?.totalWagesCents ?? 0;
  const wagesCents = sumSafeCents([w2WagesCents, form4137Line6Cents, form8919Line6Cents]);
  const thresholdCents = params.federal.additionalMedicareThresholdCents;
  const rate = params.federal.additionalMedicareRate;

  const wageExcessCents = positive(minus(wagesCents, thresholdCents));
  const wageTaxCents = math.applyRate(wageExcessCents, rate);
  const rrtaExcessCents = positive(minus(rrtaCompensationCents, thresholdCents));
  const rrtaTaxCents = math.applyRate(rrtaExcessCents, rate);
  const totalWageAndRrtaTaxCents = sumSafeCents([wageTaxCents, rrtaTaxCents]);
  const seRemainingThresholdCents = federal.seNetEarningsCents > 0 ? positive(minus(thresholdCents, wagesCents)) : 0;
  const seExcessCents = federal.seNetEarningsCents > 0 ? positive(minus(federal.seNetEarningsCents, seRemainingThresholdCents)) : 0;
  const seTaxCents = federal.seNetEarningsCents > 0 ? math.applyRate(seExcessCents, rate) : 0;
  return {
    w2WagesCents,
    rrtaCompensationCents,
    form4137Line6Cents,
    form8919Line6Cents,
    wagesCents,
    thresholdCents,
    wageExcessCents,
    wageTaxCents,
    rrtaExcessCents,
    rrtaTaxCents,
    totalWageAndRrtaTaxCents,
    seRemainingThresholdCents,
    seExcessCents,
    seTaxCents,
  };
}

export function mapForm89592026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const math = makeLineMath(mode);
  const out = supportingFieldWriter(mode);
  const F = FORM_8959_2026_FIELDS;
  const split = computeAdditionalMedicareSplit(input, result);
  const w2s = includedW2s(input);

  out.amount(F.line1MedicareWages, split.w2WagesCents);
  out.nonZero(F.line2Form4137Tips, split.form4137Line6Cents);
  out.nonZero(F.line3Form8919Wages, split.form8919Line6Cents);
  out.amount(F.line4TotalWages, split.wagesCents);
  out.amount(F.line5Threshold, split.thresholdCents);
  out.amount(F.line6Excess, split.wageExcessCents);
  out.amount(F.line7WageTax, split.wageTaxCents);
  if (split.rrtaCompensationCents > 0) {
    out.amount(F.line8RrtaCompensation, split.rrtaCompensationCents);
    out.amount(F.line9RrtaThreshold, split.thresholdCents);
    out.amount(F.line10RrtaExcess, split.rrtaExcessCents);
    out.amount(F.line11RrtaTax, split.rrtaTaxCents);
  }
  out.amount(F.line12TotalWageAndRrtaTax, split.totalWageAndRrtaTaxCents);

  if (federal.seNetEarningsCents > 0) {
    out.amount(F.line13SelfEmploymentIncome, federal.seNetEarningsCents);
    out.amount(F.line14Threshold, split.thresholdCents);
    out.amount(F.line15Wages, split.wagesCents);
    out.amount(F.line16RemainingThreshold, split.seRemainingThresholdCents);
    out.amount(F.line17Excess, split.seExcessCents);
    out.amount(F.line18SelfEmploymentTax, split.seTaxCents);
    if (sumSafeCents([split.totalWageAndRrtaTaxCents, split.seTaxCents]) !== federal.additionalMedicareTaxCents) {
      out.diverge(
        divergence(
          "FORM_8959_SE_MISMATCH",
          "Form 8959",
          "line 12 plus line 18 does not equal the Additional Medicare Tax on Schedule 2, lines 11 and 17b.",
        ),
      );
    }
  } else if (split.totalWageAndRrtaTaxCents !== federal.additionalMedicareTaxCents) {
    out.diverge(
      divergence("FORM_8959_WAGE_MISMATCH", "Form 8959", "line 12 does not equal the Additional Medicare Tax on Schedule 2, line 17b."),
    );
  }

  const withheldCents = lineRound(sumSafeCents(w2s.map((w2) => w2.box6MedicareWithheldCents)), mode);
  if (withheldCents > 0) {
    const regularCents = math.applyRationalRate(split.w2WagesCents, 145n, 10000n);
    const additionalCents = positive(minus(withheldCents, regularCents));
    out.amount(F.line19MedicareWithheld, withheldCents);
    out.amount(F.line20MedicareWages, split.w2WagesCents);
    out.amount(F.line21RegularWithholding, regularCents);
    out.amount(F.line22AdditionalWithholding, additionalCents);
    out.amount(F.line24TotalWithholding, additionalCents);
    if (additionalCents !== federal.additionalMedicareWithheldCents) {
      out.diverge(divergence("FORM_8959_WITHHOLDING_MISMATCH", "Form 8959", "line 24 does not equal Form 1040, line 25c."));
    }
  } else if (federal.additionalMedicareWithheldCents !== 0) {
    out.diverge(divergence("FORM_8959_WITHHOLDING_MISMATCH", "Form 8959", "line 24 does not equal Form 1040, line 25c."));
  }
  return out.done();
}
