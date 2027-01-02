import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

const PAYMENTS = "src/tax/states/estimated-payments.ts";

export const EQUIVALENT_MUTANTS_STATE_PAYMENTS: Readonly<Record<string, EquivalenceEntry>> = {
  [`${PAYMENTS}|enteredStateEstimatedPaymentEntries|const legacyCents = input.ncEstimatedPaymentsCents ?? 0;|input.ncEstimatedPaymentsCents ?? 0->input.ncEstimatedPaymentsCents#1`]: mathEntry("An absent legacy amount evaluates to undefined rather than zero, and neither is greater than zero; every supplied amount is unchanged."),
  [`${PAYMENTS}|enteredStateEstimatedPaymentEntries|const cents = explicit ?? 0;|explicit ?? 0->explicit#1`]: mathEntry("Without an explicit estimate, both undefined and zero fail the positive-amount guard; any supplied estimate is unchanged."),
  [`${PAYMENTS}|enteredStateEstimatedPaymentEntries|const priorCents = input.statePriorYearAppliedCents?.[code] ?? 0;|input.statePriorYearAppliedCents?.[code] ?? 0->input.statePriorYearAppliedCents?.[code]#1`]: mathEntry("Without a prior-year applied amount, both undefined and zero fail the positive-amount guard; any supplied amount is unchanged."),
  [`${PAYMENTS}|enteredStateEstimatedPaymentEntries|const extensionCents = input.stateExtensionPaymentsCents?.[code] ?? 0;|input.stateExtensionPaymentsCents?.[code] ?? 0->input.stateExtensionPaymentsCents?.[code]#1`]: mathEntry("Without an extension payment, both undefined and zero fail the positive-amount guard; any supplied amount is unchanged."),
  [`${PAYMENTS}|unusedStateEstimatedPaymentWarnings|if (input.stateEstimatedPaymentsCents?.NC === undefined && (input.ncEstimatedPaymentsCents ?? 0) > 0 && !active.has("NC")) {|input.ncEstimatedPaymentsCents ?? 0->input.ncEstimatedPaymentsCents#1`]: mathEntry("An absent legacy amount cannot produce an unused-payment notice with or without the zero default because both undefined and zero fail the positive-amount guard."),
  [`${PAYMENTS}|stateOmittedFromPartYearWarnings|input.taxYear ?? 2025,|2025->2024#1`]: mathEntry("The only result consumed from taxParamsFor is includesSpouseWages, determined solely by filing status and the surviving-spouse flag, not tax year."),
  [`${PAYMENTS}|stateOmittedFromPartYearWarnings|input.taxYear ?? 2025,|2025->2026#1`]: mathEntry("The only result consumed from taxParamsFor is includesSpouseWages, determined solely by filing status and the surviving-spouse flag, not tax year."),
};
