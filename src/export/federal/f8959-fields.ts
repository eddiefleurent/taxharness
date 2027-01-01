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

export const FORM_8959_FIELDS = {
  line1MedicareWages: p1(3),
  line2Form4137Tips: p1(4),
  line3Form8919Wages: p1(5),
  line4TotalWages: p1(6),
  line5Threshold: p1(7),
  line6Excess: p1(8),
  line7WageTax: p1(9),
  line8SelfEmploymentIncome: p1(10),
  line9Threshold: p1(11),
  line10Wages: p1(12),
  line11RemainingThreshold: p1(13),
  line12Excess: p1(14),
  line13SelfEmploymentTax: p1(15),
  line14RrtaCompensation: p1(16),
  line15RrtaThreshold: p1(17),
  line16RrtaExcess: p1(18),
  line17RrtaTax: p1(19),
  line18TotalTax: p1(20),
  line19MedicareWithheld: p1(21),
  line20MedicareWages: p1(22),
  line21RegularWithholding: p1(23),
  line22AdditionalWithholding: p1(24),
  line23RrtaAdditionalWithholding: p1(25),
  line24TotalWithholding: p1(26),
} as const;

export function form8959Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (
    result.federal.additionalMedicareTaxCents > 0 ||
    result.federal.additionalMedicareWithheldCents > 0 ||
    includedW2s(input).some(
      (w2) =>
        medicareWagesForW2(w2) > 20_000_000 ||
        (w2.rrtaCompensationCents ?? 0) > 20_000_000 ||
        (w2.rrtaAdditionalMedicareWithheldCents ?? 0) > 0,
    )
  );
}

interface Form8959PartVFields {
  readonly line19MedicareWithheld: string;
  readonly line20MedicareWages: string;
  readonly line21RegularWithholding: string;
  readonly line22AdditionalWithholding: string;
  readonly line23RrtaAdditionalWithholding: string;
  readonly line24TotalWithholding: string;
}

export function writeForm8959PartV(
  fields: Form8959PartVFields,
  w2s: ReturnType<typeof includedW2s>,
  w2WagesCents: number,
  expectedWithheldCents: number,
  mode: TaxCalculationResult["federal"]["roundingMode"],
  math: ReturnType<typeof makeLineMath>,
  out: ReturnType<typeof supportingFieldWriter>,
): void {
  const withheldCents = lineRound(
    sumSafeCents(w2s.map((w2) => (medicareWagesForW2(w2) === 0 && (w2.rrtaCompensationCents ?? 0) > 0 ? 0 : w2.box6MedicareWithheldCents))),
    mode,
  );
  const rrtaWithheldCents = lineRound(sumSafeCents(w2s.map((w2) => w2.rrtaAdditionalMedicareWithheldCents ?? 0)), mode);
  let line22 = 0;
  if (withheldCents > 0) {
    const regularCents = math.applyRationalRate(w2WagesCents, 145n, 10000n);
    line22 = positive(minus(withheldCents, regularCents));
    out.amount(fields.line19MedicareWithheld, withheldCents);
    out.amount(fields.line20MedicareWages, w2WagesCents);
    out.amount(fields.line21RegularWithholding, regularCents);
    out.amount(fields.line22AdditionalWithholding, line22);
  }
  if (rrtaWithheldCents > 0) {
    out.amount(fields.line23RrtaAdditionalWithholding, rrtaWithheldCents);
  }
  const line24 = sumSafeCents([line22, rrtaWithheldCents]);
  if (withheldCents > 0 || rrtaWithheldCents > 0) {
    out.amount(fields.line24TotalWithholding, line24);
  }
  if (line24 !== expectedWithheldCents) {
    out.diverge(divergence("FORM_8959_WITHHOLDING_MISMATCH", "Form 8959", "line 24 does not equal Form 1040, line 25c."));
  }
}

export function mapForm8959Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const math = makeLineMath(mode);
  const out = supportingFieldWriter(mode);
  const F = FORM_8959_FIELDS;
  const params = returnParams(input);
  const w2s = includedW2s(input);
  const w2WagesCents = lineRound(sumSafeCents(w2s.map(medicareWagesForW2)), mode);
  const rrtaCompensationCents = lineRound(sumSafeCents(w2s.map((w2) => w2.rrtaCompensationCents ?? 0)), mode);
  const form4137Line6Cents = federal.form4137?.medicareTaxableTipsCents ?? 0;
  const form8919Line6Cents = federal.form8919?.totalWagesCents ?? 0;
  const wagesCents = sumSafeCents([w2WagesCents, form4137Line6Cents, form8919Line6Cents]);
  const thresholdCents = params.federal.additionalMedicareThresholdCents;
  const rate = params.federal.additionalMedicareRate;

  const line6 = positive(minus(wagesCents, thresholdCents));
  const line7 = math.applyRate(line6, rate);
  out.amount(F.line1MedicareWages, w2WagesCents);
  out.nonZero(F.line2Form4137Tips, form4137Line6Cents);
  out.nonZero(F.line3Form8919Wages, form8919Line6Cents);
  out.amount(F.line4TotalWages, wagesCents);
  out.amount(F.line5Threshold, thresholdCents);
  out.amount(F.line6Excess, line6);
  out.amount(F.line7WageTax, line7);

  const line17 = math.applyRate(positive(minus(rrtaCompensationCents, thresholdCents)), rate);
  if (rrtaCompensationCents > 0) {
    out.amount(F.line14RrtaCompensation, rrtaCompensationCents);
    out.amount(F.line15RrtaThreshold, thresholdCents);
    out.amount(F.line16RrtaExcess, positive(minus(rrtaCompensationCents, thresholdCents)));
    out.amount(F.line17RrtaTax, line17);
  }

  let line13 = 0;
  if (federal.seNetEarningsCents > 0) {
    const line11 = positive(minus(thresholdCents, wagesCents));
    const line12 = positive(minus(federal.seNetEarningsCents, line11));
    line13 = math.applyRate(line12, rate);
    out.amount(F.line8SelfEmploymentIncome, federal.seNetEarningsCents);
    out.amount(F.line9Threshold, thresholdCents);
    out.amount(F.line10Wages, wagesCents);
    out.amount(F.line11RemainingThreshold, line11);
    out.amount(F.line12Excess, line12);
    out.amount(F.line13SelfEmploymentTax, line13);
    if (sumSafeCents([line7, line13, line17]) !== federal.additionalMedicareTaxCents) {
      out.diverge(
        divergence(
          "FORM_8959_SE_MISMATCH",
          "Form 8959",
          "lines 7, 13, and 17 do not equal the Additional Medicare Tax on Schedule 2, line 11.",
        ),
      );
    }
  } else if (sumSafeCents([line7, line17]) !== federal.additionalMedicareTaxCents) {
    out.diverge(
      divergence("FORM_8959_WAGE_MISMATCH", "Form 8959", "lines 7 and 17 do not equal the Additional Medicare Tax on Schedule 2, line 11."),
    );
  }
  out.amount(F.line18TotalTax, sumSafeCents([line7, line13, line17]));

  writeForm8959PartV(F, w2s, w2WagesCents, federal.additionalMedicareWithheldCents, mode, math, out);
  return out.done();
}
