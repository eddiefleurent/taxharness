import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { freezeValues } from "../../src/tax/filed-values.ts";
import { calculateAmendment } from "../../src/tax/form-1040x.ts";

const UNUSED_LINES = [
  "excessAptcRepaymentCents", "foreignTaxCreditCents", "childAndDependentCareCreditCents", "priorYearAmtCreditUsedCents",
  "educationNonrefundableCreditCents", "seTaxCents", "additionalMedicareTaxCents", "earlyDistributionPenaltyCents",
  "uncollectedFicaTaxCents", "excessSocialSecurityCreditCents", "preferentialTaxCents",
];

function calculated(spec, { taxYear, roundingMode }) {
  const schedule1a = taxYear >= 2025 ? spec.schedule1a : 0;
  return {
    federal: {
      ...Object.fromEntries(UNUSED_LINES.map((line) => [line, 0])),
      taxYear,
      roundingMode,
      agiCents: spec.agi,
      deductionCents: spec.deduction,
      qbiDeductionCents: spec.qbi,
      obbbDeductionsCents: spec.schedule1a,
      taxableIncomeCents: Math.max(0, spec.agi - spec.deduction - spec.qbi - schedule1a),
      incomeTaxCents: spec.tax,
      amtCents: spec.amt,
      childTaxCreditAndOdcCents: spec.credits,
      niitCents: spec.otherTax,
      totalTaxCents: Math.max(0, spec.tax + spec.amt - spec.credits) + spec.otherTax,
      totalWithheldCents: spec.withheld,
      estimatedPaymentsCents: spec.estimated,
      earnedIncomeCreditCents: spec.earned,
      totalPaymentsCents: spec.withheld + spec.estimated + spec.earned + spec.otherPayments,
      additionalChildTaxCreditCents: spec.childTax ?? 0,
      educationRefundableCreditCents: spec.education ?? 0,
      netPremiumTaxCreditCents: spec.premium ?? 0,
      ...(spec.adoption && { individualBreaks: { adoptionCredit: { refundableCreditCents: spec.adoption } } }),
      ...(spec.claimOfRight && { irc1341: { schedule3Line13zCreditCents: spec.claimOfRight } }),
      dependentCredits: { dependentClasses: [] },
    },
    invariants: [],
    warnings: spec.warned ? [{ code: "SYNTHETIC", message: "synthetic" }] : [],
    state: spec.states?.[0] ?? { code: "none" },
    ...(spec.states ? { stateReturns: spec.states } : {}),
  };
}

function savedValues(spec, input) {
  const { irc1341CreditCents, ...saved } = freezeValues(calculated(spec, input));
  return irc1341CreditCents > 0 ? { ...saved, irc1341CreditCents } : saved;
}

export function run(c) {
  const inputs = new Map();
  const returnFor = (name) => {
    const spec = c[name];
    const input = TaxReturnInputSchema.parse({
      taxYear: c.year,
      filingStatus: c.status,
      qualifyingSurvivingSpouse: c.survivingSpouse,
      roundingMode: c.mode,
      state: spec.state ?? "none",
      ...(spec.partYearStates ? { partYearStates: spec.partYearStates } : {}),
      form1099Ints: [{ id: name, payer: "Synthetic", box1InterestCents: 1 }],
    });
    inputs.set(name, input);
    return input;
  };
  const report = calculateAmendment(
    returnFor("corrected"),
    {
      original: returnFor("original"),
      previouslyAdjusted: c.adjusted !== undefined,
      ...(c.adjusted && { adjusted: returnFor("adjusted") }),
      paidCents: c.paid,
      overpaymentCents: c.refunded,
      ...(c.statePayments !== undefined && { statePayments: c.statePayments }),
      reason: c.reason,
      confirmed: true,
    },
    (input) => calculated(c[input.form1099Ints[0].id], input),
    c.filed && savedValues(c.filed, inputs.get("original")),
  );
  return {
    ...report,
    warnings: report.warnings.length,
    stateWarnings: report.warnings.filter((w) => w.startsWith("Missing amendment.statePayments.") || w.startsWith("State ")),
  };
}
