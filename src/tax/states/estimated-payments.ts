import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { formatUsd, sumSafeCents } from "../core/money.js";
import { taxParamsFor } from "../core/params.js";
import type { TaxReturnInput } from "../core/schemas.js";
import { k1PtetScopeWarnings } from "./ptet-settlement.js";
import { type FilingStateCode, NO_INCOME_TAX_STATES } from "./registry.js";
import type { StateReturnLine } from "./types.js";

const COMBINED_ESTIMATED_PAYMENT_STATES: ReadonlySet<FilingStateCode> = new Set(["CA", "NY"]);
const SUPPORTED_PRIOR_AND_EXTENSION_STATES: ReadonlySet<string> = new Set(["CA", "NY", "VA"]);
const SUPPORTED_USE_TAX_MAP_STATES: ReadonlySet<string> = new Set(["VA"]);
const PURE_NO_INCOME_TAX_STATES: ReadonlySet<string> = new Set(NO_INCOME_TAX_STATES.filter((code) => code !== "NH" && code !== "WA"));
const DEDICATED_USE_TAX_FIELDS: Readonly<Partial<Record<string, string>>> = {
  CA: "caUseTaxCents",
  IL: "ilCredits.useTaxCents",
  NC: "ncUseTaxCents",
  NY: "nyLocalResidency.useTaxCents",
};

type StatePaymentInputs = Partial<
  Pick<
    TaxReturnInput,
    "ncEstimatedPaymentsCents" | "stateEstimatedPaymentsCents" | "statePriorYearAppliedCents" | "stateExtensionPaymentsCents"
  >
>;

interface StateEstimatedPaymentEntry {
  readonly key: string;
  readonly label: string;
  readonly source: string;
  readonly cents: number;
}

export function combinedExtraStatePaymentsCents(
  input: Partial<Pick<TaxReturnInput, "statePriorYearAppliedCents" | "stateExtensionPaymentsCents">>,
  code: FilingStateCode | "none",
): number {
  if (code === "none" || !COMBINED_ESTIMATED_PAYMENT_STATES.has(code)) return 0;
  return sumSafeCents([input.statePriorYearAppliedCents?.[code] ?? 0, input.stateExtensionPaymentsCents?.[code] ?? 0]);
}

export function enteredStateEstimatedPaymentEntries(
  input: StatePaymentInputs,
  code: FilingStateCode | "none",
): StateEstimatedPaymentEntry[] {
  if (code === "none") return [];
  const entries: StateEstimatedPaymentEntry[] = [];
  const explicit = input.stateEstimatedPaymentsCents?.[code];
  if (explicit === undefined && code === "NC") {
    const legacyCents = input.ncEstimatedPaymentsCents ?? 0;
    if (legacyCents > 0) {
      entries.push({
        key: "estimated",
        label: "State estimated payments entered",
        source: "input.ncEstimatedPaymentsCents",
        cents: legacyCents,
      });
    }
  } else {
    const cents = explicit ?? 0;
    if (cents > 0) {
      entries.push({ key: "estimated", label: "State estimated payments entered", source: "input.stateEstimatedPaymentsCents", cents });
    }
  }
  if (COMBINED_ESTIMATED_PAYMENT_STATES.has(code)) {
    const priorCents = input.statePriorYearAppliedCents?.[code] ?? 0;
    if (priorCents > 0) {
      entries.push({
        key: "prior-year-applied",
        label: "Prior-year state overpayment applied",
        source: "input.statePriorYearAppliedCents",
        cents: priorCents,
      });
    }
    const extensionCents = input.stateExtensionPaymentsCents?.[code] ?? 0;
    if (extensionCents > 0) {
      entries.push({
        key: "extension",
        label: "State extension payment entered",
        source: "input.stateExtensionPaymentsCents",
        cents: extensionCents,
      });
    }
  }
  return entries;
}

