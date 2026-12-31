import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";
import type { ApportionedStateReturn, StateReturnResult } from "./core/state-types.js";
import { stateTaxStatutes } from "./state-citations.js";
import { GA_LINE_20_CREDITS } from "./states/index.js";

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

function wiCredits(state: StateReturnResult | ApportionedStateReturn, fullYear: boolean) {
  const partYearSchoolCents = lineAmountCents(state, "43c");
  const schoolClaimedCents = partYearSchoolCents || lineAmountCents(state, "16a");
  const usedNonrefundableCents = partYearSchoolCents
    ? lineAmountCents(state, "Apportioned") - lineAmountCents(state, "Tax")
    : lineAmountCents(state, "12") - lineAmountCents(state, "22");
  let schoolReductionCents = schoolClaimedCents;
  if (usedNonrefundableCents < schoolReductionCents) schoolReductionCents = usedNonrefundableCents;
  if (schoolReductionCents < 0) schoolReductionCents = 0;
  const eicReductionCents = fullYear ? (state.absorbedRefundableCreditsCents ?? 0) : 0;
  const eicClaimedCents = fullYear ? eicReductionCents + (state.refundableCreditsCents ?? 0) : 0;
  return {
    isPartYearSchool: partYearSchoolCents > 0,
    schoolLabel: partYearSchoolCents
      ? "Subtract school property tax credit (Form 1NPR Line 43c)"
      : "Subtract renter's school property tax credit (Form 1 Line 16a)",
    schoolClaimedCents,
    schoolReductionCents,
    eicReductionCents,
    eicClaimedCents,
    eicExcessCents: eicClaimedCents - eicReductionCents,
  };
}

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
  const wi = state.code === "WI" ? wiCredits(state, residency === "full_year") : undefined;
  const ga529Cents = state.code === "GA" ? lineAmountCents(state, "S1 9") || lineAmountCents(state, "Sch 3 S1 9") : 0;
  const gaItemizerCreditCents = state.code === "GA" ? lineAmountCents(state, "19") : 0;
  const gaCreditsAfterLine17Cents =
    state.code === "GA" ? Math.max(0, sumSafeCents([lineAmountCents(state, "22"), -lineAmountCents(state, "17")])) : 0;
  const gaItemizerUsedCents = Math.min(gaItemizerCreditCents, gaCreditsAfterLine17Cents);
  const gaLine20 = state.code === "GA" ? state.lines.find((line) => line.line === "20") : undefined;
  const gaLine20Credit = Object.values(GA_LINE_20_CREDITS).find(({ lineLabel }) => lineLabel === gaLine20?.label);
  const gaLine20UsedCents = Math.min(gaLine20?.amountCents ?? 0, sumSafeCents([gaCreditsAfterLine17Cents, -gaItemizerUsedCents]));
  const gaCreditLimited = gaItemizerUsedCents < gaItemizerCreditCents || gaLine20UsedCents < (gaLine20?.amountCents ?? 0);
  if (ga529Cents > 0) {
    inputs.push(
      fact("state.GA.path2college_529", "Path2College 529 plan deduction (Schedule 1 Line 9)", ga529Cents, "O.C.G.A. § 48-7-27(a)(11.1)"),
    );
  }
  if (wi?.isPartYearSchool && apportioned) {
    inputs.push(
      fact(
        "state.WI.school_property_tax_credit",
        "Prorated school property tax credit (Form 1NPR Line 43c)",
        wi.schoolClaimedCents,
        "Wis. Stat. § 71.07(9)",
      ),
    );
  }
  if (wi && wi.eicClaimedCents > 0) {
    inputs.push(fact("state.WI.earned_income_credit", "Wisconsin earned income credit", wi.eicClaimedCents, "Wis. Stat. § 71.07(9e)"));
  }
  const steps = [amount("State taxable income", state.taxableIncomeCents, statutes?.statute)];
  if (wi && wi.schoolReductionCents > 0 && !(wi.isPartYearSchool && apportioned)) {
    steps.push(amount(wi.schoolLabel, 0 - wi.schoolReductionCents, "Wis. Stat. § 71.07(9)"));
  }
  if (apportioned) {
    let preOstcTaxCents = apportioned.apportionedTaxBeforeCreditsCents;
    if (state.code === "NE" && apportioned.ostcEligibleTaxCents !== undefined) {
      preOstcTaxCents = apportioned.ostcEligibleTaxCents - (apportioned.preCreditAbsorbedRefundableCreditsCents ?? 0);
    } else if (wi && (apportioned.preCreditAbsorbedRefundableCreditsCents ?? 0) > 0) {
      preOstcTaxCents = apportioned.ostcEligibleTaxCents ?? preOstcTaxCents;
    }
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
  if (wi && wi.eicReductionCents > 0) {
    steps.push(amount("Subtract Wisconsin earned income credit (Form 1 Line 30)", 0 - wi.eicReductionCents, "Wis. Stat. § 71.07(9e)"));
  }
  if (gaItemizerUsedCents > 0) {
    steps.push(amount("Subtract Georgia eligible itemizer tax credit (Form 500 Line 19)", 0 - gaItemizerUsedCents, "O.C.G.A. § 48-7-20"));
  }
  if (gaLine20Credit && gaLine20UsedCents > 0) {
    steps.push(amount(`Subtract Georgia ${gaLine20Credit.receiptName} (Form 500 Line 20)`, 0 - gaLine20UsedCents, gaLine20Credit.statute));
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
        ? [
            residency === "full_year"
              ? "Path2College 529 plan deduction (Schedule 1 Line 9, O.C.G.A. § 48-7-27(a)(11.1)) reduces Georgia AGI and taxable income."
              : "Path2College 529 plan deduction (Schedule 1 Line 9, O.C.G.A. § 48-7-27(a)(11.1)) is taken into total Georgia AGI before Schedule 3 income allocation.",
          ]
        : []),
      ...(gaCreditLimited
        ? ["Georgia nonrefundable credits are limited to the tax they can offset (Form 500 Line 22); unused amounts do not reduce tax."]
        : []),
      ...(wi?.isPartYearSchool && apportioned
        ? [
            "The prorated school property tax credit (Form 1NPR Line 43c, Wis. Stat. § 71.07(9)) is already reflected in apportioned state tax before other-state credit.",
          ]
        : []),
      ...(wi && wi.schoolReductionCents < wi.schoolClaimedCents
        ? ["The nonrefundable Wisconsin school property tax credit (Wis. Stat. § 71.07(9)) is limited by the tax it can offset."]
        : []),
      ...(wi && wi.eicExcessCents > 0
        ? [
            "The Wisconsin earned income credit (Wis. Stat. § 71.07(9e)) exceeds the remaining tax; the excess is refundable and does not reduce total tax.",
          ]
        : []),
      ...(apportioned && residency !== "full_year"
        ? [`Applied apportionment ratio (shown to seven significant digits): ${apportioned.apportionmentRatio.toPrecision(7)}.`]
        : []),
    ],
  };
}
