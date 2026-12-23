import { useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { FORM_8615_SIBLINGS_ANCHOR } from "../shared/review-anchor-registry.js";
import { type SiblingAmounts, type SiblingField, setSiblingAmounts, siblingAmounts, siblingErrors } from "./advanced-edits.js";
import { type MoneySpec, ResultLine } from "./EditorKit.js";
import { MoneyInput } from "./ReviewInputs.js";

type Form8615Draft = NonNullable<TaxReturnInputDraft["form8615"]>;

interface KiddieSiblingProps {
  input: TaxReturnInputDraft;
  form: Form8615Draft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
}

const FIELDS: MoneySpec<SiblingField> = [
  ["otherChildrenNetUnearnedIncomeCents", "Net unearned income of the parent's other children (line 7)"],
  ["qualifiedDividendsCents", "Part of line 7 that is qualified dividends"],
  ["netCapitalGainCents", "Part of line 7 that is net capital gain"],
  ["rate28GainCents", "28% rate gain in that net capital gain"],
  ["unrecapturedSection1250GainCents", "Unrecaptured section 1250 gain in that net capital gain"],
];

export function KiddieSiblingFields({ input, form, result, onChange }: KiddieSiblingProps) {
  const [held, setHeld] = useState<{ form: Form8615Draft; amounts: SiblingAmounts } | null>(null);
  const waiting = held?.form === form;
  const amounts = waiting ? held.amounts : siblingAmounts(form);
  const errors = siblingErrors(amounts);

  function set(field: SiblingField, cents: number | undefined) {
    const next = { ...amounts, [field]: cents };
    const applied = setSiblingAmounts(input, next);
    setHeld(applied ? null : { form, amounts: next });
    if (applied) onChange(applied);
  }

  return (
    <fieldset id={FORM_8615_SIBLINGS_ANCHOR} className="editor-group" tabIndex={-1} data-testid="advanced-siblings">
      <legend>Other children on Form 8615</legend>
      <p className="field-hint">When line 7 has an amount, fill in all four parts below it. Enter 0 for a part they had none of.</p>
      <div className="editor-grid">
        {FIELDS.map(([field, label]) => (
          <MoneyInput
            key={field}
            id={`advanced-siblings-${field}`}
            label={label}
            optional
            placeholder="Not entered"
            value={amounts[field]}
            error={errors[field]}
            onChange={(cents) => set(field, cents)}
          />
        ))}
      </div>
      <p role="status" className="field-hint" data-testid="advanced-siblings-status">
        {waiting ? "These changes are not on the return yet. Fill in all four parts so that they add up." : ""}
      </p>
      <ResultLine
        label="Child's tax (Form 8615 line 18)"
        cents={result?.federal.form8615?.line18FinalTaxCents}
        testId="advanced-result-8615"
      />
    </fieldset>
  );
}
