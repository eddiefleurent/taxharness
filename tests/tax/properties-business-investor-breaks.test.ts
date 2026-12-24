import { describe, expect, it } from "vitest";
import { FORM_982_FIELDS, form982Triggered, mapForm982Fields } from "../../src/export/federal/f982-fields.js";
import { mapScheduleCFields, scheduleCFieldsForYear } from "../../src/export/federal/f1040sc-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import {
  type FilingStatus,
  ScheduleCBusinessSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

function parseInput(draft: Partial<TaxReturnInputDraft>) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 120_000_00, box2FedWithheldCents: 15_000_00 }],
    ...draft,
  });
}

function readyInput(draft: Partial<TaxReturnInputDraft>) {
  return parseInput({
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...draft,
  });
}

function calc(draft: Partial<TaxReturnInputDraft>) {
  return calculateReturn(parseInput(draft));
}

describe("business and investor tax breaks property tests", () => {
  it("computes standard mileage across 2022 split H1/H2 through 2026 and preserves actual-expense backward compatibility", () => {
    const expectedRates: ReadonlyArray<readonly [TaxYear, number, number]> = [
      [2022, 1_000, 585_00],
      [2023, 1_000, 655_00],
      [2024, 1_000, 670_00],
      [2025, 1_000, 700_00],
      [2026, 4_200, 3_045_00],
    ];
    for (const [taxYear, miles, expectedCents] of expectedRates) {
      const res = calc({
        taxYear,
        scheduleCBusinesses: [
          { businessName: "Studio", grossReceiptsCents: 50_000_00, vehicleMethod: "standard_mileage", businessMiles: miles },
        ],
      });
      expect(res.invariants).toEqual([]);
      expect(res.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(expectedCents);
      expect(res.federal.scheduleCNetProfitCents).toBe(50_000_00 - expectedCents);
    }

    const split2022 = calc({
      taxYear: 2022,
      scheduleCBusinesses: [
        {
          businessName: "Split Mileage",
          grossReceiptsCents: 40_000_00,
          vehicleMethod: "standard_mileage",
          businessMiles: 3_000,
          businessMilesSecondHalf2022: 2_000,
        },
      ],
    });
    expect(split2022.invariants).toEqual([]);
    expect(split2022.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(585_00 + 1_250_00);
    expect(split2022.federal.scheduleCBreaks?.businesses[0]?.businessMiles).toBe(3_000);

    const legacyActual = calc({
      taxYear: 2025,
      scheduleCBusinesses: [{ businessName: "Legacy Actual", grossReceiptsCents: 30_000_00, carAndTruckCents: 4_123_45 }],
    });
    expect(legacyActual.invariants).toEqual([]);
    expect(legacyActual.federal.scheduleCNetProfitCents).toBe(30_000_00 - 4_123_45);
  });

  it("computes IRC 274(n) 50% business meals cap, 2022 100% restaurant exception, and legacy direct deductibleMealsCents", () => {
    const capped = calc({
      taxYear: 2026,
      scheduleCBusinesses: [
        { businessName: "Design Co", grossReceiptsCents: 60_000_00, grossMealsCents: 1_840_00, applyMealsFiftyPercentCap: true },
      ],
    });
    expect(capped.invariants).toEqual([]);
    expect(capped.federal.scheduleCBreaks?.totalMealsDeductionCents).toBe(920_00);
    expect(capped.federal.scheduleCNetProfitCents).toBe(60_000_00 - 920_00);

    const restaurant2022 = calc({
      taxYear: 2022,
      scheduleCBusinesses: [
        {
          businessName: "Consulting",
          grossReceiptsCents: 60_000_00,
          grossMealsCents: 1_840_00,
          applyMealsFiftyPercentCap: true,
          restaurantMeals2022: true,
        },
      ],
    });
    expect(restaurant2022.invariants).toEqual([]);
    expect(restaurant2022.federal.scheduleCBreaks?.totalMealsDeductionCents).toBe(1_840_00);

    const legacyDirect = calc({
      taxYear: 2025,
      scheduleCBusinesses: [{ businessName: "Legacy", grossReceiptsCents: 20_000_00, deductibleMealsCents: 750_00 }],
    });
    expect(legacyDirect.invariants).toEqual([]);
    expect(legacyDirect.federal.scheduleCNetProfitCents).toBe(20_000_00 - 750_00);
  });

  it("computes IRC 195 startup costs immediate deduction, $50k-$55k phaseout, and 180-month amortization", () => {
    const yearOne = calc({
      taxYear: 2026,
      scheduleCBusinesses: [
        {
          businessName: "Acme Startup",
          grossReceiptsCents: 100_000_00,
          startupCosts: { totalCostCents: 12_000_00, placedInServiceDate: "2026-01-01", priorAmortizationCents: 0 },
        },
      ],
    });
    expect(yearOne.invariants).toEqual([]);
    expect(yearOne.federal.scheduleCBreaks?.totalStartupImmediateCents).toBe(5_000_00);
    expect(yearOne.federal.scheduleCBreaks?.totalStartupAmortizationCents).toBe(466_67);
    expect(yearOne.federal.scheduleCNetProfitCents).toBe(100_000_00 - 5_466_67);
    expect(yearOne.warnings.some((w) => w.code === "SECTION_195_AMORTIZATION_FORM_4562")).toBe(true);

    const partialPhaseout = calc({
      taxYear: 2025,
      scheduleCBusinesses: [
        {
          businessName: "Mid Startup",
          grossReceiptsCents: 100_000_00,
          startupCosts: { totalCostCents: 52_000_00, placedInServiceDate: "2025-07-01", priorAmortizationCents: 0 },
        },
      ],
    });
    expect(partialPhaseout.invariants).toEqual([]);
    expect(partialPhaseout.federal.scheduleCBreaks?.totalStartupImmediateCents).toBe(3_000_00);
    expect(partialPhaseout.federal.scheduleCBreaks?.totalStartupAmortizationCents).toBe(1_633_33);

    const fullPhaseout = calc({
      taxYear: 2025,
      scheduleCBusinesses: [
        {
          businessName: "Large Startup",
          grossReceiptsCents: 100_000_00,
          startupCosts: { totalCostCents: 56_000_00, placedInServiceDate: "2025-01-01", priorAmortizationCents: 0 },
        },
      ],
    });
    expect(fullPhaseout.invariants).toEqual([]);
    expect(fullPhaseout.federal.scheduleCBreaks?.totalStartupImmediateCents).toBe(0);
    expect(fullPhaseout.federal.scheduleCBreaks?.totalStartupAmortizationCents).toBe(3_733_33);
  });

  it("computes IRC 172 NOL carryforward with pre-2018 100% and post-2017 80% limits and carryforward-out tracking", () => {
    const baseline = calc({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 10_000_00 }],
    });
    const taxableBeforeNol = baseline.federal.taxableIncomeCents;
    const post2017Expected = Math.round((taxableBeforeNol * 80) / 100);

    const withPost2017 = calc({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 10_000_00 }],
      nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: 150_000_00 },
    });
    expect(withPost2017.invariants).toEqual([]);
    expect(withPost2017.federal.nolCarryforward?.allowedDeductionCents).toBe(post2017Expected);
    expect(withPost2017.federal.nolCarryforward?.schedule1Line8aCents).toBe(-post2017Expected);
    expect(withPost2017.federal.nolCarryforward?.carryforwardOutCents).toBe(150_000_00 - post2017Expected);
    expect(withPost2017.warnings.some((w) => w.code === "NOL_CARRYFORWARD_OUT")).toBe(true);

    const withPre2018 = calc({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 10_000_00 }],
      nolCarryforward: { pre2018CarryforwardCents: 100_000_00, post2017CarryforwardCents: 20_000_00 },
    });
    expect(withPre2018.invariants).toEqual([]);
    expect(withPre2018.federal.nolCarryforward?.pre2018AllowedCents).toBe(taxableBeforeNol);
    expect(withPre2018.federal.nolCarryforward?.post2017AllowedCents).toBe(0);
    expect(withPre2018.federal.nolCarryforward?.pre2018CarryforwardOutCents).toBe(100_000_00 - taxableBeforeNol);
    expect(withPre2018.federal.nolCarryforward?.post2017CarryforwardOutCents).toBe(20_000_00);
  });

  it("computes IRC 163(h)(3)(E) 2026+ mortgage insurance deduction with AGI phaseout and disallows pre-2026 with advisory warning", () => {
    const pre2026 = calc({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 10_000_00 }],
      scheduleA: {
        stateAndLocalTaxesCents: 10_000_00,
        mortgageInterestCents: 12_000_00,
        mortgageInsurancePremiumsCents: 2_400_00,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    });
    expect(pre2026.invariants).toEqual([]);
    expect(pre2026.federal.scheduleA?.mortgageInsurancePremiumsCents).toBe(0);
    expect(pre2026.warnings.some((w) => w.code === "PMI_PRE_2026_DISALLOWED")).toBe(true);

    const midPhaseout2026 = calc({
      taxYear: 2026,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 102_500_00, box2FedWithheldCents: 15_000_00 }],
      scheduleA: {
        stateAndLocalTaxesCents: 10_000_00,
        mortgageInterestCents: 15_000_00,
        mortgageInsurancePremiumsCents: 2_400_00,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    });
    expect(midPhaseout2026.invariants).toEqual([]);
    expect(midPhaseout2026.federal.scheduleA?.mortgageInsurancePremiumsCents).toBe(1_680_00);

    const mfsPhaseout2026 = calc({
      taxYear: 2026,
      filingStatus: "mfs",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 52_000_00, box2FedWithheldCents: 8_000_00 }],
      scheduleA: {
        stateAndLocalTaxesCents: 8_000_00,
        mortgageInterestCents: 12_000_00,
        mortgageInsurancePremiumsCents: 2_000_00,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    });
    expect(mfsPhaseout2026.invariants).toEqual([]);
    expect(mfsPhaseout2026.federal.scheduleA?.mortgageInsurancePremiumsCents).toBe(1_200_00);
  });

  it("computes IRC 1256 Form 6781 40% short-term / 60% long-term split for gains and losses", () => {
    const gain = calc({ taxYear: 2025, form6781: { netSection1256GainLossCents: 25_000_00 } });
    expect(gain.invariants).toEqual([]);
    expect(gain.federal.form6781?.line8ShortTermGainLossCents).toBe(10_000_00);
    expect(gain.federal.form6781?.line9LongTermGainLossCents).toBe(15_000_00);
    expect(gain.federal.scheduleD.netShortTermGainLossCents).toBe(10_000_00);
    expect(gain.federal.scheduleD.netLongTermGainLossCents).toBe(15_000_00);

    const loss = calc({
      taxYear: 2025,
      form6781: {
        contracts: [
          { description: "ES Mini Futures", lossCents: 12_000_00, gainCents: 0 },
          { description: "SPX Index Options", lossCents: 0, gainCents: 2_000_00 },
        ],
      },
    });
    expect(loss.invariants).toEqual([]);
    expect(loss.federal.form6781?.line7NetGainLossCents).toBe(-10_000_00);
    expect(loss.federal.form6781?.line8ShortTermGainLossCents).toBe(-4_000_00);
    expect(loss.federal.form6781?.line9LongTermGainLossCents).toBe(-6_000_00);
  });

  it("computes IRC 1244 small business stock loss caps per filing status and routes excess to Schedule D", () => {
    const cases: ReadonlyArray<readonly [FilingStatus, number, number, number]> = [
      ["single", 80_000_00, 50_000_00, 30_000_00],
      ["mfs", 80_000_00, 50_000_00, 30_000_00],
      ["hoh", 80_000_00, 50_000_00, 30_000_00],
      ["mfj", 130_000_00, 100_000_00, 30_000_00],
    ];
    for (const [filingStatus, basisCents, expectedOrdinary, expectedExcess] of cases) {
      const res = calc({
        taxYear: 2025,
        filingStatus,
        section1244: { losses: [{ description: "Beta Corp Common", costBasisCents: basisCents, proceedsCents: 0, term: "long" }] },
      });
      expect(res.invariants).toEqual([]);
      expect(res.federal.section1244?.ordinaryLossAllowedCents).toBe(expectedOrdinary);
      expect(res.federal.form4797OrdinaryLossCents).toBe(-expectedOrdinary);
      expect(res.federal.section1244?.excessLongTermCapitalLossCents).toBe(expectedExcess);
      expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(-expectedExcess);
      expect(res.warnings.some((w) => w.code === "SECTION_1244_FORM_4797_ATTACHMENT")).toBe(true);
    }
    const qss = calc({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      section1244: { losses: [{ description: "Widow Corp Common", costBasisCents: 75_000_00, proceedsCents: 0, term: "long" }] },
    });
    expect(qss.invariants).toEqual([]);
    expect(qss.federal.section1244?.statutoryOrdinaryCapCents).toBe(50_000_00);
    expect(qss.federal.section1244?.ordinaryLossAllowedCents).toBe(50_000_00);
    expect(qss.federal.form4797OrdinaryLossCents).toBe(-50_000_00);
    expect(qss.federal.section1244?.excessLongTermCapitalLossCents).toBe(25_000_00);
    expect(qss.federal.scheduleD.netLongTermGainLossCents).toBe(-25_000_00);
  });

  it("computes IRC 108 Form 982 insolvency and Title 11 bankruptcy exclusions and routes residual taxable debt to Schedule 1", () => {
    const baseline = calc({
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 80_000_00, box2FedWithheldCents: 10_000_00 }],
    });
    const insolventInput = readyInput({
      taxYear: 2025,
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 80_000_00, box2FedWithheldCents: 10_000_00 }],
      form982: {
        canceledDebtCents: 30_000_00,
        liabilitiesBeforeDischargeCents: 120_000_00,
        assetsFmvBeforeDischargeCents: 100_000_00,
        insolvency: true,
        nolReductionCents: 5_000_00,
        basisReductionCents: 15_000_00,
      },
    });
    const insolvent = calculateReturn(insolventInput);
    expect(insolvent.invariants).toEqual([]);
    expect(insolvent.federal.form982?.appliedExclusion).toBe("insolvency");
    expect(insolvent.federal.form982?.insolvencyAmountCents).toBe(20_000_00);
    expect(insolvent.federal.form982?.excludedCanceledDebtCents).toBe(20_000_00);
    expect(insolvent.federal.form982?.taxableCanceledDebtCents).toBe(10_000_00);
    expect(insolvent.federal.otherIncomeCents).toBe(baseline.federal.otherIncomeCents + 10_000_00);
    expect(insolvent.warnings.some((w) => w.code === "FORM_982_ATTRIBUTE_REDUCTION_REVIEW")).toBe(false);
    expect(insolvent.warnings.some((w) => w.code === "FORM_982_TAXABLE_CANCELED_DEBT")).toBe(true);
    expect(filingReadiness(insolventInput, insolvent).status).toBe("ready");

    const bankruptcyInput = readyInput({
      taxYear: 2025,
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 80_000_00, box2FedWithheldCents: 10_000_00 }],
      form982: {
        canceledDebtCents: 30_000_00,
        liabilitiesBeforeDischargeCents: 50_000_00,
        assetsFmvBeforeDischargeCents: 60_000_00,
        title11Bankruptcy: true,
        insolvency: false,
      },
    });
    const bankruptcy = calculateReturn(bankruptcyInput);
    expect(bankruptcy.invariants).toEqual([]);
    expect(bankruptcy.federal.form982?.appliedExclusion).toBe("title11");
    expect(bankruptcy.federal.form982?.excludedCanceledDebtCents).toBe(30_000_00);
    expect(bankruptcy.federal.form982?.taxableCanceledDebtCents).toBe(0);
    expect(bankruptcy.federal.otherIncomeCents).toBe(baseline.federal.otherIncomeCents);
    expect(bankruptcy.warnings.some((w) => w.code === "FORM_982_ATTRIBUTE_REDUCTION_REVIEW")).toBe(true);
    expect(filingReadiness(bankruptcyInput, bankruptcy).status).toBe("draft");
  });

  it("models IRC 108(a)(1)(E) principal residence exclusion for 2022-2025 with statutory caps, Line 10b readiness, and PDF box 1e", () => {
    const eligibleYears: readonly TaxYear[] = [2022, 2023, 2024, 2025];
    for (const taxYear of eligibleYears) {
      const missingLine10bInput = readyInput({
        taxYear,
        filingStatus: "mfj",
        form982: { canceledDebtCents: 800_000_00, qualifiedPrincipalResidence: true },
      });
      const missingLine10b = calculateReturn(missingLine10bInput);
      expect(missingLine10b.invariants).toEqual([]);
      expect(missingLine10b.federal.form982?.appliedExclusion).toBe("principal_residence");
      expect(missingLine10b.federal.form982?.excludedCanceledDebtCents).toBe(750_000_00);
      expect(missingLine10b.federal.form982?.taxableCanceledDebtCents).toBe(50_000_00);
      expect(missingLine10b.federal.otherIncomeCents).toBe(50_000_00);
      const taxableWarn = missingLine10b.warnings.find((w) => w.code === "FORM_982_TAXABLE_CANCELED_DEBT");
      expect(taxableWarn?.message.includes("IRC 108(h)(2) cap")).toBe(true);
      expect(taxableWarn?.message.includes("insolvency")).toBe(false);
      expect(filingReadiness(missingLine10bInput, missingLine10b).status).toBe("draft");
      expect(filingReadiness(missingLine10bInput, missingLine10b).reasons.map((r) => r.code)).toContain(
        "FORM_982_ATTRIBUTE_REDUCTION_REVIEW",
      );
      expect(form982Triggered(missingLine10bInput, missingLine10b)).toBe(true);
      const pdfFields = mapForm982Fields(missingLine10bInput, missingLine10b);
      expect(pdfFields.checkboxes[FORM_982_FIELDS.line1eQualifiedPrincipalResidence]).toBe(true);
      expect(pdfFields.checkboxes[FORM_982_FIELDS.line1bInsolvency]).toBeUndefined();

      const withLine10bInput = readyInput({
        taxYear,
        form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
        filingStatus: "mfs",
        spouseItemizes: false,
        form982: {
          canceledDebtCents: 400_000_00,
          qualifiedPrincipalResidence: true,
          insolvency: false,
          principalResidenceBasisReductionCents: 375_000_00,
        },
      });
      const withLine10b = calculateReturn(withLine10bInput);
      expect(withLine10b.invariants).toEqual([]);
      expect(withLine10b.federal.form982?.excludedCanceledDebtCents).toBe(375_000_00);
      expect(withLine10b.federal.form982?.taxableCanceledDebtCents).toBe(25_000_00);
      expect(filingReadiness(withLine10bInput, withLine10b).status).toBe("ready");
    }

    const title11WinsInput = parseInput({
      taxYear: 2025,
      form982: { canceledDebtCents: 900_000_00, title11Bankruptcy: true, qualifiedPrincipalResidence: true, nolReductionCents: 900_000_00 },
    });
    const title11Wins = calculateReturn(title11WinsInput);
    expect(title11Wins.federal.form982?.appliedExclusion).toBe("title11");
    expect(title11Wins.federal.form982?.excludedCanceledDebtCents).toBe(900_000_00);
    const title11Fields = mapForm982Fields(title11WinsInput, title11Wins);
    expect(title11Fields.checkboxes[FORM_982_FIELDS.line1aTitle11]).toBe(true);
    expect(title11Fields.checkboxes[FORM_982_FIELDS.line1eQualifiedPrincipalResidence]).toBeUndefined();

    const principalResidenceBeatsInsolvencyInput = readyInput({
      taxYear: 2025,
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      form982: {
        canceledDebtCents: 800_000_00,
        liabilitiesBeforeDischargeCents: 550_000_00,
        assetsFmvBeforeDischargeCents: 450_000_00,
        insolvency: true,
        qualifiedPrincipalResidence: true,
        principalResidenceBasisReductionCents: 750_000_00,
      },
    });
    const principalResidenceBeatsInsolvency = calculateReturn(principalResidenceBeatsInsolvencyInput);
    expect(principalResidenceBeatsInsolvency.invariants).toEqual([]);
    expect(principalResidenceBeatsInsolvency.federal.form982?.appliedExclusion).toBe("principal_residence");
    expect(principalResidenceBeatsInsolvency.federal.form982?.principalResidenceCapCents).toBe(750_000_00);
    expect(principalResidenceBeatsInsolvency.federal.form982?.excludedCanceledDebtCents).toBe(750_000_00);
    expect(principalResidenceBeatsInsolvency.federal.form982?.taxableCanceledDebtCents).toBe(50_000_00);
    expect(filingReadiness(principalResidenceBeatsInsolvencyInput, principalResidenceBeatsInsolvency).status).toBe("ready");
    const prFields = mapForm982Fields(principalResidenceBeatsInsolvencyInput, principalResidenceBeatsInsolvency);
    expect(prFields.checkboxes[FORM_982_FIELDS.line1eQualifiedPrincipalResidence]).toBe(true);
    expect(prFields.checkboxes[FORM_982_FIELDS.line1bInsolvency]).toBeUndefined();
  });

  it("blocks 2026 principal residence sunset and unmodeled farm/business Form 982 exclusions and suppresses boxes 1c-1e", () => {
    const expired2026Input = parseInput({
      taxYear: 2026,
      form982: { canceledDebtCents: 200_000_00, qualifiedPrincipalResidence: true, insolvency: false },
    });
    const expired2026 = calculateReturn(expired2026Input);
    expect(expired2026.invariants).toEqual([]);
    expect(expired2026.federal.form982?.appliedExclusion).toBe("none");
    expect(expired2026.federal.form982?.excludedCanceledDebtCents).toBe(0);
    expect(expired2026.federal.form982?.taxableCanceledDebtCents).toBe(200_000_00);
    expect(form982Triggered(expired2026Input, expired2026)).toBe(false);
    expect(mapForm982Fields(expired2026Input, expired2026).checkboxes[FORM_982_FIELDS.line1eQualifiedPrincipalResidence]).toBeUndefined();
    const expiredReadiness = filingReadiness(expired2026Input, expired2026);
    expect(expiredReadiness.status).toBe("draft");
    expect(expiredReadiness.reasons.map((r) => r.code)).toContain("FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026");

    const expiredWithInsolvency2026Input = parseInput({
      taxYear: 2026,
      form982: {
        canceledDebtCents: 200_000_00,
        liabilitiesBeforeDischargeCents: 150_000_00,
        assetsFmvBeforeDischargeCents: 100_000_00,
        insolvency: true,
        qualifiedPrincipalResidence: true,
        nolReductionCents: 50_000_00,
      },
    });
    const expiredWithInsolvency2026 = calculateReturn(expiredWithInsolvency2026Input);
    expect(expiredWithInsolvency2026.federal.form982?.appliedExclusion).toBe("insolvency");
    expect(expiredWithInsolvency2026.federal.form982?.excludedCanceledDebtCents).toBe(50_000_00);
    const expiredWithInsolvencyFields = mapForm982Fields(expiredWithInsolvency2026Input, expiredWithInsolvency2026);
    expect(expiredWithInsolvencyFields.checkboxes[FORM_982_FIELDS.line1bInsolvency]).toBe(true);
    expect(expiredWithInsolvencyFields.checkboxes[FORM_982_FIELDS.line1eQualifiedPrincipalResidence]).toBeUndefined();
    expect(filingReadiness(expiredWithInsolvency2026Input, expiredWithInsolvency2026).status).toBe("draft");

    for (const flag of ["qualifiedFarmIndebtedness", "qualifiedRealPropertyBusiness"] as const) {
      const unsupportedInput = parseInput({
        taxYear: 2025,
        form982: {
          canceledDebtCents: 100_000_00,
          liabilitiesBeforeDischargeCents: 150_000_00,
          assetsFmvBeforeDischargeCents: 100_000_00,
          insolvency: true,
          nolReductionCents: 50_000_00,
          [flag]: true,
        },
      });
      const unsupported = calculateReturn(unsupportedInput);
      expect(unsupported.invariants).toEqual([]);
      const readiness = filingReadiness(unsupportedInput, unsupported);
      expect(readiness.status).toBe("draft");
      expect(readiness.reasons.map((r) => r.code)).toContain("FORM_982_UNSUPPORTED_EXCLUSION");
      const fields = mapForm982Fields(unsupportedInput, unsupported);
      expect(fields.checkboxes[FORM_982_FIELDS.line1cQualifiedFarm]).toBeUndefined();
      expect(fields.checkboxes[FORM_982_FIELDS.line1dQualifiedRealProperty]).toBeUndefined();
    }
  });

  it("property: Schedule C Line 9 adds business parking and tolls on top of standard mileage and warns when actual carAndTruckCents is ignored", () => {
    const rateTenths: Record<TaxYear, number> = { 2022: 585, 2023: 655, 2024: 670, 2025: 700, 2026: 725 };
    runProperty({
      name: "schedule-c-line9-parking-tolls-and-ignored-actual-warning",
      runs: 40,
      baseSeed: 0x5c09_0001,
      generate: (rng) => ({
        taxYear: rng.pick<TaxYear>([2022, 2023, 2024, 2025, 2026]),
        miles: rng.int(100, 5_000),
        parkingTollsCents: rng.cents(1, 500),
        ignoredActualCents: rng.bool() ? rng.cents(10, 2_000) : 0,
      }),
      check: ({ taxYear, miles, parkingTollsCents, ignoredActualCents }) => {
        const input = parseInput({
          taxYear,
          scheduleCBusinesses: [
            {
              businessName: "Courier Co",
              grossReceiptsCents: 80_000_00,
              vehicleMethod: "standard_mileage",
              businessMiles: miles,
              carAndTruckCents: ignoredActualCents,
              parkingAndTollsCents: parkingTollsCents,
            },
          ],
        });
        const res = calculateReturn(input);
        const mileageCents = Math.round((miles * rateTenths[taxYear]) / 10);
        const expectedLine9Cents = mileageCents + parkingTollsCents;
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCBreaks?.businesses[0]?.carAndTruckCents).toBe(expectedLine9Cents);
        expect(res.federal.scheduleCNetProfitCents).toBe(80_000_00 - expectedLine9Cents);
        expect(res.warnings.some((w) => w.code === "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE")).toBe(ignoredActualCents > 0);
        const fields = mapScheduleCFields(input, res);
        expect(fields.text[scheduleCFieldsForYear(taxYear).line9CarAndTruck]).toBe(formatIrsDollarString(expectedLine9Cents, "cents"));
      },
    });

    const actualWithTolls = calc({
      taxYear: 2025,
      scheduleCBusinesses: [
        {
          businessName: "Actual Co",
          grossReceiptsCents: 40_000_00,
          vehicleMethod: "actual",
          carAndTruckCents: 3_000_00,
          parkingAndTollsCents: 75_00,
        },
      ],
    });
    expect(actualWithTolls.invariants).toEqual([]);
    expect(actualWithTolls.federal.scheduleCNetProfitCents).toBe(40_000_00 - 3_075_00);
    expect(actualWithTolls.warnings.some((w) => w.code === "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE")).toBe(false);

    const stdMileageWithLoanAndTax = calc({
      taxYear: 2025,
      scheduleCBusinesses: [
        {
          businessName: "Courier Co",
          grossReceiptsCents: 60_000_00,
          vehicleMethod: "standard_mileage",
          businessMiles: 1_000,
          parkingAndTollsCents: 150_00,
          interestOtherCents: 420_00,
          taxesAndLicensesCents: 280_00,
        },
      ],
    });
    expect(stdMileageWithLoanAndTax.federal.scheduleCNetProfitCents).toBe(60_000_00 - 700_00 - 150_00 - 420_00 - 280_00);
    const bizShape = ScheduleCBusinessSchema.shape;
    const parkingDesc = bizShape.parkingAndTollsCents.description ?? "";
    const vehicleDesc = bizShape.vehicleMethod.description ?? "";
    expect(parkingDesc).toContain("interestOtherCents");
    expect(parkingDesc).toContain("taxesAndLicensesCents");
    expect(vehicleDesc).toContain("interestOtherCents");
    expect(vehicleDesc).toContain("taxesAndLicensesCents");
  });
});
