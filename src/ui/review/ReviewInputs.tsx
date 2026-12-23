import { type ReactNode, useEffect, useRef, useState } from "react";
import { REVIEW_INPUT_DEBOUNCE_MS, useDebouncedCommit } from "../draft/use-debounced-commit.js";
import { FieldHelpPopover, FieldHelpTrigger } from "../shared/FieldHelp.js";
import { normalizeBox15State } from "./review-edits.js";
import { describedByIds, useFieldA11y } from "./review-field-a11y.js";
import { formatMoneyDraft, parseMoneyDraft, parseOptionalAge } from "./review-input-parsers.js";

export { parseMoneyDraft, REVIEW_INPUT_DEBOUNCE_MS };

type AnchorProps = { id?: string };

function ReviewField({
  label,
  help,
  a11y,
  invalid,
  error,
  testId,
  children,
}: {
  label: string;
  help?: string;
  a11y: ReturnType<typeof useFieldA11y>;
  invalid: boolean;
  error: string;
  testId?: string;
  children: ReactNode;
}) {
  const { errorId, helpId, inputId, labelId, fieldHelp } = a11y;
  return (
    <label className="review-field" htmlFor={inputId} data-testid={testId}>
      <span className="review-label-row">
        <span className="review-label" id={labelId}>
          {label}
        </span>
        {help && (
          <FieldHelpTrigger
            label={label}
            helpId={helpId}
            open={fieldHelp.open}
            triggerRef={fieldHelp.triggerRef}
            onToggle={fieldHelp.toggle}
          />
        )}
      </span>
      {children}
      {fieldHelp.open && help && <FieldHelpPopover helpId={helpId} help={help} popoverRef={fieldHelp.popoverRef} />}
      {invalid && (
        <span id={errorId} className="field-error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

export function MoneyInput({
  id,
  label,
  value,
  signed,
  optional,
  placeholder,
  help,
  error,
  onChange,
}: AnchorProps & {
  label: string;
  value: unknown;
  signed?: boolean;
  optional?: boolean;
  placeholder?: string;
  help?: string;
  error?: string | undefined;
  onChange: (value: number | undefined) => void;
}) {
  const formatted = formatMoneyDraft(value);
  const [draft, setDraft] = useState(formatted);
  const [unreadable, setUnreadable] = useState(false);
  const invalid = unreadable || error !== undefined;
  const message = unreadable ? "Enter a valid amount with at most two decimal places." : (error ?? "");
  const prevValue = useRef(value);
  const commit = useDebouncedCommit(onChange);
  const a11y = useFieldA11y(help, id);
  const { errorId, helpId, inputId, labelId, fieldHelp } = a11y;

  useEffect(() => {
    if (Object.is(prevValue.current, value)) return;
    prevValue.current = value;
    commit.cancel();
    const current = parseMoneyDraft(draft, { signed, optional });
    if (current.ok && Object.is(current.value, value)) return;
    setDraft(formatted);
    setUnreadable(false);
  }, [value, formatted, draft, signed, optional, commit.cancel]);

  function update(text: string) {
    setDraft(text);
    const parsed = parseMoneyDraft(text, { signed, optional });
    if (!parsed.ok) {
      commit.cancel();
      setUnreadable(true);
      return;
    }
    setUnreadable(false);
    commit.schedule(parsed.value);
  }

  return (
    <ReviewField label={label} help={help} a11y={a11y} invalid={invalid} error={message}>
      <span className="money-input">
        <span className="money-prefix" aria-hidden="true">
          $
        </span>
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          value={draft}
          placeholder={placeholder ?? (optional ? "None" : "0.00")}
          aria-labelledby={labelId}
          aria-invalid={invalid}
          aria-describedby={describedByIds(invalid, errorId, fieldHelp.open, helpId)}
          onChange={(e) => update(e.target.value)}
          {...commit.inputProps}
        />
      </span>
    </ReviewField>
  );
}

export function CountInput({
  id,
  label,
  value,
  max = 99,
  help,
  onChange,
}: AnchorProps & { label: string; value: unknown; max?: number; help?: string; onChange: (value: number) => void }) {
  const formatted = typeof value === "number" ? String(value) : "0";
  const [draft, setDraft] = useState(formatted);
  const [invalid, setInvalid] = useState(false);
  const prevValue = useRef(value);
  const commit = useDebouncedCommit(onChange);
  const a11y = useFieldA11y(help, id);
  const { errorId, helpId, inputId, labelId, fieldHelp } = a11y;

  useEffect(() => {
    if (Object.is(prevValue.current, value)) return;
    prevValue.current = value;
    commit.cancel();
    if (/^\d+$/.test(draft) && Number(draft) === value) return;
    setDraft(formatted);
    setInvalid(false);
  }, [value, formatted, draft, commit.cancel]);

  function update(text: string) {
    setDraft(text);
    if (!/^\d+$/.test(text)) {
      commit.cancel();
      setInvalid(true);
      return;
    }
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) {
      commit.cancel();
      setInvalid(true);
      return;
    }
    setInvalid(false);
    commit.schedule(parsed);
  }

  return (
    <ReviewField label={label} help={help} a11y={a11y} invalid={invalid} error={`Enter a whole number from 0 to ${max}.`}>
      <input
        id={inputId}
        type="text"
        inputMode="numeric"
        value={draft}
        placeholder="0"
        aria-labelledby={labelId}
        aria-invalid={invalid}
        aria-describedby={describedByIds(invalid, errorId, fieldHelp.open, helpId)}
        onChange={(e) => update(e.target.value)}
        {...commit.inputProps}
      />
    </ReviewField>
  );
}

export function TextInput({
  id,
  label,
  value,
  help,
  optional,
  validate,
  error,
  sameValue,
  onChange,
}: AnchorProps & {
  label: string;
  value: unknown;
  help?: string;
  optional?: boolean;
  validate?: (text: string) => boolean;
  error?: string;
  sameValue?: (draft: string) => boolean;
  onChange: (value: string) => void;
}) {
  const normalized = typeof value === "string" ? value : "";
  const [draft, setDraft] = useState(normalized);
  const [invalid, setInvalid] = useState(false);
  const prevValue = useRef(value);
  const commit = useDebouncedCommit(onChange);
  const a11y = useFieldA11y(help, id);
  const { errorId, helpId, inputId, labelId, fieldHelp } = a11y;

  useEffect(() => {
    if (Object.is(prevValue.current, value)) return;
    prevValue.current = value;
    commit.cancel();
    if (draft === normalized || sameValue?.(draft)) return;
    setDraft(normalized);
    setInvalid(false);
  }, [value, normalized, draft, commit.cancel, sameValue]);

  function update(text: string) {
    setDraft(text);
    const empty = text.trim().length === 0;
    if ((empty && !optional) || (!empty && validate && !validate(text))) {
      commit.cancel();
      setInvalid(true);
      return;
    }
    setInvalid(false);
    commit.schedule(empty ? "" : text);
  }

  return (
    <ReviewField
      label={label}
      help={help}
      a11y={a11y}
      invalid={invalid}
      error={draft.trim() ? (error ?? "Enter a value.") : "Enter a value."}
    >
      <input
        id={inputId}
        type="text"
        value={draft}
        aria-labelledby={labelId}
        aria-invalid={invalid}
        aria-describedby={describedByIds(invalid, errorId, fieldHelp.open, helpId)}
        onChange={(e) => update(e.target.value)}
        {...commit.inputProps}
      />
    </ReviewField>
  );
}

export function StateCodeInput({
  id,
  label,
  value,
  help,
  onChange,
}: AnchorProps & { label: string; value: unknown; help?: string; onChange: (value: string) => void }) {
  const normalized = typeof value === "string" ? value : "";
  const [draft, setDraft] = useState(normalized);
  const [invalid, setInvalid] = useState(false);
  const prevValue = useRef(value);
  const commit = useDebouncedCommit(onChange);
  const a11y = useFieldA11y(help, id);
  const { errorId, helpId, inputId, labelId, fieldHelp } = a11y;

  useEffect(() => {
    if (Object.is(prevValue.current, value)) return;
    prevValue.current = value;
    commit.cancel();
    if (normalizeBox15State(draft) === normalized) return;
    setDraft(normalized);
    setInvalid(false);
  }, [value, normalized, draft, commit.cancel]);

  function update(text: string) {
    setDraft(text.toUpperCase());
    const code = normalizeBox15State(text);
    if (code === null) {
      commit.cancel();
      setInvalid(true);
      return;
    }
    setInvalid(false);
    commit.schedule(code);
  }

  return (
    <ReviewField label={label} help={help} a11y={a11y} invalid={invalid} error="Enter a 2-letter state code, or leave blank.">
      <input
        id={inputId}
        type="text"
        value={draft}
        maxLength={3}
        placeholder="None"
        autoCapitalize="characters"
        aria-labelledby={labelId}
        aria-invalid={invalid}
        aria-describedby={describedByIds(invalid, errorId, fieldHelp.open, helpId)}
        onChange={(e) => update(e.target.value)}
        {...commit.inputProps}
      />
    </ReviewField>
  );
}

export function OptionalAgeInput({
  label,
  value,
  testId,
  help,
  onChange,
}: {
  label: string;
  value: number | undefined;
  testId?: string;
  help?: string;
  onChange: (age: number | undefined) => void;
}) {
  const formatted = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(formatted);
  const [invalid, setInvalid] = useState(false);
  const prevValue = useRef(value);
  const commit = useDebouncedCommit(onChange);
  const a11y = useFieldA11y(help);
  const { errorId, helpId, inputId, labelId, fieldHelp } = a11y;

  useEffect(() => {
    if (Object.is(prevValue.current, value)) return;
    prevValue.current = value;
    commit.cancel();
    const current = parseOptionalAge(draft);
    if (current.ok && Object.is(current.value, value)) return;
    setDraft(formatted);
    setInvalid(false);
  }, [value, formatted, draft, commit.cancel]);

  function update(text: string) {
    setDraft(text);
    const parsed = parseOptionalAge(text);
    if (!parsed.ok) {
      commit.cancel();
      setInvalid(true);
      return;
    }
    setInvalid(false);
    commit.schedule(parsed.value);
  }

  return (
    <ReviewField
      label={label}
      help={help}
      a11y={a11y}
      invalid={invalid}
      error="Enter a whole number from 0 to 130, or leave blank."
      testId={testId}
    >
      <input
        type="text"
        inputMode="numeric"
        placeholder="Optional"
        value={draft}
        id={inputId}
        aria-labelledby={labelId}
        aria-invalid={invalid}
        aria-describedby={describedByIds(invalid, errorId, fieldHelp.open, helpId)}
        onChange={(event) => update(event.target.value)}
        {...commit.inputProps}
      />
    </ReviewField>
  );
}
