export const AMENDMENT_HINT = {
  original:
    "amendment.original must be the full originally-filed TaxReturnInput: taxYear, filingStatus, state or partYearStates, roundingMode, and the original income and deductions.",
  paidCents: "Tax previously paid with the original return, excluding withholding (integer cents; 0 if none).",
  overpaymentCents: "Refund or overpayment shown on the original return (integer cents; 0 if none).",
  statePayments: 'For each changed state: { "<ST>": { "paidCents": 0, "overpaymentCents": 0 } }.',
};
