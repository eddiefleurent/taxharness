import type { RecordKind } from "../../pipeline/return-merge.js";
import type { LineProvenance, ProvenanceFact } from "../../tax/index.js";
import { traceRelations } from "./form-preview-model.js";
import {
  FORM_1099Q_ANCHOR,
  FORM_1116_ANCHOR,
  FORM_2210_UNDERPAYMENT_ANCHOR,
  FORM_4684_ANCHOR,
  FORM_5695_ANCHOR,
  FORM_8582_ANCHOR,
  FORM_8962_ANCHOR,
  HSA_FORM_8889_ANCHOR,
  JSON_ONLY_FIELD_ANCHOR,
  NON_ITEMIZER_CHARITABLE_ANCHOR,
  QBI_ANCHOR,
  recordAnchorId,
  SCHEDULE_A_ANCHOR,
  SCHEDULE_C_ANCHOR,
  SCHEDULE_E_ANCHOR,
  SCHEDULE_R_ANCHOR,
} from "./review-anchor-registry.js";
import { withholdingReviewTargets } from "./withholding-review-targets.js";

interface ProvenanceEditTarget {
  anchor: string;
  label: string;
}

const NON_ITEMIZER_CHARITABLE_TARGET: ProvenanceEditTarget = {
  anchor: NON_ITEMIZER_CHARITABLE_ANCHOR,
  label: "Edit non-itemizer charitable deduction in Review",
};
const SCHEDULE_1A_TARGET: ProvenanceEditTarget = { anchor: "review-section-obbb", label: "Edit Schedule 1-A deductions in Review" };
const QBI_TARGET: ProvenanceEditTarget = { anchor: QBI_ANCHOR, label: "Edit QBI in Review" };

const INDEXED_GROUPS: Readonly<Record<string, { kind: RecordKind; groupAnchor: string; groupLabel: string }>> = {
  w2s: { kind: "w2s", groupAnchor: "review-group-w2s", groupLabel: "Edit W-2s in Review" },
  form1099Ints: { kind: "form1099Ints", groupAnchor: "review-group-form1099Ints", groupLabel: "Edit 1099-INTs in Review" },
  form1099Divs: { kind: "form1099Divs", groupAnchor: "review-group-form1099Divs", groupLabel: "Edit 1099-DIVs in Review" },
  capitalLots: { kind: "capitalLots", groupAnchor: "review-group-capitalLots", groupLabel: "Edit capital lots in Review" },
  form1099Gs: { kind: "form1099Gs", groupAnchor: "review-group-form1099Gs", groupLabel: "Edit 1099-Gs in Review" },
  form1099Ks: { kind: "form1099Ks", groupAnchor: "review-group-form1099Ks", groupLabel: "Edit 1099-Ks in Review" },
  formW2Gs: { kind: "formW2Gs", groupAnchor: "review-group-formW2Gs", groupLabel: "Edit W-2Gs in Review" },
  ssa1099s: { kind: "ssa1099s", groupAnchor: "review-group-ssa1099s", groupLabel: "Edit SSA-1099s in Review" },
  form1098Es: { kind: "form1098Es", groupAnchor: "review-group-form1098Es", groupLabel: "Edit 1098-Es in Review" },
  form1099SAs: { kind: "form1099SAs", groupAnchor: "review-group-form1099SAs", groupLabel: "Edit 1099-SAs in Review" },
};

