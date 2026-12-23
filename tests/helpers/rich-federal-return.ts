import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear, W2 } from "../../src/tax/core/schemas.js";
import type { SeededRng } from "./property-harness.js";

export interface RichReturnOptions {
  highIncome?: boolean;
  forceForm2210?: boolean;
  smoothOnly?: boolean;
  individualBreaks?: boolean;
  modestIncome?: boolean;
}

function makeRichW2(rng: SeededRng, idx: number, owner: "primary" | "spouse"): W2 {
  const wages = rng.cents(0, 260_000);
  const ssWages = rng.cents(0, 200_000);
  const medWages = rng.bool(0.7) ? wages : rng.cents(0, 280_000);
  const box10 = rng.bool(0.35) ? rng.cents(0, 6_000) : 0;
  const hsaW = rng.bool(0.4) ? rng.cents(0, 5_000) : 0;
  return {
    id: `w2-${idx}-${rng.digits(4)}`,
    owner,
    employer: `Employer ${idx}-${rng.digits(3)}`,
    box1WagesCents: wages,
    box2FedWithheldCents: rng.int(0, Math.max(0, Math.floor(wages * 0.35))),
    box3SsWagesCents: ssWages,
    box7SocialSecurityTipsCents: 0,
    socialSecurityTaxWithheldCents: rng.int(0, Math.floor(ssWages * 0.062) + 5_000),
    box5MedicareWagesCents: medWages,
    box6MedicareWithheldCents: Math.round(medWages * 0.0145) + (medWages > 20_000_000 ? rng.int(0, 40_000) : 0),
    box10DependentCareBenefitsCents: box10,
    dependentCareBenefitsIncludedInBox1Cents: box10 > 0 && rng.bool(0.4) ? rng.int(0, box10 + 50_000) : 0,
    box12: hsaW > 0 ? [{ code: "W", amountCents: hsaW }] : [],
    state: "NC",
    box16StateWagesCents: wages,
    box17StateWithheldCents: 0,
  };
}

export function makeRichReturn(
  rng: SeededRng,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
  opts: RichReturnOptions = {},
): TaxReturnInputDraft {
  const draft = buildRichReturn(rng, taxYear, filingStatus, roundingMode, opts);
  return opts.modestIncome && !opts.highIncome ? modestIncomeProfile(rng, draft) : draft;
}

