import type { LineMath } from "./core/line-math.js";
import { formatUsd, rateToRational, sumSafeCents } from "./core/money.js";
import type { DeferralPropertyType, DeferralTerm, Form6252Input } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";

export interface Form6252Result {
  isYearOfSale: boolean;
  term: DeferralTerm;
  propertyType: DeferralPropertyType;
  sellingPriceCents: number;
  mortgagesAssumedCents: number;
  adjustedBasisCents: number;
  sellingExpensesCents: number;
  ordinaryRecaptureCents: number;
  installmentBasisCents: number;
  grossProfitCents: number;
  excessMortgageOverBasisCents: number;
  contractPriceCents: number;
  grossProfitRatio: number;
  paymentsReceivedCurrentYearCents: number;
  currentYearTotalPaymentsCents: number;
  priorYearPaymentsReceivedCents: number;
  recognizedInstallmentGainCents: number;
  recognizedShortTermGainCents: number;
  recognizedLongTermGainCents: number;
  recognizedUnrecaptured1250GainCents: number;
  recognizedRate28GainCents: number;
  totalRecognizedGainCents: number;
  remainingDeferredGainCents: number;
}

interface Form6252Evaluation {
  result: Form6252Result;
  warnings: EngineWarning[];
}

function overrideRational(input: Form6252Input): { num: bigint; den: bigint; ratio: number } | undefined {
  if (input.priorYearGrossProfitRatio !== undefined) {
    const ratio = Math.min(1, Math.max(0, input.priorYearGrossProfitRatio));
    const { num, den } = rateToRational(ratio);
    return { num, den, ratio };
  }
  if (input.priorYearGrossProfitPercent !== undefined) {
    const pct = Math.min(100, Math.max(0, input.priorYearGrossProfitPercent));
    const { num, den } = rateToRational(pct);
    return { num, den: den * 100n, ratio: pct / 100 };
  }
  return undefined;
}

