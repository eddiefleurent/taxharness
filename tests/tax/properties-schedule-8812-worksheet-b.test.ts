import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type FederalDependent,
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  TAX_YEARS,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number) => Math.round(dollars * 100);

const IRS_8812_LAW: Record<TaxYear, { ctcCents: number; odcCents: number; maxActcPerChildCents: number }> = {
  2022: { ctcCents: d(2_000), odcCents: d(500), maxActcPerChildCents: d(1_500) },
  2023: { ctcCents: d(2_000), odcCents: d(500), maxActcPerChildCents: d(1_600) },
  2024: { ctcCents: d(2_000), odcCents: d(500), maxActcPerChildCents: d(1_700) },
  2025: { ctcCents: d(2_200), odcCents: d(500), maxActcPerChildCents: d(1_700) },
  2026: { ctcCents: d(2_200), odcCents: d(500), maxActcPerChildCents: d(1_700) },
};

const CHILD_DEP: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
const OTHER_DEP: FederalDependent = { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" };

function dependentsFor(children: number, others: number, childAge?: number) {
  const childItem: FederalDependent = childAge === undefined ? CHILD_DEP : { ...CHILD_DEP, age: childAge };
  return {
    primaryTin: "work_ssn" as const,
    spouseTin: "work_ssn" as const,
    specialSituations: false,
    dependents: [...Array<FederalDependent>(children).fill(childItem), ...Array<FederalDependent>(others).fill(OTHER_DEP)],
  };
}

function round15Percent(cents: number, roundingMode: RoundingMode): number {
  const num = BigInt(cents) * 15n;
  if (roundingMode === "wholeDollar") {
    return Number((num + 5_000n) / 10_000n) * 100;
  }
  return Number((num + 50n) / 100n);
}

function irsWorksheetBOracle(args: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  agiCents: number;
  earnedIncomeCents: number;
  taxLimitBeforeWorksheetBCents: number;
  children: number;
  others: number;
  form8396AvailableCents: number;
  form8839AvailableCents: number;
  form5695PartIAvailableCents: number;
  barredFromActc?: boolean;
  payrollTaxCents?: number;
  line24OffsetCents?: number;
}) {
  const {
    taxYear,
    filingStatus,
    roundingMode,
    agiCents,
    earnedIncomeCents,
    taxLimitBeforeWorksheetBCents,
    children,
    others,
    form8396AvailableCents,
    form8839AvailableCents,
    form5695PartIAvailableCents,
    barredFromActc = false,
    payrollTaxCents = 0,
    line24OffsetCents = 0,
  } = args;
  const law = IRS_8812_LAW[taxYear];
  const line8 = children * law.ctcCents + others * law.odcCents;
  const threshold = filingStatus === "mfj" ? d(400_000) : d(200_000);
  const excess = Math.max(0, agiCents - threshold);
  const steps = Math.ceil(excess / d(1_000));
  const line12Cents = Math.max(0, line8 - steps * d(50));

  let tentativeActcCents = 0;
  if (!barredFromActc && children > 0 && line12Cents > 0) {
    const perChildCap = children * law.maxActcPerChildCents;
    const line3 = Math.min(line12Cents, perChildCap);
    const earnedAboveFloor = Math.max(0, earnedIncomeCents - d(2_500));
    const earnedLimit = round15Percent(earnedAboveFloor, roundingMode);
    if (children >= 3 && earnedLimit < line3) {
      const payrollAlternative = Math.max(0, payrollTaxCents - line24OffsetCents);
      tentativeActcCents = Math.min(line3, Math.max(earnedLimit, payrollAlternative));
    } else {
      tentativeActcCents = Math.min(line3, earnedLimit);
    }
  }

  const nonrefundableReserveCents = line12Cents - tentativeActcCents;
  const form8396LimitCents = Math.max(0, taxLimitBeforeWorksheetBCents - nonrefundableReserveCents);
  const form8396CreditCents = Math.min(form8396AvailableCents, form8396LimitCents);

  const form8839LimitCents = Math.max(0, form8396LimitCents - form8396CreditCents);
  const form8839NonrefundableCreditCents = Math.min(form8839AvailableCents, form8839LimitCents);

  const form5695PartILimitCents = Math.max(0, form8839LimitCents - form8839NonrefundableCreditCents);
  const form5695PartICreditCents = Math.min(form5695PartIAvailableCents, form5695PartILimitCents);

  const line13Cents = Math.max(
    0,
    taxLimitBeforeWorksheetBCents - form8396CreditCents - form8839NonrefundableCreditCents - form5695PartICreditCents,
  );
  const line14Cents = Math.min(line12Cents, line13Cents);
  const line16aCents = line12Cents - line14Cents;
  const line27Cents = barredFromActc || children === 0 ? 0 : Math.min(line16aCents, tentativeActcCents);

  return {
    line12Cents,
    line13Cents,
    line14Cents,
    line16aCents,
    line27Cents,
    tentativeActcCents,
    nonrefundableReserveCents,
    form8396CreditCents,
    form8396CarryforwardCents: form8396AvailableCents - form8396CreditCents,
    form8839NonrefundableCreditCents,
    form8839CarryforwardCents: form8839AvailableCents - form8839NonrefundableCreditCents,
    form5695PartICreditCents,
    form5695PartICarryforwardCents: form5695PartIAvailableCents - form5695PartICreditCents,
  };
}