function buildRichReturn(
  rng: SeededRng,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
  opts: RichReturnOptions,
): TaxReturnInputDraft {
  const mfj = filingStatus === "mfj";
  const w2s: W2[] = [
    makeRichW2(rng, 0, "primary"),
    ...(rng.bool(0.65) ? [makeRichW2(rng, 1, "primary")] : []),
    ...(mfj || rng.bool(0.25) ? [makeRichW2(rng, 2, "spouse")] : []),
    ...(mfj && rng.bool(0.45) ? [makeRichW2(rng, 3, "spouse")] : []),
  ];
  if (opts.highIncome && w2s[0]) {
    const hiWages = rng.cents(450_000, 950_000);
    w2s[0] = { ...w2s[0], box1WagesCents: hiWages, box5MedicareWagesCents: hiWages };
  }
  const include8606 = rng.bool(0.6);
  const includeHsa = rng.bool(0.55);
  const includeSchedA = opts.highIncome || rng.bool(0.65);
  const include2441 = !opts.smoothOnly && rng.bool(0.5);
  const includeDeps = !opts.smoothOnly && rng.bool(0.55);
  const includeObbb = opts.highIncome || (!opts.smoothOnly && rng.bool(0.6));
  const include2210 = opts.forceForm2210 || rng.bool(0.65);
  const depChildCount = includeDeps ? rng.int(0, 3) : 0;
  const depOtherCount = includeDeps ? rng.int(0, 2) : 0;

  return {
    taxYear,
    filingStatus,
    roundingMode,
    state: "none",
    w2s,
    form1099Ints: Array.from({ length: rng.int(1, 2) }, (_, i) => ({
      id: `int-${i}`,
      payer: `Bank ${i}`,
      box1InterestCents: rng.cents(0, 25_000),
      box2EarlyWithdrawalPenaltyCents: rng.bool(0.3) ? rng.cents(0, 1_500) : 0,
      box3UsTreasuryInterestCents: rng.cents(0, 15_000),
      box4FedWithheldCents: rng.bool(0.3) ? rng.cents(0, 3_000) : 0,
      box8TaxExemptInterestCents: rng.cents(0, 5_000),
    })),
    form1099Divs: Array.from({ length: rng.int(1, 2) }, (_, i) => {
      const ord = rng.cents(0, 35_000);
      return {
        id: `div-${i}`,
        payer: `Broker ${i}`,
        box1aOrdinaryDividendsCents: ord,
        box1bQualifiedDividendsCents: rng.int(0, ord),
        box2aCapitalGainDistCents: rng.cents(0, 8_000),
        box4FedWithheldCents: rng.bool(0.3) ? rng.cents(0, 2_000) : 0,
        section199aDividendsCents: opts.smoothOnly ? 0 : rng.int(0, ord),
        box7ForeignTaxPaidCents: rng.cents(0, 800),
        exemptInterestDividendsCents: rng.cents(0, 2_000),
        usTreasuryDividendCents: rng.int(0, ord),
      };
    }),
    capitalLots: Array.from({ length: rng.int(0, 4) }, (_, i) => {
      const proceeds = rng.cents(0, 60_000);
      const basis = rng.cents(0, 60_000);
      const loss = Math.max(0, basis - proceeds);
      return {
        id: `lot-${i}`,
        source: rng.pick(["1099-b", "crypto"] as const),
        broker: "Broker",
        description: `SYM-${i}`,
        term: rng.pick(["short", "long"] as const),
        covered: rng.bool(),
        proceedsCents: proceeds,
        costBasisCents: basis,
        washSaleDisallowedCents: loss > 0 && rng.bool(0.3) ? rng.int(0, loss) : 0,
      };
    }),
    form1099Rs:
      include8606 || rng.bool(0.45)
        ? [
            {
              id: "r-1",
              payer: "IRA Cust",
              iraSepSimple: true,
              box1GrossDistributionCents: rng.cents(0, 20_000),
              box4FedWithheldCents: rng.cents(0, 2_000),
              box7DistributionCode: rng.pick(["1", "S", "7"]),
              isRothConversion: rng.bool(0.25),
            },
            ...(rng.bool(0.5)
              ? [
                  {
                    id: "r-2",
                    payer: "SIMPLE Cust",
                    iraSepSimple: true,
                    box1GrossDistributionCents: rng.cents(0, 12_000),
                    box4FedWithheldCents: rng.cents(0, 1_000),
                    box7DistributionCode: rng.pick(["S", "1", "7"]),
                  },
                ]
              : []),
            {
              id: "r-p",
              payer: "Pension",
              iraSepSimple: false,
              box1GrossDistributionCents: rng.cents(0, 15_000),
              box4FedWithheldCents: rng.cents(0, 1_500),
              box7DistributionCode: "7",
            },
          ]
        : [],
    form8606: include8606
      ? {
          nondeductibleBasisCents: rng.cents(0, 7_000),
          priorBasisCents: rng.cents(0, 15_000),
          yearEndTraditionalIraValueCents: rng.bool(0.5) ? 0 : rng.cents(0, 80_000),
          traditionalIraDistributionsCents: rng.cents(0, 20_000),
          rothConversionCents: rng.cents(0, 15_000),
        }
      : undefined,
    form1099Necs: rng.bool(0.5)
      ? [
          {
            id: "nec-p",
            payer: "Client P",
            owner: "primary",
            box1NonemployeeCompensationCents: rng.cents(0, 35_000),
            box4FedWithheldCents: rng.cents(0, 2_000),
          },
          ...(mfj && rng.bool(0.5)
            ? [
                {
                  id: "nec-s",
                  payer: "Client S",
                  owner: "spouse" as const,
                  box1NonemployeeCompensationCents: rng.cents(0, 25_000),
                  box4FedWithheldCents: rng.cents(0, 1_500),
                },
              ]
            : []),
        ]
      : [],
    form1099Miscs: rng.bool(0.4)
      ? [
          {
            id: "misc-1",
            payer: "Payer M",
            box1RentsCents: rng.cents(0, 12_000),
            box2RoyaltiesCents: rng.cents(0, 8_000),
            box3OtherIncomeCents: rng.cents(0, 6_000),
            box4FedWithheldCents: rng.cents(0, 1_000),
            box8SubstitutePaymentsCents: rng.cents(0, 2_000),
            subjectToSeTax: rng.bool(0.35),
          },
        ]
      : [],
    priorShortTermLossCarryforwardCents: rng.bool(0.45) ? rng.cents(0, 25_000) : 0,
    priorLongTermLossCarryforwardCents: rng.bool(0.45) ? rng.cents(0, 25_000) : 0,
    scheduleCNetProfitCents: opts.smoothOnly ? rng.cents(5_000, 60_000) : rng.cents(-25_000, 90_000),
    scheduleCOwner: mfj ? rng.pick(["primary", "spouse"] as const) : "primary",
    priorQbiLossCarryforwardCents: opts.smoothOnly ? 0 : rng.bool(0.45) ? rng.cents(0, 20_000) : 0,
    qbiW2WagesCents: opts.smoothOnly ? 0 : rng.cents(0, 40_000),
    qbiUbiaCents: opts.smoothOnly ? 0 : rng.cents(0, 120_000),
    qbiIsSstb: !opts.smoothOnly && rng.bool(0.45),
    qbiMaterialParticipation: !opts.smoothOnly && rng.bool(0.55),
    scheduleEOrdinaryIncomeCents: opts.smoothOnly ? 0 : rng.cents(-35_000, 25_000),
    scheduleEActiveRentalParticipation: rng.bool(0.65),
    scheduleEMfsLivedApartAllYear: rng.bool(0.5),
    form4797Section1231GainCents: rng.bool(0.3) ? rng.cents(-10_000, 15_000) : 0,
    k1ShortTermCapitalGainCents: rng.bool(0.3) ? rng.cents(-8_000, 12_000) : 0,
    k1LongTermCapitalGainCents: rng.bool(0.3) ? rng.cents(-8_000, 12_000) : 0,
    adjustmentsToIncomeCents: rng.cents(0, 10_000),
    isoBargainElementCents: rng.bool(0.4) ? rng.cents(0, 180_000) : 0,
    priorYearAmtCreditCents: rng.bool(0.45) ? rng.cents(0, 18_000) : 0,
    spouseItemizes: filingStatus === "mfs" && rng.bool(0.35),
    scheduleA: includeSchedA
      ? {
          stateAndLocalTaxesCents: rng.cents(0, 48_000),
          mortgageInterestCents: rng.cents(0, 35_000),
          charitableCashCents: rng.cents(0, 25_000),
          charitableNonCashCents: rng.cents(0, 15_000),
          medicalExpensesCents: rng.cents(0, 20_000),
          otherItemizedCents: rng.cents(0, 8_000),
        }
      : undefined,
    itemizedDeductionsCents: includeSchedA ? 0 : rng.cents(0, 35_000),
    hsa: includeHsa
      ? {
          coverage: rng.pick(["self", "family"] as const),
          directContributionsCents: rng.cents(0, 7_000),
          age55OrOlder: rng.bool(0.35),
          eligibleMonths: rng.int(0, 12),
          lastMonthRule: rng.bool(0.25),
          yearEndAccountValueCents: rng.bool(0.5) ? rng.cents(0, 15_000) : undefined,
          spouseCoverage: mfj && rng.bool(0.5) ? rng.pick(["self", "family"] as const) : undefined,
          spouseAge55OrOlder: rng.bool(0.35),
          spouseDirectContributionsCents: mfj ? rng.cents(0, 5_000) : 0,
          spouseEligibleMonths: rng.int(0, 12),
          spouseLastMonthRule: rng.bool(0.25),
          primaryFamilyLimitCents: rng.bool(0.4) ? rng.cents(0, 9_000) : undefined,
        }
      : undefined,
    form1099SAs: includeHsa
      ? [
          {
            owner: "primary",
            box1GrossDistributionCents: rng.cents(0, 6_000),
            qualifiedMedicalExpensesCents: rng.cents(0, 4_000),
            rolloverCents: rng.cents(0, 1_000),
            timelyExcessContributionWithdrawalCents: rng.cents(0, 2_000),
            box2EarningsOnExcessCents: rng.cents(0, 500),
            additionalTaxException: rng.bool(0.3),
          },
          ...(rng.bool(0.5)
            ? [
                {
                  owner: "primary" as const,
                  box1GrossDistributionCents: rng.cents(0, 4_000),
                  qualifiedMedicalExpensesCents: rng.cents(0, 2_000),
                  timelyExcessContributionWithdrawalCents: rng.cents(0, 2_000),
                  additionalTaxException: rng.bool(0.3),
                },
              ]
            : []),
        ]
      : [],
    obbbDeductions: includeObbb
      ? {
          qualifiedTipsCents: opts.smoothOnly ? 0 : rng.cents(0, 30_000),
          qualifiedOvertimeCents: opts.smoothOnly ? 0 : rng.cents(0, 30_000),
          primaryAge65OrOlder: rng.bool(0.5),
          spouseAge65OrOlder: mfj && rng.bool(0.5),
          qualifiedAutoLoanInterestCents: opts.smoothOnly ? 0 : rng.cents(0, 14_000),
          nonItemizerCharitableCashCents: rng.cents(0, 3_500),
        }
      : undefined,
    dependentCareExpensesCents: include2441 ? rng.cents(0, 8_000) : 0,
    dependentCareQualifyingPersons: include2441 ? rng.int(0, 3) : undefined,
    employerDependentCareBenefitsCents: include2441 ? rng.cents(0, 4_000) : 0,
    dependentCareMfsException: include2441 && rng.bool(0.5),
    dependentCarePrimaryStudentOrDisabledMonths: include2441 ? rng.int(0, 12) : 0,
    dependentCareSpouseStudentOrDisabledMonths: include2441 && mfj ? rng.int(0, 12) : 0,
    federalDependentCredits: includeDeps
      ? {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [
            ...Array.from({ length: depChildCount }, () => ({
              qualifyingChildUnder17: true,
              meetsCitizenshipRequirement: true,
              tin: "work_ssn" as const,
            })),
            ...Array.from({ length: depOtherCount }, () => ({
              qualifyingChildUnder17: false,
              meetsCitizenshipRequirement: true,
              tin: "work_ssn" as const,
            })),
          ],
        }
      : undefined,
    fedEstimatedPaymentsCents: rng.cents(0, 25_000),
    form8863:
      !opts.smoothOnly && rng.bool(0.45)
        ? {
            students: [
              {
                id: "st-1",
                creditType: rng.pick(["aotc", "llc"] as const),
                qualifiedExpensesCents: rng.cents(0, 12_000),
                meetsAotcEligibility: rng.bool(0.85),
              },
            ],
            underAge24KiddieTaxIneligible: rng.bool(0.2),
          }
        : undefined,
    form8962:
      !opts.smoothOnly && rng.bool(0.45)
        ? {
            familySize: rng.int(1, 4),
            region: rng.pick(["contiguous", "alaska", "hawaii"] as const),
            mfsDomesticAbuseOrAbandonmentException: rng.bool(0.25),
            annual: { enrollmentPremiumsCents: rng.cents(0, 18_000), slcspCents: rng.cents(0, 16_000), aptcCents: rng.cents(0, 14_000) },
          }
        : undefined,
    earnedIncomeCredit:
      !opts.smoothOnly && rng.bool(0.45)
        ? {
            qualifyingChildrenCount: rng.int(0, 3),
            meetsAgeAndResidencyRules: rng.bool(0.8),
            allRequiredSsnsValidForEmployment: rng.bool(0.9),
            mfsSeparatedSpouseException: rng.bool(0.3),
          }
        : undefined,
    form2210: include2210
      ? {
          priorYearTaxCents: rng.cents(0, 80_000),
          priorYearAgiCents: rng.bool(0.25) ? rng.cents(-20_000, -1) : rng.cents(0, 250_000),
          quarterlyEstimatedPaymentsCents: rng.bool(0.4)
            ? [rng.cents(0, 6_000), rng.cents(0, 6_000), rng.cents(0, 6_000), rng.cents(0, 6_000)]
            : undefined,
        }
      : undefined,
    ...(opts.individualBreaks ? richIndividualBreaks(rng, taxYear, filingStatus) : {}),
  };
}

