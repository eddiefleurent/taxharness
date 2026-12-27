import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Extra = Partial<TaxReturnInputDraft>;

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const cents = (dollars: number) => Math.round(dollars * 100);
const halfUp = (value: number) => Math.floor(value + 0.5 + 1e-9);

function draft(taxYear: TaxYear, wagesDollars: number, extra: Extra = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "CT",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function line(state: { lines: readonly { line: string; amountCents: number }[] } | undefined, id: string): number {
  return (state?.lines.find((row) => row.line === id)?.amountCents ?? 0) / 100;
}

const refund = (dollars: number): Extra => ({
  form1099Gs: [{ id: "g", box2StateLocalRefundCents: cents(dollars) }],
  priorYearItemizedDeductions: true,
  priorYearSaltPaidCents: cents(4_000),
  priorYearSaltCapCents: cents(10_000),
  priorYearItemizedExcessOverStandardCents: cents(9_000),
});

describe("Schedule 1 line 42: a state refund in federal income is subtracted", () => {
  it("keeps Connecticut AGI at $80,000 with or without the refund, for residents and nonresidents", () => {
    runProperty({
      name: "CT_REFUND_SUBTRACTION",
      runs: 30,
      baseSeed: 0x1040_c042,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(40_000, 150_000), refunded: rng.int(1, 4_000) }),
      check: ({ taxYear, wages, refunded }) => {
        for (const [pay, amount] of [
          [80_000, 2_000],
          [wages, refunded],
        ] as const) {
          const plain = calculateReturn(draft(taxYear, pay));
          const result = calculateReturn(draft(taxYear, pay, refund(amount)));
          expect(result.federal.agiCents).toBe(cents(pay + amount));
          expect(line(result.state, "42")).toBe(amount);
          expect(line(result.state, "1")).toBe(pay);
          expect(result.state.totalTaxCents).toBe(plain.state.totalTaxCents);
          const partYearStates: Extra = {
            partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: cents(pay / 2) }],
          };
          expect(calculateReturn(draft(taxYear, pay, { ...refund(amount), ...partYearStates })).stateReturns?.[0]?.totalTaxCents).toBe(
            calculateReturn(draft(taxYear, pay, partYearStates)).stateReturns?.[0]?.totalTaxCents,
          );
        }
      },
    });
  });
});

describe("Schedule CT-EITC line 9 for 2022: 30.5% of the federal credit", () => {
  it("gives $1,139 on the $3,733 federal maximum for one child", () => {
    const result = calculateReturn(
      draft(2022, 16_000, {
        filingStatus: "hoh",
        primaryAge: 35,
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [
            {
              age: 6,
              qualifyingChildUnder17: true,
              meetsCitizenshipRequirement: true,
              tin: "work_ssn",
              eicDetails: { qualifyingForEic: true, birthYear: 2016, monthsInUs: 12 },
            },
          ],
        },
      }),
    );
    expect(result.federal.earnedIncomeCreditCents).toBe(cents(3_733));
    expect(line(result.state, "20a")).toBe(1_139);
  });
});

describe("Social Security Benefit Adjustment Worksheet: line C is the lesser of benefits and income over the base", () => {
  const couple = (taxYear: TaxYear, wages: number, benefits: number): TaxReturnInputDraft =>
    draft(taxYear, wages, {
      filingStatus: "mfj",
      primaryAge: 70,
      spouseAge: 70,
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: cents(benefits) }],
    });

  it("leaves $16,000 taxable for a couple with $51,000 of wages and $90,000 of benefits", () => {
    const result = calculateReturn(couple(2025, 51_000, 90_000));
    expect(result.federal.agiCents).toBe(cents(101_200));
    expect(line(result.state, "1s")).toBe(34_200);
    expect(line(result.state, "1")).toBe(67_000);
  });

  it("follows the worksheet above the $100,000 limit in every year", () => {
    runProperty({
      name: "CT_SOCIAL_SECURITY_WORKSHEET",
      runs: 50,
      baseSeed: 0x1040_c041,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(51_000, 180_000), benefits: rng.int(50_000, 95_000) }),
      check: ({ taxYear, wages, benefits }) => {
        const result = calculateReturn(couple(taxYear, wages, benefits));
        const federalTaxable = (result.federal.socialSecurityTaxableCents ?? 0) / 100;
        if (wages + federalTaxable < 100_000) return;
        const provisional = wages + halfUp(benefits / 2);
        const lineC = Math.min(benefits, provisional - 32_000);
        const lineF = Math.max(0, federalTaxable - halfUp(lineC / 4));
        expect(line(result.state, "1s")).toBe(lineF);
      },
    });
  });

  it("uses all provisional income when spouses who lived together file separately", () => {
    const result = calculateReturn(
      draft(2025, 60_000, {
        filingStatus: "mfs",
        primaryAge: 70,
        mfsLivedApartAllYear: false,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: cents(40_000) }],
      }),
    );
    expect(result.federal.agiCents).toBe(cents(94_000));
    expect(line(result.state, "1s")).toBe(34_000 - 10_000);
  });
});

describe("Schedule 3: tax on a car counts toward the property tax credit", () => {
  it("credits home and car tax together, up to $300", () => {
    runProperty({
      name: "CT_PROPERTY_CREDIT_WITH_CAR",
      runs: 30,
      baseSeed: 0x1040_c068,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), home: rng.int(0, 250), car: rng.int(1, 400) }),
      check: ({ taxYear, home, car }) => {
        const result = calculateReturn(
          draft(taxYear, 48_000, { scheduleA: { realEstateTaxesCents: cents(home), personalPropertyTaxesCents: cents(car) } }),
        );
        expect(line(result.state, "11")).toBe(Math.min(300, home + car));
      },
    });
  });
});

describe("Form CT-1040NR/PY line 9: the income ratio has four decimal places", () => {
  it("taxes $30,000 of $90,000 at 0.3333", () => {
    runProperty({
      name: "CT_NRPY_LINE_9",
      runs: 40,
      baseSeed: 0x1040_c009,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(60_000, 900_000), room: rng.next() }),
      check: ({ taxYear, wages, room }) => {
        for (const [total, source] of [
          [90_000, 30_000],
          [wages, Math.floor(wages * room)],
        ] as const) {
          const row = calculateReturn(
            draft(taxYear, total, { partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: cents(source) }] }),
          ).stateReturns?.[0];
          const fourPlaces = Math.floor((source * 20_000 + total) / (2 * total));
          expect(line(row, "Tax")).toBe(Math.floor((line(row, "Full") * fourPlaces * 2 + 10_000) / 20_000));
        }
      },
    });
  });
});

describe("Schedule 2 line 55: the credit limit leaves out the Connecticut alternative minimum tax", () => {
  it("caps the credit at income tax even when alternative minimum tax is due", () => {
    const base = draft(2025, 180_000, { isoBargainElementCents: cents(400_000) });
    const alone = calculateReturn(base);
    const amt = line(alone.state, "CT-6251");
    expect(amt).toBeGreaterThan(0);
    const row = calculateReturn({
      ...base,
      partYearStates: [
        {
          state: "CT",
          residency: "full_year",
          otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: cents(180_000), actualOtherStateTaxPaidCents: cents(90_000) }],
        },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: cents(180_000) },
      ],
    }).stateReturns?.find((state) => state.code === "CT");
    expect((row?.otherStateTaxCreditCents ?? 0) / 100).toBe(alone.state.totalTaxCents / 100 - amt);
    expect(row?.totalTaxCents).toBe(cents(amt));
  });
});
