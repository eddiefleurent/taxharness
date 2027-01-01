import { z } from "zod";
import { federalTaxTableMidpointCents } from "./brackets.js";
import { roundToWholeDollarsCents, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import { type TaxReturnInput, type TaxYear, TaxYearSchema } from "./core/schemas.js";
import { type FiledValues, freezeValues, lines } from "./filed-values.js";
import { type AmendmentDependents, computeDependents } from "./form-1040x-dependents.js";

export { hasSchedule1ADeductions } from "./filed-values.js";
export type {
  AmendmentDependentLine30Flags,
  AmendmentDependentRow,
  AmendmentDependents,
} from "./form-1040x-dependents.js";

import { individualBreakAmounts } from "./individual-breaks.js";
import type { Federal1040Result, TaxCalculationResult } from "./results.js";
import { AuditInputSchema } from "./second-opinion.js";

const cash = z.int().min(0).max(9_000_000_000_000_000);
const StatePaymentSchema = z.strictObject({ paidCents: cash, overpaymentCents: cash });
export const AmendmentSchema = z.strictObject({
  original: AuditInputSchema,
  previouslyAdjusted: z.boolean(),
  adjusted: AuditInputSchema.optional(),
  paidCents: cash,
  overpaymentCents: cash,
  statePayments: z.record(z.string().regex(/^[A-Z]{2}$/), StatePaymentSchema).optional(),
  reason: z.enum(["income", "deductions", "credits", "payments", "other"]),
  confirmed: z.literal(true),
});
export type AmendmentRow = { line: string; originalCents: number; changeCents: number; correctedCents: number };
export type StateAmendmentRow = { line: string; label: string; originalCents: number; changeCents: number; correctedCents: number };
export interface StateAmendmentSettlement {
  correctedTaxCents: number;
  correctedPaymentsCents: number;
  priorPaidCents: number;
  priorOverpaymentCents: number;
  netPaymentsCents: number;
  additionalOwedCents: number;
  additionalRefundCents: number;
}
export interface StateAmendmentReport {
  code: string;
  residency: "full_year" | "part_year" | "nonresident";
  changeKind?: "modified" | "added" | "removed";
  changed: boolean;
  taxChangeCents: number | null;
  netChangeCents: number | null;
  rows: StateAmendmentRow[];
  settlement: StateAmendmentSettlement | null;
  missingPaymentHistory?: boolean;
}
export interface AmendmentRefundableCredits {
  schedule8812: boolean;
  form2439: boolean;
  form4136: boolean;
  form8863: boolean;
  form8885: boolean;
  form8962: boolean;
  other?: string;
}
export interface AmendmentReport {
  taxYear: TaxYear;
  filingStatus: TaxReturnInput["filingStatus"];
  qualifyingSurvivingSpouse: boolean;
  roundingMode: TaxReturnInput["roundingMode"];
  taxMethod: string;
  refundableCredits: AmendmentRefundableCredits;
  dependents: AmendmentDependents;
  rows: AmendmentRow[];
  settlement: Record<string, number>;
  explanation: string;
  states: StateAmendmentReport[];
  warnings: string[];
  draft: true;
}

function balances(a: FiledValues["lines"], c: FiledValues["lines"]) {
  const taxableInputsChanged = a["1"] !== c["1"] || a["2"] !== c["2"] || a["4a"] !== c["4a"] || a["4b"] !== c["4b"];
  if (taxableInputsChanged && a["5"] === 0 && c["5"] > 0) a["5"] = sumSafeCents([a["3"], -a["4a"], -a["4b"]]);
  return lines.map((line) => ({ line, originalCents: a[line], changeCents: sumSafeCents([c[line], -a[line]]), correctedCents: c[line] }));
}

type StateLineItem = { line: string; label: string; amountCents: number };
function indexStateLines(items: readonly StateLineItem[], order?: string[]) {
  const counts = new Map<string, number>();
  const map = new Map<string, StateLineItem>();
  for (const item of items) {
    const base = `${item.line}::${item.label}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const key = `${base}#${seen}`;
    map.set(key, item);
    if (order && !order.includes(key)) order.push(key);
  }
  return map;
}
function diffStateLines(beforeLines: readonly StateLineItem[], afterLines: readonly StateLineItem[]): StateAmendmentRow[] {
  const orderedKeys: string[] = [];
  const beforeMap = indexStateLines(beforeLines, orderedKeys);
  const afterMap = indexStateLines(afterLines, orderedKeys);
  return orderedKeys.map((key) => {
    const prev = beforeMap.get(key);
    const next = afterMap.get(key);
    const originalCents = prev?.amountCents ?? 0;
    const correctedCents = next?.amountCents ?? 0;
    return {
      line: next?.line ?? prev?.line ?? "",
      label: next?.label ?? prev?.label ?? "",
      originalCents,
      changeCents: sumSafeCents([correctedCents, -originalCents]),
      correctedCents,
    };
  });
}
function stateChanges(
  baseline: TaxReturnInput,
  corrected: TaxReturnInput,
  before: FiledValues,
  after: FiledValues,
  statePayments?: Record<string, { paidCents: number; overpaymentCents: number }>,
): { states: StateAmendmentReport[]; warnings: string[] } {
  const a = new Map(before.states.map((s) => [s.code, s]));
  const c = new Map(after.states.map((s) => [s.code, s]));
  const warnings: string[] = [];
  const states = Array.from(new Set([...a.keys(), ...c.keys()]), (code) => {
    const old = a.get(code);
    const next = c.get(code);
    const correctedResidency = corrected.partYearStates?.find((i) => i.state === code)?.residency ?? "full_year";
    const priorResidency = baseline.partYearStates?.find((i) => i.state === code)?.residency ?? "full_year";
    const oldCalculated = old?.status === "calculated";
    const nextCalculated = next?.status === "calculated";
    if (!oldCalculated && !nextCalculated) {
      const changed = old?.status !== next?.status || priorResidency !== correctedResidency;
      return {
        code,
        residency: correctedResidency,
        changed,
        taxChangeCents: null,
        netChangeCents: null,
        rows: [],
        settlement: null,
        missingPaymentHistory: false,
      };
    }
    const changeKind: "modified" | "added" | "removed" = !oldCalculated ? "added" : !nextCalculated ? "removed" : "modified";
    const residency = changeKind === "removed" ? priorResidency : correctedResidency;
    const oldTax = oldCalculated ? old.totalTaxCents : 0;
    const oldRefund = oldCalculated ? old.refundCents : 0;
    const oldOwed = oldCalculated ? old.amountOwedCents : 0;
    const nextTax = nextCalculated ? next.totalTaxCents : 0;
    const nextRefund = nextCalculated ? next.refundCents : 0;
    const nextOwed = nextCalculated ? next.amountOwedCents : 0;
    const rows = diffStateLines(oldCalculated ? old.lines : [], nextCalculated ? next.lines : []);
    const taxChangeCents = sumSafeCents([nextTax, -oldTax]);
    const netChangeCents = sumSafeCents([nextRefund, -nextOwed, -oldRefund, oldOwed]);
    const hasStatePaymentEntry = statePayments !== undefined && Object.hasOwn(statePayments, code);
    const priorPaidCents = roundForSettlement(statePayments?.[code]?.paidCents ?? 0, corrected.roundingMode);
    const priorOverpaymentCents = roundForSettlement(statePayments?.[code]?.overpaymentCents ?? 0, corrected.roundingMode);
    const correctedPaymentsCents = sumSafeCents([nextTax, nextRefund, -nextOwed]);
    const netPaymentsCents = sumSafeCents([correctedPaymentsCents, priorPaidCents, -priorOverpaymentCents]);
    const net = sumSafeCents([netPaymentsCents, -nextTax]);
    const changed =
      changeKind !== "modified" ||
      taxChangeCents !== 0 ||
      netChangeCents !== 0 ||
      priorResidency !== residency ||
      rows.some((r) => r.changeCents !== 0);
    const hasTaxOrRefund = oldTax !== 0 || nextTax !== 0 || oldRefund !== 0 || nextRefund !== 0 || oldOwed !== 0 || nextOwed !== 0;
    const missingPaymentHistory = changeKind !== "added" && changed && hasTaxOrRefund && !hasStatePaymentEntry;
    if (missingPaymentHistory) {
      warnings.push(
        `Missing amendment.statePayments.${code}: ${code} state settlement assumes $0 previously paid and $0 previously refunded. Provide amendment.statePayments.${code} = { paidCents, overpaymentCents } to match the original ${code} filing.`,
      );
    }
    if (changeKind === "added") {
      warnings.push(
        `State ${code} was newly added on the amended return. File an original ${code} state return separately from federal Form 1040-X.`,
      );
    }
    if (changeKind === "removed") {
      warnings.push(
        `State ${code} was removed from the amended return. File a zeroed ${code} amended return or withdrawal request separately from federal Form 1040-X if a prior ${code} return was submitted.`,
      );
    }
    const settlement: StateAmendmentSettlement = {
      correctedTaxCents: nextTax,
      correctedPaymentsCents,
      priorPaidCents,
      priorOverpaymentCents,
      netPaymentsCents,
      additionalOwedCents: Math.max(0, -net),
      additionalRefundCents: Math.max(0, net),
    };
    return { code, residency, changeKind, changed, taxChangeCents, netChangeCents, rows, settlement, missingPaymentHistory };
  });
  return { states, warnings };
}

function computeTaxMethod(f: Federal1040Result): string {
  const methods: string[] = [];
  if (f.taxableIncomeCents > 0 || f.incomeTaxCents > 0) {
    if (f.form8615?.applies && !f.form8615.parentInfoMissing) {
      methods.push("Form 8615");
    } else if (f.scheduleJ?.applied === true) {
      methods.push("Schedule J");
    } else if (f.taxEvaluatedPreferentialWorksheet ?? f.preferentialTaxCents > 0) {
      methods.push(
        (f.scheduleD.rate28GainCents ?? 0) > 0 || (f.scheduleD.unrecapturedSection1250GainCents ?? 0) > 0
          ? "Schedule D Tax Worksheet"
          : "QDCGTW",
      );
    } else if (federalTaxTableMidpointCents(f.taxableIncomeCents, f.roundingMode) !== undefined) {
      methods.push("Tax Table");
    } else {
      methods.push("Tax Computation Worksheet");
    }
  }
  if (f.amtCents > 0) methods.push("Form 6251");
  if (f.excessAptcRepaymentCents > 0) methods.push("Form 8962");
  return methods.join(", ");
}

function computeRefundableCredits(before: FiledValues, after: Federal1040Result): AmendmentRefundableCredits {
  const beforeAdoption = before.adoption;
  const afterAdoption = individualBreakAmounts(after.individualBreaks).adoptionRefundableCreditCents;
  const otherSources = [
    beforeAdoption > 0 || afterAdoption > 0 ? "Form 8839" : "",
    (before.irc1341CreditCents ?? 0) > 0 || (after.irc1341?.schedule3Line13zCreditCents ?? 0) > 0 ? "IRC 1341" : "",
  ].filter(Boolean);
  return {
    schedule8812: before.additionalChildTaxCreditCents > 0 || after.additionalChildTaxCreditCents > 0,
    form2439: false,
    form4136: false,
    form8863: before.educationRefundableCreditCents > 0 || after.educationRefundableCreditCents > 0,
    form8885: false,
    form8962: before.netPremiumTaxCreditCents > 0 || after.netPremiumTaxCreditCents > 0,
    ...(otherSources.length > 0 ? { other: otherSources.join(", ") } : {}),
  };
}

export function amendmentInputs(corrected: TaxReturnInput, raw: unknown) {
  const args = AmendmentSchema.parse(raw);
  if (args.previouslyAdjusted !== Boolean(args.adjusted)) throw new Error("Verify the latest amended or adjusted return.");
  const baseline = args.adjusted ?? args.original;
  const correctedQss = Boolean(corrected.qualifyingSurvivingSpouse);
  if (
    !TaxYearSchema.safeParse(corrected.taxYear).success ||
    [baseline, args.original, corrected].some(
      (i) =>
        i.taxYear !== corrected.taxYear ||
        !Object.is(i.filingStatus, corrected.filingStatus) ||
        Boolean(i.qualifyingSurvivingSpouse) !== correctedQss ||
        i.roundingMode !== corrected.roundingMode,
    )
  )
    throw new Error("Use the same tax year, filing status and rounding mode.");
  return { baseline, args };
}

function roundForSettlement(cents: number, roundingMode: TaxReturnInput["roundingMode"]): number {
  return roundingMode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents;
}

export function calculateAmendment(
  input: TaxReturnInput,
  raw: unknown,
  calculate: (i: TaxReturnInput) => TaxCalculationResult,
  filed?: FiledValues,
): AmendmentReport {
  const { baseline, args } = amendmentInputs(input, raw);
  const before = filed && !args.previouslyAdjusted ? filed : freezeValues(calculate(baseline)),
    after = calculate(input);
  const current = freezeValues(after);
  const rows = balances({ ...before.lines }, current.lines);
  const changed = rows.filter((row) => row.changeCents !== 0).map((row) => row.line);
  const paidCents = roundForSettlement(args.paidCents, input.roundingMode);
  const overpaymentCents = roundForSettlement(args.overpaymentCents, input.roundingMode);
  const totalTaxCents = roundForSettlement(current.lines["11"], input.roundingMode);
  const seventeen = sumSafeCents([
    roundForSettlement(current.lines["12"], input.roundingMode),
    roundForSettlement(current.lines["13"], input.roundingMode),
    roundForSettlement(current.lines["14"], input.roundingMode),
    roundForSettlement(current.lines["15"], input.roundingMode),
    paidCents,
  ]);
  const nineteen = sumSafeCents([seventeen, -overpaymentCents]);
  const net = sumSafeCents([nineteen, -totalTaxCents]);
  const basis = args.previouslyAdjusted ? "previously adjusted return" : "original return";
  const description = changed.length ? `Changed lines: ${changed.join(", ")}.` : "No net change to lines 1 through 15.";
  const stateDiff = stateChanges(baseline, input, before, current, args.statePayments);
  return {
    taxYear: input.taxYear,
    filingStatus: input.filingStatus,
    qualifyingSurvivingSpouse: taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true)
      .isQualifyingSurvivingSpouse,
    roundingMode: input.roundingMode,
    taxMethod: computeTaxMethod(after.federal),
    refundableCredits: computeRefundableCredits(before, after.federal),
    dependents: computeDependents(baseline, input, before.classes, after.federal),
    draft: true,
    rows,
    settlement: {
      "16": paidCents,
      "17": seventeen,
      "18": overpaymentCents,
      "19": nineteen,
      "20": Math.max(0, -net),
      "21": Math.max(0, net),
      "22": Math.max(0, net),
      "23": 0,
    },
    explanation: `Correction category: ${args.reason}. Compared with the ${basis}. ${description} Provide the specific reason and supporting documents before filing.`,
    states: stateDiff.states,
    warnings: [
      "Incomplete draft only. Verify every baseline amount against your filed return and adjustment notices; review all original and corrected return warnings.",
      "Complete taxpayer details, dependents, tax method, credit sources, Part II reasons and signatures. Attach the completed corrected return and applicable changed schedules and evidence.",
      "All overpayment is shown as a refund, not applied forward. Review state amendments separately. No submission.",
      ...(before.hasWarnings || after.warnings.length
        ? ["Review the notices on the original and corrected returns for any action that applies to this amendment."]
        : []),
      ...stateDiff.warnings,
    ],
  };
}
