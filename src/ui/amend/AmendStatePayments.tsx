import { parseReturnJson } from "../../security/json-guard.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { CALCULATED_STATES } from "../../tax/states/registry.js";
import type { FiledArchive } from "./filed-archive.js";

export type StatePaymentDrafts = Record<string, { paid: string; overpayment: string }>;

const POTENTIAL_CALCULATED_STATES: ReadonlySet<string> = new Set([...CALCULATED_STATES, "NH", "WA"]);

interface StateLike {
  code: string;
  status: string;
}

function calculatedStateCodesFromStates(states: readonly StateLike[]): string[] {
  return states.filter((s) => s.status === "calculated" && s.code !== "none").map((s) => s.code);
}

function parseBaselineStateCodes(rawJson: string): string[] {
  const trimmed = rawJson.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = parseReturnJson(trimmed);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const codes = new Set<string>();
  const partYearStates = "partYearStates" in parsed ? parsed.partYearStates : undefined;
  const state = "state" in parsed ? parsed.state : undefined;
  if (Array.isArray(partYearStates)) {
    for (const entry of partYearStates) {
      if (typeof entry !== "object" || entry === null || !("state" in entry)) continue;
      const code = entry.state;
      if (typeof code === "string" && POTENTIAL_CALCULATED_STATES.has(code)) codes.add(code);
    }
  } else if (typeof state === "string" && POTENTIAL_CALCULATED_STATES.has(state)) {
    codes.add(state);
  }
  return [...codes];
}

function amendmentPaymentStateCodes(args: {
  correctedCodes: readonly string[];
  baselineCodes: readonly string[];
  requiredCodes?: readonly string[];
}): string[] {
  return [...new Set([...args.correctedCodes, ...args.baselineCodes, ...(args.requiredCodes ?? [])])];
}

export function resolveAmendStateCodes(args: {
  result: TaxCalculationResult;
  archive: FiledArchive | null;
  adjusted: boolean;
  originalRaw: string;
  latestRaw: string;
  requiredCodes: readonly string[];
}): string[] {
  const correctedCodes = calculatedStateCodesFromStates(args.result.stateReturns?.length ? args.result.stateReturns : [args.result.state]);
  const baselineCodes = args.adjusted
    ? parseBaselineStateCodes(args.latestRaw)
    : args.archive
      ? calculatedStateCodesFromStates(args.archive.body.values.states)
      : parseBaselineStateCodes(args.originalRaw);
  return amendmentPaymentStateCodes({ correctedCodes, baselineCodes, requiredCodes: args.requiredCodes });
}

export function readStatePaymentDraftsFromForm(formData: FormData, stateCodes: readonly string[]) {
  const statePayments: Record<string, { paidCents: number; overpaymentCents: number }> = {};
  const submittedDrafts: StatePaymentDrafts = {};
  let hasInvalid = false;
  for (const code of stateCodes) {
    const paidRaw = String(formData.get(`state_paid_${code}`) ?? "").trim();
    const overRaw = String(formData.get(`state_overpayment_${code}`) ?? "").trim();
    submittedDrafts[code] = { paid: paidRaw, overpayment: overRaw };
    const evaluation = evaluateStatePaymentDraft(code, paidRaw, overRaw);
    if (evaluation.status === "invalid" || evaluation.status === "incomplete") {
      hasInvalid = true;
    } else if (evaluation.status === "valid") {
      statePayments[code] = { paidCents: evaluation.paidCents, overpaymentCents: evaluation.overpaymentCents };
    }
  }
  return { statePayments, submittedDrafts, hasInvalid };
}

export function unresolvedMissingStateCodes(missingStates: readonly string[], drafts: StatePaymentDrafts): string[] {
  return missingStates.filter((code) => {
    const entry = drafts[code];
    return !entry || evaluateStatePaymentDraft(code, entry.paid, entry.overpayment).status !== "valid";
  });
}

function parseDollarAmountToCents(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,14}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, part = ""] = text.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}

export function parseRequiredDollarsToCents(raw: string): number {
  const cents = parseDollarAmountToCents(raw);
  if (cents === null) throw new Error("Invalid amount");
  return cents;
}

