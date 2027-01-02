import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { FORM_2210_QUARTERLY_RATE_BPS, taxParamsFor } from "../../src/tax/core/params.ts";
import {
  agedAdd,
  d,
  fixedSaltLimits,
  form2441Pre2026,
  form2441Year2026,
  ORDINARY_RATES,
  obbbDeductions2025,
  obbbDeductions2026,
  saltPhaseDown,
  status,
} from "../../src/tax/core/params-years-builders.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { isBlockingWarningCode } from "../../src/tax/core/warning-readiness-policy.ts";
import { selectDeductions } from "../../src/tax/deduction-selection.ts";
import { FiledValuesSchema, freezeValues, hasSchedule1ADeductions } from "../../src/tax/filed-values.ts";
import {
  evaluateForm2210SafeHarbor,
  form2210EstimatedPaymentsCents,
  form2210InstallmentDueDatesForYear,
} from "../../src/tax/form-2210.ts";
import { buildReturnForm2210Inputs, computeScheduleAI, scheduleAIContextFromResult } from "../../src/tax/form-2210-schedule-ai.ts";
import { calculateForm8606, calculateRetirementDistributions, isCoveredTraditionalDistribution } from "../../src/tax/form-8606.ts";
import { calculateForm8615, evaluateForm8615 } from "../../src/tax/form-8615.ts";
import { run as amendedReturn } from "./amended_return_sync.js";
import { run as boxReview } from "./box_review_sync.js";
import { run as brokerStatement } from "./broker_statement_sync.js";
import { breakTables } from "./bun_sync_runner_sources.js";
import { run as eicYearTables } from "./eic_year_tables_sync.js";
import { run as equityReview } from "./equity_review_sync.js";
import { run as incomeRouting } from "./income_routing_sync.js";
import { run as individualLimits } from "./individual_limits_sync.js";
import { run as iraContributions } from "./ira_contributions_sync.js";
import { run as itemizedLimits } from "./itemized_limits_sync.js";
import { run as lotCopies } from "./lot_copies_sync.js";
import { run as centArithmetic } from "./money_sync.js";
import { run as recordCopies } from "./record_copies_sync.js";
import { run as returnLedger } from "./return_ledger_sync.js";
import { run as saleIntervals } from "./sale_intervals_sync.js";
import { run as specialAdjustments } from "./special_adjustments_sync.js";
import { run as studentRecords } from "./student_records_sync.js";
import { run as surtaxLines } from "./surtax_lines_sync.js";
import { run as taxBrackets } from "./tax_brackets_sync.js";
import { run as traderElection } from "./trader_election_sync.js";
import { run as washIndex } from "./wash_index_sync.js";
import { run as washMatching } from "./wash_matching_sync.js";
import { run as workplaceDeferrals } from "./workplace_deferrals_sync.js";

function usdCents(message) {
  return [...message.matchAll(/(-?)\$([\d,]+)\.(\d\d)/g)].map(([, sign, d, c]) => Number(`${sign}${d.replaceAll(",", "")}${c}`));
}

const projectWarning = (w) => ({ code: w.code, cents: usdCents(w.message) });
const withWarnings = (evaluation) => (evaluation ? { ...evaluation, warnings: evaluation.warnings.map(projectWarning) } : null);
const pick = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key]]));

const YEAR_TABLE_KINDS = {
  tables: () => ({
    rates: ORDINARY_RATES,
    fixedSalt: fixedSaltLimits,
    carePre2026: form2441Pre2026,
    care2026: form2441Year2026,
    scheduleOneA2025: obbbDeductions2025,
    scheduleOneA2026: obbbDeductions2026,
  }),
  dollars: (c) => d(Number(c.dollars)),
  salt: (c) => saltPhaseDown(c.cap, c.floor, c.threshold, c.rate, c.half),
  aged: (c) => agedAdd(c.married, c.unmarried),
  status: (c) => status(c.standard, c.ordinary, c.gains, c.qbi, c.amt),
};

function filedResult(c) {
  const b = c.breaks;
  const individualBreaks =
    Object.keys(b).length > 0
      ? {
          saversCredit: { creditCents: b.savers },
          form5695: { partICreditCents: b.partOne, partIICreditCents: b.partTwo },
          adoptionCredit: { nonrefundableCreditCents: b.adoption, refundableCreditCents: b.adoptionRefundable },
          form8396: { creditCents: b.mortgage },
        }
      : undefined;
  const { classes, ...federal } = c.federal;
  return {
    federal: {
      ...federal,
      ...(c.tamper === "taxYear" && { taxYear: 2019 }),
      individualBreaks,
      dependentCredits: { dependentClasses: classes },
      totalPaymentsCents: c.payments,
      taxableIncomeCents: c.taxable + (c.tamper === "taxable" ? 1 : 0),
      totalTaxCents: c.totalTax + (c.tamper === "totalTax" ? 1 : 0),
      ...(c.claimOfRight !== null && { irc1341: { schedule3Line13zCreditCents: c.claimOfRight } }),
    },
    invariants: c.tamper === "invariant" ? ["synthetic"] : [],
    warnings: Array.from({ length: c.warnings }, () => ({ code: "SYNTHETIC", message: "synthetic" })),
    state: { code: c.state },
    ...(c.states.length > 0 && { stateReturns: c.states.map((code) => ({ code })) }),
  };
}

