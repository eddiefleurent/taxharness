export type StatePaymentDrafts = Record<string, { paid: string; overpayment: string }>;

export function parseDollarAmountToCents(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,14}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, part = ""] = text.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}

export function evaluateStatePaymentDraft(code: string, paidRaw: string, overRaw: string) {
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

interface AmendStatePaymentsProps {
  stateCodes: readonly string[];
  values: StatePaymentDrafts;
  touched: Readonly<Record<string, boolean>>;
  submitted: boolean;
  onValueChange: (code: string, field: "paid" | "overpayment", value: string) => void;
  onBlur: (code: string) => void;
}

export function AmendStatePayments({ stateCodes, values, touched, submitted, onValueChange, onBlur }: AmendStatePaymentsProps) {
  if (stateCodes.length === 0) return null;
  return (
    <div className="amend-state-section" data-testid="amend-state-payments">
      {stateCodes.map((code) => {
        const entry = values[code] ?? { paid: "", overpayment: "" };
        const evaluation = evaluateStatePaymentDraft(code, entry.paid, entry.overpayment);
        const showError =
          evaluation.status === "invalid" ||
          evaluation.status === "incomplete" ||
          (evaluation.status === "empty" && (submitted || Boolean(touched[code])));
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
                  required
                  inputMode="decimal"
                  placeholder="0.00"
                  defaultValue=""
                  aria-invalid={showError || undefined}
                  aria-describedby={describedBy}
                  onChange={(event) => onValueChange(code, "paid", event.currentTarget.value)}
                  onBlur={() => onBlur(code)}
                />
              </label>
              <label className="amend-field">
                {code} · Prior state overpayment ($)
                <input
                  className="amend-money-input"
                  name={`state_overpayment_${code}`}
                  required
                  inputMode="decimal"
                  placeholder="0.00"
                  defaultValue=""
                  aria-invalid={showError || undefined}
                  aria-describedby={describedBy}
                  onChange={(event) => onValueChange(code, "overpayment", event.currentTarget.value)}
                  onBlur={() => onBlur(code)}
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