function richIndividualBreaks(
  rng: SeededRng,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
): Pick<TaxReturnInputDraft, "educatorExpenses" | "studentLoanInterest" | "saversCredit" | "adoptionCredit"> {
  const mfj = filingStatus === "mfj";
  const contributor = () => ({
    contributionsCents: rng.cents(0, 3_000),
    distributionsCents: rng.bool(0.3) ? rng.cents(0, 800) : 0,
    ineligible: rng.bool(0.1),
  });
  return {
    educatorExpenses: rng.bool(0.6)
      ? {
          primaryExpensesCents: rng.cents(0, 600),
          spouseExpensesCents: mfj ? rng.cents(0, 600) : 0,
          primaryEligibleEducator: rng.bool(0.85),
          spouseEligibleEducator: rng.bool(0.85),
        }
      : undefined,
    studentLoanInterest: rng.bool(0.6)
      ? { interestPaidCents: rng.cents(0, 3_500), form1098EReceived: rng.bool(0.8), disqualified: rng.bool(0.1) }
      : undefined,
    saversCredit: rng.bool(0.65) ? { primary: contributor(), ...(mfj && rng.bool(0.7) ? { spouse: contributor() } : {}) } : undefined,
    adoptionCredit: rng.bool(0.75)
      ? {
          children: Array.from({ length: rng.int(0, 2) }, (_, i) => ({
            id: `adopt-${i}`,
            specialNeedsFinalized: rng.bool(0.25),
            qualifiedExpensesCents: rng.cents(0, 30_000),
            priorYearExpensesCents: rng.bool(0.25) ? rng.cents(0, 4_000) : 0,
            ...(rng.bool(0.4) ? { maxCreditShareCents: rng.cents(0, 9_000) } : {}),
          })),
          carryforwards: [1, 2, 3, 4, 5, 6]
            .filter(() => rng.bool(0.4))
            .map((age) => ({ originYear: taxYear - age, amountCents: rng.cents(20, 2_500), fromPriorJointReturn: rng.bool() })),
        }
      : undefined,
  };
}

