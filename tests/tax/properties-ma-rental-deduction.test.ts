import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MA_FORM1_FIELDS, mapMaForm1Fields } from "../../src/export/states/state-field-maps.js";
import { MA_FORM1_NRPY_FIELDS, mapMaForm1NrPyFields } from "../../src/export/states/state-pynr-field-maps.js";
import { d } from "../../src/tax/core/index.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  TAX_YEARS,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function officialMaRentalCapCents(taxYear: TaxYear, filingStatus: FilingStatus): number {
  const fullCap = taxYear <= 2022 ? d(3_000) : d(4_000);
  return filingStatus === "mfs" ? fullCap / 2 : fullCap;
}

function officialMaRentalDeductionWholeDollarsCents(rentDollars: number, taxYear: TaxYear, filingStatus: FilingStatus): number {
  const halfDollars = Math.floor((rentDollars + 1) / 2);
  return Math.min(officialMaRentalCapCents(taxYear, filingStatus), d(halfDollars));
}

function roundWholeDollarCents(cents: number): number {
  return Math.floor((cents + 50) / 100) * 100;
}

describe("Property: Massachusetts Rental Deduction (M.G.L. c. 62, § 3(B)(a)(9))", () => {
  it("deducts 50% of qualified MA rent up to statutory caps across all tax years and filing statuses", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(...TAX_YEARS),
        fc.constantFrom<FilingStatus>(...FILING_STATUSES),
        fc.integer({ min: 0, max: 40_000 }),
        (taxYear, filingStatus, rentDollars) => {
          const base: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state: "MA",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Bay Co",
                box1WagesCents: d(90_000),
                box2FedWithheldCents: d(12_000),
                state: "MA",
                box16StateWagesCents: d(90_000),
                box17StateWithheldCents: d(4_000),
              },
            ],
          };
          const withoutRent = calculateReturn(base);
          const withRent = calculateReturn({ ...base, maRentPaidCents: d(rentDollars) });

          const expectedDed = officialMaRentalDeductionWholeDollarsCents(rentDollars, taxYear, filingStatus);
          const expectedTaxAfter = roundWholeDollarCents(Math.round((withoutRent.state.taxableIncomeCents - expectedDed) * 0.05));

          expect(withRent.state.taxableIncomeCents).toBe(withoutRent.state.taxableIncomeCents - expectedDed);
          expect(withRent.state.totalTaxCents).toBe(expectedTaxAfter);

          const line14 = withRent.state.lines.find((row) => row.line === "14")?.amountCents ?? 0;
          const line14a = withRent.state.lines.find((row) => row.line === "14a")?.amountCents ?? 0;
          expect(line14).toBe(expectedDed);
          expect(line14a).toBe(expectedDed > 0 ? d(rentDollars) : 0);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("gives 2025 HOH filer with $28,800 MA rent the $4,000 deduction ($200 tax cut, turning $2 owed into $198 refund)", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "MA",
      roundingMode: "wholeDollar",
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, age: 15, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Commonwealth Co",
          box1WagesCents: d(75_000),
          box2FedWithheldCents: d(7_000),
          socialSecurityTaxWithheldCents: d(2_000),
          state: "MA",
          box16StateWagesCents: d(75_000),
          box17StateWithheldCents: d(3_258),
        },
      ],
    };
    const before = calculateReturn(base);
    expect(before.state.amountOwedCents).toBe(d(2));
    expect(before.state.refundCents).toBe(0);

    const afterInput = TaxReturnInputSchema.parse({ ...base, maRentPaidCents: d(28_800) });
    const after = calculateReturn(afterInput);
    expect(after.state.lines.find((row) => row.line === "14a")?.amountCents).toBe(d(28_800));
    expect(after.state.lines.find((row) => row.line === "14")?.amountCents).toBe(d(4_000));
    expect(before.state.totalTaxCents - after.state.totalTaxCents).toBe(d(200));
    expect(after.state.amountOwedCents).toBe(0);
    expect(after.state.refundCents).toBe(d(198));

    const mapped = mapMaForm1Fields(afterInput, after.state, after);
    expect(mapped.text[MA_FORM1_FIELDS.rentPaid]).toBe("28800");
    expect(mapped.text[MA_FORM1_FIELDS.rentalDeduction]).toBe("4000");
  });

  it("does not reduce 8.5% Part A short-term capital gains when Part B income is $0", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      capitalLots: [
        {
          id: "st-1",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          term: "short",
          covered: true,
          proceedsCents: d(30_000),
          costBasisCents: d(10_000),
        },
      ],
    };
    const withoutRent = calculateReturn(base);
    const withRent = calculateReturn({ ...base, maRentPaidCents: d(24_000) });
    expect(withRent.state.totalTaxCents).toBe(withoutRent.state.totalTaxCents);
  });

  it("never lets the rental deduction spill over into 8.5% Part A short-term capital gains after personal exemptions", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "PartTime Co",
          box1WagesCents: d(5_000),
          box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: 0,
          box6MedicareWithheldCents: 0,
          state: "MA",
          box16StateWagesCents: d(5_000),
          box17StateWithheldCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "st-1",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          term: "short",
          covered: true,
          proceedsCents: d(30_000),
          costBasisCents: d(10_000),
        },
      ],
    };
    const withoutRent = calculateReturn(base);
    const withRent = calculateReturn({ ...base, maRentPaidCents: d(12_000) });
    expect(withRent.state.lines.find((row) => row.line === "14a")?.amountCents).toBe(d(12_000));
    expect(withRent.state.lines.find((row) => row.line === "14")?.amountCents).toBe(d(4_000));
    expect(withRent.state.taxableIncomeCents).toBe(d(20_000));
    expect(withRent.state.lines.find((row) => row.line === "2")?.amountCents).toBe(0);
    expect(withRent.state.lines.find((row) => row.line === "3")?.amountCents).toBe(d(1_700));
    expect(withRent.state.lines.find((row) => row.line === "3")?.amountCents).toBe(
      withoutRent.state.lines.find((row) => row.line === "3")?.amountCents,
    );

    const noFicaBase: TaxReturnInputDraft = { ...base, w2s: [], additionalIncomeCents: d(5_000) };
    const noFicaWithoutRent = calculateReturn(noFicaBase);
    const noFicaWithRent = calculateReturn({ ...noFicaBase, maRentPaidCents: d(12_000) });
    expect(noFicaWithRent.state.lines.find((row) => row.line === "14a")?.amountCents).toBe(d(12_000));
    expect(noFicaWithRent.state.lines.find((row) => row.line === "14")?.amountCents).toBe(d(4_000));
    expect(noFicaWithRent.state.taxableIncomeCents).toBe(d(20_000));
    expect(noFicaWithRent.state.lines.find((row) => row.line === "2")?.amountCents).toBe(0);
    expect(noFicaWithRent.state.lines.find((row) => row.line === "3")?.amountCents).toBe(d(1_700));
    expect(noFicaWithRent.state.lines.find((row) => row.line === "3")?.amountCents).toBe(
      noFicaWithoutRent.state.lines.find((row) => row.line === "3")?.amountCents,
    );

    const lowWageInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w-low",
          owner: "primary",
          employer: "PartTime Co",
          box1WagesCents: d(3_000),
          box2FedWithheldCents: 0,
          state: "MA",
          box16StateWagesCents: d(3_000),
          box17StateWithheldCents: 0,
        },
      ],
      maRentPaidCents: d(12_000),
    });
    const lowWage = calculateReturn(lowWageInput);
    expect(lowWage.state.lines.find((row) => row.line === "14a")?.amountCents).toBe(d(12_000));
    expect(lowWage.state.lines.find((row) => row.line === "14")?.amountCents).toBe(d(4_000));
    expect(lowWage.state.taxableIncomeCents).toBe(0);
    expect(lowWage.state.totalTaxCents).toBe(0);
    const lowWageMapped = mapMaForm1Fields(lowWageInput, lowWage.state, lowWage);
    expect(lowWageMapped.text[MA_FORM1_FIELDS.rentPaid]).toBe("12000");
    expect(lowWageMapped.text[MA_FORM1_FIELDS.rentalDeduction]).toBe("4000");

    const lowWageNrpy = calculateReturn({
      ...lowWageInput,
      partYearStates: [
        { state: "MA", residency: "part_year", residentDays: 183, apportionmentRatio: 0.5 },
        { state: "NH", residency: "part_year", residentDays: 182, apportionmentRatio: 0.5 },
      ],
    }).stateReturns?.find((s) => s.code === "MA");
    expect(lowWageNrpy?.lines.find((row) => row.line === "18a")?.amountCents).toBe(d(12_000));
    expect(lowWageNrpy?.lines.find((row) => row.line === "18")?.amountCents).toBe(d(4_000));
    expect(lowWageNrpy?.taxableIncomeCents).toBe(0);

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8_000 }),
        fc.integer({ min: 1_000, max: 40_000 }),
        fc.integer({ min: 2_000, max: 24_000 }),
        (wagesDollars, stcgDollars, rentDollars) => {
          const residentBase: TaxReturnInputDraft = {
            ...base,
            w2s: wagesDollars > 0 ? [{ ...base.w2s![0]!, box1WagesCents: d(wagesDollars), box16StateWagesCents: d(wagesDollars) }] : [],
            capitalLots: [{ ...base.capitalLots![0]!, proceedsCents: d(stcgDollars + 10_000), costBasisCents: d(10_000) }],
          };
          const resWithout = calculateReturn(residentBase);
          const resWith = calculateReturn({ ...residentBase, maRentPaidCents: d(rentDollars) });
          expect(resWith.state.lines.find((row) => row.line === "3")?.amountCents).toBe(
            resWithout.state.lines.find((row) => row.line === "3")?.amountCents,
          );

          const nrpyBase: TaxReturnInputDraft = {
            ...residentBase,
            partYearStates: [
              { state: "MA", residency: "part_year", residentDays: 183, apportionmentRatio: 0.5 },
              { state: "NH", residency: "part_year", residentDays: 182, apportionmentRatio: 0.5 },
            ],
          };
          const nrpyWithout = calculateReturn(nrpyBase).stateReturns?.find((s) => s.code === "MA");
          const nrpyWith = calculateReturn({ ...nrpyBase, maRentPaidCents: d(rentDollars) }).stateReturns?.find((s) => s.code === "MA");
          expect(nrpyWith?.lines.find((row) => row.line === "27")?.amountCents).toBe(
            nrpyWithout?.lines.find((row) => row.line === "27")?.amountCents,
          );
        },
      ),
      { numRuns: 30 },
    );
  });

  it("applies unprorated Form 1-NR/PY line 18 deduction for part-year MA residents and maps PDF fields", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      partYearStates: [
        { state: "MA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: d(50_000) },
        { state: "NH", residency: "part_year", residentDays: 182, stateSourceIncomeCents: d(50_000) },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: d(100_000),
          box2FedWithheldCents: d(15_000),
          state: "MA",
          box16StateWagesCents: d(50_000),
          box17StateWithheldCents: d(2_000),
        },
      ],
    };
    const withoutRent = calculateReturn(base);
    const withRentInput = TaxReturnInputSchema.parse({ ...base, maRentPaidCents: d(12_000) });
    const withRent = calculateReturn(withRentInput);
    const maWithout = withoutRent.stateReturns?.find((s) => s.code === "MA");
    const maWith = withRent.stateReturns?.find((s) => s.code === "MA");
    expect(maWithout?.code).toBe("MA");
    expect(maWith?.code).toBe("MA");
    if (!maWithout || !maWith) return;
    expect(maWith.taxableIncomeCents).toBe(maWithout.taxableIncomeCents - d(4_000));
    expect(maWithout.totalTaxCents - maWith.totalTaxCents).toBe(d(200));
    expect(maWith.lines.find((row) => row.line === "18a")?.amountCents).toBe(d(12_000));
    expect(maWith.lines.find((row) => row.line === "18")?.amountCents).toBe(d(4_000));

    const residency = withRentInput.partYearStates?.find((e) => e.state === "MA");
    const mapped = mapMaForm1NrPyFields(withRentInput, maWith, withRent, residency);
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.rentPaid]).toBe("12000");
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.rentalDeduction]).toBe("4000");
  });
});
