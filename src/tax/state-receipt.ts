import type { TaxReturnInputDraft } from "./core/schemas.js";
import type { ApportionedStateReturn, StateReturnResult } from "./core/state-types.js";
import { stateTaxStatutes } from "./state-citations.js";

export interface ReceiptAmount {
  label: string;
  amountCents: number;
  statute?: string;
}

export interface ReceiptFact extends ReceiptAmount {
  factId: string;
}

export interface CalculationReceipt {
  id: string;
  form: string;
  line: string;
  label: string;
  amountCents: number;
  citation: string;
  statute?: string;
  ruleId: string;
  evidenceTier: "statutory_exact" | "worksheet_verified" | "estimate";
  inputs: ReceiptFact[];
  steps: ReceiptAmount[];
  notes: string[];
}

const RESIDENCY_LABELS = { full_year: "full-year resident", part_year: "part-year resident", nonresident: "nonresident" };
const amount = (label: string, amountCents: number, statute?: string): ReceiptAmount =>
  statute === undefined ? { label, amountCents } : { label, amountCents, statute };
const fact = (factId: string, label: string, amountCents: number, statute?: string): ReceiptFact =>
  statute === undefined ? { factId, label, amountCents } : { factId, label, amountCents, statute };

const lineAmountCents = (state: StateReturnResult | ApportionedStateReturn, lineCode: string): number =>
  state.lines.find((line) => line.line === lineCode)?.amountCents ?? 0;

export function stateReceipt(state: StateReturnResult | ApportionedStateReturn, input: TaxReturnInputDraft): CalculationReceipt {
  const apportioned = "residency" in state ? state : undefined;
  const entry = input.partYearStates?.find(({ state: code }) => code === state.code);
  const residency = apportioned?.residency ?? "full_year";
  const form = state.formName ?? `${state.code} individual income tax return`;
  const label = `${state.name} income tax`;
  const statutes = stateTaxStatutes(state.code, input.taxYear);
  const inputs = [fact(`state.${state.code}.taxable_income`, "State taxable income", state.taxableIncomeCents, statutes?.statute)];
  if (entry?.stateSourceIncomeCents !== undefined && residency !== "full_year") {
    inputs.push(fact(`state.${state.code}.source_income`, "Entered state-source income", entry.stateSourceIncomeCents));
  }
  if (entry?.stateSourceFederalAgiCents !== undefined && residency !== "full_year") {
    inputs.push(fact(`state.${state.code}.source_federal_agi`, "Entered state-source federal AGI", entry.stateSourceFederalAgiCents));
  }

  const neCapCents = state.code === "NE" ? lineAmountCents(state, "8f") : 0;
  const wiRenterCreditCents = state.code === "WI" ? lineAmountCents(state, "16a") : 0;
  const wiEicCents = state.code === "WI" ? lineAmountCents(state, "30") : 0;
  const ga529Cents = state.code === "GA" ? lineAmountCents(state, "S1 9") : 0;
  const gaItemizerCreditCents = state.code === "GA" ? lineAmountCents(state, "19") : 0;
  const gaCdccCents = state.code === "GA" ? lineAmountCents(state, "20") : 0;
  if (ga529Cents > 0) {
    inputs.push(
      fact("state.GA.path2college_529", "Path2College 529 plan deduction (Schedule 1 Line 9)", ga529Cents, "O.C.G.A. § 48-7-27(a)(11.1)"),
    );
  }
  const steps = [amount("State taxable income", state.taxableIncomeCents, statutes?.statute)];
  if (apportioned) {
    const preOstcTaxCents =
      state.code === "NE" && apportioned.ostcEligibleTaxCents !== undefined
        ? apportioned.ostcEligibleTaxCents - (apportioned.preCreditAbsorbedRefundableCreditsCents ?? 0)
        : apportioned.apportionedTaxBeforeCreditsCents;
    steps.push(
      amount("Apportioned state tax before other-state credit", preOstcTaxCents, statutes?.statute),
      amount(
        "Subtract credit for tax paid to other states",
        0 - apportioned.otherStateTaxCreditCents,
        statutes?.ostcStatute ?? statutes?.statute,
      ),
    );
    const localSurtaxOstcAdjustmentCents = apportioned.localSurtaxOstcAdjustmentCents ?? apportioned.yonkersOstcAdjustmentCents ?? 0;
    if (localSurtaxOstcAdjustmentCents > 0) {
      const adjustmentLabel =
        state.code === "NY"
          ? "Subtract Yonkers surcharge reduction from other-state credit"
          : "Subtract local surtax reduction from other-state credit";
      steps.push(amount(adjustmentLabel, 0 - localSurtaxOstcAdjustmentCents, statutes?.ostcStatute ?? statutes?.statute));
    }
  }
  if (neCapCents > 0) {
    steps.push(amount("Subtract federal tax liability cap (Form 1040N Line 35)", 0 - neCapCents, "Neb. Rev. Stat. § 77-2715(1)"));
  }
  if (wiRenterCreditCents > 0) {
    steps.push(amount("Subtract renter's school property tax credit (Form 1 Line 16a)", 0 - wiRenterCreditCents, "Wis. Stat. § 71.07(9)"));
  }
  if (wiEicCents > 0) {
    steps.push(amount("Subtract Wisconsin earned income credit (Form 1 Line 30)", 0 - wiEicCents, "Wis. Stat. § 71.07(9e)"));
  }
  if (gaItemizerCreditCents > 0) {
    steps.push(amount("Subtract Georgia eligible itemizer tax credit (Form 500 Line 19)", 0 - gaItemizerCreditCents, "O.C.G.A. § 48-7-20"));
  }
  if (gaCdccCents > 0) {
    steps.push(amount("Subtract Georgia child and dependent care credit (Form 500 Line 20)", 0 - gaCdccCents, "O.C.G.A. § 48-7-29.10"));
  }
  steps.push(amount(label, state.totalTaxCents, statutes?.statute));

  const lowerForm = form.toLowerCase();
  const lowerState = state.name.toLowerCase();
  const formLabel = lowerForm === lowerState || lowerForm.startsWith(`${lowerState} `) ? form : `${state.name} ${form}`;
  const citationPrefix = statutes ? `${statutes.statute}; ` : "";
  return {
    id: `state.${state.code}`,
    form,
    line: "Tax summary",
    label,
    amountCents: state.totalTaxCents,
    citation: `${citationPrefix}${formLabel} instructions; ${residency === "full_year" ? "residency and tax computation" : "residency, income allocation, and tax computation"}`,
    statute: statutes?.statute,
    ruleId: `state.${state.code}.total_tax.${residency}`,
    evidenceTier: "estimate",
    inputs,
    steps,
    notes: [
      `Residency: ${RESIDENCY_LABELS[residency]}.`,
      ...(ga529Cents > 0
        ? ["Path2College 529 plan deduction (Schedule 1 Line 9, O.C.G.A. § 48-7-27(a)(11.1)) reduces Georgia AGI and taxable income."]
        : []),
      ...(apportioned && residency !== "full_year"
        ? [`Applied apportionment ratio (shown to seven significant digits): ${apportioned.apportionmentRatio.toPrecision(7)}.`]
        : []),
    ],
  };
}
