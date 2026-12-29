import { isIraDistribution } from "../core/form-1099r-helpers.js";
import { taxParamsFor } from "../core/params.js";
import { type TaxReturnInputDraft, TaxYearSchema } from "../core/schemas.js";
import { disabilityPensionReview } from "../disability-retirement.js";
import { type Inventory, openingInventory, reconcileInventory } from "./inventory.js";

const questionIds = [
  "states",
  "household",
  "jobs",
  "spouseJobs",
  "banks",
  "closed",
  "rollover",
  "governmentPension",
  "other",
  "rental",
  "breaksRetirementEdu",
  "breaksSelfEmployed",
  "breaksHomeSale",
  "breaksSpecialized",
] as const;
export type QuestionId = (typeof questionIds)[number];
export type Answers = Partial<Record<QuestionId, string>>;
const ORDINARY_PENSION = { iraSepSimple: false, isRothConversion: false, box7DistributionCode: "7" };
const counts = ["0", "1", "2", "3", "4", "5", "more", "unsure"];
const choices = ["yes", "no", "unsure"];
export function optionsFor(id: QuestionId) {
  return id === "jobs" || id === "spouseJobs" || id === "banks" ? counts : choices;
}

export interface PriorHints {
  priorTaxYear?: number;
  hadBankInterest?: boolean;
  hadRetirement?: boolean;
  hadSideGig?: boolean;
  hadBrokerage?: boolean;
}

interface Question {
  id: QuestionId;
  label: string;
  hint: string;
  options: string[];
  anchor?: string;
}

