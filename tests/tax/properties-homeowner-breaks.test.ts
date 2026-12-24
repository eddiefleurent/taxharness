import { describe, expect, it } from "vitest";
import { printedScheduleD } from "../../src/export/federal/capital-form-amounts.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { mergeForm1098ScheduleA } from "../../src/pipeline/ingest-records.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scheduleThreeCreditsCents } from "../../src/tax/family-filing-readiness.js";
import { stateWithholdingCentsForScheduleA } from "../../src/tax/index.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { applyRationalTestRate, ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const YEARS_2024_2026: readonly TaxYear[] = [2024, 2025, 2026];

function baseReturn(taxYear: TaxYear, filingStatus: FilingStatus, wagesCents: number): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Acme Corp",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box3SsWagesCents: Math.min(wagesCents, 17_610_000),
              box7SocialSecurityTipsCents: 0,
              socialSecurityTaxWithheldCents: 0,
              box5MedicareWagesCents: wagesCents,
              box6MedicareWithheldCents: 0,
              state: "",
              box16StateWagesCents: 0,
              box17StateWithheldCents: 0,
            },
          ]
        : [],
  };
}

describe("property: IRC section 121 primary residence sale exclusion", () => {
  it("fails closed on omitted facts, enforces §121(b)(4) surviving-spouse joint eligibility, and handles per-spouse MFJ rules", () => {
    runProperty({
      name: "section-121-eligibility-and-surviving-spouse",
      runs: 120,
      baseSeed: 202601,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(YEARS_2024_2026),
        filingStatus: rng.pick(FILING_STATUSES),
        salePriceCents: rng.cents(350_000, 1_400_000, false),
        sellingExpensesCents: rng.cents(0, 40_000, false),
        adjustedBasisCents: rng.cents(100_000, 300_000, false),
        soldWithinTwoYearsOfSpouseDeath: rng.bool(0.4),
        survivingSpouseMetJointRequirementsBeforeDeath: rng.bool(0.5),
        spouseUseMonths: rng.pick([0, 12, 24, 36]),
        spousePrior: rng.bool(0.25),
      }),
      check: (c) => {
        const omittedFacts = calculateReturn({
          ...baseReturn(c.taxYear, c.filingStatus, 9_000_000),
          homeSale: { salePriceCents: c.salePriceCents, adjustedBasisCents: c.adjustedBasisCents, holdingPeriodMonths: 36 },
        });
        expect(omittedFacts.federal.individualBreaks?.homeSale?.excludedGainCents).toBe(0);

        const input: TaxReturnInputDraft = {
          ...baseReturn(c.taxYear, c.filingStatus, 9_000_000),
          homeSale: {
            salePriceCents: c.salePriceCents,
            sellingExpensesCents: c.sellingExpensesCents,
            adjustedBasisCents: c.adjustedBasisCents,
            ownershipMonths: 36,
            useMonths: 36,
            spouseOwnershipMonths: 36,
            spouseUseMonths: c.spouseUseMonths,
            spousePriorExclusionWithinTwoYears: c.spousePrior,
            partialExclusionReason: c.spouseUseMonths === 12 ? "job_change" : "none",
            soldWithinTwoYearsOfSpouseDeath: c.soldWithinTwoYearsOfSpouseDeath,
            survivingSpouseMetJointRequirementsBeforeDeath: c.survivingSpouseMetJointRequirementsBeforeDeath,
          },
        };
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const homeSale = result.federal.individualBreaks?.homeSale;
        expect(homeSale === undefined).toBe(false);
        if (!homeSale) return;

        const gain = c.salePriceCents - c.sellingExpensesCents - c.adjustedBasisCents;
        const survivingEligible =
          c.filingStatus !== "mfj" &&
          c.filingStatus !== "mfs" &&
          c.soldWithinTwoYearsOfSpouseDeath &&
          c.survivingSpouseMetJointRequirementsBeforeDeath;
        const expectedCap =
          c.filingStatus === "mfj"
            ? c.spouseUseMonths >= 24 && !c.spousePrior
              ? 50_000_000
              : 25_000_000 + (!c.spousePrior && c.spouseUseMonths === 12 ? 12_500_000 : 0)
            : survivingEligible
              ? 50_000_000
              : 25_000_000;
        const expectedExcluded = Math.min(gain, expectedCap);
        const expectedTaxable = gain - expectedExcluded;

        expect(homeSale.survivingSpouseCapApplied).toBe(survivingEligible);
        expect(homeSale.applicableCapCents).toBe(expectedCap);
        expect(homeSale.excludedGainCents).toBe(expectedExcluded);
        expect(homeSale.taxableLongTermGainCents).toBe(expectedTaxable);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedTaxable);
        const printed = printedScheduleD(TaxReturnInputSchema.parse(input), result.federal);
        expect(printed.line15Cents).toBe(result.federal.scheduleD.netLongTermGainLossCents);
      },
    });
  });

  it("prorates partial §121(c) exclusion with monthsSincePriorExclusion, routes short-term gain to ST, and excludes nonqualified use", () => {
    runProperty({
      name: "section-121-partial-prior-shortterm-nonqualified",
      runs: 100,
      baseSeed: 202602,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(YEARS_2024_2026),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        ownershipMonths: rng.int(4, 23),
        useMonths: rng.int(4, 23),
        priorWithinTwoYears: rng.bool(0.5),
        monthsSincePrior: rng.int(1, 20),
        nonqualifiedDays: rng.pick([0, 180, 365]),
        totalDays: 1095,
        gainCents: rng.cents(50_000, 400_000, false),
      }),
      check: (c) => {
        const basisCents = 20_000_000;
        const input: TaxReturnInputDraft = {
          ...baseReturn(c.taxYear, c.filingStatus, 10_000_000),
          roundingMode: c.roundingMode,
          homeSale: {
            salePriceCents: basisCents + c.gainCents,
            adjustedBasisCents: basisCents,
            ownershipMonths: c.ownershipMonths,
            useMonths: c.useMonths,
            holdingPeriodMonths: c.ownershipMonths,
            priorExclusionWithinTwoYears: c.priorWithinTwoYears,
            monthsSincePriorExclusion: c.monthsSincePrior,
            partialExclusionReason: "job_change",
            nonqualifiedUseDays: c.nonqualifiedDays,
            totalOwnershipDays: c.totalDays,
          },
        };
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const homeSale = result.federal.individualBreaks?.homeSale;
        expect(homeSale === undefined).toBe(false);
        if (!homeSale) return;

        const wholeDollar = c.roundingMode === "wholeDollar";
        const effMonths = Math.min(c.ownershipMonths, c.useMonths, c.priorWithinTwoYears ? c.monthsSincePrior : 24, 24);
        const expectedCap = applyRationalTestRate(25_000_000, BigInt(effMonths), 24n, wholeDollar);
        const expectedNonqual =
          c.nonqualifiedDays > 0 ? applyRationalTestRate(c.gainCents, BigInt(c.nonqualifiedDays), BigInt(c.totalDays), wholeDollar) : 0;
        const expectedExcluded = Math.min(c.gainCents - expectedNonqual, expectedCap);
        const expectedTaxable = c.gainCents - expectedExcluded;
        const expectedShortTerm = c.ownershipMonths <= 12;

        expect(homeSale.isShortTerm).toBe(expectedShortTerm);
        expect(homeSale.nonqualifiedUseGainCents).toBe(expectedNonqual);
        expect(homeSale.applicableCapCents).toBe(expectedCap);
        expect(homeSale.excludedGainCents).toBe(expectedExcluded);
        expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(expectedShortTerm ? expectedTaxable : 0);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedShortTerm ? 0 : expectedTaxable);
        const printed = printedScheduleD(TaxReturnInputSchema.parse(input), result.federal);
        expect(printed.line7Cents).toBe(result.federal.scheduleD.netShortTermGainLossCents);
        expect(printed.line15Cents).toBe(result.federal.scheduleD.netLongTermGainLossCents);
      },
    });
  });

  it("taxes unrecaptured §1250 gain at up to 25% via Schedule D Tax Worksheet and keeps personal losses non-deductible", () => {
    runProperty({
      name: "section-121-section-1250-rate-and-personal-loss",
      runs: 60,
      baseSeed: 202603,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(YEARS_2024_2026),
        filingStatus: rng.pick(FILING_STATUSES),
        section1250Cents: rng.cents(10_000, 100_000, false),
        lossCents: rng.cents(5_000, 80_000, false),
      }),
      check: (c) => {
        const highWages = 45_000_000;
        const baseHigh = calculateReturn(baseReturn(c.taxYear, c.filingStatus, highWages));
        const with1250 = calculateReturn({
          ...baseReturn(c.taxYear, c.filingStatus, highWages),
          homeSale: {
            salePriceCents: 30_000_000 + c.section1250Cents + 10_000_000,
            adjustedBasisCents: 30_000_000,
            unrecapturedSection1250GainCents: c.section1250Cents,
            ownershipMonths: 48,
            useMonths: 48,
            bothSpousesMeetUseTest: true,
          },
        });
        expect(with1250.invariants).toEqual([]);
        const marginalIncomeTax = with1250.federal.incomeTaxCents - baseHigh.federal.incomeTaxCents;
        const expectedAt25Pct = applyRationalTestRate(c.section1250Cents, 25n, 100n, false);
        expect(marginalIncomeTax).toBe(expectedAt25Pct);
        expect(with1250.warnings.some((w) => w.code === "HOME_SALE_SECTION_1250_GAIN_TAXABLE")).toBe(true);

        const withLoss = calculateReturn({
          ...baseReturn(c.taxYear, c.filingStatus, highWages),
          homeSale: { salePriceCents: 20_000_000, adjustedBasisCents: 20_000_000 + c.lossCents, ownershipMonths: 36, useMonths: 36 },
        });
        expect(withLoss.federal.totalTaxCents).toBe(baseHigh.federal.totalTaxCents);
        expect(withLoss.federal.individualBreaks?.homeSale?.nondeductibleLossCents).toBe(c.lossCents);
        expect(withLoss.warnings.some((w) => w.code === "HOME_SALE_PERSONAL_LOSS_NONDEDUCTIBLE")).toBe(true);
      },
    });
  });
});