const REJECTION = /^(?:Only reconciled calculations|Tax components do not reconcile)/;

function evalFiledLines(c) {
  try {
    const values = freezeValues(filedResult(c));
    return { ...values, states: values.states.map((state) => state.code) };
  } catch (error) {
    if (error instanceof Error && REJECTION.test(error.message)) return "rejected";
    throw error;
  }
}

function filedDefault(c) {
  const lines = Object.fromEntries(FiledValuesSchema.shape.lines.keyType.options.map((line) => [line, 0]));
  return FiledValuesSchema.parse({
    lines,
    states: [],
    hasWarnings: false,
    classes: [],
    adoption: 0,
    additionalChildTaxCreditCents: 0,
    educationRefundableCreditCents: 0,
    netPremiumTaxCreditCents: 0,
    irc1341CreditCents: c.credit,
  }).irc1341CreditCents;
}

const FILED_KINDS = { schedule1a: (c) => hasSchedule1ADeductions(c.year), default: filedDefault, lines: evalFiledLines };

const ROW_STEP_BUDGET = 1_000;

function underDateBudget(evaluate) {
  const native = Date.prototype.toISOString;
  let steps = 0;
  Date.prototype.toISOString = function bounded() {
    steps += 1;
    if (steps > ROW_STEP_BUDGET) throw new RangeError("replay row exceeded its step budget without converging");
    return native.call(this);
  };
  try {
    return evaluate();
  } finally {
    Date.prototype.toISOString = native;
  }
}

function withRateTable(rows, evaluate) {
  for (const [year, rates] of Object.entries(rows)) FORM_2210_QUARTERLY_RATE_BPS[year] = rates;
  try {
    return evaluate();
  } finally {
    for (const year of Object.keys(rows)) delete FORM_2210_QUARTERLY_RATE_BPS[year];
  }
}

function evalEstimatedTax(c) {
  const published = c.rateTable ? 2025 : Math.min(c.taxYear, 2026);
  const params = { ...taxParamsFor(published, c.status, c.survivingSpouse === true), taxYear: c.rateTable ? c.taxYear : published };
  return withWarnings(evaluateForm2210SafeHarbor(c.input ?? undefined, c.values, params, makeLineMath(c.mode)));
}

const ESTIMATED_TAX_KINDS = {
  dueDates: (c) => form2210InstallmentDueDatesForYear(c.taxYear),
  estimatedPayments: (c) => form2210EstimatedPaymentsCents(c.input ?? undefined) ?? null,
  evaluate: (c) => withRateTable(c.rateTable ?? {}, () => evalEstimatedTax(c)),
  scheduleAIReadiness: (c) => {
    const evaluation = evalEstimatedTax(c);
    if (!c.checkInstallments) return evaluation.result.scheduleAI?.componentsIncomplete ?? false;
    return {
      warnings: evaluation.warnings,
      installments: evaluation.result.installments,
      safeHarborMet: evaluation.result.safeHarborMet,
      incomplete: evaluation.result.scheduleAI?.componentsIncomplete ?? false,
    };
  },
  scheduleAIContext: (c) => {
    const params = taxParamsFor(c.taxYear, c.status);
    const input = TaxReturnInputSchema.parse(c.returnInput);
    const engine = buildReturnForm2210Inputs(input, params, c.summary).scheduleAIContext;
    const pdf = scheduleAIContextFromResult(input, params, c.federal, c.summary.otherTaxesCents, c.credits);
    return { engine, pdf };
  },
  scheduleAI: (c) =>
    computeScheduleAI(c.input, taxParamsFor(c.taxYear, c.status, c.survivingSpouse === true), makeLineMath(c.mode), c.context),
};

const RETIREMENT_KINDS = {
  covered: (c) => c.forms.map(isCoveredTraditionalDistribution),
  form8606: (c) => calculateForm8606(c.input, c.reported, makeLineMath(c.mode), c.donated),
  return: (c) => withWarnings(calculateRetirementDistributions(c.forms, c.form8606, makeLineMath(c.mode), c.options)),
  warningReadiness: (c) => {
    const result = calculateRetirementDistributions(c.forms, c.form8606, makeLineMath(c.mode), c.options);
    return {
      taxableIraAndPensionCents: result.taxableIraAndPensionCents,
      earlyDistributionPenaltyCents: result.earlyDistributionPenaltyCents,
      warnings: result.warnings.map((w) => ({
        code: w.code,
        cents: usdCents(w.message),
        blocking: isBlockingWarningCode(w.code),
        ...(w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A"
          ? { priorYearExcess: w.message.includes("prior-year excess contribution return code") }
          : {}),
      })),
    };
  },
};

