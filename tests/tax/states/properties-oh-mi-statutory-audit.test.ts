import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;

const share = (cents: number, numerator: number, denominator: number): number =>
  Number((BigInt(cents) * BigInt(numerator) * 2n + BigInt(denominator)) / (2n * BigInt(denominator)));

const wage = (state: string, dollars: number, owner: "primary" | "spouse" = "primary", id: string = owner) => ({
  id: `w-${id}`,
  owner,
  employer: "Synthetic Employer",
  state,
  box1WagesCents: dollars * 100,
  box2FedWithheldCents: 0,
});

const refund = (id: string, state: string, dollars: number) => ({ id, state, box2StateLocalRefundCents: dollars * 100 });

const refundWorksheet = {
  itemizedDeductions: true,
  saltPaidCents: 900_000,
  saltCapCents: 1_000_000,
  itemizedExcessOverStandardCents: 800_000,
};

function draft(state: "OH" | "MI", taxYear: TaxYear, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return { taxYear, filingStatus: "single", state, roundingMode: "cents", ...extra };
}

function stateOf(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  return {
    result,
    row: result.stateReturns?.[0] ?? result.state,
    residentCreditCents: result.stateReturns?.[0]?.otherStateTaxCreditCents ?? 0,
  };
}

const ohioCouple = (year: TaxYear, primary: number, spouse: number) =>
  stateOf(draft("OH", year, { filingStatus: "mfj", w2s: [wage("OH", primary), wage("OH", spouse, "spouse")] })).row.totalTaxCents;

describe("Ohio statutory audit", () => {
  it("joint filing credit is $650 for an $800,000 couple in 2022 through 2024", () => {
    for (const year of [2022, 2023, 2024] as const) {
      expect(ohioCouple(year, 799_600, 400) - ohioCouple(year, 500_000, 300_000)).toBe(65_000);
    }
    expect(ohioCouple(2025, 799_600, 400)).toBe(ohioCouple(2025, 500_000, 300_000));
  });

  it("property: the joint filing credit has no income ceiling before 2025, then $750,000 and $500,000", () => {
    runProperty({
      name: "OH_JOINT_FILING_CREDIT_CEILING",
      runs: 40,
      baseSeed: 0x4f48_0601,
      generate: (rng) => ({ year: rng.pick(YEARS), total: rng.int(90_000, 1_500_000) }),
      check: ({ year, total }) => {
        const withoutCredit = ohioCouple(year, total - 400, 400);
        const ceiling = year === 2025 ? 750_000 : year === 2026 ? 500_000 : Number.POSITIVE_INFINITY;
        const credit = total < ceiling ? Math.min(65_000, share(withoutCredit, 5, 100)) : 0;
        expect(ohioCouple(year, total - 20_000, 20_000)).toBe(withoutCredit - credit);
      },
    });
  });

  it("property: every state's taxable refund is deducted from Ohio income", () => {
    runProperty({
      name: "OH_REFUND_DEDUCTION_ALL_STATES",
      runs: 30,
      baseSeed: 0x4f48_0602,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(20_000, 300_000), ohio: rng.int(1, 3_000), other: rng.int(0, 3_000) }),
      check: ({ year, wages, ohio, other }) => {
        const plain = stateOf(draft("OH", year, { w2s: [wage("OH", wages)] })).row;
        const { result, row } = stateOf(
          draft("OH", year, {
            w2s: [wage("OH", wages)],
            form1099Gs: [refund("oh", "OH", ohio), refund("ny", "NY", other)],
            priorYearStateRefundWorksheet: refundWorksheet,
          }),
        );
        expect(result.federal.agiCents).toBe((wages + ohio + other) * 100);
        expect(row.taxableIncomeCents).toBe(plain.taxableIncomeCents);
        expect(row.totalTaxCents).toBe(plain.totalTaxCents);
      },
    });
  });

  it("property: Schedule IT BUS Line 6 farm profit earns the business income deduction and the 3% excess rate", () => {
    runProperty({
      name: "OH_FARM_BUSINESS_INCOME_DEDUCTION",
      runs: 30,
      baseSeed: 0x4f48_0603,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(110_000, 200_000), farm: rng.int(1_000, 600_000) }),
      check: ({ year, wages, farm }) => {
        const { result, row } = stateOf(
          draft("OH", year, { w2s: [wage("OH", wages)], scheduleF: { raisedProductsSalesCents: farm * 100 } }),
        );
        const agi = result.federal.agiCents;
        const exemption = (year === 2025 && agi >= 75_000_000) || (year === 2026 && agi >= 50_000_000) ? 0 : 190_000;
        const taxable = agi - Math.min(farm, 250_000) * 100 - exemption;
        expect(row.taxableIncomeCents).toBe(taxable);
        const businessPart = Math.max(0, farm - 250_000) * 100;
        const wageOnly = stateOf(draft("OH", year, { w2s: [{ ...wage("OH", 0), box1WagesCents: taxable - businessPart + 190_000 }] })).row;
        expect(row.totalTaxCents).toBe(wageOnly.totalTaxCents + share(businessPart, 3, 100));
      },
    });
  });

  it("resident credit ratio divides by Ohio adjusted gross income after the business income deduction", () => {
    const { result, row, residentCreditCents } = stateOf(
      draft("OH", 2025, {
        w2s: [wage("OH", 60_000), { ...wage("CA", 40_000, "primary", "ca"), box16StateWagesCents: 4_000_000 }],
        scheduleCNetProfitCents: 10_000_000,
        partYearStates: [
          { state: "OH", residency: "full_year" },
          {
            state: "CA",
            residency: "nonresident",
            stateSourceIncomeCents: 4_000_000,
            doubleTaxedIncomeCents: 4_000_000,
            actualOtherStateTaxPaidCents: 900_000,
          },
        ],
      }),
    );
    const ohioAgi = result.federal.agiCents - 10_000_000;
    const beforeCredit = row.totalTaxCents + residentCreditCents;
    const tenThousandths = share(4_000_000, 10_000, ohioAgi);
    expect(residentCreditCents).toBe(share(beforeCredit, tenThousandths, 10_000));
  });
});

