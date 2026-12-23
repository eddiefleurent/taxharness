import { describe, expect, it } from "vitest";
import { mapNyIt201Fields, NY_IT201_FIELDS } from "../../src/export/states/state-field-maps.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function nyReturn(wagesDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  const cents = wagesDollars * 100;
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: cents,
        box2FedWithheldCents: 0,
        state: "NY",
        box16StateWagesCents: cents,
        box17StateWithheldCents: 0,
      },
    ],
    ...extra,
  };
}

function line(result: ReturnType<typeof calculateReturn>, id: string): number {
  return result.state.lines.find((row) => row.line === id)?.amountCents ?? 0;
}

const net = (result: ReturnType<typeof calculateReturn>) => result.state.refundCents - result.state.amountOwedCents;

const renter = (rentPaidCents: number, flags: Record<string, boolean> = {}) => ({
  tenure: "renter" as const,
  rentPaidCents,
  monthsRentPaid: 12,
  ...flags,
});

describe("NY IT-214 real property tax credit", () => {
  it("pays the Table A amount for a household with a member 65 or older (rent $6,000 with heat, gas, electricity and furnishings)", () => {
    const heated = { rentIncludesHeat: true, rentIncludesGas: true, rentIncludesElectricity: true, rentIncludesFurnishings: true };
    const result = calculateReturn(
      nyReturn(12_368, { nyRealPropertyTaxCredit: { ...renter(600_000, heated), householdMember65OrOlder: true } }),
    );
    expect(line(result, "67")).toBe(20_000);
  });

  it("pays the Table B amounts under 65 and nothing above $18,000 of income", () => {
    const rows: readonly (readonly [number, number])[] = [
      [2_000, 7_500],
      [5_500, 7_000],
      [12_000, 6_000],
      [17_000, 5_000],
    ];
    runProperty({
      name: "NY_IT214_TABLE_B",
      runs: 20,
      baseSeed: 0x1214_2025,
      generate: (rng) => ({ row: rng.pick(rows), cap: rng.int(0, 1) }),
      check: ({ row }) => {
        const result = calculateReturn(nyReturn(row[0], { nyRealPropertyTaxCredit: renter(540_000) }));
        expect(line(result, "67")).toBe(row[1]);
      },
    });
    expect(line(calculateReturn(nyReturn(19_000, { nyRealPropertyTaxCredit: renter(540_000) })), "67")).toBe(0);
  });

  it("denies the credit when average monthly adjusted rent exceeds $450, the residence is occupied under six months, or property exceeds $85,000", () => {
    const credit = (claim: object) => line(calculateReturn(nyReturn(9_000, { nyRealPropertyTaxCredit: claim as never })), "67");
    const base = renter(480_000);
    expect(credit(base)).toBe(7_000);
    expect(credit(renter(600_000))).toBe(0);
    expect(credit({ ...base, occupiedSixMonthsOrMore: false })).toBe(0);
    expect(credit({ ...base, ownedRealPropertyOver85k: true })).toBe(0);
    expect(credit({ ...base, residenceExemptFromRealPropertyTax: true })).toBe(0);
  });

  it("raises refunds by exactly the credit and never exceeds $375", () => {
    runProperty({
      name: "NY_IT214_REFUNDABLE_BOUND",
      runs: 30,
      baseSeed: 0x1214_2026,
      generate: (rng) => ({ wages: rng.int(0, 20_000), rent: rng.int(500, 5_400), senior: rng.bool() }),
      check: ({ wages, rent, senior }) => {
        const base = calculateReturn(nyReturn(wages));
        const claimed = calculateReturn(
          nyReturn(wages, { nyRealPropertyTaxCredit: { ...renter(rent * 100), householdMember65OrOlder: senior } }),
        );
        const credit = line(claimed, "67");
        expect(credit).toBeLessThanOrEqual(37_500);
        expect(claimed.state.refundCents - base.state.refundCents - (claimed.state.amountOwedCents - base.state.amountOwedCents)).toBe(
          credit,
        );
      },
    });
  });
});

describe("NY IT-119 STAR credit and IT-201 modifications", () => {
  it("adds the STAR credit underpayment to refundable payments", () => {
    const base = calculateReturn(nyReturn(50_000));
    const claimed = calculateReturn(nyReturn(50_000, { nyStarCreditCents: 45_600 }));
    expect(line(claimed, "71")).toBe(45_600);
    expect(line(claimed, "69")).toBe(0);
    expect(net(claimed) - net(base)).toBe(45_600);
  });

  it("exports IT-214 line 67 and IT-119 line 71 to the IT-201 PDF so printed payment lines add up to line 76", () => {
    const heated = { rentIncludesHeat: true, rentIncludesGas: true, rentIncludesElectricity: true, rentIncludesFurnishings: true };
    const input = nyReturn(12_368, {
      nyStarCreditCents: 45_600,
      nyRealPropertyTaxCredit: { ...renter(600_000, heated), householdMember65OrOlder: true },
    });
    const result = calculateReturn(input);
    expect(line(result, "67")).toBe(20_000);
    expect(line(result, "71")).toBe(45_600);
    const mapped = mapNyIt201Fields(input, result.state, result);
    expect(mapped.text[NY_IT201_FIELDS.realPropertyTaxCredit]).toBe("200");
    expect(mapped.text[NY_IT201_FIELDS.otherRefundableCredits]).toBe("456");
    const printed = (field: string) => Number(mapped.text[field] ?? "0");
    const printedPayments =
      printed(NY_IT201_FIELDS.esccCredit) +
      printed(NY_IT201_FIELDS.cdccCredit) +
      printed(NY_IT201_FIELDS.nyEic) +
      printed(NY_IT201_FIELDS.realPropertyTaxCredit) +
      printed(NY_IT201_FIELDS.tuitionCredit) +
      printed(NY_IT201_FIELDS.otherRefundableCredits) +
      printed(NY_IT201_FIELDS.withholding) +
      printed(NY_IT201_FIELDS.estimatedPayments);
    expect(printedPayments).toBe(printed(NY_IT201_FIELDS.totalPayments));
    expect(mapped.warnings.some((warning) => warning.includes("NY_CREDIT_LINES_NOT_EXPORTED"))).toBe(false);
    expect(mapped.warnings.some((warning) => warning.includes("NY_LOCAL_LINES_NOT_EXPORTED"))).toBe(false);
  });

  it("moves NY AGI up by pretax-benefit additions and down by alimony subtractions", () => {
    runProperty({
      name: "NY_ADDITIONS_AND_ALIMONY",
      runs: 30,
      baseSeed: 0x1119_2025,
      generate: (rng) => ({ wages: rng.int(20_000, 150_000), add: rng.int(0, 5_000), sub: rng.int(0, 5_000) }),
      check: ({ wages, add, sub }) => {
        const base = calculateReturn(nyReturn(wages));
        const adjusted = calculateReturn(
          nyReturn(wages, { nyPretaxBenefitsAdditionCents: add * 100, nyAlimonyPaidSubtractionCents: sub * 100 }),
        );
        expect(line(adjusted, "33") - line(base, "33")).toBe((add - sub) * 100);
        expect(line(adjusted, "24") - line(base, "24")).toBe(add * 100);
        expect(line(adjusted, "32") - line(base, "32")).toBe(sub * 100);
      },
    });
  });
});
