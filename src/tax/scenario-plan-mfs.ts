import { sumSafeCents } from "./core/money.js";
import { miscOwner } from "./core/params.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "./core/schemas.js";
import {
  partitionCapitalLots,
  partitionForm1099Divs,
  partitionForm1099Ints,
  partitionHsa,
  splitCents,
  splitForm1098s,
  splitOptionalCents,
  splitScheduleA,
} from "./scenario-plan-mfs-split.js";

function partitionOwned<T extends { owner?: "primary" | "spouse" }>(items: readonly T[]): { primary: T[]; spouse: T[] } {
  const primary: T[] = [];
  const spouse: T[] = [];
  for (const item of items) {
    if (item.owner === "spouse") spouse.push({ ...item, owner: "primary" });
    else primary.push(item);
  }
  return { primary, spouse };
}

function partitionOptionalOwned<T extends { owner?: "primary" | "spouse" }>(
  items: readonly T[] | undefined,
): { primary: T[] | undefined; spouse: T[] | undefined } {
  if (!items) return { primary: undefined, spouse: undefined };
  return partitionOwned(items);
}

export function hasSpouseDataOnReturn(base: TaxReturnInput): boolean {
  return (
    base.w2s.some((w) => w.owner === "spouse") ||
    base.form1099Ints.some((f) => f.owner === "spouse" || f.owner === "joint") ||
    base.form1099Divs.some((f) => f.owner === "spouse" || f.owner === "joint") ||
    base.form1099Rs.some((f) => f.owner === "spouse") ||
    base.form1099Necs.some((f) => f.owner === "spouse") ||
    base.form1099Miscs.some((f) => miscOwner(f, base) === "spouse") ||
    base.form1099Gs.some((f) => f.owner === "spouse") ||
    base.form1099Ks.some((f) => f.owner === "spouse") ||
    base.formW2Gs.some((f) => f.owner === "spouse") ||
    base.form1098Es.some((f) => f.owner === "spouse") ||
    base.form1099SAs.some((f) => f.owner === "spouse") ||
    base.form1099Qs.some((f) => f.owner === "spouse") ||
    base.ssa1099s.some((s) => s.recipient === "spouse") ||
    base.capitalLots.some((lot) => lot.owner === "spouse" || lot.owner === "joint") ||
    (base.scheduleCBusinesses ?? []).some((b) => b.owner === "spouse") ||
    base.spouseScheduleCNetProfitCents !== 0 ||
    (base.scheduleCOwner === "spouse" && base.scheduleCNetProfitCents !== 0) ||
    base.spouseForm8606 !== undefined ||
    (base.k1s ?? []).some((k) => k.owner === "spouse") ||
    (base.scheduleK1s ?? []).some((k) => k.owner === "spouse") ||
    base.scheduleF?.owner === "spouse" ||
    base.clergyTax?.owner === "spouse" ||
    base.form2106?.owner === "spouse"
  );
}

