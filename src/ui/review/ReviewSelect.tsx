import { useId } from "react";
import "./review-editors.css";

interface SelectOption {
  value: string;
  label: string;
}

export function SelectField({
  id,
  label,
  value,
  options,
  placeholder,
  error,
  testId,
  onChange,
}: {
  id?: string;
  label: string;
  value: string;
  options: readonly SelectOption[];
  placeholder?: string;
  error?: string | null | undefined;
  testId?: string;
  onChange: (value: string) => void;
}) {
  const baseId = useId();
  const inputId = id ?? `${baseId}-select`;
  const errorId = `${baseId}-error`;
  return (
    <label className="review-field" htmlFor={inputId}>
      <span className="review-label-row">
        <span className="review-label">{label}</span>
      </span>
      <select
        id={inputId}
        value={value}
        data-testid={testId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {placeholder !== undefined && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error && (
        <span id={errorId} className="field-error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

export function CheckboxField({
  id,
  label,
  checked,
  disabled,
  hint,
  testId,
  onChange,
}: {
  id?: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  hint?: string;
  testId?: string;
  onChange: (checked: boolean) => void;
}) {
  const baseId = useId();
  const hintId = `${baseId}-hint`;
  return (
    <label className="review-check" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        disabled={disabled}
        checked={checked}
        data-testid={testId}
        aria-describedby={hint ? hintId : undefined}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className="review-check-text">
        <span>{label}</span>
        {hint && (
          <span id={hintId} className="field-hint">
            {hint}
          </span>
        )}
      </span>
    </label>
  );
}

export function ChoiceGroup({
  id,
  legend,
  value,
  options,
  testId,
  onChange,
}: {
  id?: string;
  legend: string;
  value: string | undefined;
  options: readonly SelectOption[];
  testId?: string;
  onChange: (value: string) => void;
}) {
  const name = useId();
  return (
    <fieldset id={id} className="review-choice" tabIndex={-1} data-testid={testId}>
      <legend>{legend}</legend>
      <div className="review-choice-options">
        {options.map((option) => (
          <label key={option.value} className="review-check">
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