describe("property: Form 8396 mortgage interest credit (IRC §25) and §163(g) reductions", () => {
  it("applies current-year credit first then oldest carryforward, honors ownership-share cap, and reconciles Schedule 3", () => {
    runProperty({
      name: "form-8396-current-first-ownership-cap-and-schedule-3",
      runs: 120,
      baseSeed: 202605,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(YEARS_2024_2026),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.pick([0, rng.cents(18_000, 42_000, false), rng.cents(90_000, 180_000, false)]),
        mortgageInterestPaidCents: rng.cents(4_000, 28_000, false),
        ratePercent: rng.pick([15, 20, 25, 35, 50]),
        ownershipSharePercent: rng.pick([undefined, 50, 75, 100] as const),
        cf3: rng.bool(0.6) ? rng.cents(200, 1_500, false) : 0,
        cf2: rng.bool(0.5) ? rng.cents(200, 1_200, false) : 0,
        cf1: rng.bool(0.5) ? rng.cents(200, 1_200, false) : 0,
      }),
      check: (c) => {
        const baseline = calculateReturn(baseReturn(c.taxYear, c.filingStatus, c.wagesCents));
        const input: TaxReturnInputDraft = {
          ...baseReturn(c.taxYear, c.filingStatus, c.wagesCents),
          form8396: {
            mortgageInterestPaidCents: c.mortgageInterestPaidCents,
            certificateCreditRatePercent: c.ratePercent,
            ...(c.ownershipSharePercent !== undefined ? { ownershipSharePercent: c.ownershipSharePercent } : {}),
            carryforwardFromThreeYearsAgoCents: c.cf3,
            carryforwardFromTwoYearsAgoCents: c.cf2,
            carryforwardFromOneYearAgoCents: c.cf1,
          },
        };
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const f8396 = result.federal.individualBreaks?.form8396;
        expect(f8396 === undefined).toBe(false);
        if (!f8396) return;

        expect(f8396.currentYearCreditCents).toBeGreaterThanOrEqual(0);
        expect(f8396.currentYearCreditCents).toBeLessThanOrEqual(f8396.tentativeCreditCents);
        expect(f8396.creditCents).toBeLessThanOrEqual(f8396.tentativeCreditCents);
        expect(f8396.creditCents).toBeLessThanOrEqual(baseline.federal.incomeTaxCents);
        expect(f8396.expiredCarryforwardCents).toBeGreaterThanOrEqual(0);
        expect(f8396.expiredCarryforwardCents).toBeLessThanOrEqual(c.cf3);
        expect(f8396.creditCents + f8396.carryforwardOutCents + f8396.expiredCarryforwardCents).toBe(f8396.tentativeCreditCents);
        expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - f8396.creditCents);
        expect(scheduleThreeCreditsCents(result.federal)).toBe(f8396.creditCents);
        const s3 = mapSchedule3Fields(TaxReturnInputSchema.parse(input), result);
        if (f8396.creditCents > 0) {
          expect(s3.text[SCHEDULE_3_FIELDS.line6gMortgageInterestCredit]).toBe(formatIrsDollarString(f8396.creditCents, "cents"));
          expect(s3.text[SCHEDULE_3_FIELDS.line8NonrefundableCredits]).toBe(formatIrsDollarString(f8396.creditCents, "cents"));
        }
        const fullShare = calculateReturn({ ...input, form8396: { ...input.form8396!, ownershipSharePercent: 100 } });
        expect(fullShare.invariants).toEqual([]);
        expect(fullShare.federal.individualBreaks!.form8396!.currentYearCreditCents).toBeGreaterThanOrEqual(f8396.currentYearCreditCents);
      },
    });
  });

  it("caps the high-rate Form 8396 credit at fixed ownership shares of $2,000", () => {
    const fixtures: Array<[number, number]> = [
      [100, 200_000],
      [75, 150_000],
      [50, 100_000],
    ];
    for (const [ownershipSharePercent, expectedCents] of fixtures) {
      const result = calculateReturn({
        ...baseReturn(2025, "single", 20_000_000),
        form8396: { mortgageInterestPaidCents: 2_000_000, certificateCreditRatePercent: 35, ownershipSharePercent },
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.individualBreaks!.form8396!.currentYearCreditCents).toBe(expectedCents);
    }
  });

  it("excludes adoption credit from Form 8396 limit (IRC §25(e)(1)(C)) and enforces §163(g) on both Schedule A and itemized subtotal", () => {
    const withAdoptionAndMcc = calculateReturn({
      ...baseReturn(2025, "single", 4_000_000),
      adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: 1_500_000 }] },
      form8396: { mortgageInterestPaidCents: 1_000_000, certificateCreditRatePercent: 20 },
    });
    expect(withAdoptionAndMcc.invariants).toEqual([]);
    const f8396 = withAdoptionAndMcc.federal.individualBreaks?.form8396;
    expect(f8396?.creditCents).toBe(200_000);

    const subtotalReduced = calculateReturn({
      ...baseReturn(2025, "single", 12_000_000),
      itemizedDeductionsCents: 2_500_000,
      form8396: { mortgageInterestPaidCents: 1_200_000, certificateCreditRatePercent: 20 },
    });
    expect(subtotalReduced.federal.deductionCents).toBe(2_260_000);
    expect(subtotalReduced.warnings.some((w) => w.code === "FORM_8396_ITEMIZED_SUBTOTAL_REDUCED")).toBe(true);

    const subtotalAlreadyReduced = calculateReturn({
      ...baseReturn(2025, "single", 12_000_000),
      itemizedDeductionsCents: 2_500_000,
      form8396: { mortgageInterestPaidCents: 1_200_000, certificateCreditRatePercent: 20, itemizedSubtotalIncludesMccReduction: true },
    });
    expect(subtotalAlreadyReduced.federal.deductionCents).toBe(2_500_000);
    expect(subtotalAlreadyReduced.warnings.some((w) => w.code === "FORM_8396_ITEMIZED_SUBTOTAL_REDUCED")).toBe(false);
  });
});