function modestIncomeProfile(rng: SeededRng, draft: TaxReturnInputDraft): TaxReturnInputDraft {
  return {
    ...draft,
    w2s: draft.w2s?.map((w) => {
      const modest = rng.cents(0, 38_000);
      return { ...w, box1WagesCents: modest, box5MedicareWagesCents: modest, box16StateWagesCents: modest };
    }),
    form1099Ints: draft.form1099Ints?.map((f) => ({
      ...f,
      box1InterestCents: rng.cents(0, 300),
      box3UsTreasuryInterestCents: 0,
      box8TaxExemptInterestCents: 0,
    })),
    form1099Divs: draft.form1099Divs?.map((f) => {
      const ord = rng.cents(0, 400);
      return {
        ...f,
        box1aOrdinaryDividendsCents: ord,
        box1bQualifiedDividendsCents: rng.int(0, ord),
        box2aCapitalGainDistCents: 0,
        section199aDividendsCents: 0,
        usTreasuryDividendCents: 0,
        exemptInterestDividendsCents: 0,
      };
    }),
    capitalLots: [],
    form1099Rs: [],
    form8606: undefined,
    form1099Necs: [],
    form1099Miscs: [],
    scheduleCNetProfitCents: rng.cents(0, 15_000),
    scheduleEOrdinaryIncomeCents: 0,
    isoBargainElementCents: 0,
    form4797Section1231GainCents: 0,
    k1ShortTermCapitalGainCents: 0,
    k1LongTermCapitalGainCents: 0,
    priorShortTermLossCarryforwardCents: 0,
    priorLongTermLossCarryforwardCents: 0,
    adjustmentsToIncomeCents: 0,
  };
}