export function planInterview(
  input: TaxReturnInputDraft,
  answers: Answers = {},
  prior?: PriorHints | null,
  expected: readonly string[] = [],
  inventory: Inventory = openingInventory(input),
) {
  if (!TaxYearSchema.safeParse(input.taxYear).success) throw new RangeError("Unsupported tax year");
  const questions: Question[] = [];
  const review: string[] = [];
  const missing: string[] = [];
  const priorMatches = prior?.priorTaxYear !== undefined && prior.priorTaxYear === Number(input.taxYear) - 1;
  const last = priorMatches ? prior : null;
  function ask(id: QuestionId, label: string, hint: string, anchor?: string) {
    const options = optionsFor(id);
    questions.push(anchor ? { id, label, hint, options, anchor } : { id, label, hint, options });
    const answer = answers[id];
    if (answer === "unsure") review.push(label);
    return answer && options.includes(answer) ? answer : undefined;
  }
  if (ask("states", "Did you live or work in more than one state?", "Include moves and work across state lines.") === "yes") {
    review.push(
      "Add a partYearStates entry for each state: full_year, part_year with move dates, or nonresident, and the income each state taxes.",
    );
  }
  if (
    ask(
      "household",
      "Did your marriage or dependent situation change?",
      "Include births, custody changes and anyone you stopped supporting.",
    ) === "yes"
  ) {
    review.push("Revisit filing status, dependents and care expenses in your return.");
  }
  function compare(id: QuestionId, label: string, hint: string, found: number, document: string) {
    const answer = ask(id, label, hint);
    if (answer === "more") review.push(`Check all ${document} records individually.`);
    if (!answer || answer === "more" || answer === "unsure") return answer;
    if (Number(answer) > found) missing.push(`${document} · ${found} of ${answer} entered`);
    if (Number(answer) < found) review.push(`More ${document} records than expected. Check duplicates and corrections.`);
    return answer;
  }
  const wages = input.w2s ?? [];
  const joint =
    input.filingStatus && taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const certain = wages.filter((w) => !w.ownerUncertain);
  if (certain.length !== wages.length || (!joint && certain.some((w) => w.owner === "spouse")))
    review.push("Check who earned each W-2 before counting it.");
  compare(
    "jobs",
    "How many W-2s do you expect for yourself?",
    "Include former employers. Look in payroll portals or the mail.",
    certain.filter((w) => w.owner === "primary").length,
    "Your W-2s",
  );
  if (joint)
    compare(
      "spouseJobs",
      "How many W-2s does your spouse expect?",
      "Count separately even if you work for the same employer.",
      certain.filter((w) => w.owner === "spouse").length,
      "Spouse W-2s",
    );
  const banks = input.form1099Ints ?? [];
  const bankAnswer = compare(
    "banks",
    "How many bank interest statements do you expect?",
    (last?.hadBankInterest ? "Last year showed interest. " : "") +
      "Look for 1099-INT in each bank’s tax documents, including closed accounts.",
    banks.length,
    "Interest statements",
  );
  if (last?.hadBankInterest || expected.includes("bank_interest") || banks.length || (bankAnswer && bankAnswer !== "0")) {
    if (
      ask("closed", "Did you close or switch any interest-bearing accounts?", "Check the final statement even if no tax form arrived.") ===
      "yes"
    )
      review.push("Check final interest from closed accounts.");
  }
  const disability = disabilityPensionReview(input);
  if (disability) review.push(disability.message);
  if (input.form1099Rs?.length || last?.hadRetirement || expected.includes("retirement_hsa")) {
    if (
      ask("rollover", "Did you move retirement money between accounts?", "Look for a 1099-R and confirmation from the receiving plan.") ===
      "yes"
    )
      review.push("Review rollover treatment before relying on the taxable amount.");
  }
  if (
    input.form1099Rs?.some((form) => !isIraDistribution({ ...ORDINARY_PENSION, ...form }) && form.governmentRetirementType === undefined)
  ) {
    if (
      ask(
        "governmentPension",
        "Is any pension from military service or a government job?",
        "Some states do not tax military retired pay or certain government pensions.",
      ) === "yes"
    )
      review.push("Set governmentRetirementType on each pension Form 1099-R so the state return can deduct it.");
  }
  if (expected.includes("w2") && wages.length === 0) review.push("Enter Form W-2 from each employer.");
  if (
    expected.includes("brokerage") &&
    (input.form1099Divs?.length ?? 0) === 0 &&
    !(input.capitalLots ?? []).some((lot) => lot.source === "1099-b")
  ) {
    review.push("Enter brokerage 1099-DIV dividends and 1099-B capital lots.");
  }
  if (
    expected.includes("side_gig") &&
    (input.form1099Necs?.length ?? 0) === 0 &&
    (input.form1099Miscs?.length ?? 0) === 0 &&
    (input.form1099Ks?.length ?? 0) === 0 &&
    (input.scheduleCNetProfitCents ?? 0) === 0
  ) {
    review.push("Enter self-employment 1099-NEC, 1099-MISC, 1099-K, or Schedule C records.");
  }
  if (expected.includes("social_security") && (input.ssa1099s?.length ?? 0) === 0) {
    review.push("Enter Form SSA-1099 Social Security benefits.");
  }
  if (expected.includes("crypto") && !(input.capitalLots ?? []).some((lot) => lot.source === "crypto")) {
    review.push("Enter digital asset disposals from Form 1099-DA or crypto CSVs.");
  }
  if (
    expected.includes("home_education") &&
    (input.form1098Es?.length ?? 0) === 0 &&
    (input.scheduleA?.mortgageInterestCents ?? 0) === 0 &&
    input.studentLoanInterest === undefined &&
    input.form8863 === undefined &&
    input.homeSale === undefined
  ) {
    review.push("Enter Form 1098 mortgage or Form 1098-E student loan interest and education expenses.");
  }
  const otherAnswer = ask(
    "other",
    "Did you receive other income, even without a form?",
    last?.hadSideGig || last?.hadBrokerage
      ? "Last year suggests business or investment income. Check for changes."
      : expected.includes("side_gig") || expected.includes("brokerage")
        ? "Your checklist suggests business or investment income. Check for changes."
        : "Include rental property, investments, freelance work, benefits and new accounts.",
  );
  if (otherAnswer === "yes") review.push("Check that all other income is included and supported by the filer.");
  if (otherAnswer === "yes" || answers.rental !== undefined || (input.scheduleEProperties?.length ?? 0) > 0) {
    if (
      ask(
        "rental",
        "Did you rent out a property you own?",
        "Have rent, expenses, the purchase date, and the building's share of the price ready.",
      ) === "yes"
    ) {
      review.push(
        "Enter each rental in scheduleEProperties, its building and appliances in form4562.assets, any prior suspended loss, and which state it is in.",
      );
    }
  }
  const hasRetEdu =
    input.educatorExpenses !== undefined ||
    input.iraDeduction !== undefined ||
    input.qcd !== undefined ||
    input.studentLoanInterest !== undefined ||
    input.saversCredit !== undefined ||
    input.adoptionCredit !== undefined;
  if (
    otherAnswer === "yes" ||
    answers.breaksRetirementEdu !== undefined ||
    last?.hadRetirement ||
    expected.includes("retirement_hsa") ||
    expected.includes("home_education") ||
    hasRetEdu
  ) {
    if (
      ask(
        "breaksRetirementEdu",
        "Did you contribute to an IRA, pay student loan interest, or have educator expenses?",
        "Includes traditional/Roth IRA, Form 1098-E student loan interest, QCDs, Saver’s credit, adoption, and K-12 supplies.",
        "review-section-breaks-retirementEdu",
      ) === "yes"
    ) {
      review.push("Enter IRA, student loan, educator, Saver’s, or adoption details in Individual tax breaks.");
    }
  }
  const hasSeBreaks =
    input.homeOffice !== undefined ||
    input.seRetirement !== undefined ||
    input.seHealthInsurance !== undefined ||
    (input.form1099Necs?.length ?? 0) > 0 ||
    (input.form1099Miscs?.length ?? 0) > 0 ||
    (input.form1099Ks?.length ?? 0) > 0;
  if (
    otherAnswer === "yes" ||
    answers.breaksSelfEmployed !== undefined ||
    last?.hadSideGig ||
    expected.includes("side_gig") ||
    hasSeBreaks
  ) {
    if (
      ask(
        "breaksSelfEmployed",
        "Did you have self-employed retirement, health insurance, or a home office?",
        "For freelance or Schedule C work: SEP/Solo 401(k), SE health premiums, or home office sq ft.",
        "review-section-breaks-selfEmployed",
      ) === "yes"
    ) {
      review.push("Enter home office, SEP/Solo 401(k), or SE health insurance in Individual tax breaks.");
    }
  }
  if (
    otherAnswer === "yes" ||
    answers.breaksHomeSale !== undefined ||
    expected.includes("home_education") ||
    input.homeSale !== undefined
  ) {
    if (
      ask(
        "breaksHomeSale",
        "Did you sell your main home?",
        "Check closing statements and ownership/use months for the Section 121 exclusion.",
        "review-section-breaks-homeSale",
      ) === "yes"
    ) {
      review.push("Enter main home sale price, basis, and ownership/use months in Individual tax breaks.");
    }
  }
  const hasSpecialized =
    input.form8396 !== undefined ||
    input.form4562 !== undefined ||
    input.form6252 !== undefined ||
    input.form8815 !== undefined ||
    input.form8824 !== undefined ||
    (input.investmentInterestExpenseCents ?? 0) > 0 ||
    (input.priorYearInvestmentInterestCarryforwardCents ?? 0) > 0 ||
    (input.electQualifiedDividendsAndLtcgCents ?? 0) > 0;
  if (
    otherAnswer === "yes" ||
    answers.breaksSpecialized !== undefined ||
    last?.hadBrokerage ||
    expected.includes("brokerage") ||
    hasSpecialized
  ) {
    if (
      ask(
        "breaksSpecialized",
        "Did you have depreciation, installment sales, 1031 exchanges, MCC, savings bonds, or investment interest?",
        "Covers Forms 4562, 6252, 8824, 8396, 8815, and Form 4952 investment interest.",
        "review-section-breaks-specialized",
      ) === "yes"
    ) {
      review.push("Enter specialized deductions or forms in Individual tax breaks.");
    }
  }
  const next = questions.find((q) => !q.options.includes(answers[q.id] ?? ""))?.id ?? null;
  return { version: 1, questions, next, missing, review, documents: reconcileInventory(input, inventory) };
}