function evaluateStatePaymentDraft(code: string, paidRaw: string, overRaw: string) {
  const paidTrimmed = paidRaw.trim();
  const overTrimmed = overRaw.trim();
  const paidBlank = paidTrimmed.length === 0;
  const overBlank = overTrimmed.length === 0;
  if (paidBlank && overBlank) {
    return {
      status: "empty" as const,
      error: `Enter both prior ${code} tax paid and prior ${code} overpayment (enter 0.00 if none).`,
      isExplicitZero: false,
    };
  }
  if (paidBlank || overBlank) {
    return {
      status: "incomplete" as const,
      error: `Enter both prior ${code} tax paid and prior ${code} overpayment (enter 0.00 if none).`,
      isExplicitZero: false,
    };
  }
  const paidCents = parseDollarAmountToCents(paidTrimmed);
  const overpaymentCents = parseDollarAmountToCents(overTrimmed);
  if (paidCents === null || overpaymentCents === null) {
    return {
      status: "invalid" as const,
      error: `Enter valid non-negative dollar amounts for ${code} (for example, 0.00 or 250.00).`,
      isExplicitZero: false,
    };
  }
  return { status: "valid" as const, paidCents, overpaymentCents, error: null, isExplicitZero: paidCents === 0 && overpaymentCents === 0 };
}

export function MissingStatePaymentsAlert({ missingStates }: { missingStates: readonly string[] }) {
  if (missingStates.length === 0) return null;
  return (
    <p className="amend-alert" role="alert" data-testid="amend-missing-state-payments">
      Prior state payment history is required for {missingStates.join(", ")} (including states dropped from the corrected return with prior
      tax or refund). Enter both prior tax paid and prior overpayment above (enter 0.00 if none).
    </p>
  );
}

interface AmendStatePaymentsProps {
  stateCodes: readonly string[];
  values: StatePaymentDrafts;
  requiredCodes: readonly string[];
  onValueChange: (code: string, field: "paid" | "overpayment", value: string) => void;
}

export function AmendStatePayments({ stateCodes, values, requiredCodes, onValueChange }: AmendStatePaymentsProps) {
  if (stateCodes.length === 0) return null;
  return (
    <div className="amend-state-section" data-testid="amend-state-payments">
      {stateCodes.map((code) => {
        const entry = values[code] ?? { paid: "", overpayment: "" };
        const evaluation = evaluateStatePaymentDraft(code, entry.paid, entry.overpayment);
        const showError =
          evaluation.status === "invalid" ||
          evaluation.status === "incomplete" ||
          (evaluation.status === "empty" && requiredCodes.includes(code));
        const slug = code.toLowerCase();
        const feedbackId = `state-payment-feedback-${slug}`;
        const describedBy = showError || evaluation.isExplicitZero ? feedbackId : undefined;
        return (
          <div key={code} className="amend-state-card" data-testid={`amend-state-payments-${slug}`}>
            <div className="amend-state-grid">
              <label className="amend-field">
                {code} · Prior state tax paid ($)
                <input
                  className="amend-money-input"
                  name={`state_paid_${code}`}
                  aria-required={requiredCodes.includes(code) || undefined}
                  inputMode="decimal"
                  placeholder="0.00"
                  defaultValue=""
                  aria-invalid={showError || undefined}
                  aria-describedby={describedBy}
                  onChange={(event) => onValueChange(code, "paid", event.currentTarget.value)}
                />
              </label>
              <label className="amend-field">
                {code} · Prior state overpayment ($)
                <input
                  className="amend-money-input"
                  name={`state_overpayment_${code}`}
                  aria-required={requiredCodes.includes(code) || undefined}
                  inputMode="decimal"
                  placeholder="0.00"
                  defaultValue=""
                  aria-invalid={showError || undefined}
                  aria-describedby={describedBy}
                  onChange={(event) => onValueChange(code, "overpayment", event.currentTarget.value)}
                />
              </label>
            </div>
            {showError && evaluation.error && (
              <p className="amend-field-error" id={feedbackId} role="alert" data-testid={`state-payment-error-${slug}`}>
                {evaluation.error}
              </p>
            )}
            {evaluation.isExplicitZero && (
              <p className="amend-state-zero-cue" id={feedbackId} role="status" data-testid={`state-zero-confirm-${slug}`}>
                Confirming $0.00 prior {code} tax paid and $0.00 prior {code} overpayment. Verify this matches your filed {code} return.
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