export function enteredStateEstimatedPayments(
  input: StatePaymentInputs,
  code: FilingStateCode | "none",
): { cents: number; source: string } {
  const entries = enteredStateEstimatedPaymentEntries(input, code);
  if (entries.length === 0) {
    const fallbackSource =
      code === "NC" && input.stateEstimatedPaymentsCents?.NC === undefined
        ? "input.ncEstimatedPaymentsCents"
        : "input.stateEstimatedPaymentsCents";
    return { cents: 0, source: fallbackSource };
  }
  return { cents: sumSafeCents(entries.map((entry) => entry.cents)), source: entries.map((entry) => entry.source).join(" + ") };
}

export function stateEstimatedPaymentsForState(input: StatePaymentInputs, code: FilingStateCode, { line }: Pick<LineMath, "line">): number {
  return line(enteredStateEstimatedPayments(input, code).cents);
}

export function stateEstimatedPaymentLine(code: FilingStateCode, amountCents: number, namedState?: string): StateReturnLine {
  if (code === "CA") return { line: "72", label: "California estimated tax and other payments", amountCents };
  if (code === "GA") return { line: "26", label: "Georgia estimated tax paid", amountCents };
  if (code === "NY") return { line: "75", label: "Estimated tax payments and amount paid with Form IT-370", amountCents };
  return { line: "est", label: `${namedState ?? "State"} estimated payments`, amountCents };
}

export function stateApportionedEstimatedLabel(code: FilingStateCode): string {
  if (code === "CA") return "CA estimated tax and other payments";
  if (code === "NY") return "NY estimated tax payments and amount paid with Form IT-370";
  return `${code} estimated payments`;
}

export function unusedStateEstimatedPaymentWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates" | "stateEstimatedPaymentsCents" | "ncEstimatedPaymentsCents">,
): EngineWarning[] {
  const active = activeStateCodes(input);
  const warnings: EngineWarning[] = Object.entries(input.stateEstimatedPaymentsCents ?? {})
    .filter(([code, cents]) => cents > 0 && !active.has(code))
    .map(([code]) => ({
      code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
      message: `State estimated payments for ${code} were not applied because ${code} is not part of this return.`,
    }));
  if (input.stateEstimatedPaymentsCents?.NC === undefined && (input.ncEstimatedPaymentsCents ?? 0) > 0 && !active.has("NC")) {
    warnings.push({
      code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
      message: "State estimated payments for NC were not applied because NC is not part of this return.",
    });
  }
  return warnings;
}

function unappliedPaymentAdjustmentMessage(
  field: "stateExtensionPaymentsCents" | "statePriorYearAppliedCents" | "stateUseTaxCents",
  code: string,
  cents: number,
  isActive: boolean,
): string {
  const amount = formatUsd(cents);
  if (!isActive) {
    return `${field}.${code} (${amount}) was not applied because ${code} is not part of this return. Add ${code} to state or partYearStates, or remove ${field}.${code} and account for it separately before filing.`;
  }
  if (field === "stateUseTaxCents") {
    const dedicated = DEDICATED_USE_TAX_FIELDS[code];
    if (dedicated) {
      return `${field}.${code} (${amount}) was not applied because stateUseTaxCents is only supported for VA. Move this amount to ${dedicated} and remove ${field}.${code} before filing.`;
    }
    return `${field}.${code} (${amount}) was not applied because stateUseTaxCents is only supported for VA. Remove ${field}.${code} and report or pay ${code} use tax separately before filing.`;
  }
  const kind = field === "stateExtensionPaymentsCents" ? "extension payments" : "prior-year overpayments";
  if (PURE_NO_INCOME_TAX_STATES.has(code)) {
    return `${field}.${code} (${amount}) was not applied because no ${code} individual income tax return is calculated. Remove ${field}.${code} and account for it directly with ${code} before filing.`;
  }
  return `${field}.${code} (${amount}) was not applied because ${kind} via ${field} are only modeled for CA, NY, and VA. If ${code} combines ${kind} with estimated payments on one line, move this amount into stateEstimatedPaymentsCents.${code}; otherwise remove ${field}.${code} and report it directly on your ${code} return before filing.`;
}

