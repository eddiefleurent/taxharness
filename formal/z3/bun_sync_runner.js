import { calculateQdcgTax, calculateScheduleDTaxWorksheet } from "./src/tax/brackets.ts";
import { linearPhaseoutCents, steppedPhaseoutCents, ratioPhaseoutCents } from "./src/tax/core/tapers.ts";
import { taxTableBandMidpointCents, computePrintedTariffTaxCents } from "./src/tax/core/printed-tariff.ts";
import { miscOwner, taxParamsFor } from "./src/tax/core/params.ts";
import { calculateQbiDeduction } from "./src/tax/form-8995a.ts";
import { makeLineMath } from "./src/tax/core/line-math.ts";
import { applyCapitalLossCarryforward } from "./src/tax/schedule-d.ts";
import { calculateScheduleA } from "./src/tax/schedule-a.ts";
import { limitPassiveRentalLoss } from "./src/tax/form-8582.ts";
import { calculateHsaDeduction } from "./src/tax/core/form-8889.ts";
import { calculateDependentCredits } from "./src/tax/dependent-credits.ts";
import { calculateSelfEmploymentTax, form1099MiscOtherIncomeCents, form1099MiscSeCents } from "./src/tax/core/self-employment.ts";
import { applyForm8801Credit, calculateTentativeForm6251, privateActivityBondInterestCentsFor } from "./src/tax/form-6251.ts";
import { calculateForm8606, calculateRetirementDistributions } from "./src/tax/form-8606.ts";
import { evaluateForm2210SafeHarbor } from "./src/tax/form-2210.ts";
import { calculateForm2441 } from "./src/tax/core/form-2441.ts";
import { calculateObbbDeductions } from "./src/tax/obbb-deductions.ts";
import { calculateForm8962, Form8962InputSchema } from "./src/tax/core/form-8962.ts";
import { calculateSocialSecurityBenefits } from "./src/tax/core/social-security.ts";
import { TaxReturnInputSchema } from "./src/tax/core/schemas.ts";
// Root-relative because bun_sync.py runs this via `bun -e` with cwd at repo root.
import { runFederalGroup } from "./formal/z3/bun_sync_runner_federal.js";
import { runLossAmendment } from "./formal/z3/bun_sync_runner_loss_amendment.js";
import { runReconcilers } from "./formal/z3/bun_sync_runner_reconcilers.js";
import { runForm8582Activities } from "./formal/z3/bun_sync_form8582_activities.js";
import { runForm461, runWorksheetB } from "./formal/z3/bun_sync_business_loss_credit_rows.js";
import { evalFormCollectionExpansionRow } from "./formal/z3/bun_sync_form_collection_expansion.js"; import { evalFederalStateAllocationsRow } from "./formal/z3/bun_sync_federal_state_allocations.js";
import { runScheduleAValidation } from "./formal/z3/bun_sync_runner_schedule_a_validation.js";
import { runCoreSyncChecks } from "./formal/z3/bun_sync_runner_core_checks.js";
import { runCoreFederalSync } from "./formal/z3/bun_sync_runner_core_federal.js"; import { runCreditsFormsSync } from "./formal/z3/bun_sync_runner_credits_forms.js"; import { runCreditCarryoverSync } from "./formal/z3/bun_sync_runner_credit_carryover.js"; import { runForm1116Sync } from "./formal/z3/bun_sync_runner_form_1116.js"; import { runCapitalDeferralSync } from "./formal/z3/bun_sync_runner_capital_deferral.js"; import { runBusinessDeductionsSync } from "./formal/z3/bun_sync_runner_business_deductions.js"; import { runCapitalAssetsSync } from "./formal/z3/bun_sync_runner_capital_assets.js"; import { runBusinessPropertySync } from "./formal/z3/bun_sync_runner_business_property.js"; import { runIndividualReturnSync } from "./formal/z3/bun_sync_runner_individual_return.js";
export function runReplayInput(input) {
runCoreSyncChecks(input);
function taxInput(c, fields) {
  return TaxReturnInputSchema.parse({ taxYear: c.year, filingStatus: c.status, roundingMode: c.mode, ...fields });
}
function w2(id, owner, box3SsWagesCents, box12 = []) {
  return { id, employer: "Synthetic", owner, box1WagesCents: 0, box2FedWithheldCents: 0, box3SsWagesCents, box12 };
}
const qdcg = input.qdcg.map((c) => calculateQdcgTax(c.ti, c.ncg, taxParamsFor(c.year, c.status), c.mode));
const scheduleDWorksheet = (input.scheduleDWorksheet ?? []).map((c) =>
  calculateScheduleDTaxWorksheet(c.ti, c.ncg, c.s1250, taxParamsFor(c.year, c.status), c.mode, c.rate28, c.line10Cap),
);
const qbi = input.qbi.map((c) => {
  const math = makeLineMath(c.mode);
  return calculateQbiDeduction(
    {
      priorQbiLossCarryforwardCents: c.prior,
      priorQbiSstbLossCarryforwardCents: c.priorSstb ?? 0,
      qbiIsSstb: c.sstb,
      qbiMaterialParticipation: c.matPart ?? false,
      qbiW2WagesCents: c.wages,
      qbiUbiaCents: c.ubia,
      ...(c.trades !== undefined ? { qbiTrades: c.trades } : {}),
    },
    taxParamsFor(c.year, c.status),
    {
      taxableIncomeBeforeQbiCents: c.taxable,
      netCapitalGainCents: c.gain,
      scheduleCNetProfitCents: c.scheduleC,
      deductibleHalfSeTaxCents: c.halfSe,
      seRetirementDeductionCents: c.seRetirement,
      seHealthInsuranceDeductionCents: c.seHealth,
      extractedW2WagesCents: c.extractedWages,
      extractedUbiaCents: c.extractedUbia,
      section199aDividendsCents: c.reit,
    },
    math,
  );
});
const carry = input.carry.map((c) => {
  const params = taxParamsFor(c.year, c.status);
  const combined = c.st + c.lt;
  const row = {
    combinedCapitalGainLossCents: combined,
    allowableCapitalGainLossCents: Math.max(combined, -params.federal.capitalLossDeductionLimitCents),
    netShortTermGainLossCents: c.st,
    netLongTermGainLossCents: c.lt,
    capitalLossCarryforwardCents: 0,
    shortTermCapitalLossCarryforwardCents: 0,
    longTermCapitalLossCarryforwardCents: 0,
  };
  applyCapitalLossCarryforward(row, c.ti);
  return {
    allowable: row.allowableCapitalGainLossCents,
    stCarry: row.shortTermCapitalLossCarryforwardCents,
    ltCarry: row.longTermCapitalLossCarryforwardCents,
    total: row.capitalLossCarryforwardCents,
  };
});
if (input.worksheets.scheduleA.length > 0) runScheduleAValidation();
const scheduleA = input.worksheets.scheduleA.map((c) =>
  calculateScheduleA(
    c.expenses,
    c.agi,
    taxParamsFor(c.year, c.status),
    makeLineMath(c.mode),
    c.incomeBeforeItemizing,
    0,
    c.investmentInterestCents ?? 0,
    c.gamblingWinningsCents ?? 0,
  ),
);
const form8582 = input.worksheets.form8582.map((c) => {
  const filing = taxInput(c, {
    scheduleEOrdinaryIncomeCents: c.rentalRaw,
    ...(c.emptyActivities ? { passiveActivities: [] } : {}),
    priorYearSuspendedPassiveLossCents: c.priorSuspended ?? 0,
    priorYearNonActivePassiveLossCents: c.priorNonActive ?? 0,
    priorYearActiveRentalParticipation: c.priorActive ?? true,
    disposedAllPassiveActivities: c.disposedAll ?? false,
    scheduleEActiveRentalParticipation: c.active,
    scheduleEMfsLivedApartAllYear: c.livedApart,
  });
  const { eicScheduleEInvestmentIncomeCents: _, ...rest } = limitPassiveRentalLoss(
    filing,
    taxParamsFor(c.year, c.status),
    c.incomeBefore,
    c.adjustments,
    makeLineMath(c.mode),
    c.additionalRental,
    c.royalties,
    c.halfSe,
  );
  return rest;
});
const hsa = input.worksheets.hsa.map((c) => {
  const filing = taxInput(c, {
    primaryAge: c.primaryAge, spouseAge: c.spouseAge, ...(c.primaryAge65OrOlder !== undefined || c.spouseAge65OrOlder !== undefined ? { obbbDeductions: { primaryAge65OrOlder: c.primaryAge65OrOlder, spouseAge65OrOlder: c.spouseAge65OrOlder } } : {}),
    primaryClaimable: c.primaryClaimable, spouseClaimable: c.spouseClaimable, w2s: [
      w2("hsa-primary", "primary", 0, [{ code: "W", amountCents: c.employer ?? 0 }]),
      w2("hsa-spouse", "spouse", 0, [{ code: "W", amountCents: c.spouseEmployer ?? 0 }]),
    ],
    hsa: c.noHsa ? undefined : {
      coverage: c.coverage, spouseCoverage: c.spouseCoverage, primaryFamilyLimitCents: c.agreed,
      age55OrOlder: c.primaryCatchup, spouseAge55OrOlder: c.spouseCatchup,
      directContributionsCents: c.direct, spouseDirectContributionsCents: c.spouseDirect,
      eligibleMonths: c.months, medicareStartMonth: c.medicareStartMonth, lastMonthRule: c.lastMonth,
      priorYearExcessHsaCents: c.priorExcess, yearEndAccountValueCents: c.value,
      spouseEligibleMonths: c.spouseMonths, spouseMedicareStartMonth: c.spouseMedicareStartMonth,
      spouseLastMonthRule: c.spouseLastMonth, spousePriorYearExcessHsaCents: c.spousePriorExcess,
      lastMonthRuleFailureCents: c.lastMonthFailure, qhfdFailureCents: c.qhfdFailure,
      spouseLastMonthRuleFailureCents: c.spouseLastMonthFailure, spouseQhfdFailureCents: c.spouseQhfdFailure,
    },
    form1099SAs: [
      ...(c.distributions ?? []),
      ...((c.spouseDistributions ?? []).map((d) => ({ ...d, owner: "spouse" }))),
    ],
  });
  return calculateHsaDeduction(filing, taxParamsFor(c.year, c.status), makeLineMath(c.mode));
});
const dependent = input.worksheets.dependent.map((c) => {
  const dep = (qualifyingChildUnder17) => ({ qualifyingChildUnder17, meetsCitizenshipRequirement: true, tin: "work_ssn" });
  const w2s = (c.ssWithheld || c.medicareWithheld)
    ? [{
        id: "dep-w2", employer: "Synthetic", owner: "primary",
        box1WagesCents: c.wages, box2FedWithheldCents: 0,
        socialSecurityTaxWithheldCents: c.ssWithheld ?? 0,
        box6MedicareWithheldCents: c.medicareWithheld ?? 0,
      }]
    : [];
  const filing = taxInput(c, {
    w2s,
    federalDependentCredits: {
      primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false,
      dependents: [
        ...Array.from({ length: c.children }, () => dep(true)),
        ...Array.from({ length: c.others }, () => dep(false)),
      ],
    },
  });
  const result = calculateDependentCredits(filing, taxParamsFor(c.year, c.status), makeLineMath(c.mode), {
    agiCents: c.agi, taxAfterForeignCreditCents: c.tax, wagesCents: c.wages, scheduleCNetProfitCents: c.profit,
    deductibleHalfSeTaxCents: c.halfSe, foreignTaxCreditRequiresForm1116: false,
    earnedIncomeCreditCents: c.eic ?? 0,
    excessSocialSecurityCreditCents: c.excessSs ?? 0,
    additionalMedicareWageTaxCents: c.addlMedWage ?? 0,
    additionalMedicareSeTaxCents: c.addlMedSe ?? 0,
    additionalMedicareWithheldCents: c.addlMedWithheld ?? 0,
  });
  return {
    finding: result.finding?.code, nonrefundable: result.childTaxCreditAndOdcCents,
    actc: result.additionalChildTaxCreditCents, phaseoutReductionCents: result.schedule8812?.lines[11] ?? 0,
    partIibLine25: result.schedule8812?.lines[25] ?? 0,
  };
});
if (input.worksheets.se.length > 0) {
  const params = taxParamsFor(2025, "single");
  const seNoBox7 = calculateSelfEmploymentTax(
    {
      w2s: [
        { id: "se-nobox7-1", employer: "Synthetic", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0, box3SsWagesCents: params.federal.oasdiWageBaseCents - 5, box12: [] },
        { id: "se-nobox7-2", employer: "Synthetic", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0, box3SsWagesCents: 0, box12: [] },
      ],
    },
    params,
    100_000,
    0,
    makeLineMath("cents"),
  );
  if (seNoBox7.seTaxCents !== 2679) {
    throw new RangeError(`SE omitted box7SocialSecurityTipsCents expected seTaxCents 2679, got ${seNoBox7.seTaxCents}`);
  }
}
const se = input.worksheets.se.map((c) => {
  if (c.kind === "misc") return { seCents: form1099MiscSeCents(c.misc), otherIncomeCents: form1099MiscOtherIncomeCents(c.misc), owner: miscOwner(c.misc, { scheduleCOwner: c.scheduleCOwner }) };
  const pFirst = Math.min(49, c.primaryBox3), sFirst = Math.min(49, c.spouseBox3);
  const filing = taxInput(c, { w2s: [w2("p-first", "primary", pFirst), w2("p-second", "primary", c.primaryBox3 - pFirst), w2("s-first", "spouse", sFirst), w2("s-second", "spouse", c.spouseBox3 - sFirst)] });
  return calculateSelfEmploymentTax(filing, taxParamsFor(c.year, c.status), c.primaryProfit, c.spouseProfit, makeLineMath(c.mode));
});
if (input.extraForms.form6251.length > 0) {
  const excludedPab = privateActivityBondInterestCentsFor({
    privateActivityBondInterestCents: 500,
    privateActivityBondExcludedCents: 100,
    form1099Ints: [],
    form1099Divs: [],
  });
  if (excludedPab !== 400) {
    throw new RangeError(`privateActivityBondInterestCentsFor expected 400, got ${excludedPab}`);
  }
  const omittedExcludedPab = privateActivityBondInterestCentsFor({
    privateActivityBondInterestCents: 500,
    form1099Ints: [],
    form1099Divs: [],
  });
  if (omittedExcludedPab !== 500) {
    throw new RangeError(`privateActivityBondInterestCentsFor omitted excluded expected 500, got ${omittedExcludedPab}`);
  }
}
const form6251 = input.extraForms.form6251.map((c) => {
  const params = taxParamsFor(c.year, c.status);
  const amtForm1116Baskets = c.amtForm1116Passive
    ? {
        passive: {
          foreignTaxPaidCents: c.amtForm1116Passive.foreignTaxPaidCents,
          ...(c.amtForm1116Passive.priorCarryforwardCents !== undefined && {
            priorCarryforwardCents: c.amtForm1116Passive.priorCarryforwardCents,
          }),
          foreignIncomeCents: c.amtForm1116Passive.foreignPassiveIncomeCents,
          worldwideGrossIncomeCents: c.amtForm1116Passive.worldwideGrossIncomeCents,
          ...(c.amtForm1116Passive.qdcg && {
            qdcg: {
              ...c.amtForm1116Passive.qdcg,
              ltcgBrackets: params.federal.ltcgBrackets,
            },
          }),
        },
      }
    : undefined;
  const hasExplicitPab = c.pab !== undefined || (c.pabInts && c.pabInts.length > 0) || (c.pabDivs && c.pabDivs.length > 0);
  const pabCents = hasExplicitPab
    ? privateActivityBondInterestCentsFor(taxInput(c, {
        privateActivityBondInterestCents: c.pab ?? 0,
        form1099Ints: (c.pabInts ?? []).map((box9, i) => ({ id: `pab-int-${i}`, payer: "Synthetic", box1InterestCents: 0, ...(box9 === null ? {} : { box9PrivateActivityBondInterestCents: box9 }) })),
        form1099Divs: (c.pabDivs ?? []).map((box13, i) => ({ id: `pab-div-${i}`, payer: "Synthetic", box1aOrdinaryDividendsCents: 0, box13SpecifiedPrivateActivityBondInterestCents: box13 })),
      }))
    : undefined;
  const tentative = calculateTentativeForm6251(
    {
      isoBargainElementCents: c.iso,
      ...(pabCents !== undefined ? { privateActivityBondInterestCents: pabCents } : {}),
      ...(c.qsbs !== undefined ? { qsbsAmtPreferenceCents: c.qsbs } : {}),
      priorYearAmtCreditCents: c.priorMtc,
      taxableIncomeBeforeFloorCents: c.tiBeforeFloor,
      taxableIncomeCents: c.ti,
      netCapitalGainCents: c.ncg,
      deductionUsed: c.deductionUsed,
      deductionCents: c.deduction,
      saltCappedCents: c.saltCapped,
      ...(c.section68Reduction !== undefined ? { section68ReductionCents: c.section68Reduction } : {}),
      seniorDeductionCents: c.senior,
      taxAfterForeignCreditCents: c.taxAfterFtc,
      appliedForeignTaxCreditCents: c.ftc,
      amtForm1116Baskets,
      ...(c.kiddieTaxApplies !== undefined ? { kiddieTaxApplies: c.kiddieTaxApplies } : {}),
      ...(c.childEarnedIncomeCents !== undefined ? { childEarnedIncomeCents: c.childEarnedIncomeCents } : {}),
    },
    params,
    c.mode,
    makeLineMath(c.mode),
  );
  if (!tentative) return null;
  if (tentative.priorYearAmtCreditUsedCents !== 0) {
    throw new RangeError(`Expected tentative Form 6251 priorYearAmtCreditUsedCents to be 0, got ${tentative.priorYearAmtCreditUsedCents}`);
  }
  const netRegularTaxCents =
    c.taxAfterFtc
    + (c.excessAptc ?? 0)
    - (c.careCredit ?? 0)
    - (c.eduCredit ?? 0)
    - (c.saversCredit ?? 0)
    - c.ctcOdc
    - (c.adoptionCredit ?? 0);
  return applyForm8801Credit(tentative, netRegularTaxCents);
});
const form8606 = input.extraForms.form8606.map((c) => {
  const res = calculateForm8606(
    {
      nondeductibleBasisCents: c.ndBasis,
      priorBasisCents: c.priorBasis,
      yearEndTraditionalIraValueCents: c.yearEnd,
      traditionalIraDistributionsCents: c.distributions,
      rothConversionCents: c.rothConversion,
    },
    c.reported1099R,
    makeLineMath(c.mode),
  );
  const { proRataNontaxableRatio: _ratio, ...rest } = res;
  return rest;
});
const retirement = input.extraForms.retirement.map((c) => {
  const form1099Rs = [];
  if (c.early1 > 0) form1099Rs.push({ id: "ira-1", payer: "Synthetic", owner: "primary", iraSepSimple: true, box1GrossDistributionCents: c.early1, box7DistributionCode: "1" });
  if (c.simpleS > 0) form1099Rs.push({ id: "ira-s", payer: "Synthetic", owner: "primary", iraSepSimple: true, box1GrossDistributionCents: c.simpleS, box7DistributionCode: "S" });
  if (c.other7 > 0) form1099Rs.push({ id: "ira-7", payer: "Synthetic", owner: "primary", iraSepSimple: true, box1GrossDistributionCents: c.other7, box7DistributionCode: "7" });
  form1099Rs.push({ id: "pension", payer: "Synthetic", owner: "primary", box1GrossDistributionCents: c.pension });
  if (c.spouse) {
    if (c.spouse.early1 > 0) form1099Rs.push({ id: "sp-ira-1", payer: "Synthetic", owner: "spouse", iraSepSimple: true, box1GrossDistributionCents: c.spouse.early1, box7DistributionCode: "1" });
    if (c.spouse.simpleS > 0) form1099Rs.push({ id: "sp-ira-s", payer: "Synthetic", owner: "spouse", iraSepSimple: true, box1GrossDistributionCents: c.spouse.simpleS, box7DistributionCode: "S" });
    if (c.spouse.other7 > 0) form1099Rs.push({ id: "sp-ira-7", payer: "Synthetic", owner: "spouse", iraSepSimple: true, box1GrossDistributionCents: c.spouse.other7, box7DistributionCode: "7" });
    if (c.spouse.pension > 0) form1099Rs.push({ id: "sp-pension", payer: "Synthetic", owner: "spouse", box1GrossDistributionCents: c.spouse.pension });
  }
  const year = c.year ?? 2025;
  const status = c.status ?? "single";
  const params = taxParamsFor(year, status);
  const filing = taxInput({ ...c, year, status }, {
    form1099Rs,
    form8606: {
      nondeductibleBasisCents: c.ndBasis ?? 0,
      traditionalIraDistributionsCents: c.entered,
      priorBasisCents: c.basis,
      yearEndTraditionalIraValueCents: c.yearEnd,
      rothConversionCents: c.rothConversion ?? 0,
    },
    ...(c.spouse ? {
      spouseForm8606: {
        nondeductibleBasisCents: c.spouse.ndBasis ?? 0,
        traditionalIraDistributionsCents: c.spouse.entered ?? 0,
        priorBasisCents: c.spouse.basis ?? 0,
        yearEndTraditionalIraValueCents: c.spouse.yearEnd ?? 0,
        rothConversionCents: c.spouse.rothConversion ?? 0,
      },
    } : {}),
  });
  const res = calculateRetirementDistributions(filing.form1099Rs, filing.form8606, makeLineMath(c.mode), {
    includesSpouseWages: params.includesSpouseWages,
    spouseForm8606: filing.spouseForm8606,
  });
  return {
    taxable: res.taxableIraAndPensionCents,
    penalized: res.earlyDistributionTaxableCents,
    penalty: res.earlyDistributionPenaltyCents,
    spouseForm8606Taxable: (res.spouseForm8606?.taxableConversionCents ?? 0) + (res.spouseForm8606?.taxableTraditionalIraDistributionsCents ?? 0),
    spouseForm8606Carryforward: res.spouseForm8606?.remainingBasisCarryforwardCents ?? 0,
  };
});
const form2210 = input.extraForms.form2210.map((c) =>
  evaluateForm2210SafeHarbor(
    { priorYearTaxCents: c.priorTax, priorYearAgiCents: c.priorAgi,
      priorYearFilingStatus: c.priorStatus, priorYearJointTaxAllocationRatio: c.allocRatio,
      priorYearSpouseSeparateTaxCents: c.spousePriorTax,
      quarterlyEstimatedPaymentsCents: c.quarterly, quarterlyWithholdingCents: c.quarterlyWithholding,
      annualizedTaxCents: c.annualized },
    {
      totalTaxCents: c.totalTax,
      additionalChildTaxCreditCents: c.actc,
      otherRefundableCreditsCents: c.otherRefundable ?? 0,
      excessSocialSecurityCreditCents: c.excessSs,
      totalWithheldCents: c.withheld,
      estimatedPaymentsCents: c.estimated,
    },
    taxParamsFor(c.year, c.status),
    makeLineMath(c.mode),
  )?.result,
);
const form2441 = input.extraForms.form2441.map((c) => {
  const filing = taxInput(c, {
    w2s: [
      { id: "p-w2", employer: "Synthetic", owner: "primary", box1WagesCents: c.primaryWages, box2FedWithheldCents: 0,
        box10DependentCareBenefitsCents: c.box10Benefits, dependentCareBenefitsIncludedInBox1Cents: c.box10InBox1 ?? 0 },
      { id: "s-w2", employer: "Synthetic", owner: "spouse", box1WagesCents: c.spouseWages, box2FedWithheldCents: 0 },
    ],
    dependentCareExpensesCents: c.expenses,
    employerDependentCareBenefitsCents: c.explicitBenefits,
    dependentCareQualifyingPersons: c.qualifyingPersons,
    dependentCareMfsException: c.mfsException,
    dependentCarePrimaryStudentOrDisabledMonths: c.primaryMonths,
    dependentCareSpouseStudentOrDisabledMonths: c.spouseMonths,
  });
  return calculateForm2441(
    filing,
    taxParamsFor(c.year, c.status),
    {
      agiCents: c.agi,
      taxAfterForeignCreditCents: c.taxAfterFtc,
      seEarnings: {
        primary: { profitCents: c.primarySe, deductibleHalfSeTaxCents: c.primaryHalfSe },
        spouse: { profitCents: c.spouseSe, deductibleHalfSeTaxCents: c.spouseHalfSe },
      },
      ...(c.primaryFeie !== undefined && { primaryExcludedForeignEarnedIncomeCents: c.primaryFeie }),
      ...(c.spouseFeie !== undefined && { spouseExcludedForeignEarnedIncomeCents: c.spouseFeie }),
    },
    makeLineMath(c.mode),
  ).result ?? null;
});
const obbb = input.extraForms.obbb.map((c) => {
  const filing = taxInput(c, {
    obbbDeductions: {
      qualifiedTipsCents: c.tips,
      qualifiedOvertimeCents: c.overtime,
      primaryAge65OrOlder: c.primaryAge65,
      spouseAge65OrOlder: c.spouseAge65,
      qualifiedAutoLoanInterestCents: c.autoLoan,
      nonItemizerCharitableCashCents: c.charity,
    },
    ...(c.possession !== undefined && { federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: c.puertoRico, form4563ExclusionCents: c.form4563 }, scheduleA: { possessionIncomeExclusionCents: c.possession } }),
  });
  return calculateObbbDeductions(filing, taxParamsFor(c.year, c.status), c.agi, c.deductionUsed, makeLineMath(c.mode)).result;
});
const qbiMulti = input.extraForms.qbiMulti.map((c) => {
  const filing = taxInput(c, {
    priorQbiLossCarryforwardCents: c.prior,
    priorQbiSstbLossCarryforwardCents: c.priorSstb ?? 0,
    qbiTrades: c.trades,
    ...(c.aggregations ? { qbiAggregations: c.aggregations } : {}),
  });
  const res = calculateQbiDeduction(
    filing,
    taxParamsFor(c.year, c.status),
    {
      taxableIncomeBeforeQbiCents: c.taxable,
      netCapitalGainCents: c.gain,
      scheduleCNetProfitCents: 0,
      deductibleHalfSeTaxCents: 0,
      section199aDividendsCents: c.reit,
    },
    makeLineMath(c.mode),
  );
  const { warnings, ...rest } = res;
  return warnings !== undefined ? { ...rest, warningCodes: warnings.map((w) => w.code) } : rest;
});
const form8582Activities = runForm8582Activities(input);
const form461 = input.extraForms.form461.map((c) => runForm461(c));
const schedule8812WorksheetB = input.extraForms.schedule8812WorksheetB.map((c) => runWorksheetB(c));
const form8962 = input.extraForms.form8962.map((c) => {
  const f8962Input = Form8962InputSchema.parse({
    familySize: c.familySize,
    region: c.region,
    dependentModifiedAgiCents: c.depMagi,
    mfsDomesticAbuseOrAbandonmentException: c.mfsException,
    ...(c.annual ? { annual: c.annual } : {}),
    ...(c.months ? { months: c.months } : {}),
  });
  const { months: _months, ...rest } = calculateForm8962(
    f8962Input,
    taxParamsFor(c.year, c.status),
    c.agi,
    c.taxExemptInt,
    makeLineMath(c.mode),
    c.nontaxableSs ?? 0,
  ).result;
  return rest;
});
if (input.extraForms.socialSecurity.length > 0) {
  const qssDirect = calculateSocialSecurityBenefits(
    {
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      ssa1099s: [{ id: "qss-direct", owner: "primary", box5NetBenefitsCents: 1_000_000, box6FederalTaxWithheldCents: 0 }],
    },
    2_500_000,
    0,
    makeLineMath("cents"),
  );
  if (qssDirect.taxableCents !== 250_000) {
    throw new RangeError(`QSS Social Security fallback expected 250000, got ${qssDirect.taxableCents}`);
  }
  const negSs = calculateSocialSecurityBenefits(
    {
      taxYear: 2025,
      filingStatus: "single",
      ssa1099s: [{ id: "neg-ss", owner: "primary", box5NetBenefitsCents: -100, box6FederalTaxWithheldCents: 0 }],
    },
    0,
    0,
    makeLineMath("cents"),
  );
  if (!negSs.warnings.some((w) => w.code === "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW")) {
    throw new RangeError("Expected SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW warning for negative gross");
  }
  const zeroSs = calculateSocialSecurityBenefits(
    {
      taxYear: 2025,
      filingStatus: "single",
      ssa1099s: [{ id: "zero-ss", owner: "primary", box5NetBenefitsCents: 0, box6FederalTaxWithheldCents: 0 }],
    },
    0,
    0,
    makeLineMath("cents"),
  );
  if (zeroSs.warnings.some((w) => w.code === "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW")) {
    throw new RangeError("Unexpected SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW warning for zero gross");
  }
}
const socialSecurity = input.extraForms.socialSecurity.map((c) => {
  const math = makeLineMath(c.mode);
  const ssRes = calculateSocialSecurityBenefits(
    {
      filingStatus: c.status,
      mfsLivedApartAllYear: c.mfsLivedApart ?? undefined,
      ssa1099s: c.gross > 0 ? [{ id: "ss", owner: "primary", box5NetBenefitsCents: c.gross, box6FederalTaxWithheldCents: 0 }] : [],
    },
    math.line(c.magiExSs),
    math.line(c.taxExemptInt),
    math,
    taxParamsFor(c.year, c.status),
  );
  return {
    grossCents: ssRes.grossCents,
    taxableCents: ssRes.taxableCents,
    nontaxableCents: Math.max(0, ssRes.grossCents - ssRes.taxableCents),
    mfsLivedApart: ssRes.mfsLivedApart,
    mfsWarning: ssRes.warnings.some((w) => w.code === "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK"),
  };
});
const tapers = input.tapers.map((c) => {
  if (c.kind === "linear") {
    return linearPhaseoutCents({
      maxCents: c.maxCents,
      floorCents: c.floorCents,
      incomeCents: c.incomeCents,
      startCents: c.startCents,
      rateNum: BigInt(c.rateNum),
      rateDen: BigInt(c.rateDen),
      rounding: c.rounding,
    });
  }
  if (c.kind === "stepped") {
    return steppedPhaseoutCents({
      maxCents: c.maxCents,
      floorCents: c.floorCents,
      incomeCents: c.incomeCents,
      startCents: c.startCents,
      stepCents: c.stepCents,
      dropPerStepCents: c.dropPerStepCents,
      stepMode: c.stepMode,
    });
  }
  return ratioPhaseoutCents({
    maxCents: c.maxCents,
    floorCents: c.floorCents,
    incomeCents: c.incomeCents,
    startCents: c.startCents,
    rangeCents: c.rangeCents,
    rounding: c.rounding,
    basis: c.basis,
  });
});
if (input.printedTariffs.length > 0) {
  const zeroEffective = computePrintedTariffTaxCents({
    taxableIncomeCents: 100,
    brackets: [{ upToCents: Number.POSITIVE_INFINITY, rateMillionths: 50_000 }],
    bandWidthCents: 5_000,
    tableCeilingCents: 100_000,
    zeroBelowCents: 500,
    evaluateBracketTax: () => 999,
  });
  if (zeroEffective !== 0) {
    throw new RangeError(`computePrintedTariffTaxCents zero-effective guard expected 0, got ${zeroEffective}`);
  }
}
const printedTariffs = input.printedTariffs.map((c) => {
  const brackets = c.ratesMillionths.map((rateMillionths, index) => ({
    upToCents: index < c.edgesCents.length ? c.edgesCents[index] : Number.POSITIVE_INFINITY,
    rateMillionths,
  }));
  const config = {
    bandWidthCents: c.bandWidthCents,
    tableCeilingCents: c.tableCeilingCents,
    zeroBelowCents: c.zeroBelowCents,
    ...(c.firstBandWidthCents !== undefined ? { firstBandWidthCents: c.firstBandWidthCents, firstBandCeilingCents: c.firstBandCeilingCents } : {}),
  };
  return {
    midpointCents: taxTableBandMidpointCents(c.taxableIncomeCents, config),
    taxCents: computePrintedTariffTaxCents({
      taxableIncomeCents: c.taxableIncomeCents,
      brackets,
      aboveCeilingRounding: c.aboveCeilingRounding,
      ...config,
    }),
  };
});
const { form8959, form8960, form8949, form8880, form8863, form8839, eic, creditWaterfall } = runFederalGroup(input.extraForms, taxInput);
const formCollectionExpansion = (input.extraForms.formCollectionExpansion ?? []).map(evalFormCollectionExpansionRow); const federalStateAllocations = (input.extraForms.federalStateAllocations ?? []).map(evalFederalStateAllocationsRow);
return { qdcg, scheduleDWorksheet, qbi, carry, scheduleA, form8582, hsa, dependent, se, form6251, form8606, retirement, form2210, form2441, obbb, qbiMulti, form461, schedule8812WorksheetB, formCollectionExpansion, federalStateAllocations, form8582Activities, form8962, socialSecurity, tapers, printedTariffs, form8959, form8960, form8949, form8880, form8863, form8839, eic, creditWaterfall, ...runLossAmendment(input.extraForms), ...runReconcilers(input.extraForms), ...runCoreFederalSync(input.extraForms), ...runCreditsFormsSync(input.extraForms), ...runCapitalDeferralSync(input.extraForms), ...runForm1116Sync(input.extraForms), ...runCreditCarryoverSync(input.extraForms), ...runBusinessDeductionsSync(input.extraForms), ...runCapitalAssetsSync(input.extraForms), ...runBusinessPropertySync(input.extraForms), ...runIndividualReturnSync(input.extraForms) };
}
if (import.meta.main) console.log(JSON.stringify(runReplayInput(JSON.parse(await Bun.stdin.text()))));