function form5695PartICarryforward(desiredAvailableCents: number) {
  if (desiredAvailableCents <= 0) return undefined;
  return { priorYearCarryforwardCents: desiredAvailableCents };
}

describe("Schedule 8812 Credit Limit Worksheet B coordinator (2022-2026)", () => {
  it("restores full refundable ACTC ($1,500/$1,600/$1,700) for single filer with $55,000 wages, 1 child, and $6,000 Form 5695 Part I credit across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const law = IRS_8812_LAW[taxYear];
      const baseDraft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(55_000), box2FedWithheldCents: d(5_000) }],
        federalDependentCredits: dependentsFor(0, 0),
      };
      const baseline = calculateReturn(baseDraft);
      const draft: TaxReturnInputDraft = {
        ...baseDraft,
        federalDependentCredits: dependentsFor(1, 0),
        form5695: taxYear <= 2025 ? { solarElectricCostCents: d(20_000) } : { priorYearCarryforwardCents: d(6_000) },
      };
      const result = calculateReturn(draft);
      const oracle = irsWorksheetBOracle({
        taxYear,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        agiCents: baseline.federal.agiCents,
        earnedIncomeCents: d(55_000),
        taxLimitBeforeWorksheetBCents: baseline.federal.incomeTaxCents,
        children: 1,
        others: 0,
        form8396AvailableCents: 0,
        form8839AvailableCents: 0,
        form5695PartIAvailableCents: d(6_000),
      });

      expect(result.invariants).toEqual([]);
      expect(result.federal.dependentCredits.finding).toBeUndefined();
      expect(result.federal.additionalChildTaxCreditCents).toBe(law.maxActcPerChildCents);
      expect(result.federal.additionalChildTaxCreditCents).toBe(oracle.line27Cents);
      expect(result.federal.childTaxCreditAndOdcCents).toBe(oracle.line14Cents);
      expect(result.federal.dependentCredits.schedule8812?.lines[13]).toBe(oracle.line13Cents);
      expect(result.federal.individualBreaks?.form5695?.partI.creditCents).toBe(oracle.form5695PartICreditCents);
      expect(result.federal.individualBreaks?.form5695?.partI.carryforwardToNextYearCents).toBe(oracle.form5695PartICarryforwardCents);
      expect(result.federal.totalTaxCents).toBe(0);
      expect(result.federal.refundOrOwedCents).toBe(d(5_000) + law.maxActcPerChildCents);
    }
  });

  it("preserves nonrefundable ODC and CTC excess while ordering Form 8396 -> Form 8839 -> Form 5695 Part I and maximizing ACTC", () => {
    for (const taxYear of TAX_YEARS) {
      const baseDraft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(70_000), box2FedWithheldCents: 0 }],
        federalDependentCredits: dependentsFor(0, 0),
      };
      const baseline = calculateReturn(baseDraft);
      const result = calculateReturn({
        ...baseDraft,
        federalDependentCredits: dependentsFor(1, 2),
        form8396: { mortgageInterestPaidCents: d(5_000), certificateCreditRatePercent: 20 },
        adoptionCredit: { children: [], carryforwards: [{ originYear: taxYear - 1, amountCents: d(1_800), fromPriorJointReturn: true }] },
        form5695: form5695PartICarryforward(d(4_000)),
      });
      const oracle = irsWorksheetBOracle({
        taxYear,
        filingStatus: "mfj",
        roundingMode: "cents",
        agiCents: baseline.federal.agiCents,
        earnedIncomeCents: d(70_000),
        taxLimitBeforeWorksheetBCents: baseline.federal.incomeTaxCents,
        children: 1,
        others: 2,
        form8396AvailableCents: d(1_000),
        form8839AvailableCents: d(1_800),
        form5695PartIAvailableCents: d(4_000),
      });

      expect(result.invariants).toEqual([]);
      expect(result.federal.childTaxCreditAndOdcCents).toBe(oracle.line14Cents);
      expect(result.federal.additionalChildTaxCreditCents).toBe(oracle.line27Cents);
      expect(result.federal.dependentCredits.schedule8812?.lines[13]).toBe(oracle.line13Cents);
      expect(result.federal.individualBreaks?.form8396?.creditCents).toBe(oracle.form8396CreditCents);
      expect(result.federal.individualBreaks?.form8396?.carryforwardOutCents).toBe(oracle.form8396CarryforwardCents);
      expect(result.federal.individualBreaks?.adoptionCredit?.nonrefundableCreditCents).toBe(oracle.form8839NonrefundableCreditCents);
      expect(result.federal.individualBreaks?.adoptionCredit?.carryforwardOutCents).toBe(oracle.form8839CarryforwardCents);
      expect(result.federal.individualBreaks?.form5695?.partI.creditCents).toBe(oracle.form5695PartICreditCents);
      expect(result.federal.individualBreaks?.form5695?.partI.carryforwardToNextYearCents).toBe(oracle.form5695PartICarryforwardCents);
      expect(
        result.federal.childTaxCreditAndOdcCents +
          (result.federal.individualBreaks?.form8396?.creditCents ?? 0) +
          (result.federal.individualBreaks?.adoptionCredit?.nonrefundableCreditCents ?? 0) +
          (result.federal.individualBreaks?.form5695?.partI.creditCents ?? 0),
      ).toBeLessThanOrEqual(baseline.federal.incomeTaxCents);
    }
  });

  it("coordinates 3+ qualifying children Part II-B payroll alternative through Worksheet B", () => {
    const taxYear: TaxYear = 2025;
    const baseDraft: TaxReturnInputDraft = {
      taxYear,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: d(24_000),
          box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: d(1_488),
          box6MedicareWithheldCents: d(348),
        },
      ],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(25_000) }],
      federalDependentCredits: dependentsFor(0, 0),
    };
    const baseline = calculateReturn(baseDraft);
    const result = calculateReturn({
      ...baseDraft,
      federalDependentCredits: dependentsFor(3, 0),
      form5695: { priorYearCarryforwardCents: d(5_000) },
    });
    const oracle = irsWorksheetBOracle({
      taxYear,
      filingStatus: "single",
      roundingMode: "cents",
      agiCents: baseline.federal.agiCents,
      earnedIncomeCents: d(24_000),
      taxLimitBeforeWorksheetBCents: baseline.federal.incomeTaxCents,
      children: 3,
      others: 0,
      form8396AvailableCents: 0,
      form8839AvailableCents: 0,
      form5695PartIAvailableCents: d(5_000),
      payrollTaxCents: d(1_488) + d(348),
    });

    expect(result.invariants).toEqual([]);
    expect(result.federal.childTaxCreditAndOdcCents).toBe(oracle.line14Cents);
    expect(result.federal.additionalChildTaxCreditCents).toBe(oracle.line27Cents);
    expect(result.federal.individualBreaks?.form5695?.partI.creditCents).toBe(oracle.form5695PartICreditCents);
    expect(result.federal.individualBreaks?.form5695?.partI.carryforwardToNextYearCents).toBe(oracle.form5695PartICarryforwardCents);
  });

  it("keeps Form 2555 filers barred from refundable ACTC under IRC section 24(d)(1)", () => {
    for (const taxYear of TAX_YEARS) {
      const baseDraft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Foreign Co", box1WagesCents: d(160_000), box2FedWithheldCents: 0 }],
        form2555: { foreignEarnedIncomeExclusionCents: d(100_000) },
        federalDependentCredits: dependentsFor(0, 0),
      };
      const baseline = calculateReturn(baseDraft);
      const result = calculateReturn({
        ...baseDraft,
        federalDependentCredits: dependentsFor(1, 0),
        form5695: form5695PartICarryforward(d(6_000)),
      });
      const oracle = irsWorksheetBOracle({
        taxYear,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        agiCents: baseline.federal.agiCents + d(100_000),
        earnedIncomeCents: d(160_000),
        taxLimitBeforeWorksheetBCents: baseline.federal.incomeTaxCents,
        children: 1,
        others: 0,
        form8396AvailableCents: 0,
        form8839AvailableCents: 0,
        form5695PartIAvailableCents: d(6_000),
        barredFromActc: true,
      });

      expect(result.invariants).toEqual([]);
      expect(result.federal.additionalChildTaxCreditCents).toBe(0);
      expect(result.federal.childTaxCreditAndOdcCents).toBe(oracle.line14Cents);
      expect(result.federal.individualBreaks?.form5695?.partI.creditCents).toBe(oracle.form5695PartICreditCents);
      expect(result.federal.individualBreaks?.form5695?.partI.carryforwardToNextYearCents).toBe(oracle.form5695PartICarryforwardCents);
    }
  });

  it("reconciles Form 6251 / Form 8801 prior-year AMT credit and federalIncomeTaxAfterCreditsCents with zero discrepancy", () => {
    const highTaxCase = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(220_000), box2FedWithheldCents: d(10_000) }],
      priorYearAmtCreditCents: d(5_000),
      federalDependentCredits: dependentsFor(1, 1),
      form8396: { mortgageInterestPaidCents: d(6_000), certificateCreditRatePercent: 20 },
      form5695: { solarElectricCostCents: d(10_000) },
    });
    const lowTaxCase = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(55_000), box2FedWithheldCents: d(5_000) }],
      priorYearAmtCreditCents: d(5_000),
      federalDependentCredits: dependentsFor(1, 1),
      form8396: { mortgageInterestPaidCents: d(6_000), certificateCreditRatePercent: 20 },
      form5695: { solarElectricCostCents: d(20_000) },
    });

    for (const result of [highTaxCase, lowTaxCase]) {
      expect(result.invariants).toEqual([]);
      const f = result.federal;
      const totalNonrefundable =
        f.foreignTaxCreditCents +
        f.childAndDependentCareCreditCents +
        f.educationNonrefundableCreditCents +
        (f.scheduleRCreditCents ?? 0) +
        (f.individualBreaks?.saversCredit?.creditCents ?? 0) +
        (f.individualBreaks?.form5695?.totalCreditCents ?? 0) +
        f.childTaxCreditAndOdcCents +
        (f.individualBreaks?.adoptionCredit?.nonrefundableCreditCents ?? 0) +
        (f.individualBreaks?.form8396?.creditCents ?? 0) +
        f.priorYearAmtCreditUsedCents;
      const expectedIncomeTaxAfterCredits = Math.max(0, f.incomeTaxCents + f.amtCents + f.excessAptcRepaymentCents - totalNonrefundable);
      expect(f.totalTaxCents).toBe(expectedIncomeTaxAfterCredits + f.additionalMedicareTaxCents);
      expect(f.priorYearAmtCreditUsedCents).toBeGreaterThanOrEqual(0);
      expect(f.amtCreditCarryforwardOutCents + f.priorYearAmtCreditUsedCents).toBe(d(5_000));
    }
    expect(highTaxCase.federal.priorYearAmtCreditUsedCents).toBeGreaterThan(0);
    expect(lowTaxCase.federal.additionalChildTaxCreditCents).toBe(d(1_700));
    expect(lowTaxCase.federal.childTaxCreditAndOdcCents).toBe(d(1_000));
    expect(lowTaxCase.federal.priorYearAmtCreditUsedCents).toBe(0);
  });

  it("keeps Colorado 2022-2023 under-6 child tax credit base aligned with coordinated Worksheet B dependent credits", () => {
    for (const taxYear of [2022, 2023] as const) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "CO",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme",
            state: "CO",
            box1WagesCents: d(55_000),
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        federalDependentCredits: dependentsFor(1, 0, 4),
        form5695: { solarElectricCostCents: d(20_000) },
      });

      expect(result.invariants).toEqual([]);
      expect(result.federal.additionalChildTaxCreditCents).toBe(IRS_8812_LAW[taxYear].maxActcPerChildCents);
      expect(result.federal.childTaxCreditAndOdcCents + result.federal.additionalChildTaxCreditCents).toBe(IRS_8812_LAW[taxYear].ctcCents);
      const coCtcLine = result.state.lines.find((l) => l.line === "CN 4");
      expect(coCtcLine?.amountCents).toBe(d(200));
    }
  });

  it("keeps Worksheet A behavior unchanged when Form 8396, Form 8839, and Form 5695 Part I are absent (including Form 5695 Part II-only returns)", () => {
    const partIIOnly = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(55_000), box2FedWithheldCents: 0 }],
      federalDependentCredits: dependentsFor(1, 0),
      form5695: { heatPumpCostCents: d(5_000) },
    });

    expect(partIIOnly.invariants).toEqual([]);
    expect(partIIOnly.federal.individualBreaks?.form5695?.partIICreditCents).toBe(d(1_500));
    expect(partIIOnly.federal.individualBreaks?.form5695?.partICreditCents).toBe(0);
    expect(partIIOnly.federal.childTaxCreditAndOdcCents).toBe(d(2_200));
    expect(partIIOnly.federal.additionalChildTaxCreditCents).toBe(0);
    expect(partIIOnly.federal.dependentCredits.schedule8812?.lines[13]).toBe(
      partIIOnly.federal.incomeTaxCents - (partIIOnly.federal.individualBreaks?.form5695?.partIICreditCents ?? 0),
    );
  });

  it("never lets a carryforwardable credit displace the child tax credit when the ACTC side needs manual review", () => {
    fc.assert(
      fc.property(
        fc.record({
          taxYear: fc.constantFrom<TaxYear>(...TAX_YEARS),
          wagesDollars: fc.integer({ min: 45_000, max: 190_000 }),
          combatPayDollars: fc.integer({ min: 100, max: 20_000 }),
          mortgageInterestDollars: fc.integer({ min: 500, max: 60_000 }),
        }),
        (c) => {
          const baseDraft: TaxReturnInputDraft = {
            taxYear: c.taxYear,
            filingStatus: "single",
            roundingMode: "wholeDollar",
            state: "none",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Acme",
                box1WagesCents: d(c.wagesDollars),
                box2FedWithheldCents: 0,
                box12: [{ code: "Q", amountCents: d(c.combatPayDollars) }],
              },
            ],
            federalDependentCredits: dependentsFor(0, 0),
          };
          const taxCents = calculateReturn(baseDraft).federal.incomeTaxCents;
          const ctcCents = IRS_8812_LAW[c.taxYear].ctcCents;
          fc.pre(taxCents >= ctcCents);
          const result = calculateReturn({
            ...baseDraft,
            federalDependentCredits: dependentsFor(1, 0),
            form8396: { mortgageInterestPaidCents: d(c.mortgageInterestDollars), certificateCreditRatePercent: 20 },
          });
          const availableCents = Math.round((d(c.mortgageInterestDollars) * 0.2) / 100) * 100;

          expect(result.federal.dependentCredits.finding).toBeUndefined();
          expect(result.federal.childTaxCreditAndOdcCents).toBe(ctcCents);
          expect(result.federal.individualBreaks?.form8396?.creditCents).toBe(Math.min(availableCents, taxCents - ctcCents));
        },
      ),
      { numRuns: 50 },
    );
  });

  it("matches the independent IRS Credit Limit Worksheet B oracle across randomized 2022-2026 returns", () => {
    fc.assert(
      fc.property(
        fc.record({
          taxYear: fc.constantFrom<TaxYear>(...TAX_YEARS),
          filingStatus: fc.constantFrom<FilingStatus>(...FILING_STATUSES),
          roundingMode: fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
          wagesDollars: fc.integer({ min: 5_000, max: 220_000 }),
          children: fc.integer({ min: 0, max: 4 }),
          others: fc.integer({ min: 0, max: 3 }),
          mortgageInterestDollars: fc.oneof(fc.constant(0), fc.integer({ min: 500, max: 12_000 })),
          adoptionCarryforwardDollars: fc.oneof(fc.constant(0), fc.integer({ min: 500, max: 8_000 })),
          cleanEnergyCarryforwardDollars: fc.oneof(fc.constant(0), fc.integer({ min: 500, max: 12_000 })),
        }),
        (c) => {
          const hasAnyCarryforwardCredit =
            c.mortgageInterestDollars > 0 || c.adoptionCarryforwardDollars > 0 || c.cleanEnergyCarryforwardDollars > 0;
          if (!hasAnyCarryforwardCredit) return;

          const baseDraft: TaxReturnInputDraft = {
            taxYear: c.taxYear,
            filingStatus: c.filingStatus,
            roundingMode: c.roundingMode,
            state: "none",
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(c.wagesDollars), box2FedWithheldCents: 0 }],
            federalDependentCredits: dependentsFor(0, 0),
          };
          const baseline = calculateReturn(baseDraft);
          const rawForm8396Cents = c.mortgageInterestDollars > 0 ? Math.round(d(c.mortgageInterestDollars) * 0.2) : 0;
          const form8396AvailableCents = c.roundingMode === "wholeDollar" ? Math.round(rawForm8396Cents / 100) * 100 : rawForm8396Cents;
          const form8839AvailableCents = d(c.adoptionCarryforwardDollars);
          const form5695PartIAvailableCents = d(c.cleanEnergyCarryforwardDollars);

          const draft: TaxReturnInputDraft = {
            ...baseDraft,
            federalDependentCredits: dependentsFor(c.children, c.others),
            ...(c.mortgageInterestDollars > 0
              ? { form8396: { mortgageInterestPaidCents: d(c.mortgageInterestDollars), certificateCreditRatePercent: 20 } }
              : {}),
            ...(c.adoptionCarryforwardDollars > 0
              ? {
                  adoptionCredit: {
                    children: [],
                    carryforwards: [{ originYear: c.taxYear - 1, amountCents: form8839AvailableCents, fromPriorJointReturn: true }],
                  },
                }
              : {}),
            ...(c.cleanEnergyCarryforwardDollars > 0 ? { form5695: { priorYearCarryforwardCents: form5695PartIAvailableCents } } : {}),
          };

          const result = calculateReturn(draft);
          const oracle = irsWorksheetBOracle({
            taxYear: c.taxYear,
            filingStatus: c.filingStatus,
            roundingMode: c.roundingMode,
            agiCents: baseline.federal.agiCents,
            earnedIncomeCents: d(c.wagesDollars),
            taxLimitBeforeWorksheetBCents: baseline.federal.incomeTaxCents,
            children: c.children,
            others: c.others,
            form8396AvailableCents,
            form8839AvailableCents,
            form5695PartIAvailableCents,
          });

          expect(result.invariants).toEqual([]);
          expect(result.federal.childTaxCreditAndOdcCents).toBe(oracle.line14Cents);
          expect(result.federal.additionalChildTaxCreditCents).toBe(oracle.line27Cents);
          if (oracle.line12Cents > 0) {
            expect(result.federal.dependentCredits.schedule8812?.lines[13]).toBe(oracle.line13Cents);
          }

          const f8396 = result.federal.individualBreaks?.form8396;
          const f8839 = result.federal.individualBreaks?.adoptionCredit;
          const f5695p1 = result.federal.individualBreaks?.form5695?.partI;
          const applied8396 = f8396?.creditCents ?? 0;
          const applied8839 = f8839?.nonrefundableCreditCents ?? 0;
          const applied5695p1 = f5695p1?.creditCents ?? 0;

          expect(applied8396).toBe(oracle.form8396CreditCents);
          expect(applied8839).toBe(oracle.form8839NonrefundableCreditCents);
          expect(applied5695p1).toBe(oracle.form5695PartICreditCents);
          if (f8396) expect(f8396.carryforwardOutCents).toBe(oracle.form8396CarryforwardCents);
          if (f8839) expect(f8839.carryforwardOutCents).toBe(oracle.form8839CarryforwardCents);
          if (f5695p1) expect(f5695p1.carryforwardToNextYearCents).toBe(oracle.form5695PartICarryforwardCents);

          const totalNonrefundable = result.federal.childTaxCreditAndOdcCents + applied8396 + applied8839 + applied5695p1;
          expect(totalNonrefundable).toBeLessThanOrEqual(baseline.federal.incomeTaxCents);
          expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - totalNonrefundable);
          expect(result.federal.refundOrOwedCents).toBe(result.federal.additionalChildTaxCreditCents - result.federal.totalTaxCents);
        },
      ),
      { numRuns: 150 },
    );
  });
});
