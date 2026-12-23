import { mapForm1040Fields, mapSchedule8812Fields, mapScheduleBFields, mapScheduleDFields } from "../../../src/export/federal/irs-field-maps.js";
import { SUPPORTING_FORMS, triggeredSupportingForms } from "../../../src/export/federal/supporting-forms.js";
import type { FormFieldValues } from "../../../src/export/field-format.js";
import { type FilingStatus, type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { type TaxCalculationResult, calculateReturn } from "../../../src/tax/engine.js";
import { checkInput } from "./form1040-and-8949-checks.js";
import { sale } from "./form1040-witnesses.js";
import { checkScheduleBag, checkTxfFourWay } from "./schedule-checks.js";
import { type CheckboxBag, type FieldBag, LocalRng, MODES, extractPrefix, mustGet } from "./shared.js";
import { checkTransferSheet } from "./transfer-sheet.js";

const ALL_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const R_CODES_ALL = ["7", "1", "2", "G", "H", "4", "Q"] as const;

function randomFullReturn(rng: LocalRng, index: number): TaxReturnInputDraft {
  const filingStatus = mustGet(ALL_STATUSES[index % ALL_STATUSES.length], "filing status");
  const roundingMode = mustGet(MODES[Math.floor(index / ALL_STATUSES.length) % MODES.length], "rounding mode");
  const joint = filingStatus === "mfj";
  const w2Count = rng.int(1, joint ? 3 : 2);
  const w2s = Array.from({ length: w2Count }, (_, i) => {
    const owner: "primary" | "spouse" = joint && i === 1 ? "spouse" : "primary";
    const wages = rng.cents(10_000, 180_000);
    const ssWages = Math.min(wages, 176_100_00);
    const box12 = rng.bool(0.3) ? [{ code: "W", amountCents: rng.cents(500, 2_500) }] : [];
    return {
      id: `w-${i}`,
      owner,
      employer: `Employer ${i}`,
      box1WagesCents: wages,
      box2FedWithheldCents: rng.cents(1_000, 35_000),
      box3SsWagesCents: ssWages,
      socialSecurityTaxWithheldCents: Math.round(ssWages * 0.062),
      box5MedicareWagesCents: wages,
      box6MedicareWithheldCents: Math.round(wages * 0.0145) + (wages > 120_000_00 ? rng.cents(100, 1_500) : 0),
      ...(rng.bool(0.25) ? { box10DependentCareBenefitsCents: rng.cents(500, 4_000) } : {}),
      ...(box12.length > 0 ? { box12 } : {}),
    };
  });
  const form1099Ints = Array.from({ length: rng.int(0, 3) }, (_, i) => ({
    id: `int-${i}`,
    payer: `Bank ${i}`,
    box1InterestCents: rng.cents(100, 12_000),
    ...(rng.bool(0.35) ? { box2EarlyWithdrawalPenaltyCents: rng.cents(10, 500) } : {}),
    box3UsTreasuryInterestCents: rng.bool(0.4) ? rng.cents(0, 4_000) : 0,
    box4FedWithheldCents: rng.bool(0.3) ? rng.cents(0, 600) : 0,
    box8TaxExemptInterestCents: rng.bool(0.3) ? rng.cents(0, 3_000) : 0,
  }));
  const form1099Divs = Array.from({ length: rng.int(0, 3) }, (_, i) => {
    const ord = rng.cents(100, 18_000);
    const qual = rng.int(0, ord);
    const foreignTax = rng.bool(0.3) ? rng.cents(10, 450) : 0;
    const foreignPassive = foreignTax > 0 && rng.bool(0.5) ? rng.cents(1_000, 15_000) : undefined;
    return {
      id: `div-${i}`,
      payer: `Fund ${i}`,
      box1aOrdinaryDividendsCents: ord,
      box1bQualifiedDividendsCents: qual,
      box2aCapitalGainDistCents: rng.bool(0.4) ? rng.cents(0, 3_000) : 0,
      box4FedWithheldCents: rng.bool(0.3) ? rng.cents(0, 500) : 0,
      box7ForeignTaxPaidCents: foreignTax,
      ...(foreignPassive !== undefined ? { foreignPassiveIncomeCents: foreignPassive } : {}),
    };
  });
  const capitalLots = Array.from({ length: rng.int(0, 5) }, (_, i) => {
    const term: "short" | "long" = rng.bool() ? "short" : "long";
    const isCrypto = rng.bool(0.25);
    const covered = isCrypto ? false : rng.bool();
    const reportedOn1099B = isCrypto ? undefined : covered ? true : rng.bool(0.7);
    const proceedsCents = rng.cents(200, 40_000);
    const costBasisCents = rng.cents(200, 40_000);
    const useExplicitAdj = rng.bool(0.35);
    return sale({
      id: `lot-${i}`,
      description: `LOT-${index}-${i}`,
      source: isCrypto ? "crypto" : "1099-b",
      term,
      covered,
      ...(reportedOn1099B !== undefined ? { reportedOn1099B } : {}),
      proceedsCents,
      costBasisCents,
      ...(useExplicitAdj
        ? { adjustmentCents: rng.cents(-2_000, 2_000), adjustmentCode: rng.pick(["B", "W", "BW"] as const) }
        : { washSaleDisallowedCents: rng.bool(0.3) ? rng.cents(0, 1_500) : 0 }),
    });
  });
  const form1099Rs = Array.from({ length: rng.int(0, 2) }, (_, i) => {
    const gross = rng.cents(500, 25_000);
    return {
      id: `r-${i}`,
      payer: `Plan ${i}`,
      box1GrossDistributionCents: gross,
      ...(rng.bool(0.4) ? { box2aTaxableAmountCents: rng.int(0, gross) } : {}),
      box4FedWithheldCents: rng.bool(0.4) ? rng.cents(0, 1_500) : 0,
      box7DistributionCode: rng.pick(R_CODES_ALL),
      iraSepSimple: rng.bool(0.5),
      isRothConversion: rng.bool(0.25),
      earlyDistributionException: rng.bool(0.2),
    };
  });
  const form1099Necs = Array.from({ length: rng.int(0, 2) }, (_, i) => {
    const owner: "primary" | "spouse" = joint && i === 1 ? "spouse" : "primary";
    return {
      id: `nec-${i}`,
      payer: `Client ${i}`,
      owner,
      box1NonemployeeCompensationCents: rng.cents(1_000, 45_000),
      box4FedWithheldCents: rng.bool(0.3) ? rng.cents(0, 2_000) : 0,
    };
  });
  const form1099Miscs = rng.bool(0.4)
    ? [{
        id: "misc-0",
        payer: "Misc Payer",
        box1RentsCents: rng.bool(0.4) ? rng.cents(0, 8_000) : 0,
        box2RoyaltiesCents: rng.bool(0.3) ? rng.cents(0, 4_000) : 0,
        box3OtherIncomeCents: rng.cents(100, 5_000),
        box4FedWithheldCents: rng.bool(0.3) ? rng.cents(0, 400) : 0,
        subjectToSeTax: rng.bool(0.3),
      }]
    : [];
  const hasHsa = rng.bool(0.45);
  const hsa = hasHsa
    ? {
        coverage: rng.pick(["self", "family"] as const),
        eligibleMonths: rng.pick([6, 12] as const),
        directContributionsCents: rng.cents(200, 5_500),
        age55OrOlder: rng.bool(0.3),
        yearEndAccountValueCents: rng.cents(2_000, 10_000),
        ...(joint && rng.bool(0.4)
          ? {
              spouseCoverage: rng.pick(["self", "family"] as const),
              spouseEligibleMonths: rng.pick([6, 12] as const),
              spouseDirectContributionsCents: rng.cents(100, 3_500),
              spouseAge55OrOlder: rng.bool(0.3),
              spouseYearEndAccountValueCents: rng.cents(1_500, 8_000),
            }
          : {}),
      }
    : undefined;
  const form1099SAs = hasHsa && rng.bool(0.5)
    ? [
        { owner: "primary" as const, box1GrossDistributionCents: rng.cents(300, 2_500), qualifiedMedicalExpensesCents: rng.cents(0, 1_000) },
        ...(joint && hsa?.spouseDirectContributionsCents
          ? [{ owner: "spouse" as const, box1GrossDistributionCents: rng.cents(200, 1_500), qualifiedMedicalExpensesCents: rng.cents(0, 800) }]
          : []),
      ]
    : [];
  const hasForm2210 = rng.bool(0.35);
  const form2210 = hasForm2210
    ? {
        priorYearTaxCents: rng.cents(5_000, 60_000),
        priorYearAgiCents: rng.cents(50_000, 250_000),
        ...(rng.bool(0.6)
          ? {
              quarterlyEstimatedPaymentsCents: [
                0, 0, rng.cents(0, 3_000), rng.cents(0, 8_000),
              ] satisfies [number, number, number, number],
            }
          : {}),
        ...(rng.bool(0.6)
          ? {
              annualizedTaxCents: [
                rng.cents(0, 2_000), rng.cents(500, 5_000), rng.cents(1_500, 10_000), rng.cents(4_000, 20_000),
              ] satisfies [number, number, number, number],
            }
          : {}),
      }
    : undefined;
  const hasScheduleA = rng.bool(0.45);
  const scheduleA = hasScheduleA
    ? {
        medicalExpensesCents: rng.bool(0.3) ? rng.cents(1_000, 15_000) : 0,
        stateAndLocalTaxesCents: rng.cents(5_000, 45_000),
        mortgageInterestCents: rng.cents(5_000, 30_000),
        charitableCashCents: rng.cents(500, 12_000),
        charitableNonCashCents: rng.bool(0.3) ? rng.cents(0, 3_000) : 0,
      }
    : undefined;
  const hasForm8606 = rng.bool(0.35);
  const form8606 = hasForm8606
    ? {
        nondeductibleBasisCents: rng.cents(500, 7_000),
        priorBasisCents: rng.bool(0.5) ? rng.cents(0, 10_000) : 0,
        yearEndTraditionalIraValueCents: rng.bool(0.5) ? rng.cents(0, 40_000) : 0,
        traditionalIraDistributionsCents: rng.bool(0.4) ? rng.cents(0, 8_000) : 0,
        rothConversionCents: rng.bool(0.6) ? rng.cents(500, 12_000) : 0,
      }
    : undefined;
  const depCount = rng.int(0, 2);
  const hasCare = depCount > 0 && rng.bool(0.6);
  const individualBreaks = {
    ...(rng.bool(0.3)
      ? { educatorExpenses: { primaryExpensesCents: rng.cents(50, 700), ...(joint ? { spouseExpensesCents: rng.cents(50, 700) } : {}) } }
      : {}),
    ...(rng.bool(0.3) ? { studentLoanInterest: { interestPaidCents: rng.cents(200, 4_000) } } : {}),
    ...(rng.bool(0.3)
      ? {
          saversCredit: {
            primary: { contributionsCents: rng.cents(200, 3_000) },
            ...(joint ? { spouse: { contributionsCents: rng.cents(200, 3_000) } } : {}),
          },
        }
      : {}),
    ...(rng.bool(0.3)
      ? {
          adoptionCredit: {
            children: [{ id: "child-0", qualifiedExpensesCents: rng.cents(2_000, 25_000), specialNeedsFinalized: rng.bool(0.3) }],
            ...(rng.bool(0.3) ? { carryforwards: [{ originYear: 2023, amountCents: rng.cents(100, 3_000), fromPriorJointReturn: rng.bool(0.5) }] } : {}),
          },
        }
      : {}),
  };
  const draft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus,
    roundingMode,
    state: "none",
    ...individualBreaks,
    w2s,
    form1099Ints,
    form1099Divs,
    capitalLots,
    form1099Rs,
    form1099Necs,
    form1099Miscs,
    ...(hsa ? { hsa } : {}),
    form1099SAs,
    ...(scheduleA ? { scheduleA } : {}),
    ...(form8606 ? { form8606 } : {}),
    ...(form2210 ? { form2210 } : {}),
    ...(rng.bool(0.3) ? { scheduleEOrdinaryIncomeCents: rng.bool(0.45) ? rng.cents(-30_000, -5_000) : rng.cents(500, 20_000) } : {}),
    ...(rng.bool(0.3) ? { k1ShortTermCapitalGainCents: rng.cents(-2_000, 4_000) } : {}),
    ...(rng.bool(0.3) ? { k1LongTermCapitalGainCents: rng.cents(-2_000, 6_000) } : {}),
    ...(rng.bool(0.25) ? { priorShortTermLossCarryforwardCents: rng.cents(0, 5_000) } : {}),
    ...(rng.bool(0.25) ? { priorLongTermLossCarryforwardCents: rng.cents(0, 8_000) } : {}),
    ...(rng.bool(0.3) ? { isoBargainElementCents: rng.cents(50_000, 350_000) } : {}),
    ...(rng.bool(0.25) ? { priorYearAmtCreditCents: rng.cents(500, 15_000) } : {}),
    ...(rng.bool(0.3) ? { adjustmentsToIncomeCents: rng.cents(100, 2_000) } : {}),
    ...(rng.bool(0.3) ? { fedEstimatedPaymentsCents: rng.cents(500, 10_000) } : {}),
    ...(hasCare ? { dependentCareExpensesCents: rng.cents(1_000, 7_000), dependentCareQualifyingPersons: depCount } : {}),
    ...(rng.bool(0.45)
      ? {
          obbbDeductions: {
            qualifiedTipsCents: rng.bool(0.5) ? rng.cents(500, 12_000) : 0,
            qualifiedOvertimeCents: rng.bool(0.5) ? rng.cents(500, 8_000) : 0,
            primaryAge65OrOlder: rng.bool(0.35),
            spouseAge65OrOlder: joint && rng.bool(0.35),
            qualifiedAutoLoanInterestCents: rng.bool(0.4) ? rng.cents(200, 5_000) : 0,
          },
        }
      : {}),
    qbiMaterialParticipation: rng.bool(0.6),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      ...(joint ? { spouseTin: "work_ssn" as const } : {}),
      specialSituations: false,
      dependents: Array.from({ length: depCount }, () => ({
        qualifyingChildUnder17: rng.bool(0.75),
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
  };
  return { ...draft, ...randomCreditWitnesses(rng, joint, draft) };
}

function randomCreditWitnesses(rng: LocalRng, joint: boolean, base: TaxReturnInputDraft): Partial<TaxReturnInputDraft> {
  const aptcRepays = rng.bool(0.5);
  const lowIncome = rng.bool(0.3);
  return {
    ...(lowIncome
      ? {
          w2s: base.w2s?.map((w) => {
            const wages = rng.cents(6_000, 22_000);
            return { ...w, box1WagesCents: wages, box3SsWagesCents: wages, box5MedicareWagesCents: wages, box16StateWagesCents: wages };
          }),
          form1099Ints: [], form1099Divs: [], capitalLots: [], form1099Rs: [], form1099Necs: [], form1099Miscs: [],
          k1ShortTermCapitalGainCents: 0, k1LongTermCapitalGainCents: 0, scheduleEOrdinaryIncomeCents: 0, isoBargainElementCents: 0,
        }
      : {}),
    ...(rng.bool(0.4)
      ? {
          form8863: {
            students: [
              { id: "st-0", creditType: rng.pick(["aotc", "llc"] as const), qualifiedExpensesCents: rng.cents(500, 6_000), meetsAotcEligibility: rng.bool(0.85) },
              ...(rng.bool(0.4) ? [{ id: "st-1", creditType: rng.pick(["aotc", "llc"] as const), qualifiedExpensesCents: rng.cents(500, 6_000), meetsAotcEligibility: true }] : []),
            ],
            underAge24KiddieTaxIneligible: rng.bool(0.15),
          },
        }
      : {}),
    ...(rng.bool(0.4)
      ? {
          form8962: {
            familySize: rng.int(1, 4), region: "contiguous" as const,
            annual: aptcRepays
              ? { enrollmentPremiumsCents: rng.cents(1_000, 4_000), slcspCents: rng.cents(1_000, 4_000), aptcCents: rng.cents(8_000, 20_000) }
              : { enrollmentPremiumsCents: rng.cents(6_000, 12_000), slcspCents: rng.cents(8_000, 16_000), aptcCents: rng.cents(0, 800) },
          },
        }
      : {}),
    ...(lowIncome || rng.bool(0.15)
      ? { earnedIncomeCredit: { qualifyingChildrenCount: rng.int(0, 3), meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true, mfsSeparatedSpouseException: !joint && rng.bool(0.3) } }
      : {}),
    ...(rng.bool(0.4)
      ? {
          adoptionCredit: {
            children: [
              { id: "share-0", qualifiedExpensesCents: rng.cents(2_000, 25_000), specialNeedsFinalized: rng.bool(0.3), maxCreditShareCents: rng.cents(1_000, 9_000) },
            ],
            carryforwards: [{ originYear: 2022 + rng.int(0, 2), amountCents: rng.cents(100, 3_000), fromPriorJointReturn: rng.bool(0.5) }],
          },
        }
      : {}),
  };
}

function buildInMemoryScheduleBag(input: TaxReturnInput, result: TaxCalculationResult, label: string): { bag: FieldBag; checkboxes: CheckboxBag } {
  const bag: FieldBag = {};
  const checkboxes: CheckboxBag = {};
  const addForm = (prefix: string, values: FormFieldValues) => {
    for (const [k, v] of Object.entries(values.text)) bag[`${prefix}.${k}`] = v;
    for (const [k, v] of Object.entries(values.checkboxes)) checkboxes[`${prefix}.${k}`] = v;
  };
  addForm("f1040", mapForm1040Fields(input, result));
  if (input.form1099Ints.length > 0 || input.form1099Divs.length > 0) {
    addForm("f1040sb", mapScheduleBFields(input, result));
  }
  if (result.federal.dependentCredits.schedule8812) {
    addForm("f1040s8", mapSchedule8812Fields(result.federal));
  }
  for (const key of triggeredSupportingForms(input, result)) {
    const mapped = SUPPORTING_FORMS[key].map(input, result);
    if (mapped.divergence) {
      throw new Error(`${label}: unexpected ${key} divergence ${mapped.divergence.code}: ${mapped.divergence.message}`);
    }
    addForm(key, mapped);
    for (const copy of mapped.extraCopies ?? []) {
      addForm(`${key}_${copy.suffix}`, copy.values);
    }
  }
  return { bag, checkboxes };
}

export function verifyFullReturnReconciliation(draft: TaxReturnInputDraft, label: string): {
  scheduleChecks: number;
  transferSheetChecks: number;
  result: TaxCalculationResult;
} {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  checkInput(input, result, label);
  const form1040 = mapForm1040Fields(input, result);
  const scheduleD = mapScheduleDFields(input, result);
  const { bag, checkboxes } = buildInMemoryScheduleBag(input, result, label);
  const scheduleChecks = checkScheduleBag(bag, input, result, label, checkboxes) + checkTxfFourWay(input, result, label);
  const transferSheetChecks = checkTransferSheet(result, form1040.text, scheduleD.text, label, {
    schedule1Text: extractPrefix(bag, "f1040s1."),
    schedule2Text: extractPrefix(bag, "f1040s2."),
  });
  return { scheduleChecks, transferSheetChecks, result };
}

export function sweepRandomizedFullReturns(count = 240): {
  runs: number;
  scheduleChecks: number;
  transferSheetChecks: number;
} {
  const rng = new LocalRng(0x6a10_4025);
  let scheduleChecks = 0;
  let transferSheetChecks = 0;
  const hits = {
    single: 0, mfj: 0, mfs: 0, hoh: 0,
    cents: 0, wholeDollar: 0,
    amt: 0, amtCredit: 0, qbi: 0, hsa: 0,
    f1116: 0, f2210: 0, f2441: 0, f5329: 0, f8582: 0, f8606: 0, f8889: 0, f8959: 0, f8960: 0,
    schA: 0, schC: 0, schD: 0, schE: 0, sch1A: 0, sch8812: 0,
    aptcRepayNoAmt: 0, aptcRepayWithAmt: 0, netPtc: 0, eic: 0, edu8863: 0, adoptionRefundable: 0, adoptionNonrefundable: 0,
  };
  for (let i = 0; i < count; i++) {
    const draft = randomFullReturn(rng, i);
    const label = `rand-${i}`;
    const { scheduleChecks: sc, transferSheetChecks: tc, result } = verifyFullReturnReconciliation(draft, label);
    scheduleChecks += sc;
    transferSheetChecks += tc;
    const f = result.federal;
    const triggered = triggeredSupportingForms(draft, result);
    hits[result.filingStatus]++;
    hits[f.roundingMode]++;
    hits.amt += Number(f.amtCents > 0);
    hits.amtCredit += Number(f.priorYearAmtCreditUsedCents > 0);
    hits.qbi += Number(f.qbiDeductionCents > 0);
    hits.hsa += Number((f.hsa?.additionalTaxesCents ?? 0) > 0 || (f.hsa?.deductionCents ?? 0) > 0);
    hits.f1116 += Number(triggered.includes("f1116"));
    hits.f2210 += Number(triggered.includes("f2210"));
    hits.f2441 += Number(f.childAndDependentCareCreditCents > 0);
    hits.f5329 += Number(triggered.includes("f5329"));
    hits.f8582 += Number(triggered.includes("f8582"));
    hits.f8606 += Number(f.form8606 !== undefined);
    hits.f8889 += Number(f.hsa !== undefined);
    hits.f8959 += Number(f.additionalMedicareTaxCents > 0);
    hits.f8960 += Number(triggered.includes("f8960"));
    hits.schA += Number(f.deductionUsed === "itemized");
    hits.schC += Number(f.scheduleCNetProfitCents > 0);
    hits.schD += Number(f.scheduleD.combinedCapitalGainLossCents !== 0);
    hits.schE += Number(f.scheduleEOrdinaryIncomeCents !== 0);
    hits.sch1A += Number(f.obbbDeductionsCents > 0);
    hits.sch8812 += Number(f.dependentCredits.schedule8812 !== undefined);
    hits.aptcRepayNoAmt += Number(f.excessAptcRepaymentCents > 0 && f.amtCents === 0);
    hits.aptcRepayWithAmt += Number(f.excessAptcRepaymentCents > 0 && f.amtCents > 0);
    hits.netPtc += Number(f.netPremiumTaxCreditCents > 0);
    hits.eic += Number(f.earnedIncomeCreditCents > 0);
    hits.edu8863 += Number(f.educationNonrefundableCreditCents > 0 || f.educationRefundableCreditCents > 0);
    hits.adoptionRefundable += Number((f.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0) > 0);
    hits.adoptionNonrefundable += Number((f.individualBreaks?.adoptionCredit?.nonrefundableCreditCents ?? 0) > 0);
  }
  const missing = Object.entries(hits).filter(([, n]) => n < 5).map(([k, n]) => `${k}=${n}`);
  if (missing.length > 0) {
    throw new Error(`Randomized full-return sweep under-covered paths: ${missing.join(", ")}`);
  }
  return { runs: count, scheduleChecks, transferSheetChecks };
}

