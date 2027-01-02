// Federal tax-form replay runners extracted from bun_sync_runner.js:
// Forms 8959, 8960, 8949, 8880, 8863, 8839, Schedule EIC, and the composed
// credit waterfall replayed through the real core-engine calculation.
// Imports are relative to this file's location under formal/z3/.
import { calculateAdditionalMedicare } from "../../src/tax/additional-medicare.ts";
import {
  calculateEsppDisqualifyingAdjustment,
  effectiveWashSaleCents,
  esppBasisAdjustmentCents,
  form8949AdjustmentCents,
  form8949AdjustmentCode,
  form8949GainLossCents,
  uncodedAdjustmentIsWash,
} from "../../src/tax/core/capital-adjustments.ts";
import { calculateEarnedIncomeCredit } from "../../src/tax/core/eic.ts";
import { calculateForm8863 } from "../../src/tax/core/form-8863.ts";
import { Form8962InputSchema } from "../../src/tax/core/form-8962.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { excludeSpouseW2sAndMiscs, taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { W2Schema } from "../../src/tax/core/schemas-info-returns.ts";
import { calculateReturnWithState } from "../../src/tax/core-engine.ts";
import { calculateFederalHouseholdCredits } from "../../src/tax/federal-household-credits.ts";
import { calculateFederalIncomeSources } from "../../src/tax/federal-income-sources.ts";
import { calculateAdoptionCredit, calculateSaversCredit } from "../../src/tax/individual-credits.ts";