const warningCodes = (evaluation) => (evaluation ? { ...evaluation, warnings: evaluation.warnings.map((w) => w.code) } : null);

function childParams(c) {
  const params = taxParamsFor(c.taxYear, c.status);
  return c.standardDeduction ? { ...params, federal: { ...params.federal, standardDeductionCents: c.standardDeduction } } : params;
}

const KIDDIE_TAX_KINDS = {
  form: (c) =>
    warningCodes(
      calculateForm8615({ ...c.args, taxYear: c.taxYear, childFilingStatus: c.status, childParams: childParams(c), math: makeLineMath(c.mode) }),
    ),
  return: (c) =>
    warningCodes(
      evaluateForm8615(
        { form8615: c.input ?? undefined, taxYear: c.taxYear, filingStatus: c.status, qualifyingSurvivingSpouse: c.survivingSpouse },
        childParams(c),
        makeLineMath(c.mode),
        c.sources,
        c.adj,
        c.ded,
        c.wages,
        c.taxable,
        c.incomeTax,
      ),
    ),
};

const SCHEDULE_A_KEYS = [
  "mortgageInterestCents",
  "investmentInterestCents",
  "medicalDeductibleCents",
  "charitableCashDeductibleCents",
  "itemizedBeforeSection68Cents",
  "section68ReductionCents",
  "itemizedDeductionsCents",
  "form1116Line3aBeforeSection68Cents",
  "form1116Line3aDeductionCents",
  "niitAllowedInvestmentInterestCents",
  "niitAllowedStateLocalForeignTaxCents",
];

const SELECTION_WARNINGS = new Set([
  "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING",
  "FORM_8396_ITEMIZED_SUBTOTAL_REDUCED",
  "QUALIFIED_DISASTER_LOSS_REVIEW",
  "INVESTMENT_INTEREST_REVIEW",
  "OBBB_MFS_INELIGIBLE",
]);

function evalDeductions(c) {
  const input = TaxReturnInputSchema.parse({
    taxYear: c.taxYear,
    filingStatus: c.status,
    roundingMode: c.mode,
    state: "none",
    ...c.input,
  });
  const probes = [];
  const qbiAt = (income) => {
    probes.push(income);
    return { probe: income, qbiDeductionCents: Math.floor(Math.max(0, income) / 10) };
  };
  const selected = selectDeductions(
    input,
    taxParamsFor(c.taxYear, c.status),
    c.agi,
    qbiAt,
    makeLineMath(c.mode),
    c.selfEmployedHealth,
    c.mcc,
    c.investmentInterest,
    c.scheduleC,
    c.halfSeTax,
    c.w2Wages,
    c.extras,
    c.form4684,
    c.ltc,
    c.scheduleF,
    c.partnershipCharity,
  );
  return {
    ...selected,
    form4684: selected.form4684 ?? null,
    scheduleA: selected.scheduleA ? pick(selected.scheduleA, SCHEDULE_A_KEYS) : null,
    stateScheduleA: selected.stateScheduleA ?? null,
    form1116Itemized: selected.form1116Itemized ?? null,
    obbbDeductions: selected.obbbDeductions ?? null,
    probes,
    warnings: selected.warnings
      .filter((w) => SELECTION_WARNINGS.has(w.code))
      .map((w) => ({ ...projectWarning(w), california: w.message.includes("On California") })),
  };
}

const EVALUATORS = {
  saleIntervals,
  brokerStatement,
  boxReview,
  recordCopies,
  lotCopies,
  returnLedger,
  washIndex,
  washMatching,
  incomeRouting,
  equityReview,
  breakTables,
  yearTableBuilders: (c) => YEAR_TABLE_KINDS[c.kind](c),
  itemizeOrStandard: evalDeductions,
  filedReturnLines: (c) => FILED_KINDS[c.kind](c),
  estimatedTaxPenalty: (c) => underDateBudget(() => ESTIMATED_TAX_KINDS[c.kind](c)),
  retirementIncome: (c) => RETIREMENT_KINDS[c.kind](c),
  kiddieTax: (c) => KIDDIE_TAX_KINDS[c.kind](c),
  iraContributions,
  workplaceDeferrals,
  specialAdjustments,
  centArithmetic,
  taxBrackets,
  eicYearTables,
  traderElection,
  studentRecords,
  amendedReturn,
  surtaxLines,
  individualLimits,
  itemizedLimits,
};

export function runIndividualReturnSync(extraForms) {
  return Object.fromEntries(Object.entries(EVALUATORS).map(([key, evaluate]) => [key, (extraForms[key] ?? []).map(evaluate)]));
}