export function buildMfsSplitInputs(base: TaxReturnInput): { primary: TaxReturnInput; spouse: TaxReturnInput; notes: string[] } {
  const notes: string[] = [];
  const [schedA1, schedA2] = splitScheduleA(base.scheduleA);
  const [f1098s1, f1098s2] = splitForm1098s(base.form1098s);
  const [itemized1, itemized2] = splitCents(base.itemizedDeductionsCents);
  const [disaster1, disaster2] = splitOptionalCents(base.qualifiedDisasterLossCents);
  const [invExp1, invExp2] = splitOptionalCents(base.investmentInterestExpenseCents);
  const [invCf1, invCf2] = splitOptionalCents(base.priorYearInvestmentInterestCarryforwardCents);
  const [ints1, ints2, splitInts] = partitionForm1099Ints(base.form1099Ints);
  const [divs1, divs2, splitDivs] = partitionForm1099Divs(base.form1099Divs);
  const [lots1, lots2, splitLots] = partitionCapitalLots(base.capitalLots);
  const [hsa1, hsa2] = partitionHsa(base.hsa);
  const w2s = partitionOwned(base.w2s);
  const f1099Rs = partitionOwned(base.form1099Rs);
  const f1099Necs = partitionOwned(base.form1099Necs);
  const f1099Gs = partitionOwned(base.form1099Gs);
  const f1099Ks = partitionOwned(base.form1099Ks);
  const fW2Gs = partitionOwned(base.formW2Gs);
  const f1098Es = partitionOwned(base.form1098Es);
  const f1099SAs = partitionOwned(base.form1099SAs);
  const f1099Qs = partitionOwned(base.form1099Qs);
  const businesses = partitionOptionalOwned(base.scheduleCBusinesses);
  const k1s = partitionOptionalOwned(base.k1s);
  const scheduleK1s = partitionOptionalOwned(base.scheduleK1s);
  const feie = partitionOptionalOwned(base.foreignEarnedIncome);

  const hasJointItemized =
    base.scheduleA !== undefined ||
    base.itemizedDeductionsCents > 0 ||
    (base.form1098s?.length ?? 0) > 0 ||
    (base.qualifiedDisasterLossCents ?? 0) > 0;
  if (hasJointItemized) {
    notes.push(
      "MFJ-to-MFS comparison allocated joint itemized deductions 50/50 and coordinated the IRC section 63(c)(6)(A) itemized/standard election across both spouses; actual MFS results depend on separate payment tracing and community-property rules.",
    );
  }
  if (splitInts || splitDivs || splitLots) {
    notes.push("Jointly owned investment income/capital lots were split 50/50 between primary and spouse MFS returns.");
  }

  const primaryScalarProfit = base.scheduleCOwner === "primary" ? base.scheduleCNetProfitCents : 0;
  const primaryScalarExpenses = base.scheduleCOwner === "primary" ? base.scheduleCExpensesCents : 0;
  const spouseScalarProfit = sumSafeCents([
    base.spouseScheduleCNetProfitCents,
    base.scheduleCOwner === "spouse" ? base.scheduleCNetProfitCents : 0,
  ]);
  const spouseScalarExpenses = base.scheduleCOwner === "spouse" ? base.scheduleCExpensesCents : 0;
  const primaryMiscs = base.form1099Miscs.filter((f) => miscOwner(f, base) !== "spouse").map((f) => ({ ...f, owner: "primary" as const }));
  const spouseMiscs = base.form1099Miscs.filter((f) => miscOwner(f, base) === "spouse").map((f) => ({ ...f, owner: "primary" as const }));
  const primarySsa = base.ssa1099s.filter((s) => (s.recipient ?? "primary") !== "spouse");
  const spouseSsa = base.ssa1099s.filter((s) => s.recipient === "spouse").map((s) => ({ ...s, recipient: "primary" as const }));

  const primaryStudentLoan = base.studentLoanInterest
    ? {
        ...base.studentLoanInterest,
        owner: "primary" as const,
        interestPaidCents: base.studentLoanInterest.owner === "spouse" ? 0 : base.studentLoanInterest.interestPaidCents,
        spouseInterestPaidCents: 0,
      }
    : undefined;
  const spouseStudentLoanTotal = base.studentLoanInterest
    ? sumSafeCents([
        base.studentLoanInterest.spouseInterestPaidCents ?? 0,
        base.studentLoanInterest.owner === "spouse" ? base.studentLoanInterest.interestPaidCents : 0,
      ])
    : 0;
  const spouseStudentLoan =
    base.studentLoanInterest && spouseStudentLoanTotal > 0
      ? { ...base.studentLoanInterest, owner: "primary" as const, interestPaidCents: spouseStudentLoanTotal, spouseInterestPaidCents: 0 }
      : undefined;

  const primaryEducator = base.educatorExpenses
    ? { ...base.educatorExpenses, spouseExpensesCents: 0, spouseEligibleEducator: false }
    : undefined;
  const spouseEducator =
    base.educatorExpenses && base.educatorExpenses.spouseExpensesCents > 0
      ? {
          primaryExpensesCents: base.educatorExpenses.spouseExpensesCents,
          spouseExpensesCents: 0,
          primaryEligibleEducator: base.educatorExpenses.spouseEligibleEducator,
          spouseEligibleEducator: false,
        }
      : undefined;

  const primaryObbb = base.obbbDeductions
    ? { ...base.obbbDeductions, spouseAge65OrOlder: false, spouseQualifiedOvertimeCents: undefined }
    : undefined;
  const spouseObbb =
    base.obbbDeductions && (base.obbbDeductions.spouseAge65OrOlder || (base.obbbDeductions.spouseQualifiedOvertimeCents ?? 0) > 0)
      ? {
          primaryAge65OrOlder: base.obbbDeductions.spouseAge65OrOlder,
          primaryQualifiedOvertimeCents: base.obbbDeductions.spouseQualifiedOvertimeCents,
        }
      : undefined;

  const primary = TaxReturnInputSchema.parse({
    ...base,
    filingStatus: "mfs",
    qualifyingSurvivingSpouse: false,
    spouseAge: undefined,
    spouseBlind: undefined,
    spouseClaimable: undefined,
    w2s: w2s.primary,
    form1099Ints: ints1,
    form1099Divs: divs1,
    form1099Rs: f1099Rs.primary,
    form8606: base.form8606,
    spouseForm8606: undefined,
    ssa1099s: primarySsa,
    form1099Necs: f1099Necs.primary,
    form1099Miscs: primaryMiscs,
    form1099Gs: f1099Gs.primary,
    form1099Ks: f1099Ks.primary,
    formW2Gs: fW2Gs.primary,
    form1098Es: f1098Es.primary,
    form1099SAs: f1099SAs.primary,
    form1099Qs: f1099Qs.primary,
    capitalLots: lots1,
    scheduleCNetProfitCents: primaryScalarProfit,
    scheduleCExpensesCents: primaryScalarExpenses,
    spouseScheduleCNetProfitCents: 0,
    scheduleCOwner: "primary",
    scheduleCBusinesses: businesses.primary,
    k1s: k1s.primary,
    scheduleK1s: scheduleK1s.primary,
    qbiTrades: base.qbiTrades?.filter((t) => t.seOwner !== "spouse"),
    scheduleF: base.scheduleF?.owner === "spouse" ? undefined : base.scheduleF,
    clergyTax: base.clergyTax?.owner === "spouse" ? undefined : base.clergyTax,
    form2106: base.form2106?.owner === "spouse" ? undefined : base.form2106,
    foreignEarnedIncome: feie.primary,
    hsa: hsa1,
    iraDeduction: base.iraDeduction?.primary ? { ...base.iraDeduction, spouse: undefined } : undefined,
    studentLoanInterest: primaryStudentLoan,
    educatorExpenses: primaryEducator,
    obbbDeductions: primaryObbb,
    scheduleA: schedA1,
    form1098s: f1098s1,
    itemizedDeductionsCents: itemized1,
    qualifiedDisasterLossCents: disaster1,
    investmentInterestExpenseCents: invExp1,
    priorYearInvestmentInterestCarryforwardCents: invCf1,
  });

  const spouse = TaxReturnInputSchema.parse({
    ...base,
    filingStatus: "mfs",
    qualifyingSurvivingSpouse: false,
    primaryAge: base.spouseAge,
    spouseAge: undefined,
    primaryBlind: base.spouseBlind,
    spouseBlind: undefined,
    primaryClaimable: base.spouseClaimable,
    spouseClaimable: undefined,
    w2s: w2s.spouse,
    form1099Ints: ints2,
    form1099Divs: divs2,
    form1099Rs: f1099Rs.spouse,
    form8606: base.spouseForm8606,
    spouseForm8606: undefined,
    ssa1099s: spouseSsa,
    form1099Necs: f1099Necs.spouse,
    form1099Miscs: spouseMiscs,
    form1099Gs: f1099Gs.spouse,
    form1099Ks: f1099Ks.spouse,
    formW2Gs: fW2Gs.spouse,
    form1098Es: f1098Es.spouse,
    form1099SAs: f1099SAs.spouse,
    form1099Qs: f1099Qs.spouse,
    capitalLots: lots2,
    scheduleCNetProfitCents: spouseScalarProfit,
    scheduleCExpensesCents: spouseScalarExpenses,
    spouseScheduleCNetProfitCents: 0,
    scheduleCOwner: "primary",
    scheduleCBusinesses: businesses.spouse,
    k1s: k1s.spouse,
    scheduleK1s: scheduleK1s.spouse,
    qbiTrades: base.qbiTrades?.filter((t) => t.seOwner === "spouse").map((t) => ({ ...t, seOwner: "primary" as const })),
    scheduleF: base.scheduleF?.owner === "spouse" ? { ...base.scheduleF, owner: "primary" as const } : undefined,
    clergyTax: base.clergyTax?.owner === "spouse" ? { ...base.clergyTax, owner: "primary" as const } : undefined,
    form2106: base.form2106?.owner === "spouse" ? { ...base.form2106, owner: "primary" as const } : undefined,
    foreignEarnedIncome: feie.spouse,
    hsa: hsa2,
    iraDeduction: base.iraDeduction?.spouse ? { ...base.iraDeduction, primary: base.iraDeduction.spouse, spouse: undefined } : undefined,
    studentLoanInterest: spouseStudentLoan,
    educatorExpenses: spouseEducator,
    obbbDeductions: spouseObbb,
    scheduleA: schedA2,
    form1098s: f1098s2,
    itemizedDeductionsCents: itemized2,
    qualifiedDisasterLossCents: disaster2,
    investmentInterestExpenseCents: invExp2,
    priorYearInvestmentInterestCarryforwardCents: invCf2,
    additionalIncomeCents: 0,
    adjustmentsToIncomeCents: 0,
    scheduleEOrdinaryIncomeCents: 0,
    scheduleEProperties: undefined,
    passiveActivities: undefined,
    form4797Section1231GainCents: 0,
    k1ShortTermCapitalGainCents: 0,
    k1LongTermCapitalGainCents: 0,
    gamblingWinningsCents: undefined,
    alaskaPermanentFundDividendsCents: undefined,
    priorShortTermLossCarryforwardCents: 0,
    priorLongTermLossCarryforwardCents: 0,
    fedEstimatedPaymentsCents: 0,
    ncEstimatedPaymentsCents: 0,
    stateEstimatedPaymentsCents: undefined,
    federalDependentCredits: { dependents: [] },
    dependentCareExpensesCents: 0,
    employerDependentCareBenefitsCents: 0,
    form8863: undefined,
    form8962: undefined,
    earnedIncomeCredit: undefined,
    isoBargainElementCents: 0,
    isoExercises: undefined,
    privateActivityBondInterestCents: 0,
    priorYearAmtCreditCents: 0,
    scheduleH: undefined,
    form982: undefined,
    form1099Cs: undefined,
  });

  return { primary, spouse, notes };
}

export function buildSpouseMfsInput(base: TaxReturnInput): TaxReturnInput {
  return buildMfsSplitInputs(base).spouse;
}