export function calculateForm6252(input: Form6252Input | undefined, math: LineMath): Form6252Evaluation | undefined {
  if (!input) return undefined;
  const { line, applyRationalRate } = math;
  const warnings: EngineWarning[] = [];

  const sellingPriceCents = line(input.sellingPriceCents);
  const mortgagesAssumedCents = line(input.mortgagesAssumedCents);
  const adjustedBasisCents = line(input.adjustedBasisCents);
  const sellingExpensesCents = line(input.sellingExpensesCents);
  const requestedRecaptureCents = line(input.depreciationRecaptureCents);
  const paymentsReceivedCurrentYearCents = line(input.paymentsReceivedCurrentYearCents);
  const priorYearPaymentsReceivedCents = input.isYearOfSale ? 0 : line(input.priorYearPaymentsReceivedCents);
  const totalUnrecaptured1250Cents = line(input.unrecapturedSection1250GainCents);
  const totalRate28Cents = line(input.rate28GainCents);

  const rawRealizedGainCents = sumSafeCents([sellingPriceCents, -adjustedBasisCents, -sellingExpensesCents]);
  if (sellingPriceCents > 0 && rawRealizedGainCents < 0) {
    warnings.push({
      code: "FORM_6252_INSTALLMENT_LOSS_INELIGIBLE",
      message: `Installment sale shows a realized loss of ${formatUsd(-rawRealizedGainCents)}; losses cannot be reported on the installment method under IRC section 453.`,
    });
  }
  if (input.relatedParty) {
    warnings.push({
      code: "FORM_6252_RELATED_PARTY_DISPOSITION_RULE",
      message:
        "Related-party installment sale flagged: review IRC section 453(e) 2-year resale acceleration rules and section 453(g) depreciable property restrictions on Form 6252, Part III.",
    });
  }

  const positiveRealizedGainCents = Math.max(0, rawRealizedGainCents);
  const recaptureAddedToBasisCents = Math.min(requestedRecaptureCents, positiveRealizedGainCents);
  const ordinaryRecaptureCents = input.isYearOfSale ? recaptureAddedToBasisCents : 0;
  const installmentBasisCents = sumSafeCents([adjustedBasisCents, sellingExpensesCents, recaptureAddedToBasisCents]);
  const grossProfitCents = Math.max(0, sumSafeCents([sellingPriceCents, -installmentBasisCents]));
  const excessMortgageOverBasisCents = Math.max(0, sumSafeCents([mortgagesAssumedCents, -installmentBasisCents]));
  const contractPriceCents = Math.max(0, sumSafeCents([sellingPriceCents, -mortgagesAssumedCents, excessMortgageOverBasisCents]));
  const yearOfSaleExcessMortgageCents = input.isYearOfSale ? excessMortgageOverBasisCents : 0;
  const currentYearTotalPaymentsCents = sumSafeCents([yearOfSaleExcessMortgageCents, paymentsReceivedCurrentYearCents]);
  const cumulativePaymentsCents = sumSafeCents([priorYearPaymentsReceivedCents, currentYearTotalPaymentsCents]);

  const override = overrideRational(input);
  let grossProfitRatio = 0;
  let priorRecognizedGainCents = 0;
  let recognizedInstallmentGainCents = 0;
  let remainingDeferredGainCents = 0;

  if (override) {
    grossProfitRatio = override.ratio;
    const rawPrior = applyRationalRate(priorYearPaymentsReceivedCents, override.num, override.den);
    if (grossProfitCents > 0) {
      priorRecognizedGainCents = Math.min(grossProfitCents, rawPrior);
      const cumRecognized = Math.min(grossProfitCents, applyRationalRate(cumulativePaymentsCents, override.num, override.den));
      recognizedInstallmentGainCents = Math.max(0, sumSafeCents([cumRecognized, -priorRecognizedGainCents]));
      remainingDeferredGainCents = Math.max(0, sumSafeCents([grossProfitCents, -cumRecognized]));
    } else {
      priorRecognizedGainCents = rawPrior;
      recognizedInstallmentGainCents = applyRationalRate(currentYearTotalPaymentsCents, override.num, override.den);
      remainingDeferredGainCents = 0;
    }
  } else if (contractPriceCents > 0 && grossProfitCents > 0) {
    const cappedGrossProfitCents = Math.min(grossProfitCents, contractPriceCents);
    const gpNum = BigInt(cappedGrossProfitCents);
    const gpDen = BigInt(contractPriceCents);
    grossProfitRatio = Math.min(1, Math.max(0, grossProfitCents / contractPriceCents));
    priorRecognizedGainCents = Math.min(grossProfitCents, applyRationalRate(priorYearPaymentsReceivedCents, gpNum, gpDen));
    const cumRecognized = Math.min(grossProfitCents, applyRationalRate(cumulativePaymentsCents, gpNum, gpDen));
    recognizedInstallmentGainCents = Math.max(0, sumSafeCents([cumRecognized, -priorRecognizedGainCents]));
    remainingDeferredGainCents = Math.max(0, sumSafeCents([grossProfitCents, -cumRecognized]));
  }

  const recognizedShortTermGainCents = input.term === "short" ? recognizedInstallmentGainCents : 0;
  const recognizedLongTermGainCents = input.term === "long" ? recognizedInstallmentGainCents : 0;

  const prior1250RecognizedCents = Math.min(totalUnrecaptured1250Cents, priorRecognizedGainCents);
  const remaining1250Cents = Math.max(0, sumSafeCents([totalUnrecaptured1250Cents, -prior1250RecognizedCents]));
  const recognizedUnrecaptured1250GainCents = input.term === "long" ? Math.min(recognizedLongTermGainCents, remaining1250Cents) : 0;

  const priorRate28RecognizedCents = Math.min(
    totalRate28Cents,
    Math.max(0, sumSafeCents([priorRecognizedGainCents, -prior1250RecognizedCents])),
  );
  const remainingRate28Cents = Math.max(0, sumSafeCents([totalRate28Cents, -priorRate28RecognizedCents]));
  const recognizedRate28GainCents =
    input.term === "long"
      ? Math.min(Math.max(0, sumSafeCents([recognizedLongTermGainCents, -recognizedUnrecaptured1250GainCents])), remainingRate28Cents)
      : 0;

  const totalRecognizedGainCents = sumSafeCents([ordinaryRecaptureCents, recognizedInstallmentGainCents]);

  return {
    result: {
      isYearOfSale: input.isYearOfSale,
      term: input.term,
      propertyType: input.propertyType,
      sellingPriceCents,
      mortgagesAssumedCents,
      adjustedBasisCents,
      sellingExpensesCents,
      ordinaryRecaptureCents,
      installmentBasisCents,
      grossProfitCents,
      excessMortgageOverBasisCents,
      contractPriceCents,
      grossProfitRatio,
      paymentsReceivedCurrentYearCents,
      currentYearTotalPaymentsCents,
      priorYearPaymentsReceivedCents,
      recognizedInstallmentGainCents,
      recognizedShortTermGainCents,
      recognizedLongTermGainCents,
      recognizedUnrecaptured1250GainCents,
      recognizedRate28GainCents,
      totalRecognizedGainCents,
      remainingDeferredGainCents,
    },
    warnings,
  };
}
