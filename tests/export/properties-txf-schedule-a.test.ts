import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { txfManualSteps } from "../../src/ui/shared/return-guide.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;
const SCHEDULE_A_CODES = new Set([273, 275, 276, 535, 283, 280, 485]);

interface ParsedRecord {
  raw: string;
  code: number;
  amountCents: number;
}

function parseScheduleARecords(txf: string): ParsedRecord[] {
  const records: ParsedRecord[] = [];
  for (const chunk of txf.split("\r\n^\r\n").slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let code = 0;
    let amountCents = 0;
    for (const line of trimmed.split("\r\n")) {
      if (line.startsWith("N")) code = Number(line.slice(1));
      else if (line.startsWith("$")) {
        const text = line.slice(1);
        const neg = text.startsWith("-");
        const clean = neg ? text.slice(1) : text;
        const [whole = "0", frac = "00"] = clean.split(".");
        const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
        amountCents = neg ? -cents : cents;
      }
    }
    if (SCHEDULE_A_CODES.has(code)) records.push({ raw: trimmed, code, amountCents });
  }
  return records;
}

function dropRecord(txf: string, targetRaw: string): string {
  const withTrailing = `${targetRaw}\r\n^\r\n`;
  if (txf.includes(withTrailing)) return txf.replace(withTrailing, "");
  return txf.replace(`\r\n${targetRaw}\r\n^`, "");
}

function expectReconcileErrorCode(fn: () => void, expectedCode: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ExportReconciliationError);
  if (caught instanceof ExportReconciliationError) {
    expect(caught.issues.some((issue) => issue.code === expectedCode)).toBe(true);
  }
}

function ty2026SingleItemizerRepro(): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 9_500_000, box2FedWithheldCents: 1_500_000 }],
    form1099Ints: [{ id: "int-1", owner: "primary", payer: "Treasury Direct", box1InterestCents: 250_000 }],
    gamblingWinningsCents: 250_000,
    scheduleA: {
      realEstateTaxesCents: 400_000,
      personalPropertyTaxesCents: 100_000,
      mortgageInterestCents: 1_200_000,
      charitableCashCents: 550_000,
      stateAndLocalGeneralSalesTaxCents: 600_000,
      otherTaxesCents: 150_000,
      mortgageInsurancePremiumsCents: 240_000,
      investmentInterest: { expensesCents: 250_000 },
      gamblingLossesCents: 200_000,
      otherItemizedCents: 410_000,
    },
  };
}

