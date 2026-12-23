import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapScheduleSeFields, SCHEDULE_SE_FIELDS } from "../../src/export/index.js";
import { parseExportInput } from "../../src/export/parse-export-input.js";
import { ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (n: number) => n * 100;
const OASDI_WAGE_BASE_2025 = dollars(176_100);
const ADDITIONAL_MEDICARE_SINGLE = dollars(200_000);

function halfUp(numerator: bigint, denominator: bigint): number {
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

function scheduleSeOracle(lineTwoCents: number, socialSecurityWagesCents: number) {
  const netEarnings = lineTwoCents > 0 ? halfUp(BigInt(lineTwoCents) * 9235n, 10_000n) : 0;
  if (netEarnings < dollars(400)) return { netEarnings: 0, tax: 0, half: 0 };
  const oasdiBase = Math.min(netEarnings, Math.max(0, OASDI_WAGE_BASE_2025 - socialSecurityWagesCents));
  const tax = halfUp(BigInt(oasdiBase) * 124n, 1000n) + halfUp(BigInt(netEarnings) * 29n, 1000n);
  return { netEarnings, tax, half: halfUp(BigInt(tax), 2n) };
}

const wage = (owner: "primary" | "spouse", cents: number) => ({
  id: `w-${owner}`,
  employer: "Employer",
  owner,
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
  box3SsWagesCents: Math.min(cents, OASDI_WAGE_BASE_2025),
  box5MedicareWagesCents: cents,
});

function partnership(fields: Record<string, unknown>) {
  return { id: "k", entityName: "Partners LLP", form: "1065" as const, materialParticipation: true, ...fields };
}

describe("K-1 net earnings from self-employment on Schedule SE (IRC 1402(a))", () => {
  it("puts a general partner's box 14A, less the claimed section 179 deduction, on Schedule SE line 2 with the 92.35% factor", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [
        partnership({
          ordinaryBusinessCents: dollars(60_000),
          guaranteedPaymentsCents: dollars(40_000),
          selfEmploymentEarningsCents: dollars(100_000),
          section179Cents: dollars(5_000),
        }),
      ],
    });
    const oracle = scheduleSeOracle(dollars(95_000), 0);
    expect(result.federal.seNetEarningsCents).toBe(oracle.netEarnings);
    expect(result.federal.seTaxCents).toBe(oracle.tax);
    expect(result.federal.deductibleHalfSeTaxCents).toBe(oracle.half);
    expect(result.invariants).toEqual([]);
    expect(result.warnings.map((w) => w.code)).not.toContain("PASS_THROUGH_K1_SE_NOT_ROUTED");
  });

  it("limits a limited partner to guaranteed payments for services under IRC 1402(a)(13)", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [
        partnership({
          limitedPartner: true,
          ordinaryBusinessCents: dollars(80_000),
          guaranteedPaymentsCents: dollars(30_000),
          guaranteedPaymentsServicesCents: dollars(20_000),
          guaranteedPaymentsCapitalCents: dollars(10_000),
          selfEmploymentEarningsCents: dollars(110_000),
        }),
      ],
    });
    expect(result.federal.seTaxCents).toBe(scheduleSeOracle(dollars(20_000), 0).tax);
    expect(result.warnings.map((w) => w.code)).toContain("PASS_THROUGH_K1_SE_LIMITED_PARTNER");
  });

  it("never puts S corporation or trust K-1 income on Schedule SE", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [
        { id: "s", entityName: "Shop Inc", form: "1120S", materialParticipation: true, ordinaryBusinessCents: dollars(90_000) },
        {
          id: "t",
          entityName: "Family Trust",
          form: "1041",
          ordinaryBusinessCents: dollars(5_000),
          selfEmploymentEarningsCents: dollars(5_000),
        },
      ],
    });
    expect(result.federal.seTaxCents).toBe(0);
    expect(result.warnings.map((w) => w.code)).toContain("PASS_THROUGH_K1_SE_NOT_PARTNERSHIP");
  });

  it("shares the OASDI wage base with the owner's W-2 wages and adds Additional Medicare Tax on the excess", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [wage("primary", dollars(150_000))],
      scheduleK1s: [partnership({ selfEmploymentEarningsCents: dollars(120_000) })],
    });
    const oracle = scheduleSeOracle(dollars(120_000), dollars(150_000));
    expect(result.federal.seTaxCents).toBe(oracle.tax);
    const excess = Math.max(0, dollars(150_000) + oracle.netEarnings - ADDITIONAL_MEDICARE_SINGLE);
    expect(result.federal.additionalMedicareTaxCents).toBe(halfUp(BigInt(excess) * 9n, 1000n));
  });

  it("figures Schedule SE separately for each spouse on a joint return", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [wage("primary", dollars(176_100))],
      scheduleK1s: [
        partnership({ id: "p", selfEmploymentEarningsCents: dollars(50_000) }),
        partnership({ id: "s", owner: "spouse", selfEmploymentEarningsCents: dollars(50_000) }),
      ],
    });
    const primary = scheduleSeOracle(dollars(50_000), dollars(176_100));
    const spouse = scheduleSeOracle(dollars(50_000), 0);
    expect(result.federal.seTaxCents).toBe(primary.tax + spouse.tax);
    expect(result.federal.deductibleHalfSeTaxCents).toBe(primary.half + spouse.half);
  });

  it("does not let the K-1's share of half the SE tax create a Schedule C QBI loss", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [partnership({ selfEmploymentEarningsCents: dollars(80_000), guaranteedPaymentsCents: dollars(80_000) })],
    });
    expect(result.federal.deductibleHalfSeTaxCents).toBeGreaterThan(0);
    expect(result.federal.qbiLossCarryforwardOutCents).toBe(0);
  });

  it("uses box 4c when a K-1 reports guaranteed payments but leaves box 14A blank, and leaves box 1 alone", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [partnership({ ordinaryBusinessCents: dollars(30_000), guaranteedPaymentsCents: dollars(12_000) })],
    });
    expect(result.federal.seTaxCents).toBe(scheduleSeOracle(dollars(12_000), 0).tax);
    expect(result.warnings.map((w) => w.code)).toContain("PASS_THROUGH_K1_SE_DERIVED");
    const boxOneOnly = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [partnership({ ordinaryBusinessCents: -dollars(30_000) })],
    });
    expect(boxOneOnly.federal.seTaxCents).toBe(0);
    expect(boxOneOnly.warnings.map((w) => w.code)).not.toContain("PASS_THROUGH_K1_SE_LOSS_REVIEW");
  });

  it("exports K-1 earnings on Schedule SE line 2 without a mismatch against the return", () => {
    const draft = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      scheduleCNetProfitCents: dollars(10_000),
      scheduleK1s: [partnership({ selfEmploymentEarningsCents: dollars(40_000) })],
    };
    const mapped = mapScheduleSeFields(parseExportInput(draft), calculateReturn(draft));
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBe("50,000.00");
  });

  it("rejects guaranteed payment splits that do not add up to box 4c", () => {
    expect(() =>
      ScheduleK1DetailSchema.parse(
        partnership({
          guaranteedPaymentsCents: dollars(10_000),
          guaranteedPaymentsServicesCents: dollars(6_000),
          guaranteedPaymentsCapitalCents: dollars(1),
        }),
      ),
    ).toThrow();
  });

  it("keeps a general partner's SE tax equal to the oracle on box 14A for any reported amount and section 179", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: dollars(400_000) }), fc.integer({ min: 0, max: dollars(50_000) }), (box14a, s179) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          scheduleK1s: [partnership({ selfEmploymentEarningsCents: box14a, section179Cents: s179, ordinaryBusinessCents: box14a })],
        });
        const lineTwo = box14a === 0 ? 0 : box14a - s179;
        expect(result.federal.seTaxCents).toBe(scheduleSeOracle(lineTwo, 0).tax);
      }),
      { numRuns: 40 },
    );
  });
});
