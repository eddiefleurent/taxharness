import type { FilingStatus, StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import type { SeededRng } from "../../tests/helpers/property-harness.js";

export type ExtendedObbbProfile =
  "schedule_a_obbb" | "schedule_1a_obbb" | "amt_2025_2026" | "form_2441_obbb" | "form_8962_obbb" | "eic_hsa_ira_5695";

function baseW2(
  id: string,
  owner: "primary" | "spouse",
  wagesCents: number,
  state: StateCode,
  box12?: { code: string; amountCents: number }[],
) {
  return {
    id,
    owner,
    employer: `Synthetic ${id} LLC`,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box3SsWagesCents: 0,
    box5MedicareWagesCents: wagesCents,
    box6MedicareWithheldCents: Math.floor((wagesCents * 145 + 5000) / 10000),
    ...(box12 && box12.length > 0 ? { box12 } : {}),
    state,
    box16StateWagesCents: wagesCents,
    box17StateWithheldCents: 0,
  };
}

function makeBaseDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  state: StateCode,
  w2s: NonNullable<TaxReturnInputDraft["w2s"]>,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state,
    w2s,
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: filingStatus === "mfj" ? "work_ssn" : undefined,
      specialSituations: false,
      dependents: [],
    },
  };
}

export function makeExtendedObbbDraft(
  rng: SeededRng,
  profile: ExtendedObbbProfile,
  filingStatus: FilingStatus,
  taxYear: TaxYear,
  state: StateCode,
  index: number,
): TaxReturnInputDraft {
  const joint = filingStatus === "mfj";
  const mfs = filingStatus === "mfs";

  if (profile === "schedule_a_obbb") {
    const band = index % 3;
    const wages =
      band === 0
        ? rng.cents(mfs ? 48_000 : 95_000, mfs ? 58_000 : 112_000, false)
        : band === 1
          ? rng.cents(mfs ? 260_000 : 520_000, mfs ? 320_000 : 620_000, false)
          : rng.cents(mfs ? 410_000 : 790_000, mfs ? 470_000 : 910_000, false);
    const gamblingWinningsCents = band === 1 ? rng.cents(6_000, 12_000, false) : 0;
    return {
      ...makeBaseDraft(taxYear, filingStatus, state, [baseW2(`w2-sa-${index}`, "primary", wages, state)]),
      ...(gamblingWinningsCents > 0 ? { gamblingWinningsCents } : {}),
      scheduleA: {
        stateAndLocalTaxesCents: rng.cents(22_000, 48_000, false),
        mortgageInterestCents: rng.cents(16_000, 28_000, false),
        mortgageInsurancePremiumsCents: band === 0 ? rng.cents(2_000, 4_500, false) : 0,
        charitableCashCents: rng.cents(3_000, 12_000, false),
        charitableNonCashCents: band === 1 ? rng.cents(2_000, 6_000, false) : 0,
        gamblingLossesCents: gamblingWinningsCents,
      },
    };
  }

  if (profile === "schedule_1a_obbb") {
    const isSenior = index % 2 === 0;
    const wages =
      index % 3 === 0
        ? rng.cents(55_000, 115_000, false)
        : index % 3 === 1
          ? rng.cents(120_000, 220_000, false)
          : rng.cents(180_000, 340_000, false);
    return {
      ...makeBaseDraft(taxYear, filingStatus, state, [baseW2(`w2-1a-${index}`, "primary", wages, state)]),
      ...(isSenior ? { primaryAge: 67, ...(joint ? { spouseAge: 66 } : {}) } : {}),
      obbbDeductions: {
        qualifiedTipsCents: rng.cents(6_000, 24_000, false),
        qualifiedOvertimeCents: rng.cents(5_000, 18_000, false),
        qualifiedAutoLoanInterestCents: rng.cents(2_500, 9_500, false),
        nonItemizerCharitableCashCents: rng.cents(800, 2_500, false),
      },
    };
  }

  if (profile === "amt_2025_2026") {
    const highPhaseout = index % 2 === 1;
    const wages = highPhaseout
      ? rng.cents(joint ? 750_000 : 420_000, joint ? 1_050_000 : 620_000, false)
      : rng.cents(210_000, 380_000, false);
    const ltcg = highPhaseout ? rng.cents(30_000, 80_000, false) : 0;
    return {
      ...makeBaseDraft(taxYear, filingStatus, state, [baseW2(`w2-amt-${index}`, "primary", wages, state)]),
      isoBargainElementCents: rng.cents(120_000, 340_000, false),
      ...(!highPhaseout
        ? {
            scheduleA: {
              stateAndLocalTaxesCents: rng.cents(32_000, 45_000, false),
              mortgageInterestCents: rng.cents(14_000, 22_000, false),
            },
          }
        : {}),
      ...(ltcg > 0
        ? {
            capitalLots: [
              {
                id: `lot-amt-${index}`,
                source: "1099-b" as const,
                broker: "Synthetic Broker",
                description: "VTI",
                term: "long" as const,
                covered: true,
                dateAcquired: "2020-01-15",
                dateSold: `${taxYear}-06-15`,
                proceedsCents: ltcg + 1_000_000,
                costBasisCents: 1_000_000,
                washSaleDisallowedCents: 0,
              },
            ],
          }
        : {}),
    };
  }

  if (profile === "form_2441_obbb") {
    const primaryWages = rng.cents(28_000, 145_000, false);
    const spouseWages = joint ? rng.cents(24_000, 110_000, false) : 0;
    const childCount = (index % 2) + 1;
    const w2s = joint
      ? [baseW2(`w2-2441p-${index}`, "primary", primaryWages, state), baseW2(`w2-2441s-${index}`, "spouse", spouseWages, state)]
      : [baseW2(`w2-2441p-${index}`, "primary", primaryWages, state)];
    return {
      ...makeBaseDraft(taxYear, filingStatus, state, w2s),
      dependentCareExpensesCents: rng.cents(4_000, 9_500, false),
      employerDependentCareBenefitsCents: index % 3 === 0 ? rng.cents(3_000, 7_500, false) : 0,
      dependentCareQualifyingPersons: childCount,
      ...(mfs ? { dependentCareMfsException: index % 2 === 0 } : {}),
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: joint ? "work_ssn" : undefined,
        specialSituations: false,
        dependents: Array.from({ length: childCount }, () => ({
          qualifyingChildUnder17: true,
          meetsCitizenshipRequirement: true,
          tin: "work_ssn" as const,
        })),
      },
    };
  }

  if (profile === "form_8962_obbb") {
    const familySize = joint ? 2 + (index % 3) : filingStatus === "hoh" ? 2 + (index % 2) : 1 + (index % 2);
    const regions = ["contiguous", "alaska", "hawaii"] as const;
    const region = regions[index % regions.length] ?? "contiguous";
    const band = index % 3;
    const fplApprox = 15_600 + (familySize - 1) * 5_500;
    const wagesDollars =
      band === 0 ? Math.round(fplApprox * 1.65) : band === 1 ? Math.round(fplApprox * 2.85) : Math.round(fplApprox * 4.25);
    const wages = wagesDollars * 100;
    const slcsp = rng.cents(7_200, 14_400, false);
    const enroll = slcsp + rng.cents(0, 1_800, false);
    const aptc = band === 2 ? rng.cents(4_000, 8_000, false) : rng.cents(2_500, 6_500, false);
    return {
      ...makeBaseDraft(taxYear, filingStatus, state, [baseW2(`w2-8962-${index}`, "primary", wages, state)]),
      form8962: {
        familySize,
        region,
        annual: { enrollmentPremiumsCents: enroll, slcspCents: slcsp, aptcCents: aptc },
        ...(mfs ? { mfsDomesticAbuseOrAbandonmentException: index % 2 === 0 } : {}),
      },
    };
  }

  const lowBand = index % 2 === 0;
  const wages = lowBand ? rng.cents(15_000, 44_000, false) : rng.cents(76_000, 142_000, false);
  const eicChildren = lowBand ? index % 4 : 0;
  const hsaEmployer = rng.cents(500, 1_500, false);
  const coverage = joint || filingStatus === "hoh" ? ("family" as const) : ("self" as const);
  return {
    ...makeBaseDraft(taxYear, filingStatus, state, [
      baseW2(`w2-ehi-${index}`, "primary", wages, state, [{ code: "W", amountCents: hsaEmployer }]),
    ]),
    hsa: { coverage, eligibleMonths: 12, directContributionsCents: rng.cents(1_500, 3_200, false), age55OrOlder: !lowBand },
    iraDeduction: {
      primary: { traditionalContributionCents: rng.cents(3_000, 6_500, false), coveredByWorkplacePlan: !lowBand, age50OrOlder: !lowBand },
    },
    ...(lowBand
      ? {
          earnedIncomeCredit: {
            qualifyingChildrenCount: eicChildren,
            meetsAgeAndResidencyRules: true,
            allRequiredSsnsValidForEmployment: true,
            ...(mfs ? { mfsSeparatedSpouseException: eicChildren > 0 && index % 4 === 0 } : {}),
          },
        }
      : {}),
    form5695: {
      solarElectricCostCents: rng.cents(5_000, 12_000, false),
      priorYearCarryforwardCents: rng.cents(500, 2_000, false),
      insulationAndAirSealingCostCents: rng.cents(1_500, 3_500, false),
      heatPumpCostCents: rng.cents(3_000, 6_000, false),
    },
  };
}
