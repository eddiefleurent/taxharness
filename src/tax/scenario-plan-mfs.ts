import { sumSafeCents } from "./core/money.js";
import { miscOwner } from "./core/params.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "./core/schemas.js";
import {
  partitionCapitalLots,
  partitionEquityCompFacts,
  partitionForm1099Divs,
  partitionForm1099Ints,
  partitionForm4562,
  partitionForm5329,
  partitionHsa,
  partitionIlCredits,
  partitionNyLocalResidency,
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
    base.form2106?.owner === "spouse" ||
    base.qcd?.spouse !== undefined ||
    base.saversCredit?.spouse !== undefined ||
    base.homeOffice?.owner === "spouse" ||
    base.seRetirement?.owner === "spouse" ||
    base.seHealthInsurance?.owner === "spouse" ||
    (base.form4562?.assets ?? []).some((a) => a.owner === "spouse") ||
    base.form5329?.spouseRmd !== undefined ||
    base.form5329?.spouseTraditionalIraExcess !== undefined ||
    base.form5329?.spouseRothIraExcess !== undefined
  );
}

function hasUnownedJointForms(base: TaxReturnInput): boolean {
  return (
    base.form6252 !== undefined ||
    base.form8824 !== undefined ||
    base.homeSale !== undefined ||
    base.form6781 !== undefined ||
    base.section1244 !== undefined ||
    base.opportunityZones !== undefined ||
    (base.worthlessSecurities?.length ?? 0) > 0 ||
    (base.nonbusinessBadDebts?.length ?? 0) > 0 ||
    base.traderMtm !== undefined ||
    base.oilGasBreaks !== undefined ||
    base.form4684 !== undefined ||
    base.involuntaryConversion !== undefined ||
    base.nolCarryforward !== undefined ||
    base.form2555 !== undefined ||
    base.form3903 !== undefined ||
    base.legalFeeAdjustments !== undefined ||
    base.irc1341Repayment !== undefined ||
    base.scheduleJ !== undefined ||
    base.scheduleR !== undefined ||
    base.statutoryExclusions !== undefined ||
    base.acceleratedDeathBenefits !== undefined ||
    (base.form1099Ltcs?.length ?? 0) > 0 ||
    base.form8396 !== undefined ||
    base.form5695 !== undefined ||
    base.form8815 !== undefined ||
    base.adoptionCredit !== undefined ||
    base.scheduleH !== undefined ||
    base.form982 !== undefined ||
    (base.form1099Cs?.length ?? 0) > 0 ||
    (base.scheduleEProperties?.length ?? 0) > 0 ||
    (base.passiveActivities?.length ?? 0) > 0 ||
    base.scheduleEOrdinaryIncomeCents !== 0 ||
    base.form4797Section1231GainCents !== 0 ||
    base.k1ShortTermCapitalGainCents !== 0 ||
    base.k1LongTermCapitalGainCents !== 0 ||
    base.additionalIncomeCents !== 0 ||
    base.adjustmentsToIncomeCents !== 0 ||
    (base.gamblingWinningsCents ?? 0) > 0 ||
    (base.alaskaPermanentFundDividendsCents ?? 0) > 0 ||
    base.isoBargainElementCents > 0 ||
    (base.isoExercises?.length ?? 0) > 0 ||
    base.form8863 !== undefined ||
    base.form8962 !== undefined ||
    base.earnedIncomeCredit !== undefined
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
  const [eqFacts1, eqFacts2] = partitionEquityCompFacts(base.equityCompFacts, base.capitalLots);
  const [hsa1, hsa2] = partitionHsa(base.hsa);
  const [f53291, f53292] = partitionForm5329(base.form5329);
  const [f45621, f45622] = partitionForm4562(base.form4562);
  const [nyRes1, nyRes2] = partitionNyLocalResidency(base.nyLocalResidency);
  const [ilCred1, ilCred2] = partitionIlCredits(base.ilCredits);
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
  if (hasUnownedJointForms(base)) {
    notes.push(
      "Unowned forms or schedules without an owner tag were assigned to the primary MFS return to avoid double-counting; actual MFS results depend on separate asset ownership.",
    );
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

  const primaryQcd = base.qcd?.primary ? { ...base.qcd, spouse: undefined } : undefined;
  const spouseQcd = base.qcd?.spouse
    ? { primary: base.qcd.spouse, spouse: undefined, charitableCashIncludesQcd: base.qcd.charitableCashIncludesQcd }
    : undefined;
  const primarySavers = base.saversCredit ? { primary: base.saversCredit.primary, spouse: undefined } : undefined;
  const spouseSavers = base.saversCredit?.spouse ? { primary: base.saversCredit.spouse, spouse: undefined } : undefined;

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
    equityCompFacts: eqFacts1,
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
    homeOffice: base.homeOffice?.owner === "spouse" ? undefined : base.homeOffice,
    seRetirement: base.seRetirement?.owner === "spouse" ? undefined : base.seRetirement,
    seHealthInsurance: base.seHealthInsurance?.owner === "spouse" ? undefined : base.seHealthInsurance,
    form4562: f45621,
    form5329: f53291,
    foreignEarnedIncome: feie.primary,
    hsa: hsa1,
    iraDeduction: base.iraDeduction?.primary ? { ...base.iraDeduction, spouse: undefined } : undefined,
    qcd: primaryQcd,
    saversCredit: primarySavers,
    studentLoanInterest: primaryStudentLoan,
    educatorExpenses: primaryEducator,
    obbbDeductions: primaryObbb,
    nyLocalResidency: nyRes1,
    ilCredits: ilCred1,
    scheduleA: schedA1,
    form1098s: f1098s1,
    itemizedDeductionsCents: itemized1,
    qualifiedDisasterLossCents: disaster1,
    investmentInterestExpenseCents: invExp1,
    priorYearInvestmentInterestCarryforwardCents: invCf1,
  });

  const spouse = TaxReturnInputSchema.parse({
    taxYear: base.taxYear,
    filingStatus: "mfs",
    qualifyingSurvivingSpouse: false,
    roundingMode: base.roundingMode,
    state: base.state,
    partYearStates: base.partYearStates,
    mfsLivedApartAllYear: base.mfsLivedApartAllYear,
    scheduleEMfsLivedApartAllYear: base.scheduleEMfsLivedApartAllYear,
    electItemized: base.electItemized,
    spouseItemizes: base.spouseItemizes,
    reviewedWarnings: base.reviewedWarnings,
    mctmtZone: base.mctmtZone,
    mdCounty: base.mdCounty,
    mdLocalTaxRateOverride: base.mdLocalTaxRateOverride,
    inCounty: base.inCounty,
    inNonresidentWorkCounty: base.inNonresidentWorkCounty,
    iaSchoolDistrictCode: base.iaSchoolDistrictCode,
    iaSchoolDistrictSurtaxRate: base.iaSchoolDistrictSurtaxRate,
    iaEmsSurtaxRate: base.iaEmsSurtaxRate,
    orLocalResidency: base.orLocalResidency,
    scheduleDRateGainConfirmed: base.scheduleDRateGainConfirmed,
    waCapitalGainsConfirmed: base.waCapitalGainsConfirmed,
    ptetNotElectedConfirmed: base.ptetNotElectedConfirmed,
    primaryAge: base.spouseAge,
    primaryBlind: base.spouseBlind,
    primaryClaimable: base.spouseClaimable,
    federalDependentCredits: { dependents: [] },
    w2s: w2s.spouse,
    form1099Ints: ints2,
    form1099Divs: divs2,
    form1099Rs: f1099Rs.spouse,
    form8606: base.spouseForm8606,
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
    equityCompFacts: eqFacts2,
    scheduleCNetProfitCents: spouseScalarProfit,
    scheduleCExpensesCents: spouseScalarExpenses,
    scheduleCOwner: "primary",
    scheduleCBusinesses: businesses.spouse,
    k1s: k1s.spouse,
    scheduleK1s: scheduleK1s.spouse,
    qbiTrades: base.qbiTrades?.filter((t) => t.seOwner === "spouse").map((t) => ({ ...t, seOwner: "primary" as const })),
    scheduleF: base.scheduleF?.owner === "spouse" ? { ...base.scheduleF, owner: "primary" as const } : undefined,
    clergyTax: base.clergyTax?.owner === "spouse" ? { ...base.clergyTax, owner: "primary" as const } : undefined,
    form2106: base.form2106?.owner === "spouse" ? { ...base.form2106, owner: "primary" as const } : undefined,
    homeOffice: base.homeOffice?.owner === "spouse" ? { ...base.homeOffice, owner: "primary" as const } : undefined,
    seRetirement: base.seRetirement?.owner === "spouse" ? { ...base.seRetirement, owner: "primary" as const } : undefined,
    seHealthInsurance: base.seHealthInsurance?.owner === "spouse" ? { ...base.seHealthInsurance, owner: "primary" as const } : undefined,
    form4562: f45622,
    form5329: f53292,
    foreignEarnedIncome: feie.spouse,
    hsa: hsa2,
    iraDeduction: base.iraDeduction?.spouse ? { ...base.iraDeduction, primary: base.iraDeduction.spouse, spouse: undefined } : undefined,
    qcd: spouseQcd,
    saversCredit: spouseSavers,
    studentLoanInterest: spouseStudentLoan,
    educatorExpenses: spouseEducator,
    obbbDeductions: spouseObbb,
    nyLocalResidency: nyRes2,
    ilCredits: ilCred2,
    scheduleA: schedA2,
    form1098s: f1098s2,
    itemizedDeductionsCents: itemized2,
    qualifiedDisasterLossCents: disaster2,
    investmentInterestExpenseCents: invExp2,
    priorYearInvestmentInterestCarryforwardCents: invCf2,
  });

  return { primary, spouse, notes };
}

export function buildSpouseMfsInput(base: TaxReturnInput): TaxReturnInput {
  return buildMfsSplitInputs(base).spouse;
}