describe("property: Schedule A sales tax election, Form 1098 ingest, return-merge, and Schedule A export", () => {
  it("elects max(income, sales), enforces SALT caps across 2024-2026, and reconciles Schedule A PDF fields", () => {
    runProperty({
      name: "schedule-a-sales-tax-election-and-export",
      runs: 100,
      baseSeed: 202607,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(YEARS_2024_2026),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.pick([rng.cents(90_000, 220_000, false), rng.cents(450_000, 750_000, false)]),
        stateIncomeTaxCents: rng.cents(0, 30_000, false),
        salesTaxCents: rng.cents(0, 30_000, false),
        realEstateTaxCents: rng.cents(1_000, 18_000, false),
      }),
      check: (c) => {
        const input: TaxReturnInputDraft = {
          ...baseReturn(c.taxYear, c.filingStatus, c.wagesCents),
          scheduleA: {
            stateAndLocalTaxesCents: c.stateIncomeTaxCents,
            stateAndLocalGeneralSalesTaxCents: c.salesTaxCents,
            realEstateTaxesCents: c.realEstateTaxCents,
            mortgageInterestCents: 3_000_000,
          },
        };
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const schedA = result.federal.scheduleA;
        expect(schedA === undefined).toBe(false);
        if (!schedA) return;

        const expectedLine5a = Math.max(c.stateIncomeTaxCents, c.salesTaxCents);
        const expectedElection = c.salesTaxCents > c.stateIncomeTaxCents ? "sales" : "income";
        expect(schedA.saltElection).toBe(expectedElection);
        expect(schedA.saltLine5aCents).toBe(expectedLine5a);
        expect(schedA.saltCappedCents).toBe(Math.min(expectedLine5a + c.realEstateTaxCents, schedA.saltLimitCents));

        const sa = mapScheduleAFields(TaxReturnInputSchema.parse(input), result);
        expect(Boolean(sa.checkboxes[SCHEDULE_A_FIELDS.line5aSalesTaxCheckbox])).toBe(expectedElection === "sales");
        expect(sa.text[SCHEDULE_A_FIELDS.line5dStateAndLocalTaxes]).toBe(
          formatIrsDollarString(expectedLine5a + c.realEstateTaxCents, "cents"),
        );
        expect(sa.text[SCHEDULE_A_FIELDS.line5eSaltDeduction]).toBe(formatIrsDollarString(schedA.saltCappedCents, "cents"));

        const receipts = buildCalculationReceipts(input, result);
        const deductionReceipt = receipts.receipts.find((r) => r.id === "f1040.12");
        expect(
          deductionReceipt?.notes.some((n) =>
            expectedElection === "sales" ? n.includes("general sales taxes") : n.includes("state and local income taxes"),
          ),
        ).toBe(true);
      },
    });
  });

  it("separates Form 1098 property taxes into realEstateTaxesCents and preserves sales tax in return-merge", () => {
    const merged1098 = mergeForm1098ScheduleA(
      undefined,
      [{ id: "1098-1", lender: "Bank", box1MortgageInterestCents: 1_500_000, box6PointsPaidCents: 0, box10PropertyTaxesCents: 600_000 }],
      400_000,
    );
    expect(merged1098?.stateAndLocalTaxesCents).toBe(400_000);
    expect(merged1098?.realEstateTaxesCents).toBe(600_000);

    const calc = calculateReturn({
      ...baseReturn(2025, "mfj", 18_000_000),
      scheduleA: { ...merged1098, stateAndLocalGeneralSalesTaxCents: 900_000 },
    });
    expect(calc.federal.scheduleA?.saltElection).toBe("sales");
    expect(calc.federal.scheduleA?.saltLine5aCents).toBe(900_000);
    expect(calc.federal.scheduleA?.saltCappedCents).toBe(1_500_000);

    const mergedReturn = mergeIngestBatch(
      {
        taxInput: {
          ...baseReturn(2025, "mfj", 10_000_000),
          scheduleA: { stateAndLocalTaxesCents: 200_000, stateAndLocalGeneralSalesTaxCents: 500_000, realEstateTaxesCents: 300_000 },
        },
        audit: [],
        importWarnings: [],
        totalCostUsd: 0,
      },
      {
        taxInput: {
          ...baseReturn(2025, "mfj", 0),
          scheduleA: { stateAndLocalTaxesCents: 100_000, stateAndLocalGeneralSalesTaxCents: 250_000, realEstateTaxesCents: 150_000 },
        },
      },
    );
    expect(mergedReturn.taxInput.scheduleA?.stateAndLocalGeneralSalesTaxCents).toBe(750_000);
    expect(mergedReturn.taxInput.scheduleA?.realEstateTaxesCents).toBe(450_000);
  });

  it("seeds Schedule A SALT from all state withholding sources on mortgage import and preserves manual SALT", () => {
    const sources = {
      w2s: [
        {
          id: "w1",
          owner: "primary" as const,
          employer: "Acme",
          box1WagesCents: 0,
          box2FedWithheldCents: 0,
          box3SsWagesCents: 0,
          box7SocialSecurityTipsCents: 0,
          socialSecurityTaxWithheldCents: 0,
          box6MedicareWithheldCents: 0,
          state: "",
          box16StateWagesCents: 0,
          box17StateWithheldCents: 100_00,
          box19NycWithheldCents: 20_00,
          box19YonkersWithheldCents: 5_00,
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "Payer",
          box1GrossDistributionCents: 0,
          box2bTaxableAmountNotDetermined: false as const,
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false as const,
          earlyDistributionException: false as const,
          isRothConversion: false as const,
          stateWithheldCents: 10_00,
        },
      ],
      form1099Necs: [
        {
          id: "n1",
          payer: "Client",
          owner: "primary" as const,
          box1NonemployeeCompensationCents: 0,
          box4FedWithheldCents: 0,
          stateWithheldCents: 10_00,
        },
      ],
      form1099Miscs: [
        {
          id: "m1",
          payer: "Studio",
          box1RentsCents: 0,
          box2RoyaltiesCents: 0,
          box3OtherIncomeCents: 0,
          box4FedWithheldCents: 0,
          box8SubstitutePaymentsCents: 0,
          subjectToSeTax: false as const,
          stateWithheldCents: 10_00,
        },
      ],
      form1099Ints: [
        {
          id: "i1",
          payer: "Bank",
          box1InterestCents: 0,
          box3UsTreasuryInterestCents: 0,
          box4FedWithheldCents: 0,
          box8TaxExemptInterestCents: 0,
          box17StateWithholdingCents: 10_00,
        },
      ],
      form1099Divs: [
        {
          id: "d1",
          payer: "Broker",
          box1aOrdinaryDividendsCents: 0,
          box1bQualifiedDividendsCents: 0,
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: 0,
          exemptInterestDividendsCents: 0,
          box13SpecifiedPrivateActivityBondInterestCents: 0,
          usTreasuryDividendCents: 0,
          box16StateWithholdingCents: 10_00,
        },
      ],
      form1099Gs: [
        {
          id: "g1",
          owner: "primary" as const,
          box1UnemploymentCents: 0,
          box4FederalWithholdingCents: 0,
          box11StateWithholdingCents: 2_000_00,
        },
      ],
      form1099Ks: [
        {
          id: "k1",
          owner: "primary" as const,
          box1aGrossAmountCents: 0,
          box4FederalWithholdingCents: 0,
          box8StateWithholdingCents: 10_00,
          isPersonalOrNonBusiness: false as const,
        },
      ],
      formW2Gs: [
        {
          id: "wg1",
          owner: "primary" as const,
          box1GrossWinningsCents: 0,
          box4FederalWithholdingCents: 0,
          box15StateWithholdingCents: 10_00,
        },
      ],
      capitalLots: [],
    };
    const total = stateWithholdingCentsForScheduleA(sources, "mfj");
    expect(total).toBe(2_195_00);
    const seeded = mergeForm1098ScheduleA(
      undefined,
      [{ id: "1098-1", lender: "Bank", box1MortgageInterestCents: 1_500_000, box6PointsPaidCents: 0, box10PropertyTaxesCents: 0 }],
      stateWithholdingCentsForScheduleA({ ...sources, form1099Gs: sources.form1099Gs }, "mfj"),
    );
    expect(seeded?.mortgageInterestCents).toBe(1_500_000);
    expect(seeded?.stateAndLocalTaxesCents).toBe(total);
    const gOnly = stateWithholdingCentsForScheduleA(
      {
        w2s: [],
        form1099Rs: [],
        form1099Necs: [],
        form1099Miscs: [],
        form1099Ints: [],
        form1099Divs: [],
        form1099Gs: sources.form1099Gs,
        form1099Ks: [],
        formW2Gs: [],
        capitalLots: [],
      },
      "mfj",
    );
    const gSeeded = mergeForm1098ScheduleA(
      undefined,
      [{ id: "1098-1", lender: "Bank", box1MortgageInterestCents: 1_500_000, box6PointsPaidCents: 0, box10PropertyTaxesCents: 0 }],
      gOnly,
    );
    expect(gSeeded?.stateAndLocalTaxesCents).toBe(200_000);
    const manual = mergeForm1098ScheduleA(
      { stateAndLocalTaxesCents: 123_00 },
      [{ id: "1098-1", lender: "Bank", box1MortgageInterestCents: 1_500_000, box6PointsPaidCents: 0, box10PropertyTaxesCents: 0 }],
      total,
    );
    expect(manual?.stateAndLocalTaxesCents).toBe(123_00);
    const spouseExcluded = stateWithholdingCentsForScheduleA(
      {
        ...sources,
        form1099Gs: [
          {
            id: "g-s",
            owner: "spouse" as const,
            box1UnemploymentCents: 0,
            box4FederalWithholdingCents: 0,
            box11StateWithholdingCents: 2_000_00,
          },
        ],
      },
      "single",
    );
    expect(spouseExcluded).toBe(195_00);
  });
});