const MI_RATE = { 2022: 425, 2023: 405, 2024: 425, 2025: 425, 2026: 425 } as const;
const MI_EXEMPTION = { 2022: 5_000, 2023: 5_400, 2024: 5_600, 2025: 5_800, 2026: 5_900 } as const;
const MI_BLIND = { 2022: 2_900, 2023: 3_100, 2024: 3_300, 2025: 3_400, 2026: 3_500 } as const;
const MI_INVESTMENT_CAP = { 2022: 12_697, 2023: 13_712, 2024: 14_274, 2025: 14_688, 2026: 14_688 } as const;
const miTax = (year: TaxYear, dollars: number): number => share(Math.max(0, dollars) * 100, MI_RATE[year], 10_000);

describe("Michigan statutory audit", () => {
  it("MI-1040 Line 9e gives a claimable filer $1,500 instead of the personal exemption", () => {
    const { row } = stateOf(draft("MI", 2025, { primaryClaimable: true, w2s: [wage("MI", 20_000)] }));
    expect(row.taxableIncomeCents).toBe(1_850_000);
    expect(row.totalTaxCents).toBe(78_625);
  });

  it("property: claimable filers each swap the personal exemption for $1,500 and blindness adds its own exemption", () => {
    runProperty({
      name: "MI_LINE_9E_DEPENDENT_FILER",
      runs: 40,
      baseSeed: 0x4d49_0601,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        wages: rng.int(15_000, 90_000),
        joint: rng.bool(),
        primary: rng.bool(),
        spouse: rng.bool(),
        blind: rng.bool(),
      }),
      check: ({ year, wages, joint, primary, spouse, blind }) => {
        const { row } = stateOf(
          draft("MI", year, {
            filingStatus: joint ? "mfj" : "single",
            primaryClaimable: primary,
            primaryBlind: blind,
            ...(joint ? { spouseClaimable: spouse } : {}),
            w2s: [wage("MI", wages)],
          }),
        );
        const personal = (claimed: boolean) => (claimed ? 1_500 : MI_EXEMPTION[year]);
        const allowance = personal(primary) + (joint ? personal(spouse) : 0) + (blind ? MI_BLIND[year] : 0);
        expect(row.totalTaxCents).toBe(miTax(year, wages - allowance));
      },
    });
  });

  it("property: Schedule 1 Line 16 subtracts Michigan refunds only", () => {
    runProperty({
      name: "MI_LINE16_OWN_REFUND_ONLY",
      runs: 30,
      baseSeed: 0x4d49_0602,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(20_000, 200_000), own: rng.int(1, 3_000), other: rng.int(0, 3_000) }),
      check: ({ year, wages, own, other }) => {
        const { row } = stateOf(
          draft("MI", year, {
            w2s: [wage("MI", wages)],
            form1099Gs: [refund("mi", "MI", own), refund("ny", "NY", other)],
            priorYearStateRefundWorksheet: refundWorksheet,
          }),
        );
        expect(row.totalTaxCents).toBe(miTax(year, wages + other - MI_EXEMPTION[year]));
      },
    });
  });

  it("property: the Tier 3 standard deduction keeps the blind special exemption whole", () => {
    runProperty({
      name: "MI_TIER3_WORKSHEET2_PERSONAL_EXEMPTION_ONLY",
      runs: 24,
      baseSeed: 0x4d49_0603,
      generate: (rng) => ({ wages: rng.int(30_000, 120_000), age: rng.int(67, 72), blind: rng.bool() }),
      check: ({ wages, age, blind }) => {
        const { row } = stateOf(draft("MI", 2025, { primaryAge: age, primaryBlind: blind, w2s: [wage("MI", wages)] }));
        const standard = 20_000 - 5_800;
        expect(row.totalTaxCents).toBe(miTax(2025, wages - standard - 5_800 - (blind ? 3_400 : 0)));
      },
    });
  });

  it("property: filers born before 1946 deduct capped investment income after their retirement deduction", () => {
    runProperty({
      name: "MI_PRE_1946_INVESTMENT_INCOME",
      runs: 50,
      baseSeed: 0x4d49_0604,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        joint: rng.bool(),
        wages: rng.int(30_000, 90_000),
        interest: rng.pick([0, rng.int(1, 40_000)]),
        treasury: rng.pick([0, 2_500, 12_000]),
        pension: rng.pick([0, 4_000, 9_000, 20_000]),
      }),
      check: ({ year, joint, wages, interest, treasury, pension }) => {
        const age = year - 1943;
        const { row } = stateOf(
          draft("MI", year, {
            filingStatus: joint ? "mfj" : "single",
            primaryAge: age,
            ...(joint ? { spouseAge: age } : {}),
            w2s: [wage("MI", wages)],
            form1099Ints: [
              { id: "i", payer: "Synthetic Bank", box1InterestCents: interest * 100, box3UsTreasuryInterestCents: treasury * 100 },
            ],
            ...(pension > 0
              ? {
                  form1099Rs: [
                    {
                      id: "r",
                      payer: "Synthetic Pension",
                      owner: "primary" as const,
                      box1GrossDistributionCents: pension * 100,
                      box2aTaxableAmountCents: pension * 100,
                      box7DistributionCode: "7",
                    },
                  ],
                }
              : {}),
          }),
        );
        const filers = joint ? 2 : 1;
        const investment = Math.min(interest, Math.max(0, MI_INVESTMENT_CAP[year] * filers - pension));
        expect(row.totalTaxCents).toBe(miTax(year, wages + interest - investment - MI_EXEMPTION[year] * filers));
        const has2026CapWarning = row.warnings.some((w) => w.code === "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");
        expect(has2026CapWarning).toBe(year === 2026 && investment > 0);
      },
    });
  });

  it("property: MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE does not fire for post-1945 filers", () => {
    runProperty({
      name: "MI_POST_1945_NO_2026_INVESTMENT_CAP_WARNING",
      runs: 20,
      baseSeed: 0x4d49_0605,
      generate: (rng) => ({
        birthYear: rng.int(1946, 1985),
        joint: rng.bool(),
        wages: rng.int(30_000, 90_000),
        interest: rng.int(1_000, 30_000),
      }),
      check: ({ birthYear, joint, wages, interest }) => {
        const age = 2026 - birthYear;
        const { row } = stateOf(
          draft("MI", 2026, {
            filingStatus: joint ? "mfj" : "single",
            primaryAge: age,
            ...(joint ? { spouseAge: age } : {}),
            w2s: [wage("MI", wages)],
            form1099Ints: [{ id: "i", payer: "Synthetic Bank", box1InterestCents: interest * 100 }],
          }),
        );
        expect(row.warnings.some((w) => w.code === "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE")).toBe(false);
      },
    });
  });
});