describe("TXF Schedule A coverage classification, manual steps, and reconciliation", () => {
  it("flags all $18,300.00 of omitted Schedule A deductions in the TY2026 Single $40,300.00 reproduction", () => {
    const draft = ty2026SingleItemizerRepro();
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(result.federal.deductionCents).toBe(4_030_000);

    const txf = exportTxf(parsed, result);
    const saRecords = parseScheduleARecords(txf);
    expect(saRecords.map((r) => r.code).sort((a, b) => a - b)).toEqual([276, 280, 283, 535]);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.categories).toContain("schedule_a");
    expect(coverage.coveredFormStepKeys).not.toContain("schedule-a");

    const noticesText = coverage.manualEntryNotices.join("\n").toLowerCase();
    expect(noticesText).toContain("sales tax");
    expect(noticesText).toContain("$6,000.00");
    expect(noticesText).toContain("other taxes");
    expect(noticesText).toContain("$1,500.00");
    expect(noticesText).toContain("pmi");
    expect(noticesText).toContain("$2,400.00");
    expect(noticesText).toContain("investment interest");
    expect(noticesText).toContain("$2,500.00");
    expect(noticesText).toContain("gambling losses");
    expect(noticesText).toContain("$1,800.00");
    expect(noticesText).toContain("other itemized");
    expect(noticesText).toContain("$4,100.00");

    const steps = txfManualSteps(draft, result, coverage);
    const saStep = steps.find((step) => step.key === "schedule-a-manual");
    expect(saStep?.title).toContain("Schedule A");
    expect(saStep?.body).toContain("$6,000.00");
    expect(saStep?.body).toContain("$1,500.00");
    expect(saStep?.body).toContain("$2,400.00");
    expect(saStep?.body).toContain("$2,500.00");
    expect(saStep?.body).toContain("$1,800.00");
    expect(saStep?.body).toContain("$4,100.00");
    expect(saStep?.body).toContain("$40,300.00");

    const plan = buildFilingPlan(draft, result);
    const txfOption = plan.options.find((opt) => opt.id === "txf");
    for (const notice of coverage.manualEntryNotices) {
      expect(txfOption?.cons ?? []).toContain(notice);
    }
  });

  it("marks schedule-a covered and emits no manual Schedule A step when only the 7 TXF-supported fields are present", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_000_000 }],
      scheduleA: {
        medicalExpensesCents: 1_200_000,
        stateAndLocalTaxesCents: 800_000,
        realEstateTaxesCents: 600_000,
        personalPropertyTaxesCents: 100_000,
        mortgageInterestCents: 1_500_000,
        charitableCashCents: 400_000,
        charitableNonCashCents: 200_000,
      },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.categories).toContain("schedule_a");
    expect(coverage.coveredFormStepKeys).toContain("schedule-a");
    expect(coverage.uncoveredScheduleAItems).toEqual([]);
    expect(coverage.manualEntryNotices.filter((n) => n.includes("Schedule A"))).toEqual([]);

    const steps = txfManualSteps(draft, result, coverage);
    expect(steps.some((s) => s.key === "schedule-a" || s.key === "schedule-a-manual")).toBe(false);
  });

  it("emits PMI and non-1098 mortgage debt-limit notices and manual steps when form1098s is empty", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
      scheduleA: { mortgageInterestCents: 3_000_000, mortgageAverageBalanceCents: 90_000_000, mortgageInsurancePremiumsCents: 180_000 },
    };
    const result = calculateReturn(draft);
    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.coveredFormStepKeys).not.toContain("schedule-a");
    const noticesText = coverage.manualEntryNotices.join("\n");
    expect(noticesText).toContain("PMI");
    expect(noticesText).toContain("$1,800.00");
    expect(noticesText).toContain("$900,000.00");
    expect(noticesText).toContain("$750,000.00");

    const steps = txfManualSteps(draft, result, coverage);
    const saStep = steps.find((s) => s.key === "schedule-a-manual");
    expect(saStep?.body).toContain("PMI");
    expect(saStep?.body).toContain("$750,000.00");
  });

  it("classifies specialized medical, specialized charitable, Line 16 extras, Form 4684, and second-home boat/RV interest", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      primaryAge: 55,
      roundingMode: "cents",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_800_000 }],
      form2106: { category: "impairment_related", owner: "primary", otherBusinessExpensesCents: 120_000 },
      irc1341Repayment: { repaidAmountCents: 500_000, priorYearTaxReductionCents: 10_000 },
      educatorExpenses: { primaryExpensesCents: 80_000, primaryEligibleEducator: true },
      qualifiedDisasterLossCents: 300_000,
      scheduleA: {
        mortgageInterestCents: 1_200_000,
        longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: 150_000, insuredAge: 55, qualifiedContract: true }],
        medicalHomeImprovements: [{ costCents: 400_000, homeValueIncreaseCents: 100_000, disabilityAccessibility: false }],
        charitableVolunteerMiles: 500,
        conservationEasement: { fairMarketValueCents: 200_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
        charitableGiftAnnuity: {
          propertyType: "cash",
          transferFmvCents: 500_000,
          adjustedBasisCents: 0,
          annuityPresentValueCents: 200_000,
          longTermCapitalGainProperty: false,
        },
        residenceRemainder: {
          certifiedRemainderValueCents: 300_000,
          propertyFmvCents: 1_000_000,
          adjustedBasisCents: 200_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: true,
        },
        museumArtGift: { fairMarketValueCents: 250_000, adjustedBasisCents: 100_000, relatedUseCertified: true, heldLongTerm: true },
        lifeInsuranceGift: { fairMarketValueCents: 180_000, costBasisCents: 120_000, charityIsOwnerAndBeneficiary: true },
        secondHomeBoatOrRv: {
          interestCents: 220_000,
          averageBalanceCents: 20_000_000,
          hasSleepingSpace: true,
          hasCookingFacilities: true,
          hasToiletFacilities: true,
          rentedDuringYear: false,
          personalUseDays: 0,
          rentalDays: 0,
        },
      },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.coveredFormStepKeys).not.toContain("schedule-a");
    const keys = new Set<string>((coverage.uncoveredScheduleAItems ?? []).map((item) => item.key));
    for (const expectedKey of [
      "impairment-related-work-expenses",
      "irc-1341-deduction",
      "excess-educator-expenses",
      "form-4684-casualty-disaster",
      "long-term-care-premiums",
      "medical-home-improvements",
      "charitable-volunteer-miles",
      "conservation-easement",
      "charitable-gift-annuity",
      "residence-remainder",
      "museum-art-gift",
      "life-insurance-gift",
      "second-home-boat-rv",
    ]) {
      expect(keys.has(expectedKey), `missing uncovered Schedule A key ${expectedKey}`).toBe(true);
    }

    const steps = txfManualSteps(draft, result, coverage);
    expect(steps.some((step) => step.key === "schedule-a-manual")).toBe(true);
  });

  it("fails reconcileTxfExport when a Schedule A refnum mismatches or a deduction is neither exported nor classified", () => {
    const draft = ty2026SingleItemizerRepro();
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const txf = exportTxf(parsed, result);
    const saRecords = parseScheduleARecords(txf);
    const n283 = saRecords.find((r) => r.code === 283);
    if (!n283) throw new Error("Expected N283 record");

    expectReconcileErrorCode(() => reconcileTxfExport(parsed, result, dropRecord(txf, n283.raw)), "schedule_a_mortgage_mismatch");

    const supportedDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
      scheduleA: { mortgageInterestCents: 2_000_000, realEstateTaxesCents: 500_000 },
    };
    const supportedParsed = TaxReturnInputSchema.parse(supportedDraft);
    const supportedResult = calculateReturn(supportedDraft);
    const supportedTxf = exportTxf(supportedParsed, supportedResult);
    expect(() => reconcileTxfExport(supportedParsed, supportedResult, supportedTxf)).not.toThrow();

    const sa = supportedResult.federal.scheduleA;
    if (!sa) throw new Error("Expected scheduleA result");
    const tamperedComponentResult = {
      ...supportedResult,
      federal: {
        ...supportedResult.federal,
        scheduleA: { ...sa, otherItemizedCents: 250_000, itemizedBeforeSection68Cents: sa.itemizedBeforeSection68Cents + 250_000 },
      },
    };
    expectReconcileErrorCode(
      () => reconcileTxfExport(supportedParsed, tamperedComponentResult, supportedTxf),
      "schedule_a_unaccounted_deduction",
    );

    const tamperedTotalResult = {
      ...supportedResult,
      federal: {
        ...supportedResult.federal,
        scheduleA: { ...sa, itemizedBeforeSection68Cents: sa.itemizedBeforeSection68Cents + 100_000 },
      },
    };
    expectReconcileErrorCode(
      () => reconcileTxfExport(supportedParsed, tamperedTotalResult, supportedTxf),
      "schedule_a_unaccounted_deduction",
    );
  });

  it("maintains independent-oracle coverage, manual-step, and reconciliation parity across TY2022-2026, statuses, and rounding modes", () => {
    runProperty({
      name: "txf-schedule-a-coverage-parity",
      runs: 80,
      baseSeed: 20260403,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const hasSupported = rng.bool(0.85);
        const addSalesTax = rng.bool(0.3);
        const addOtherTaxes = rng.bool(0.3);
        const addPmi = rng.bool(0.3);
        const addInvInterest = rng.bool(0.3);
        const addGambling = rng.bool(0.3);
        const addOtherItemized = rng.bool(0.3);
        const addBoatRv = rng.bool(0.25);
        const addLtc = rng.bool(0.25);
        const addMiles = rng.bool(0.25);
        const addDisaster = rng.bool(0.25);

        const mortgageInterestCents = hasSupported ? rng.cents(15_000, 30_000) : 0;
        const realEstateTaxesCents = hasSupported ? rng.cents(3_000, 8_000) : 0;
        const stateAndLocalGeneralSalesTaxCents = addSalesTax ? rng.cents(1_000, 6_000) : 0;
        const otherTaxesCents = addOtherTaxes ? rng.cents(500, 3_000) : 0;
        const mortgageInsurancePremiumsCents = addPmi ? rng.cents(500, 3_000) : 0;
        const invInterestCents = addInvInterest ? rng.cents(500, 4_000) : 0;
        const gamblingLossesCents = addGambling ? rng.cents(500, 3_000) : 0;
        const otherItemizedCents = addOtherItemized ? rng.cents(500, 5_000) : 0;
        const boatInterestCents = addBoatRv ? rng.cents(500, 4_000) : 0;
        const ltcCents = addLtc ? rng.cents(500, 2_000) : 0;
        const volunteerMiles = addMiles ? rng.int(100, 1_000) : 0;
        const disasterCents = addDisaster ? rng.cents(1_000, 5_000) : 0;

        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          primaryAge: 50,
          roundingMode,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 8_500_000, box2FedWithheldCents: 1_200_000 }],
          form1099Ints: addInvInterest ? [{ id: "int-1", owner: "primary", payer: "Bank", box1InterestCents: 500_000 }] : [],
          gamblingWinningsCents: addGambling ? 500_000 : 0,
          ...(disasterCents > 0 ? { qualifiedDisasterLossCents: disasterCents } : {}),
          scheduleA: {
            mortgageInterestCents,
            realEstateTaxesCents,
            ...(stateAndLocalGeneralSalesTaxCents > 0 ? { stateAndLocalGeneralSalesTaxCents } : {}),
            ...(otherTaxesCents > 0 ? { otherTaxesCents } : {}),
            ...(mortgageInsurancePremiumsCents > 0 ? { mortgageInsurancePremiumsCents } : {}),
            ...(invInterestCents > 0 ? { investmentInterest: { expensesCents: invInterestCents } } : {}),
            ...(gamblingLossesCents > 0 ? { gamblingLossesCents } : {}),
            ...(otherItemizedCents > 0 ? { otherItemizedCents } : {}),
            ...(ltcCents > 0
              ? { longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: ltcCents, insuredAge: 50, qualifiedContract: true }] }
              : {}),
            ...(volunteerMiles > 0 ? { charitableVolunteerMiles: volunteerMiles } : {}),
            ...(boatInterestCents > 0
              ? {
                  secondHomeBoatOrRv: {
                    interestCents: boatInterestCents,
                    averageBalanceCents: 10_000_000,
                    hasSleepingSpace: true,
                    hasCookingFacilities: true,
                    hasToiletFacilities: true,
                    rentedDuringYear: false,
                    personalUseDays: 0,
                    rentalDays: 0,
                  },
                }
              : {}),
          },
        };

        const expectedUncoveredCount =
          Number(addSalesTax) +
          Number(addOtherTaxes) +
          Number(addPmi && taxYear >= 2026) +
          Number(addInvInterest) +
          Number(addGambling) +
          Number(addOtherItemized) +
          Number(addBoatRv) +
          Number(addLtc) +
          Number(addMiles) +
          Number(addDisaster);
        return { draft, hasSupported, expectedUncoveredCount };
      },
      check: ({ draft, hasSupported, expectedUncoveredCount }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        expect(coverage.categories.includes("schedule_a")).toBe(hasSupported);
        expect(coverage.coveredFormStepKeys.includes("schedule-a")).toBe(hasSupported && expectedUncoveredCount === 0);
        expect(coverage.uncoveredScheduleAItems?.length ?? 0).toBe(expectedUncoveredCount);

        const steps = txfManualSteps(draft, result, coverage);
        if (result.federal.deductionUsed === "itemized") {
          if (hasSupported && expectedUncoveredCount === 0) {
            expect(steps.some((s) => s.key === "schedule-a" || s.key === "schedule-a-manual")).toBe(false);
          } else if (hasSupported && expectedUncoveredCount > 0) {
            expect(steps.some((s) => s.key === "schedule-a-manual")).toBe(true);
            expect(steps.some((s) => s.key === "schedule-a")).toBe(false);
          } else {
            expect(steps.some((s) => s.key === "schedule-a")).toBe(true);
          }
        }
      },
    });
  });
});