const SOURCE_TARGETS: Readonly<Record<string, ProvenanceEditTarget>> = {
  form1099Rs: { anchor: "review-section-tech", label: "Edit 1099-R / retirement in Review" },
  form1099Necs: { anchor: "review-section-tech", label: "Edit 1099-NEC in Review" },
  form1099Miscs: { anchor: "review-section-tech", label: "Edit 1099-MISC in Review" },
  form1099Qs: { anchor: FORM_1099Q_ANCHOR, label: "Edit 1099-Q in Review" },
  form1099Cs: { anchor: "review-section-json-fields", label: "Edit Form 1099-C in Review" },
  form982: { anchor: "review-section-json-fields", label: "Edit Form 982 in Review" },
  form1099Ltcs: { anchor: "review-section-json-fields", label: "Edit Form 1099-LTC in Review" },
  acceleratedDeathBenefits: { anchor: "review-section-json-fields", label: "Edit accelerated death benefits in Review" },
  statutoryExclusions: { anchor: "review-section-breaks", label: "Edit statutory exclusions in Review" },
  isoBargainElementCents: { anchor: "review-section-tech", label: "Edit AMT / ISO in Review" },
  priorYearAmtCreditCarryforwardCents: { anchor: "review-section-tech", label: "Edit AMT credit in Review" },
  fedEstimatedPaymentsCents: { anchor: "review-section-manual", label: "Edit estimated payments in Review" },
  form2210: { anchor: FORM_2210_UNDERPAYMENT_ANCHOR, label: "Edit estimated tax penalty in Review" },
  ncEstimatedPaymentsCents: { anchor: JSON_ONLY_FIELD_ANCHOR, label: "Edit state payments in Review" },
  stateEstimatedPaymentsCents: { anchor: JSON_ONLY_FIELD_ANCHOR, label: "Edit state payments in Review" },
  statePriorYearAppliedCents: { anchor: JSON_ONLY_FIELD_ANCHOR, label: "Edit state payments in Review" },
  stateExtensionPaymentsCents: { anchor: JSON_ONLY_FIELD_ANCHOR, label: "Edit state payments in Review" },
  stateUseTaxCents: { anchor: JSON_ONLY_FIELD_ANCHOR, label: "Edit state details in Review" },
  partYearStates: { anchor: "review-section-multistate", label: "Edit state residency in Review" },
  state: { anchor: "review-section-multistate", label: "Edit state details in Review" },
  ncQualifyingChildren: { anchor: "review-section-multistate", label: "Edit state details in Review" },
  filingStatus: { anchor: "review-section-obbb", label: "Edit deductions in Review" },
  spouseItemizes: { anchor: "review-section-obbb", label: "Edit deductions in Review" },
  obbbDeductions: { anchor: "review-section-obbb", label: "Edit Schedule 1-A deductions in Review" },
  itemizedDeductionsCents: { anchor: SCHEDULE_A_ANCHOR, label: "Edit Schedule A in Review" },
  scheduleA: { anchor: SCHEDULE_A_ANCHOR, label: "Edit Schedule A in Review" },
  hsa: { anchor: HSA_FORM_8889_ANCHOR, label: "Edit HSA in Review" },
  educatorExpenses: { anchor: "review-section-breaks-educatorExpenses", label: "Edit educator expenses in Review" },
  iraDeduction: { anchor: "review-section-breaks-iraDeduction", label: "Edit IRA deduction in Review" },
  studentLoanInterest: { anchor: "review-section-breaks-studentLoanInterest", label: "Edit student loan interest in Review" },
  seRetirement: { anchor: "review-section-breaks-seRetirement", label: "Edit SE retirement in Review" },
  seHealthInsurance: { anchor: "review-section-breaks-seHealthInsurance", label: "Edit SE health insurance in Review" },
  saversCredit: { anchor: "review-section-breaks-saversCredit", label: "Edit Saver's credit in Review" },
  adoptionCredit: { anchor: "review-section-breaks-adoptionCredit", label: "Edit adoption credit in Review" },
  form4684: { anchor: FORM_4684_ANCHOR, label: "Edit casualty & theft losses in Review" },
  form5695: { anchor: FORM_5695_ANCHOR, label: "Edit energy credits in Review" },
  adjustmentsToIncomeCents: { anchor: "review-section-breaks", label: "Edit adjustments in Review" },
  additionalIncomeCents: { anchor: "review-section-breaks", label: "Edit additional income in Review" },
  scheduleCNetProfitCents: { anchor: SCHEDULE_C_ANCHOR, label: "Edit Schedule C in Review" },
  spouseScheduleCNetProfitCents: { anchor: SCHEDULE_C_ANCHOR, label: "Edit Schedule C in Review" },
  scheduleCExpensesCents: { anchor: SCHEDULE_C_ANCHOR, label: "Edit Schedule C in Review" },
  scheduleCBusinesses: { anchor: SCHEDULE_C_ANCHOR, label: "Edit Schedule C in Review" },
  scheduleK1s: { anchor: "review-section-json-fields", label: "Edit Schedule K-1 in Review" },
  k1s: { anchor: "review-section-json-fields", label: "Edit Schedule K-1 in Review" },
  scheduleF: { anchor: "review-section-json-fields", label: "Edit Schedule F in Review" },
  clergyTax: { anchor: "review-section-json-fields", label: "Edit clergy housing allowance in Review" },
  scheduleEOrdinaryIncomeCents: { anchor: SCHEDULE_E_ANCHOR, label: "Edit Schedule E in Review" },
  scheduleEProperties: { anchor: SCHEDULE_E_ANCHOR, label: "Edit Schedule E in Review" },
  qbiTrades: { anchor: QBI_ANCHOR, label: "Edit QBI in Review" },
  qbiW2WagesCents: { anchor: QBI_ANCHOR, label: "Edit QBI in Review" },
  form8582MagiAdjustments: { anchor: FORM_8582_ANCHOR, label: "Edit passive activity losses in Review" },
  k1ShortTermCapitalGainCents: { anchor: "review-group-capitalLots", label: "Edit capital gains in Review" },
  k1LongTermCapitalGainCents: { anchor: "review-group-capitalLots", label: "Edit capital gains in Review" },
  form4797Section1231GainCents: { anchor: "review-group-capitalLots", label: "Edit capital gains in Review" },
  priorShortTermLossCarryforwardCents: { anchor: "review-group-capitalLots", label: "Edit loss carryforward in Review" },
  priorLongTermLossCarryforwardCents: { anchor: "review-group-capitalLots", label: "Edit loss carryforward in Review" },
  dependentCareExpensesCents: { anchor: "review-section-obbb", label: "Edit dependent care in Review" },
  employerDependentCareBenefitsCents: { anchor: "review-section-obbb", label: "Edit dependent care in Review" },
  dependentCareQualifyingPersons: { anchor: "review-section-obbb", label: "Edit dependent care in Review" },
  federalDependentCredits: { anchor: "review-section-dependents", label: "Edit dependents in Review" },
  form8863: { anchor: "review-section-dependents", label: "Edit education credits in Review" },
  scheduleR: { anchor: SCHEDULE_R_ANCHOR, label: "Edit Schedule R in Review" },
  form1116: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignPassiveIncomeCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignPassiveExpensesCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignGeneralIncomeCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignGeneralExpensesCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignGeneralTaxPaidCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignBranchIncomeCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignBranchExpensesCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignBranchTaxPaidCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignSection951aIncomeCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  foreignSection951aTaxPaidCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  priorForeignTaxCreditCarryforwardCents: { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  form8962: { anchor: FORM_8962_ANCHOR, label: "Edit Form 8962 in Review" },
};

const LINE_FALLBACKS: Readonly<Record<string, ProvenanceEditTarget>> = {
  "Form 1040::1a": { anchor: "review-group-w2s", label: "Edit W-2s in Review" },
  "Form 1040::1z": { anchor: "review-group-w2s", label: "Edit W-2s in Review" },
  "Form 1040::2a": { anchor: "review-group-form1099Ints", label: "Edit 1099-INTs in Review" },
  "Form 1040::2b": { anchor: "review-group-form1099Ints", label: "Edit 1099-INTs in Review" },
  "Form 1040::3a": { anchor: "review-group-form1099Divs", label: "Edit 1099-DIVs in Review" },
  "Form 1040::3b": { anchor: "review-group-form1099Divs", label: "Edit 1099-DIVs in Review" },
  "Form 1040::7": { anchor: "review-group-capitalLots", label: "Edit capital lots in Review" },
  "Form 1040::7a": { anchor: "review-group-capitalLots", label: "Edit capital lots in Review" },
  "Form 1040::10": { anchor: "review-section-breaks", label: "Edit adjustments in Review" },
  "Form 1040::12": { anchor: "review-section-obbb", label: "Edit deductions in Review" },
  "Form 1040::12e": { anchor: "review-section-obbb", label: "Edit deductions in Review" },
  "Form 1040::12f": NON_ITEMIZER_CHARITABLE_TARGET,
  "Form 1040::13": QBI_TARGET,
  "Form 1040::13a": SCHEDULE_1A_TARGET,
  "Form 1040::13b": QBI_TARGET,
  "Form 1040::19": { anchor: "review-section-dependents", label: "Edit dependents in Review" },
  "Form 1040::20": { anchor: "review-section-breaks", label: "Edit credits in Review" },
  "Form 1040::26": { anchor: "review-section-manual", label: "Edit estimated payments in Review" },
  "Schedule B::4": { anchor: "review-group-form1099Ints", label: "Edit 1099-INTs in Review" },
  "Schedule B::6": { anchor: "review-group-form1099Divs", label: "Edit 1099-DIVs in Review" },
  "Schedule D::7": { anchor: "review-group-capitalLots", label: "Edit capital lots in Review" },
  "Schedule D::15": { anchor: "review-group-capitalLots", label: "Edit capital lots in Review" },
  "Schedule D::Carryfwd": { anchor: "review-group-capitalLots", label: "Edit capital lots in Review" },
};

const FORM_FALLBACKS: Readonly<Record<string, ProvenanceEditTarget>> = {
  "Schedule 1-A": { anchor: "review-section-obbb", label: "Edit Schedule 1-A deductions in Review" },
  "Form 8995": { anchor: QBI_ANCHOR, label: "Edit QBI in Review" },
  "Form 8995-A": { anchor: QBI_ANCHOR, label: "Edit QBI in Review" },
  "Form 6251": { anchor: "review-section-tech", label: "Edit AMT / ISO in Review" },
  "Form 8960 / 8959": { anchor: "review-group-w2s", label: "Edit wages & investment income in Review" },
  "Form 8962": { anchor: FORM_8962_ANCHOR, label: "Edit Form 8962 in Review" },
  "Form 1116": { anchor: FORM_1116_ANCHOR, label: "Edit foreign tax credit in Review" },
  "Form 8889": { anchor: HSA_FORM_8889_ANCHOR, label: "Edit HSA in Review" },
  "Form 8582": { anchor: FORM_8582_ANCHOR, label: "Edit passive activity losses in Review" },
  "Form 4684": { anchor: FORM_4684_ANCHOR, label: "Edit casualty & theft losses in Review" },
  "Form 5695": { anchor: FORM_5695_ANCHOR, label: "Edit energy credits in Review" },
  "Form 2210": { anchor: FORM_2210_UNDERPAYMENT_ANCHOR, label: "Edit estimated tax penalty in Review" },
};

function isVerifiedStateTrace(line: LineProvenance): boolean {
  if (line.form === "Multi-State Summary") return true;
  return line.steps.some((step) => step.id.startsWith("state."));
}

function formFallbackTarget(form: string): ProvenanceEditTarget | undefined {
  if (FORM_FALLBACKS[form]) return FORM_FALLBACKS[form];
  if (form.startsWith("Form 1116")) return FORM_FALLBACKS["Form 1116"];
  return undefined;
}

function parseSource(source: string): { key: string; index?: number } | null {
  const match = /^input\.(\w+)(?:\[(\d+)\])?/.exec(source.trim());
  if (!match?.[1]) return null;
  return match[2] !== undefined ? { key: match[1], index: Number(match[2]) } : { key: match[1] };
}

function isNonItemizerCharitableFact(fact: ProvenanceFact): boolean {
  return fact.source.includes("nonItemizerCharitable") || fact.id.endsWith(".charity") || /charit/i.test(fact.label);
}

export function factEditTarget(fact: ProvenanceFact): ProvenanceEditTarget | null {
  const parsed = parseSource(fact.source);
  if (!parsed) return null;
  if (parsed.key === "obbbDeductions" && isNonItemizerCharitableFact(fact)) return NON_ITEMIZER_CHARITABLE_TARGET;
  const indexed = INDEXED_GROUPS[parsed.key];
  if (indexed) {
    return parsed.index !== undefined
      ? { anchor: recordAnchorId(indexed.kind, parsed.index), label: `Edit ${fact.label}` }
      : { anchor: indexed.groupAnchor, label: indexed.groupLabel };
  }
  return SOURCE_TARGETS[parsed.key] ?? null;
}

function groupTargetForFact(fact: ProvenanceFact): ProvenanceEditTarget | null {
  const parsed = parseSource(fact.source);
  if (!parsed) return null;
  if (parsed.key === "obbbDeductions" && isNonItemizerCharitableFact(fact)) return NON_ITEMIZER_CHARITABLE_TARGET;
  const indexed = INDEXED_GROUPS[parsed.key];
  if (indexed) return { anchor: indexed.groupAnchor, label: indexed.groupLabel };
  return SOURCE_TARGETS[parsed.key] ?? null;
}

function isTy2025Form1040(allLines: readonly LineProvenance[]): boolean {
  const lines = new Set(allLines.filter((entry) => entry.form === "Form 1040").map((entry) => entry.line));
  return lines.has("12e") && lines.has("24") && !lines.has("12f") && !lines.has("24c") && !lines.has("32c");
}

const FORM_1040_DEDUCTION_LINES = new Set(["12f", "13", "13a", "13b"]);

function form1040DeductionFallback(line: LineProvenance, allLines: readonly LineProvenance[]): ProvenanceEditTarget | null {
  if (line.form !== "Form 1040" || !FORM_1040_DEDUCTION_LINES.has(line.line)) return null;
  const descriptors = [line.label, ...line.steps.flatMap((step) => [step.ruleId, step.citation, step.statement])].join(" ");
  if (/non-itemizer.*charit|charitable.*non-itemizer|\.charity\b|170\(p\)/i.test(descriptors)) {
    return NON_ITEMIZER_CHARITABLE_TARGET;
  }
  if (/qualified business income|\bqbi\b|8995|199a/i.test(descriptors)) return QBI_TARGET;
  if (/schedule 1-a|additional deductions|\.schedule1a\b/i.test(descriptors)) return SCHEDULE_1A_TARGET;
  if ((line.line === "13a" || line.line === "13b") && isTy2025Form1040(allLines)) {
    return line.line === "13a" ? QBI_TARGET : SCHEDULE_1A_TARGET;
  }
  return null;
}

export function lineEditTargets(
  line: LineProvenance,
  allLines: readonly LineProvenance[],
  fallbackAnchor?: string,
): ProvenanceEditTarget[] {
  const targets = new Map<string, ProvenanceEditTarget>();
  const add = (target: ProvenanceEditTarget | null | undefined) => {
    if (target && !targets.has(target.anchor)) targets.set(target.anchor, target);
  };

  if (line.form === "Form 1040" && line.line === "25d") {
    for (const target of withholdingReviewTargets(allLines)) add(target);
  }

  for (const fact of line.given) add(groupTargetForFact(fact));

  if (targets.size === 0) {
    add(form1040DeductionFallback(line, allLines));
  }

  if (targets.size === 0) {
    const relations = traceRelations(line, allLines);
    for (const fact of relations.facts) {
      add(groupTargetForFact(fact));
      if (targets.size >= 3) break;
    }
  }

  if (fallbackAnchor) {
    add({ anchor: fallbackAnchor, label: "Review inputs" });
  }
  if (targets.size === 0) {
    add(LINE_FALLBACKS[`${line.form}::${line.line}`] ?? formFallbackTarget(line.form));
  }
  if (targets.size === 0 && isVerifiedStateTrace(line)) {
    add({ anchor: "review-section-multistate", label: "Edit state details in Review" });
  }
  return [...targets.values()];
}