export function runFederalGroup(extraForms) {
  const form8959 = extraForms.form8959.map((c) => {
    const w2s = c.w2s.map((w, idx) => W2Schema.parse({
      id: `w2-${idx}`, employer: "Synthetic", owner: "primary",
      box1WagesCents: w.box1WagesCents, box2FedWithheldCents: 0,
      ...(w.box5MedicareWagesCents !== undefined ? { box5MedicareWagesCents: w.box5MedicareWagesCents } : {}),
      ...(w.rrtaCompensationCents !== undefined ? { rrtaCompensationCents: w.rrtaCompensationCents } : {}),
      ...(w.rrtaAdditionalMedicareWithheldCents !== undefined
        ? { rrtaAdditionalMedicareWithheldCents: w.rrtaAdditionalMedicareWithheldCents }
        : {}),
      box6MedicareWithheldCents: w.box6MedicareWithheldCents,
    }));
    return calculateAdditionalMedicare(w2s, c.seNetEarnings, taxParamsFor(c.year, c.status), makeLineMath(c.mode));
  });
  const form8960 = extraForms.form8960.map((c) => {
    const rawInvestmentInterestCents = c.investmentInterestExpensesCents ?? 0;
    const result = calculateReturnWithState({
      taxYear: c.year,
      filingStatus: c.status,
      roundingMode: c.mode,
      w2s: [
        { id: "w8960", employer: "Synthetic", owner: "primary", box1WagesCents: c.wages ?? 0, box2FedWithheldCents: 0 },
      ],
      ...(c.interest > 0
        ? { form1099Ints: [{ id: "i8960", payer: "Synthetic", box1InterestCents: c.interest, box2EarlyWithdrawalPenaltyCents: 0 }] }
        : {}),
      ...(c.dividends > 0
        ? { form1099Divs: [{ id: "d8960", payer: "Synthetic", box1aOrdinaryDividendsCents: c.dividends, box1bQualifiedDividendsCents: c.qualifiedDividendsCents ?? 0 }] }
        : {}),
      ...(c.capGain > 0
        ? {
            capitalLots: [
              { id: "lot8960", source: "1099-b", broker: "Synthetic", description: "Synthetic", symbol: "SYN", term: "long", proceedsCents: c.capGain, costBasisCents: 0 },
            ],
          }
        : {}),
      ...(c.capGain < 0
        ? {
            capitalLots: [
              { id: "lot8960", source: "1099-b", broker: "Synthetic", description: "Synthetic", symbol: "SYN", term: "long", proceedsCents: 1_000_000 + c.capGain, costBasisCents: 1_000_000 },
            ],
          }
        : {}),
      ...(c.scheduleE > 0 ? { scheduleEOrdinaryIncomeCents: c.scheduleE } : {}),
      ...(c.section162RentalCents > 0
        ? {
            realEstateProfessional: true,
            passiveActivities: [
              { materialParticipation: true, section162RentalBusiness: true, currentIncomeOrLossCents: c.section162RentalCents },
            ],
          }
        : {}),
      ...(rawInvestmentInterestCents > 0 || c.allocableStateTaxCents > 0 || c.electionCents > 0 || c.investmentExpensesCents > 0
        ? {
            scheduleA: {
              stateAndLocalTaxesCents: c.stateTaxCents ?? c.allocableStateTaxCents ?? 0,
              ...(c.salesTaxCents > 0 ? { stateAndLocalGeneralSalesTaxCents: c.salesTaxCents } : {}),
              niitAllocableStateTaxCents: c.allocableStateTaxCents ?? 0,
              investmentInterest: {
                expensesCents: rawInvestmentInterestCents,
                ...(c.electionCents > 0 ? { electionCents: c.electionCents } : {}),
                ...(c.investmentExpensesCents > 0 ? { investmentExpensesCents: c.investmentExpensesCents } : {}),
              },
            },
          }
        : {}),
      ...(c.electItemized ? { electItemized: true } : {}),
      ...(c.spouseItemizes ? { spouseItemizes: true } : {}),
    });
    return {
      niitCents: result.federal.niitCents,
      investmentInterestCents: result.federal.deductionUsed === "itemized" ? (result.federal.scheduleA?.investmentInterestCents ?? 0) : 0,
      allocableStateTaxCents: result.federal.deductionUsed === "itemized" ? (result.federal.scheduleA?.niitAllocableStateTaxCents ?? 0) : 0,
    };
  });
  const form8949 = extraForms.form8949.map((c) => {
    if (c.kind === "espp") {
      const res = calculateEsppDisqualifyingAdjustment(c.fmv, c.purchasePrice);
      return {
        ordinaryIncomeCents: res.ordinaryIncomeCents,
        adjustmentCents: res.adjustmentCents,
        adjustmentCode: res.adjustmentCode ?? null,
      };
    }
    const lot = {
      id: "lot-1", description: "Synthetic", term: "short",
      proceedsCents: c.proceedsCents, costBasisCents: c.costBasisCents,
      washSaleDisallowedCents: c.washSaleDisallowedCents ?? 0,
      ...(c.esppOrdinaryIncomeCents !== undefined ? { esppOrdinaryIncomeCents: c.esppOrdinaryIncomeCents } : {}),
      ...(c.washBasisAdjustmentCents !== undefined ? { washBasisAdjustmentCents: c.washBasisAdjustmentCents } : {}),
      ...(c.basisReductionCents !== undefined ? { basisReductionCents: c.basisReductionCents } : {}),
      ...(c.adjustmentCents !== undefined ? { adjustmentCents: c.adjustmentCents } : {}),
      ...(c.adjustmentCode !== undefined ? { adjustmentCode: c.adjustmentCode } : {}),
    };
    const totalAdj = form8949AdjustmentCents(lot);
    return {
      esppBasisAdjustmentCents: esppBasisAdjustmentCents(lot),
      effectiveWashSaleCents: effectiveWashSaleCents(lot),
      form8949AdjustmentCents: totalAdj,
      form8949AdjustmentCode: form8949AdjustmentCode(lot),
      form8949GainLossCents: form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, totalAdj),
      uncodedAdjustmentIsWash: uncodedAdjustmentIsWash(lot),
    };
  });
  const form8880 = extraForms.form8880.map((c) =>
    calculateSaversCredit(
      { primary: c.primary, spouse: c.spouse },
      taxParamsFor(c.year, c.status),
      c.agi,
      c.taxLimit,
      makeLineMath(c.mode),
    ),
  );
  const form8863 = extraForms.form8863.map((c) => {
    const { result } = calculateForm8863(
      { students: c.students, underAge24KiddieTaxIneligible: c.underAge24KiddieTaxIneligible },
      taxParamsFor(c.year, c.status),
      c.agi,
      c.taxLimit,
      makeLineMath(c.mode),
    );
    const { students: _students, ...rest } = result;
    return {
      ...rest,
      // Ordered per-student tentative AOTC, plus the same amounts keyed by student ID
      // (studentTotals) so asymmetric multi-student fixtures cannot swap students silently.
      perStudentAotcCents: result.students.map((s) => s.tentativeAotcCents),
      studentTotals: result.students.map((s) => ({ id: s.id, tentativeAotcCents: s.tentativeAotcCents })),
    };
  });
  const form8839 = extraForms.form8839.map((c) => {
    const res = calculateAdoptionCredit(
      { carryforwards: c.carryforwards, children: c.children, mfsLivedApartException: c.mfsLivedApartException ?? false },
      taxParamsFor(c.year, c.status),
      c.magi,
      c.taxLimit,
      makeLineMath(c.mode),
    );
    return {
      magiCents: res.magiCents,
      refundableCreditCents: res.refundableCreditCents,
      nonrefundableAvailableCents: res.nonrefundableAvailableCents,
      carryforwardInCents: res.carryforwardInCents,
      eligibleCarryforwardCents: res.eligibleCarryforwardCents,
      expiredCarryforwardCents: res.expiredCarryforwardCents,
      invalidCarryforwardCents: res.invalidCarryforwardCents,
      lapsedCarryforwardCents: res.lapsedCarryforwardCents,
      taxLimitCents: res.taxLimitCents,
      nonrefundableCreditCents: res.nonrefundableCreditCents,
      carryforwardOutCents: res.carryforwardOutCents,
      carryforwardsOut: res.carryforwardsOut,
    };
  });
  const eic = extraForms.eic.map((c) => {
    const r = calculateEarnedIncomeCredit(
      {
        qualifyingChildrenCount: c.qualifyingChildrenCount,
        meetsAgeAndResidencyRules: c.meetsAgeAndResidencyRules,
        allRequiredSsnsValidForEmployment: c.allRequiredSsnsValidForEmployment,
        mfsSeparatedSpouseException: c.mfsSeparatedSpouseException,
        electNontaxableCombatPay: c.electNontaxableCombatPay,
        canBeClaimedAsDependent: c.canBeClaimedAsDependent ?? false,
        isQualifyingChildOfAnother: c.isQualifyingChildOfAnother ?? false,
      },
      taxParamsFor(c.year, c.status),
      {
        earnedIncomeCents: c.earnedIncomeCents,
        combatPayCents: c.combatPayCents,
        agiCents: c.agiCents,
        investmentIncomeCents: c.investmentIncomeCents,
      },
      makeLineMath(c.mode),
    ).result;
    const reason = r.disqualifiedReason ?? null;
    return { ...r, disqualifiedReason: reason, disqualificationReason: reason };
  });
  const creditWaterfall = extraForms.creditWaterfall.map((c) => {
    // Replay the real production core-engine calculation end-to-end: care cap, chained
    // household credits, Form 8396 mortgage credit, Form 8839 adoption credit, the Form 8801
    // net-regular-tax input (including the mortgage subtraction), and final tax all come from
    // calculateReturnWithState's own result fields — nothing is rebuilt inline here.
    const draft = {
      taxYear: c.year,
      filingStatus: c.status,
      roundingMode: c.mode,
      w2s: [
        { id: "cw-p", employer: "Synthetic", owner: "primary", box1WagesCents: c.primaryWages, box2FedWithheldCents: 0 },
        { id: "cw-s", employer: "Synthetic", owner: "spouse", box1WagesCents: c.spouseWages, box2FedWithheldCents: 0 },
        ...(c.extraW2s ?? []).map((w, i) => ({
          id: `cw-x${i}`, employer: w.employer, owner: w.owner, box1WagesCents: 0, box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: w.ssWithheldCents, ownerUncertain: w.uncertain,
        })),
      ],
      ...(c.primaryClaimable !== undefined ? { primaryClaimable: c.primaryClaimable } : {}),
      ...(c.spouseClaimable !== undefined ? { spouseClaimable: c.spouseClaimable } : {}),
      ...(c.primaryAge !== undefined ? { primaryAge: c.primaryAge } : {}),
      ...(c.spouseAge !== undefined ? { spouseAge: c.spouseAge } : {}),
      isoBargainElementCents: c.isoBargainElementCents,
      priorYearAmtCreditCents: c.priorYearAmtCreditCents,
      dependentCareExpensesCents: c.dependentCareExpensesCents,
      dependentCareQualifyingPersons: 1,
      form8863: { students: c.educationStudents, underAge24KiddieTaxIneligible: false },
      ...(c.scheduleR ? { scheduleR: c.scheduleR } : {}),
      ...(c.saversContributionsCents === undefined ? {} : {
        saversCredit: {
          primary: { contributionsCents: c.saversContributionsCents, distributionsCents: 0, ineligible: false },
          ...(c.spouseSaversContributionsCents === undefined ? {} : {
            spouse: { contributionsCents: c.spouseSaversContributionsCents, distributionsCents: 0, ineligible: false },
          }),
        },
      }),
      ...(c.form5695 ? { form5695: c.form5695 } : {}),
      federalDependentCredits: {
        primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false,
        ...(c.puertoRicoExcludedIncomeCents !== undefined ? { puertoRicoExcludedIncomeCents: c.puertoRicoExcludedIncomeCents } : {}),
        dependents: Array.from({ length: c.dependentOthers }, () => (
          { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }
        )),
      },
      ...(c.mortgageInterestPaidCents === undefined ? {} : {
        form8396: {
          mortgageInterestPaidCents: c.mortgageInterestPaidCents,
          certificateCreditRatePercent: c.certificateCreditRatePercent,
        },
      }),
      adoptionCredit: { children: [], carryforwards: c.adoptionCarryforwards },
      ...(c.form8962 ? { form8962: Form8962InputSchema.parse(c.form8962) } : {}),
    };
    const result = calculateReturnWithState(draft);
    const f = result.federal;
    const breaks = f.individualBreaks;
    const taxAfterForeignCreditCents =
      f.incomeTaxCents - f.foreignTaxCreditCents + f.amtCents + f.excessAptcRepaymentCents;
    const rawParsed = TaxReturnInputSchema.parse(draft);
    const fallbackDraft = { ...draft, w2s: draft.w2s.map((w, i) => (i === 0 ? { ...w, ownerFallback: true } : w)) };
    const fallbackParsed = TaxReturnInputSchema.parse(fallbackDraft);
    const { ownerFallback, ...fallbackFirstW2 } = fallbackParsed.w2s[0];
    if (ownerFallback !== true || JSON.stringify(fallbackFirstW2) !== JSON.stringify(rawParsed.w2s[0])) {
      throw new Error("ownerFallback altered parsed W-2 schema fields");
    }
    const fallbackFederal = calculateReturnWithState(fallbackDraft).federal;
    if (fallbackFederal.totalTaxCents !== f.totalTaxCents
      || fallbackFederal.agiCents !== f.agiCents
      || fallbackFederal.wagesCents !== f.wagesCents) {
      throw new Error("ownerFallback altered federal tax math");
    }
    const params = taxParamsFor(rawParsed.taxYear, rawParsed.filingStatus, rawParsed.qualifyingSurvivingSpouse === true);
    const parsed = params.includesSpouseWages ? rawParsed : excludeSpouseW2sAndMiscs(rawParsed);
    const math = makeLineMath(parsed.roundingMode);
    const sources = calculateFederalIncomeSources(parsed, params, math);
    const hc = calculateFederalHouseholdCredits(parsed, params, math, sources, {
      agiCents: f.agiCents,
      wagesCents: f.wagesCents,
      taxAfterForeignCreditCents,
      childAndDependentCareCreditCents: f.childAndDependentCareCreditCents,
      foreignTaxCreditRequiresForm1116: false,
      additionalMedicareWageTaxCents: f.additionalMedicareWageAndRrtaTaxCents,
      additionalMedicareSeTaxCents: f.additionalMedicareSeTaxCents,
      ficaAdditionalMedicareWithheldCents: f.additionalMedicareWithheldCents,
      nontaxableSocialSecurityCents: 0,
    });
    const oasdiCount = (warnings) =>
      warnings.filter((w) => w.code === "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY" && w.message.startsWith("For the ")).length;
    const directHousehold = {
      educationNonrefundableCreditCents: hc.educationNonrefundableCreditCents,
      scheduleRCreditCents: hc.scheduleRCreditCents,
      saversCreditCents: hc.saversCreditCents,
      form5695PartIICreditCents: hc.form5695PartIICreditCents,
      childTaxCreditAndOdcCents: hc.childTaxCreditAndOdcCents,
      mortgageInterestCreditCents: hc.mortgageInterestCreditCents,
      adoptionNonrefundableCreditCents: hc.adoptionNonrefundableCreditCents,
      form5695PartICreditCents: hc.form5695?.partICreditCents ?? 0,
      oasdiOvercollectionWarningCount: oasdiCount(hc.warnings),
    };
    return {
      amtCents: f.amtCents,
      excessAptcRepaymentCents: f.excessAptcRepaymentCents,
      priorYearMinTaxCreditCents: f.priorYearAmtCreditUsedCents,
      taxAfterForeignCreditCents,
      childAndDependentCareCreditCents: f.childAndDependentCareCreditCents,
      ...directHousehold,
      priorYearAmtCreditUsedCents: f.priorYearAmtCreditUsedCents,
      federalIncomeTaxAfterCreditsCents: f.totalTaxCents,
      composedHousehold: {
        educationNonrefundableCreditCents: f.educationNonrefundableCreditCents,
        scheduleRCreditCents: f.scheduleRCreditCents ?? 0,
        saversCreditCents: breaks?.saversCredit?.creditCents ?? 0,
        form5695PartIICreditCents: breaks?.form5695?.partIICreditCents ?? 0,
        childTaxCreditAndOdcCents: f.childTaxCreditAndOdcCents,
        mortgageInterestCreditCents: breaks?.form8396?.creditCents ?? 0,
        adoptionNonrefundableCreditCents: breaks?.adoptionCredit?.nonrefundableCreditCents ?? 0,
        form5695PartICreditCents: breaks?.form5695?.partICreditCents ?? 0,
        oasdiOvercollectionWarningCount: oasdiCount(result.warnings),
      },
    };
  });
  return { form8959, form8960, form8949, form8880, form8863, form8839, eic, creditWaterfall };
}