function activeStateCodes(input: Pick<TaxReturnInput, "state" | "partYearStates">): Set<string> {
  return new Set<string>(input.partYearStates ? input.partYearStates.map((entry) => entry.state) : [input.state]);
}

export function appliesPriorYearAndExtensionPayments(input: Pick<TaxReturnInput, "state" | "partYearStates">, code: string): boolean {
  return SUPPORTED_PRIOR_AND_EXTENSION_STATES.has(code) && activeStateCodes(input).has(code);
}

function unusedStatePaymentAdjustmentWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates"> &
    Partial<Pick<TaxReturnInput, "stateExtensionPaymentsCents" | "statePriorYearAppliedCents" | "stateUseTaxCents">>,
): EngineWarning[] {
  const active = activeStateCodes(input);
  const warnings: EngineWarning[] = [];
  const specs: ReadonlyArray<
    readonly [
      "stateExtensionPaymentsCents" | "statePriorYearAppliedCents" | "stateUseTaxCents",
      Partial<Record<string, number>> | undefined,
      ReadonlySet<string>,
    ]
  > = [
    ["stateExtensionPaymentsCents", input.stateExtensionPaymentsCents, SUPPORTED_PRIOR_AND_EXTENSION_STATES],
    ["statePriorYearAppliedCents", input.statePriorYearAppliedCents, SUPPORTED_PRIOR_AND_EXTENSION_STATES],
    ["stateUseTaxCents", input.stateUseTaxCents, SUPPORTED_USE_TAX_MAP_STATES],
  ];
  for (const [field, map, supported] of specs) {
    for (const [code, enteredCents] of Object.entries(map ?? {})) {
      const cents = enteredCents ?? 0;
      if (cents <= 0) continue;
      const isActive = active.has(code);
      if (isActive && supported.has(code)) continue;
      warnings.push({
        code: "STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED",
        message: unappliedPaymentAdjustmentMessage(field, code, cents, isActive),
        target: { section: "review-section-json-fields" },
      });
    }
  }
  return warnings;
}

function stateOmittedFromPartYearWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates" | "w2s"> &
    Partial<Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse">>,
): EngineWarning[] {
  const entries = input.partYearStates;
  if (!entries || input.state === "none" || entries.some((entry) => entry.state === input.state)) return [];
  const includesSpouse = taxParamsFor(
    input.taxYear ?? 2025,
    input.filingStatus ?? "mfj",
    input.qualifyingSurvivingSpouse === true,
  ).includesSpouseWages;
  const hasEvidence = input.w2s.some((w2) => (includesSpouse || w2.owner !== "spouse") && w2.state.trim().toUpperCase() === input.state);
  if (!hasEvidence) return [];
  return [
    {
      code: "STATE_NOT_IN_PART_YEAR_STATES",
      message: `state is ${input.state} and a W-2 reports ${input.state}, but partYearStates lists only ${entries.map((entry) => entry.state).join(", ")}. When partYearStates is set it replaces state, so no ${input.state} return is calculated. Add a ${input.state} entry to partYearStates (full_year, part_year, or nonresident) to include it.`,
      target: { section: "review-section-tech" },
    },
  ];
}

export function stateScopeWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates" | "stateEstimatedPaymentsCents" | "ncEstimatedPaymentsCents" | "w2s"> &
    Partial<
      Pick<
        TaxReturnInput,
        | "taxYear"
        | "filingStatus"
        | "qualifyingSurvivingSpouse"
        | "k1s"
        | "ptetNotElectedConfirmed"
        | "stateExtensionPaymentsCents"
        | "statePriorYearAppliedCents"
        | "stateUseTaxCents"
      >
    >,
): EngineWarning[] {
  return [
    ...unusedStateEstimatedPaymentWarnings(input),
    ...unusedStatePaymentAdjustmentWarnings(input),
    ...stateOmittedFromPartYearWarnings(input),
    ...k1PtetScopeWarnings(input),
  ];
}
