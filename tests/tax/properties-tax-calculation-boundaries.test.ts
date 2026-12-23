import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS as F, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { Form2210InputSchema, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { evaluateForm2210SafeHarbor } from "../../src/tax/form-2210.js";
import { runProperty } from "../helpers/property-harness.js";

const base = { taxYear: 2025, filingStatus: "single", state: "none" } as const;
const wage = (cents: number, state = "", owner: "primary" | "spouse" = "primary") => ({
  id: owner,
  employer: "Synthetic",
  owner,
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
  state,
});

describe("Federal and state tax calculation boundaries", () => {
  it("excludes care benefits only up to incurred expenses and reconciles 1040 lines 1a, 1e and 1z", () => {
    const capCase = calculateReturn({
      ...base,
      w2s: [{ ...wage(8_000_000), box10DependentCareBenefitsCents: 600_000, dependentCareBenefitsIncludedInBox1Cents: 0 }],
      dependentCareQualifyingPersons: 2,
      dependentCareExpensesCents: 650_000,
    });
    expect(capCase.federal.form2441).toMatchObject({
      excludedEmployerBenefitsCents: 500_000,
      taxableEmployerBenefitsCents: 100_000,
      eligibleExpensesCents: 100_000,
    });
    expect(capCase.federal.agiCents).toBe(8_100_000);

    runProperty({
      name: "dependent care benefits and expense conservation",
      runs: 80,
      baseSeed: 0xe101,
      generate: (rng) => ({
        wages: rng.int(1, 9_000_000),
        expenses: rng.int(1, 650_000),
        benefits: rng.int(1, 900_000),
        alreadyTaxed: rng.int(0, 900_000),
      }),
      check: ({ wages, expenses, benefits, alreadyTaxed }) => {
        const inBox1 = Math.min(alreadyTaxed, benefits, wages);
        const input: TaxReturnInputDraft = {
          ...base,
          w2s: [{ ...wage(wages), box10DependentCareBenefitsCents: benefits, dependentCareBenefitsIncludedInBox1Cents: inBox1 }],
          dependentCareQualifyingPersons: 2,
          dependentCareExpensesCents: expenses,
        };
        const result = calculateReturn(input);
        const f2441 = result.federal.form2441!;
        const preTax = benefits - inBox1;
        expect(f2441.excludedEmployerBenefitsCents + f2441.taxableEmployerBenefitsCents).toBe(preTax);
        expect(f2441.excludedEmployerBenefitsCents).toBeGreaterThanOrEqual(0);
        expect(f2441.excludedEmployerBenefitsCents).toBeLessThanOrEqual(Math.min(expenses, wages, 500_000));
        expect(f2441.eligibleExpensesCents).toBeGreaterThanOrEqual(0);
        expect(f2441.excludedEmployerBenefitsCents + f2441.eligibleExpensesCents).toBeLessThanOrEqual(Math.min(expenses, 600_000));
        expect(f2441.eligibleExpensesCents).toBeLessThanOrEqual(wages);
        expect(result.federal.agiCents).toBe(wages + f2441.taxableEmployerBenefitsCents);
        expect(result.invariants).toEqual([]);
        const { text } = mapForm1040Fields(input, result);
        expect(parsePdfDollars(text[F.line1aWages])).toBe(wages / 100);
        expect(parsePdfDollars(text[F.line1eDependentCareBenefits])).toBe(f2441.taxableEmployerBenefitsCents / 100);
        expect(parsePdfDollars(text[F.line1zTotalWages])).toBe((wages + f2441.taxableEmployerBenefitsCents) / 100);
      },
    });
  });

  it("uses AMT in the care and dependent credit limits before applying any prior-year AMT credit", () => {
    runProperty({
      name: "FTC and personal credits can consume Form 1040 line 18 AMT",
      runs: 50,
      baseSeed: 0xe102,
      generate: (rng) => ({ wages: rng.int(800_000, 1_450_000), iso: rng.int(15_000_000, 30_000_000), ftc: rng.int(1, 30_000) }),
      check: ({ wages, iso, ftc }) => {
        const result = calculateReturn({
          ...base,
          w2s: [wage(wages)],
          isoBargainElementCents: iso,
          priorYearAmtCreditCents: 100_000,
          dependentCareQualifyingPersons: 1,
          dependentCareExpensesCents: 300_000,
          form1099Divs: [{ id: "ftc", payer: "Synthetic", box1aOrdinaryDividendsCents: 100_000, box7ForeignTaxPaidCents: ftc }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
          },
        });
        const f = result.federal;
        expect(f.incomeTaxCents).toBe(0);
        expect(f.foreignTaxCreditCents).toBe(0);
        expect(f.form6251?.tentativeMinimumTaxCents).toBe((f.form6251?.tentativeMinimumTaxBeforeFtcCents ?? 0) - ftc);
        expect(f.amtCents).toBeGreaterThan(foreignAndCredits(f));
        expect(f.childAndDependentCareCreditCents).toBe(f.form2441?.tentativeCreditCents);
        expect(f.childTaxCreditAndOdcCents).toBe(220_000);
        expect(f.priorYearAmtCreditUsedCents).toBe(0);
        expect(f.amtCreditCarryforwardOutCents).toBe(100_000);
        expect(f.totalTaxCents).toBe(f.amtCents - foreignAndCredits(f));
      },
    });
  });

  it("evaluates ordinary AMT without an ISO and adjusts MFS AMTI at the year-specific threshold", () => {
    const lowIncome = calculateReturn({ ...base, filingStatus: "mfs", w2s: [wage(4_000_000)] });
    expect(lowIncome.federal.amtCents).toBe(0);
    expect(lowIncome.federal.form6251).toBeUndefined();

    const mfs2025 = calculateReturn({
      ...base,
      taxYear: 2025,
      filingStatus: "mfs",
      w2s: [wage(20_000_000)],
      scheduleA: { stateAndLocalTaxesCents: 2_000_000, mortgageInterestCents: 2_000_000 },
      form1099Divs: [{ id: "g", payer: "Synthetic", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 80_000_000 }],
    });
    const mfs2026 = calculateReturn({
      ...base,
      taxYear: 2026,
      filingStatus: "mfs",
      w2s: [wage(20_000_000)],
      scheduleA: { stateAndLocalTaxesCents: 2_000_000, mortgageInterestCents: 2_000_000 },
      form1099Divs: [{ id: "g", payer: "Synthetic", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 80_000_000 }],
    });
    expect(mfs2025.federal.form6251?.amtiCents).toBeGreaterThan(mfs2025.federal.taxableIncomeCents);
    expect(mfs2026.federal.form6251?.amtiCents).toBeGreaterThan(mfs2025.federal.form6251!.amtiCents);
    expect(mfs2026.federal.amtCents).toBeGreaterThan(0);

    runProperty({
      name: "MFS AMTI monotonicity and 2026 accelerated phaseout",
      runs: 30,
      baseSeed: 0xe103,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.int(55_000_000, 90_000_000),
        extra: rng.int(100_000, 5_000_000),
      }),
      check: ({ year, wages, extra }) => {
        const lower = calculateReturn({
          ...base,
          taxYear: year,
          filingStatus: "mfs",
          w2s: [wage(wages)],
          scheduleA: { stateAndLocalTaxesCents: 2_000_000, mortgageInterestCents: 2_000_000 },
        });
        const higher = calculateReturn({
          ...base,
          taxYear: year,
          filingStatus: "mfs",
          w2s: [wage(wages + extra)],
          scheduleA: { stateAndLocalTaxesCents: 2_000_000, mortgageInterestCents: 2_000_000 },
        });
        expect(higher.federal.form6251?.amtiCents ?? 0).toBeGreaterThanOrEqual(lower.federal.form6251?.amtiCents ?? 0);
        expect(higher.federal.totalTaxCents).toBeGreaterThanOrEqual(lower.federal.totalTaxCents);
        expect(lower.invariants).toEqual([]);
        expect(higher.invariants).toEqual([]);
      },
    });
    const result = calculateReturn({
      ...base,
      w2s: [wage(20_000_000)],
      scheduleA: { stateAndLocalTaxesCents: 4_000_000, mortgageInterestCents: 3_000_000 },
      form1099Divs: [{ id: "g", payer: "Synthetic", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 80_000_000 }],
    });
    expect(result.federal.form6251?.isoBargainElementCents).toBe(0);
    expect(result.federal.amtCents).toBeGreaterThan(0);
  });

  it("switches the 2026 deduction path at the standard deduction plus cash gift and honors spouse itemizing", () => {
    const mfjSenior = (wagesCents: number) =>
      calculateReturn({
        ...base,
        filingStatus: "mfj",
        w2s: [wage(wagesCents)],
        obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true },
      }).federal.obbbDeductions!.seniorDeductionCents;
    expect(mfjSenior(15_000_000)).toBe(1_200_000);
    expect(mfjSenior(20_000_000)).toBe(600_000);
    expect(mfjSenior(25_000_000)).toBe(0);

    runProperty({
      name: "standard deduction comparison and per-senior reduction",
      runs: 60,
      baseSeed: 0xe104,
      generate: (rng) => ({
        gift: rng.int(1, 100_000),
        excess: rng.int(1, 9_000_000),
        delta: rng.int(100_000, 3_000_000),
        offset: rng.int(-50_000, 150_000),
      }),
      check: ({ gift, excess, delta, offset }) => {
        const input: TaxReturnInputDraft = {
          ...base,
          taxYear: 2026,
          filingStatus: "mfs",
          w2s: [wage(8_000_000)],
          itemizedDeductionsCents: 1_610_000 + offset,
          obbbDeductions: { nonItemizerCharitableCashCents: gift },
        };
        expect(calculateReturn(input).federal.deductionUsed).toBe(offset > gift ? "itemized" : "standard");
        expect(calculateReturn({ ...input, spouseItemizes: true }).federal).toMatchObject({
          deductionUsed: "itemized",
          deductionCents: 1_610_000 + offset,
        });
        const singleAtExcess = calculateReturn({
          ...base,
          filingStatus: "single",
          w2s: [wage(7_500_000 + excess)],
          obbbDeductions: { primaryAge65OrOlder: true },
        }).federal.obbbDeductions!.seniorDeductionCents;
        const coupleLow = mfjSenior(15_000_000 + excess);
        const coupleHigh = mfjSenior(15_000_000 + excess + delta);
        expect(coupleLow).toBe(2 * singleAtExcess);
        expect(coupleHigh).toBeLessThanOrEqual(coupleLow);
        expect(coupleLow).toBeLessThanOrEqual(1_200_000);
      },
    });
  });

  it("calculates QBI before section 68 and subtracts QBI from the section 68 income base", () => {
    const holdout = calculateReturn({
      ...base,
      taxYear: 2026,
      w2s: [wage(61_060_000)],
      scheduleA: { mortgageInterestCents: 3_000_000 },
      form1099Divs: [{ id: "reit", payer: "Synthetic", box1aOrdinaryDividendsCents: 5_000_000, section199aDividendsCents: 5_000_000 }],
    }).federal;
    expect(holdout.qbiDeductionCents).toBe(1_000_000);
    expect(holdout.scheduleA?.section68ReductionCents).toBe(54_054);
    expect(holdout.deductionCents).toBe(2_945_946);

    runProperty({
      name: "section 199A and section 68 ordering",
      runs: 60,
      baseSeed: 0xe110,
      generate: (rng) => ({ dividends: rng.int(3_000_000, 6_000_000), aboveTop: rng.int(900_000, 2_500_000) }),
      check: ({ dividends, aboveTop }) => {
        const topBracket = 64_060_000;
        const itemized = 3_000_000;
        const agi = topBracket + aboveTop;
        const withoutQbi = calculateReturn({
          ...base,
          taxYear: 2026,
          w2s: [wage(agi)],
          scheduleA: { mortgageInterestCents: itemized },
        }).federal;
        const withQbi = calculateReturn({
          ...base,
          taxYear: 2026,
          w2s: [wage(agi - dividends)],
          scheduleA: { mortgageInterestCents: itemized },
          form1099Divs: [{ id: "reit", payer: "Synthetic", box1aOrdinaryDividendsCents: dividends, section199aDividendsCents: dividends }],
        }).federal;
        expect(withQbi.qbiDeductionCents).toBeGreaterThan(0);
        expect(withQbi.scheduleA!.section68ReductionCents).toBeLessThanOrEqual(withoutQbi.scheduleA!.section68ReductionCents);
        expect(withQbi.deductionCents).toBe(itemized - withQbi.scheduleA!.section68ReductionCents);
        expect(withQbi.taxableIncomeCents).toBe(agi - withQbi.deductionCents - withQbi.qbiDeductionCents);
      },
    });
  });

  it("reports Form 8606 taxable distributions once and applies the SIMPLE rate after basis", () => {
    const holdoutInput: TaxReturnInputDraft = {
      ...base,
      form1099Rs: [
        { id: "ira", payer: "Synthetic", iraSepSimple: true, box1GrossDistributionCents: 2_000_000, box7DistributionCode: "S" },
        { id: "pension", payer: "Synthetic", box1GrossDistributionCents: 500_000, box7DistributionCode: "7" },
      ],
      form8606: { priorBasisCents: 800_000, traditionalIraDistributionsCents: 2_000_000 },
    };
    const holdout = calculateReturn(holdoutInput);
    expect(holdout.federal.taxableIraAndPensionCents).toBe(1_700_000);
    expect(holdout.federal.earlyDistributionPenaltyCents).toBe(300_000);
    expect(parsePdfDollars(mapForm1040Fields(holdoutInput, holdout).text[F.line4bIraTaxable])).toBe(12_000);

    runProperty({
      name: "reconciled IRA and pension income, Form 5329, and Form 1040 line 4b",
      runs: 80,
      baseSeed: 0xe105,
      generate: (rng) => ({
        gross: rng.int(10_000, 3_000_000),
        basis: rng.int(0, 3_000_000),
        extraBasis: rng.int(1_000, 500_000),
        pension: rng.int(100, 800_000),
      }),
      check: ({ gross, basis, extraBasis, pension }) => {
        const makeInput = (b: number): TaxReturnInputDraft => ({
          ...base,
          form1099Rs: [
            { id: "ira", payer: "Synthetic", iraSepSimple: true, box1GrossDistributionCents: gross, box7DistributionCode: "S" },
            { id: "pension", payer: "Synthetic", box1GrossDistributionCents: pension, box7DistributionCode: "7" },
          ],
          form8606: { priorBasisCents: b, traditionalIraDistributionsCents: gross },
        });
        const input = makeInput(basis);
        const result = calculateReturn(input);
        const moreBasis = calculateReturn(makeInput(basis + extraBasis));
        const taxableIra = result.federal.taxableIraAndPensionCents - pension;
        expect(taxableIra).toBeGreaterThanOrEqual(0);
        expect(taxableIra).toBeLessThanOrEqual(gross);
        if (basis >= gross) expect(taxableIra).toBe(0);
        expect(moreBasis.federal.taxableIraAndPensionCents).toBeLessThanOrEqual(result.federal.taxableIraAndPensionCents);
        expect(moreBasis.federal.earlyDistributionPenaltyCents).toBeLessThanOrEqual(result.federal.earlyDistributionPenaltyCents);
        expect(parsePdfDollars(mapForm1040Fields(input, result).text[F.line4bIraTaxable])).toBe(taxableIra / 100);
      },
    });
  });

  it("charges dated Form 2210 underpayment over the unpaid days and applies Schedule AI cumulatively", () => {
    const eval2210 = (days: number, required: number, rate: number, annualizedTaxCents?: readonly [number, number, number, number]) =>
      evaluateForm2210SafeHarbor(
        Form2210InputSchema.parse({
          priorYearTaxCents: required,
          annualizedTaxCents,
          penaltyTiming: {
            installmentDueDates: ["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"],
            estimatedPayments: [{ date: `2025-04-${String(15 + days).padStart(2, "0")}`, amountCents: required }],
            ratePeriods: [{ startDate: "2025-04-01", annualRateBasisPoints: rate }],
            asOfDate: "2026-04-15",
          },
        }),
        {
          totalTaxCents: 10_000_000,
          totalWithheldCents: 0,
          estimatedPaymentsCents: required,
          excessSocialSecurityCreditCents: 0,
          additionalChildTaxCreditCents: 0,
        },
        taxParamsFor(2025, "single"),
        makeLineMath("cents"),
      )!.result;

    expect(eval2210(10, 4_000_000, 700).estimatedPenaltyCents).toBe(1_918);

    runProperty({
      name: "late catch-up payments do not erase installment interest",
      runs: 35,
      baseSeed: 0xe106,
      generate: (rng) => ({ days: rng.int(1, 10), required: 4 * rng.int(250_000, 500_000), rate: rng.int(300, 800) }),
      check: ({ days, required, rate }) => {
        const regular = eval2210(days, required, rate);
        const laterDays = eval2210(days + 5, required, rate);
        const higherRate = eval2210(days, required, rate + 100);
        expect(regular.safeHarborMet).toBe(false);
        expect(regular.installments?.map(({ underpaymentCents }) => underpaymentCents)).toEqual([required / 4, 0, 0, 0]);
        const basePenalty = regular.estimatedPenaltyCents!;
        expect(basePenalty).toBeGreaterThan(0);
        expect(laterDays.estimatedPenaltyCents).toBeGreaterThan(basePenalty);
        expect(higherRate.estimatedPenaltyCents).toBeGreaterThan(basePenalty);
        const annualized = eval2210(days, required, rate, [0, 0, 0, 10_000_000]);
        expect(annualized.installments?.map(({ requiredCents }) => requiredCents)).toEqual([0, 0, 0, required]);
        expect(annualized.estimatedPenaltyCents).toBe(0);
      },
    });
  });

  it("prorates HDHP eligibility and limits the HSA excise to account value", () => {
    const holdout = calculateReturn({
      ...base,
      hsa: { coverage: "self", eligibleMonths: 6, yearEndAccountValueCents: 200_000, directContributionsCents: 515_000 },
      form1099SAs: [{ box1GrossDistributionCents: 150_000, qualifiedMedicalExpensesCents: 50_000, additionalTaxException: false }],
    });
    expect(holdout.federal.hsa!.primary).toMatchObject({
      annualLimitCents: 215_000,
      taxableDistributionCents: 100_000,
      excessContributionExciseCents: 12_000,
      distributionAdditionalTaxCents: 20_000,
    });

    runProperty({
      name: "HSA distributions, last-month override and contribution excise",
      runs: 80,
      baseSeed: 0xe107,
      generate: (rng) => ({
        months: rng.int(1, 11),
        gross: rng.int(10_000, 1_000_000),
        contribution: rng.int(1, 800_000),
        qualified: rng.int(0, 1_000_000),
        value: rng.int(0, 800_000),
        exception: rng.pick([true, false]),
      }),
      check: ({ months, gross, contribution, qualified, value, exception }) => {
        const input: TaxReturnInputDraft = {
          ...base,
          hsa: { coverage: "self", eligibleMonths: months, yearEndAccountValueCents: value, directContributionsCents: contribution },
          form1099SAs: [{ box1GrossDistributionCents: gross, qualifiedMedicalExpensesCents: qualified, additionalTaxException: exception }],
        };
        const result = calculateReturn(input);
        const nextMonth = calculateReturn({ ...input, hsa: { ...input.hsa!, eligibleMonths: months + 1 } });
        const p = result.federal.hsa!.primary;
        expect(p.annualLimitCents).toBeGreaterThan(0);
        expect(p.annualLimitCents).toBeLessThanOrEqual(nextMonth.federal.hsa!.primary.annualLimitCents);
        expect(p.excessContributionExciseCents).toBeGreaterThanOrEqual(0);
        expect(p.excessContributionExciseCents).toBeLessThanOrEqual(Math.ceil(value * 0.06));
        if (contribution <= p.annualLimitCents || value === 0) expect(p.excessContributionExciseCents).toBe(0);
        if (exception || qualified >= gross) expect(p.distributionAdditionalTaxCents).toBe(0);
        else expect(p.distributionAdditionalTaxCents).toBeGreaterThan(0);
        expect(result.federal.otherIncomeCents).toBe(p.taxableDistributionCents);
        expect(result.federal.totalTaxCents).toBe(
          result.federal.incomeTaxCents + p.excessContributionExciseCents + p.distributionAdditionalTaxCents,
        );
        expect(calculateReturn({ ...input, hsa: { ...input.hsa!, lastMonthRule: true } }).federal.hsa!.primary.annualLimitCents).toBe(
          430_000,
        );
      },
    });
  });
  it("allocates state income on the statutory base with endpoint, monotonicity, and worked-example laws", () => {
    runProperty({
      name: "NC Schedule PN, CA 540NR, NY IT-203, NJ-1040NR and VA 760PY endpoints and monotonicity",
      runs: 60,
      baseSeed: 0xe108,
      generate: (rng) => {
        const lowBp = rng.int(1_000, 4_500);
        return {
          state: rng.pick(["NC", "CA", "NY", "NJ", "VA"] as const),
          residency: rng.pick(["part_year", "nonresident"] as const),
          worldwide: rng.int(4_000_000, 150_000_000),
          lowBp,
          highBp: rng.int(lowBp + 500, 9_000),
          days: rng.int(40, 300),
        };
      },
      check: ({ state, residency, worldwide, lowBp, highBp, days }) => {
        const input: TaxReturnInputDraft = { ...base, state, w2s: [wage(worldwide, state)] };
        const resident = calculateReturn(input).state;
        const runPart = (stateSourceIncomeCents: number, residentDays: number, residentMonths: number) =>
          calculateReturn({ ...input, partYearStates: [{ state, residency, stateSourceIncomeCents, residentDays, residentMonths }] })
            .stateReturns![0]!;

        const atZero = runPart(0, 0, 0);
        expect(atZero.apportionmentRatio).toBe(0);
        expect(atZero.totalTaxCents).toBe(0);

        const atLow = runPart(Math.round((worldwide * lowBp) / 10_000), days, 4);
        const atHigh = runPart(Math.round((worldwide * highBp) / 10_000), days, 4);
        const atFull = runPart(worldwide, 365, 12);

        expect(atLow.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(atLow.totalTaxCents).toBeLessThanOrEqual(atHigh.totalTaxCents);
        expect(atHigh.totalTaxCents).toBeLessThanOrEqual(atFull.totalTaxCents);
        expect(Math.abs(atFull.totalTaxCents - resident.totalTaxCents)).toBeLessThanOrEqual(
          state === "CA" ? Math.ceil(resident.taxableIncomeCents / 20_000) + 1 : 1,
        );
      },
    });

    const worldwide = 150_000_000;
    const half = 75_000_000;
    const ncRow = calculateReturn({
      ...base,
      state: "NC",
      w2s: [wage(worldwide, "NC")],
      partYearStates: [{ state: "NC", residency: "part_year", stateSourceIncomeCents: half }],
    }).stateReturns![0]!;
    expect(ncRow.apportionmentRatio).toBe(0.5);
    expect(ncRow.totalTaxCents).toBe(3_160_406);

    const ncExplicit = calculateReturn({
      ...base,
      state: "NC",
      w2s: [wage(worldwide, "NC")],
      partYearStates: [{ state: "NC", residency: "nonresident", apportionmentRatio: 0.500051 }],
    }).stateReturns![0]!;
    expect(ncExplicit.apportionmentRatio).toBe(0.5001);

    const caRow = calculateReturn({
      ...base,
      state: "CA",
      w2s: [wage(worldwide, "CA")],
      partYearStates: [{ state: "CA", residency: "nonresident", stateSourceIncomeCents: half }],
    }).stateReturns![0]!;
    expect(caRow.formName).toBe("Form 540NR");
    expect(caRow.taxableIncomeCents).toBe(half - 285_300);

    const caHighRow = calculateReturn({
      ...base,
      state: "CA",
      w2s: [wage(worldwide, "CA")],
      partYearStates: [{ state: "CA", residency: "nonresident", stateSourceIncomeCents: 120_000_000 }],
    }).stateReturns![0]!;
    expect(caHighRow.totalTaxCents).toBeGreaterThan(caRow.totalTaxCents);

    const nyResident = calculateReturn({ ...base, state: "NY", w2s: [wage(worldwide, "NY")] }).state;
    const nyRow = calculateReturn({
      ...base,
      state: "NY",
      w2s: [wage(worldwide, "NY")],
      partYearStates: [{ state: "NY", residency: "nonresident", stateSourceIncomeCents: half }],
    }).stateReturns![0]!;
    expect(nyRow.formName).toBe("Form IT-203");
    expect(nyRow.totalTaxCents).toBe(Math.round(nyResident.totalTaxCents / 2));

    const njResident = calculateReturn({ ...base, state: "NJ", w2s: [wage(worldwide, "NJ")] }).state;
    const njNr = calculateReturn({
      ...base,
      state: "NJ",
      w2s: [wage(worldwide, "NJ")],
      partYearStates: [{ state: "NJ", residency: "nonresident", stateSourceIncomeCents: half }],
    }).stateReturns![0]!;
    expect(njNr.formName).toBe("Form NJ-1040NR");
    expect(njNr.totalTaxCents).toBe(Math.round(njResident.totalTaxCents / 2));

    const njPy = calculateReturn({
      ...base,
      state: "NJ",
      w2s: [wage(worldwide, "NJ")],
      partYearStates: [{ state: "NJ", residency: "part_year", stateSourceIncomeCents: half, residentMonths: 6 }],
    }).stateReturns![0]!;
    expect(njPy.formName).toBe("Form NJ-1040 (Part-Year)");
    expect(njPy.taxableIncomeCents).toBe(half - 50_000);

    const vaPy = calculateReturn({
      ...base,
      state: "VA",
      w2s: [wage(worldwide, "VA")],
      partYearStates: [{ state: "VA", residency: "part_year", stateSourceIncomeCents: half, residentDays: 183 }],
    }).stateReturns![0]!;
    expect(vaPy.formName).toBe("Form 760PY");
    expect(vaPy.taxableIncomeCents).toBe(half - 437_500 - 46_593);

    const vaNr = calculateReturn({
      ...base,
      state: "VA",
      w2s: [wage(worldwide, "VA")],
      partYearStates: [{ state: "VA", residency: "nonresident", stateSourceIncomeCents: half }],
    }).stateReturns![0]!;
    expect(vaNr.formName).toBe("Form 763");
    expect(vaNr.taxableIncomeCents).toBe(74_516_000);
  });

  it("includes imported net business and rental income in PA and NJ and restores qualifying overtime to Colorado", () => {
    runProperty({
      name: "state inputs from imported 1099s and 2026 Colorado overtime",
      runs: 80,
      baseSeed: 0xe109,
      generate: (rng) => ({ nec: rng.int(1, 500_000), rent: rng.int(1, 500_000), ot: rng.int(1, 700_000) }),
      check: ({ nec, rent, ot }) => {
        const wages = 8_000_000;
        for (const state of ["PA", "NJ"] as const) {
          const input: TaxReturnInputDraft = { ...base, state, w2s: [wage(wages, state)] };
          const original = calculateReturn(input);
          const imported = calculateReturn({
            ...input,
            form1099Necs: [{ id: "n", payer: "Synthetic", box1NonemployeeCompensationCents: nec }],
            form1099Miscs: [{ id: "m", payer: "Synthetic", box1RentsCents: rent }],
          });
          expect(imported.state.taxableIncomeCents - original.state.taxableIncomeCents).toBe(nec + rent);
        }
        for (const taxYear of [2025, 2026] as const) {
          const result = calculateReturn({
            ...base,
            taxYear,
            state: "CO",
            w2s: [wage(wages, "CO")],
            obbbDeductions: { qualifiedOvertimeCents: ot },
          });
          expect(result.state.taxableIncomeCents - result.federal.taxableIncomeCents).toBe(taxYear === 2026 ? ot : 0);
        }
      },
    });
  });
});

function foreignAndCredits(federal: ReturnType<typeof calculateReturn>["federal"]) {
  return federal.foreignTaxCreditCents + federal.childAndDependentCareCreditCents + federal.childTaxCreditAndOdcCents;
}

function parsePdfDollars(value: string | undefined) {
  return Number(value?.replace(/,/g, "") ?? 0);
}
