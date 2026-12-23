import { describe, expect, it } from "vitest";
import { CA_540_FIELDS, CA_540NR_FIELDS, mapCa540Fields, mapCa540NrFields } from "../../src/export/states/state-field-maps.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateCaAmt } from "../../src/tax/states/jurisdictions/ca-amt.js";
import { applyCaUseTaxSettlement } from "../../src/tax/states/jurisdictions/ca-payments.js";
import type { StateReturnResult } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

type Status = "single" | "mfj" | "mfs";

function caReturn(status: Status, wagesDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  const cents = wagesDollars * 100;
  return {
    taxYear: 2025,
    filingStatus: status,
    state: "CA",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: cents,
        box2FedWithheldCents: 0,
        state: "CA",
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

describe("California Schedule P alternative minimum tax", () => {
  it("charges no AMT without preferences and never lowers tax as the ISO bargain element grows", () => {
    runProperty({
      name: "CA_AMT_ISO_MONOTONE",
      runs: 30,
      baseSeed: 0xca_a1_2025,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj"] as const),
        wages: rng.int(60_000, 400_000),
        small: rng.int(0, 150_000),
        extra: rng.int(0, 150_000),
      }),
      check: ({ status, wages, small, extra }) => {
        const base = calculateReturn(caReturn(status, wages));
        expect(line(base, "61")).toBe(0);
        const low = calculateReturn(caReturn(status, wages, { isoBargainElementCents: small * 100 }));
        const high = calculateReturn(caReturn(status, wages, { isoBargainElementCents: (small + extra) * 100 }));
        expect(line(high, "61")).toBeGreaterThanOrEqual(line(low, "61"));
        expect(high.state.totalTaxCents).toBeGreaterThanOrEqual(low.state.totalTaxCents);
      },
    });
  });

  it("never charges AMT in excess of 7% of income after the exemption, and AMT is zero when the ISO element is small relative to regular tax", () => {
    runProperty({
      name: "CA_AMT_BOUNDS",
      runs: 40,
      baseSeed: 0xca_a2_2025,
      generate: (rng) => ({ status: rng.pick(["single", "mfj"] as const), wages: rng.int(80_000, 500_000), iso: rng.int(0, 1_300_000) }),
      check: ({ status, wages, iso }) => {
        const result = calculateReturn(caReturn(status, wages, { isoBargainElementCents: iso * 100 }));
        const amti = line(result, "19") + line(result, "18") + iso * 100;
        expect(line(result, "61")).toBeGreaterThanOrEqual(0);
        if (line(result, "61") > 0) expect(line(result, "61") + line(result, "31")).toBeLessThanOrEqual(Math.round(amti * 0.07) + 100);
        if (iso <= 1_000) expect(line(result, "61")).toBe(0);
      },
    });
  });

  it("enforces the Schedule P Part III credit floor on Form 540 and Form 540NR so total tax before surtax and early tax never drops below TMT", () => {
    const mfj = calculateReturn(caReturn("mfj", 200_000, { isoBargainElementCents: 25_000_000 }));
    expect([line(mfj, "32"), line(mfj, "40"), mfj.state.totalTaxCents, mfj.invariants.length]).toEqual([0, 0, 2_284_300, 0]);
    runProperty({
      name: "CA_AMT_TMT_CREDIT_FLOOR",
      runs: 30,
      baseSeed: 0xca_a9_2025,
      generate: (rng) => ({ s: rng.pick(["single", "mfj"] as const), w: rng.int(100_000, 400_000), i: rng.int(100_000, 500_000) }),
      check: ({ s, w, i }) => {
        const r = calculateReturn(caReturn(s, w, { isoBargainElementCents: i * 100 }));
        const amt = line(r, "61");
        if (amt > 0) expect(r.state.totalTaxCents - line(r, "62") - line(r, "63")).toBeGreaterThanOrEqual(line(r, "31") + amt);
      },
    });
  });

  it("reproduces the published single-filer worked case with a fully phased-out exemption ($39,192 AMT on $300,000 wages plus $600,000 ISO)", () => {
    const result = calculateReturn(caReturn("single", 300_000, { isoBargainElementCents: 60_000_000 }));
    const amti = line(result, "19") + line(result, "18") + 60_000_000;
    expect(amti).toBeGreaterThanOrEqual(71_880_400);
    expect(line(result, "61")).toBe(3_919_200);
    expect(line(result, "31")).toBe(2_380_800);
  });

  it("adds the MFS separate-filer adjustment to AMTI before the 7% tentative tax on worked Schedule P cases", () => {
    const mfsAmt = (amtiDollars: number) =>
      calculateCaAmt(
        {
          filingStatus: "mfs",
          taxableIncomeCents: amtiDollars * 100,
          deductionCents: 0,
          itemized: false,
          medicalCents: 0,
          federalAgiCents: 0,
          propertyTaxesCents: 0,
          isoBargainElementCents: 0,
          regularTaxBeforeCreditsCents: 0,
        },
        makeLineMath("wholeDollar"),
      );
    for (const [amti, adjustment, exemption, tentative] of [
      [400_000, 0, 1_979_700, 2_661_400],
      [479_188, 0, 0, 3_354_300],
      [519_188, 1_000_000, 0, 3_704_300],
      [726_508, 6_183_000, 0, 5_518_400],
      [800_000, 6_183_000, 0, 6_032_800],
      [1_000_000, 6_183_000, 0, 7_432_800],
    ] as const) {
      const worked = mfsAmt(amti);
      expect(worked.amtiCents).toBe(amti * 100);
      expect(worked.separateFilerAdjustmentCents).toBe(adjustment);
      expect(worked.exemptionCents).toBe(exemption);
      expect(worked.tentativeMinimumTaxCents).toBe(tentative);
      expect(worked.amtCents).toBe(tentative);
    }
    runProperty({
      name: "CA_AMT_MFS_SEPARATE_FILER_BOUNDARY",
      runs: 30,
      baseSeed: 0xca_a7_2025,
      generate: (rng) => ({ amti: rng.int(200_000, 900_000), extra: rng.int(0, 100_000) }),
      check: ({ amti, extra }) => {
        const low = mfsAmt(amti);
        const high = mfsAmt(sumSafeCents([amti * 100, extra * 100]) / 100);
        expect(sumSafeCents([high.separateFilerAdjustmentCents, -low.separateFilerAdjustmentCents])).toBeGreaterThanOrEqual(0);
        expect(sumSafeCents([high.tentativeMinimumTaxCents, -low.tentativeMinimumTaxCents])).toBeGreaterThanOrEqual(0);
        expect(low.separateFilerAdjustmentCents).toBeLessThanOrEqual(6_183_000);
        expect(high.separateFilerAdjustmentCents).toBeLessThanOrEqual(6_183_000);
        if (amti <= 479_188) expect(low.separateFilerAdjustmentCents).toBe(0);
        if (amti >= 726_508) expect(low.separateFilerAdjustmentCents).toBe(6_183_000);
      },
    });
  });

  it("calculates AMT for a 2024 return with an ISO bargain element under the FTB 2024 Schedule P bands", () => {
    const result = calculateReturn(caReturn("single", 120_000, { taxYear: 2024, isoBargainElementCents: 50_000_000 }));
    expect(line(result, "61")).toBe(3_485_000);
    expect(result.warnings.map((warning) => warning.code)).not.toContain("CA_AMT_YEAR_UNSUPPORTED");
    expect(result.invariants).toEqual([]);
  });

  it("itemized path: other taxes enter the Schedule P tax add-back, so AMT rises as other taxes rise while California taxable income falls dollar-for-dollar", () => {
    const itemized = (otherTaxesCents: number) =>
      calculateReturn(
        caReturn("single", 400_000, {
          isoBargainElementCents: 20_000_000,
          scheduleA: { realEstateTaxesCents: 2_000_000, otherTaxesCents },
        }),
      );
    const none = itemized(0);
    const some = itemized(3_000_000);
    expect(line(none, "61")).toBe(714_400);
    expect(line(some, "61")).toBe(1_010_800);
    expect(line(some, "18") - line(none, "18")).toBe(3_000_000);
    expect(line(some, "61")).toBeGreaterThan(line(none, "61"));
    runProperty({
      name: "CA_AMT_ITEMIZED_OTHER_TAXES_MONOTONE",
      runs: 20,
      baseSeed: 0xca_a5_2025,
      generate: (rng) => ({ other: rng.int(0, 40_000), extra: rng.int(0, 20_000) }),
      check: ({ other, extra }) => {
        const low = itemized(other * 100);
        const high = itemized((other + extra) * 100);
        expect(line(high, "61")).toBeGreaterThanOrEqual(line(low, "61"));
        expect(line(high, "18") - line(low, "18")).toBe(extra * 100);
      },
    });
  });

  it("applies the 2.5% additional tax to the early-distribution amount subject to the federal 10% penalty", () => {
    runProperty({
      name: "CA_EARLY_WITHDRAWAL_TAX",
      runs: 30,
      baseSeed: 0xca_a3_2025,
      generate: (rng) => ({ distribution: rng.int(1_000, 60_000), exception: rng.bool(0.3) }),
      check: ({ distribution, exception }) => {
        const result = calculateReturn(
          caReturn("single", 90_000, {
            roundingMode: "cents",
            form1099Rs: [
              {
                id: "r",
                payer: "Plan",
                owner: "primary",
                box1GrossDistributionCents: distribution * 100,
                box2aTaxableAmountCents: distribution * 100,
                box7DistributionCode: "1",
                recipientUnderAge59Half: true,
                earlyDistributionException: exception,
              },
            ],
          }),
        );
        expect(line(result, "63")).toBe(exception ? 0 : Math.round(distribution * 100 * 0.025));
      },
    });
  });

  it("applies the 6% California rate (not 6.25%) to a SIMPLE IRA first-two-years distribution (code S)", () => {
    runProperty({
      name: "CA_SIMPLE_EARLY_6PCT",
      runs: 20,
      baseSeed: 0xca_a6_2025,
      generate: (rng) => ({ distribution: rng.int(1_000, 40_000) }),
      check: ({ distribution }) => {
        const result = calculateReturn(
          caReturn("single", 90_000, {
            roundingMode: "cents",
            form1099Rs: [
              {
                id: "r",
                payer: "Plan",
                owner: "primary",
                box1GrossDistributionCents: distribution * 100,
                box2aTaxableAmountCents: distribution * 100,
                box7DistributionCode: "S",
                recipientUnderAge59Half: true,
              },
            ],
          }),
        );
        expect(result.federal.earlyDistributionPenaltyCents).toBe(Math.round(distribution * 100 * 0.25));
        expect(line(result, "63")).toBe(Math.round(distribution * 100 * 0.06));
        expect(line(result, "63")).not.toBe(Math.round(distribution * 100 * 0.0625));
      },
    });
    const worked = calculateReturn(
      caReturn("single", 90_000, {
        form1099Rs: [
          {
            id: "r",
            payer: "Plan",
            owner: "primary",
            box1GrossDistributionCents: 2_000_000,
            box2aTaxableAmountCents: 2_000_000,
            box7DistributionCode: "S",
            recipientUnderAge59Half: true,
          },
        ],
      }),
    );
    expect(line(worked, "63")).toBe(120_000);
  });

  it("charges $25 on a $1,000 early distribution and $280 on $11,207", () => {
    for (const [dollars, expected] of [
      [1_000, 2_500],
      [11_207, 28_000],
    ] as const) {
      const result = calculateReturn(
        caReturn("mfj", 120_000, {
          form1099Rs: [
            {
              id: "r",
              payer: "Plan",
              owner: "primary",
              box1GrossDistributionCents: dollars * 100,
              box2aTaxableAmountCents: dollars * 100,
              box7DistributionCode: "1",
              recipientUnderAge59Half: true,
            },
          ],
        }),
      );
      expect(line(result, "63")).toBe(expected);
    }
  });
});

describe("California Schedule CA adjustments and use tax", () => {
  it("moves CA AGI one-for-one with Schedule CA additions and subtractions", () => {
    runProperty({
      name: "CA_SCHEDULE_CA_ADJUSTMENTS",
      runs: 30,
      baseSeed: 0xca_a4_2025,
      generate: (rng) => ({ wages: rng.int(30_000, 200_000), add: rng.int(0, 20_000), sub: rng.int(0, 20_000) }),
      check: ({ wages, add, sub }) => {
        const base = calculateReturn(caReturn("single", wages));
        const adjusted = calculateReturn(
          caReturn("single", wages, { caScheduleCaAdditionsCents: add * 100, caScheduleCaSubtractionsCents: sub * 100 }),
        );
        expect(line(adjusted, "17") - line(base, "17")).toBe((add - sub) * 100);
      },
    });
  });

  it("adds use tax to the balance without changing Form 540 line 64", () => {
    const base = calculateReturn(caReturn("single", 70_000));
    const withUseTax = calculateReturn(caReturn("single", 70_000, { caUseTaxCents: 12_300 }));
    expect(line(withUseTax, "64")).toBe(line(base, "64"));
    expect(line(withUseTax, "91")).toBe(12_300);
    expect(withUseTax.state.amountOwedCents - base.state.amountOwedCents + (base.state.refundCents - withUseTax.state.refundCents)).toBe(
      12_300,
    );
  });

  it("keeps use tax out of totalTaxCents and exported line 64 while the balance still reflects it", () => {
    runProperty({
      name: "CA_USE_TAX_OUT_OF_TOTAL_TAX",
      runs: 30,
      baseSeed: 0xca_a8_2025,
      generate: (rng) => ({ wages: rng.int(40_000, 180_000), useTax: rng.int(1, 5_000), withholding: rng.int(0, 8_000) }),
      check: ({ wages, useTax, withholding }) => {
        const w2s = [
          {
            id: "w",
            owner: "primary" as const,
            employer: "Synthetic Employer",
            box1WagesCents: wages * 100,
            box2FedWithheldCents: 0,
            state: "CA",
            box16StateWagesCents: wages * 100,
            box17StateWithheldCents: withholding * 100,
          },
        ];
        const base = calculateReturn(caReturn("single", wages, { w2s }));
        const withUseTaxInput = caReturn("single", wages, { w2s, caUseTaxCents: useTax * 100 });
        const withUseTax = calculateReturn(withUseTaxInput);
        expect(withUseTax.state.totalTaxCents).toBe(base.state.totalTaxCents);
        expect(line(withUseTax, "64")).toBe(base.state.totalTaxCents);
        expect(withUseTax.state.paymentsAdjustmentCents).toBe(-useTax * 100);
        const balance = (r: ReturnType<typeof calculateReturn>) => sumSafeCents([r.state.refundCents, -r.state.amountOwedCents]);
        expect(balance(withUseTax)).toBe(sumSafeCents([balance(base), -(useTax * 100)]));
        const mapped = mapCa540Fields(withUseTaxInput, withUseTax.state, withUseTax);
        expect(mapped.text[CA_540_FIELDS.totalTax]).toBe(String(Math.round(withUseTax.state.totalTaxCents / 100)));
        expect(mapped.text[CA_540_FIELDS.useTax]).toBe(String(useTax));
      },
    });
  });

  it("exports Form 540 use-tax settlement lines for the $500 tax, $100 payments, $300 use tax case and a refund reduced by use tax", () => {
    const federalResult = calculateReturn(caReturn("single", 50_000));
    const mappedFor = (grossTaxCents: number, paymentsCents: number, useTaxCents: number, isrPenaltyCents = 0) => {
      const balanceCents = sumSafeCents([paymentsCents, -grossTaxCents, -useTaxCents]);
      const s: StateReturnResult = {
        code: "CA",
        name: "California",
        status: "calculated",
        formName: "Form 540",
        taxableIncomeCents: 0,
        totalTaxCents: grossTaxCents,
        withholdingCents: paymentsCents,
        estimatedPaymentsCents: 0,
        refundCents: Math.max(0, balanceCents),
        amountOwedCents: Math.max(0, -balanceCents),
        ...(useTaxCents > 0 ? { paymentsAdjustmentCents: -useTaxCents } : {}),
        lines: [
          { line: "64", label: "California total tax", amountCents: grossTaxCents },
          ...(useTaxCents > 0 ? [{ line: "91", label: "California use tax", amountCents: useTaxCents }] : []),
          ...(isrPenaltyCents > 0 ? [{ line: "92", label: "Individual shared responsibility penalty", amountCents: isrPenaltyCents }] : []),
        ],
        warnings: [],
      };
      return mapCa540Fields(caReturn("single", 50_000), s, federalResult).text;
    };
    const owed = mappedFor(50_000, 10_000, 30_000);
    expect(owed[CA_540_FIELDS.useTax]).toBe("300");
    expect(owed[CA_540_FIELDS.paymentsBalance]).toBe("0");
    expect(owed[CA_540_FIELDS.useTaxBalance]).toBe("200");
    expect(owed[CA_540_FIELDS.paymentsAfterIsr]).toBe("0");
    expect(owed[CA_540_FIELDS.overpayment]).toBe("0");
    expect(owed[CA_540_FIELDS.taxDue]).toBe("500");
    expect(owed[CA_540_FIELDS.amountOwed]).toBe("700");
    expect(owed[CA_540_FIELDS.refund]).toBe("0");
    const noUseTax = mappedFor(50_000, 80_000, 0);
    const refundReduced = mappedFor(50_000, 80_000, 10_000);
    expect(noUseTax[CA_540_FIELDS.refund]).toBe("300");
    expect(refundReduced[CA_540_FIELDS.useTax]).toBe("100");
    expect(refundReduced[CA_540_FIELDS.paymentsBalance]).toBe("700");
    expect(refundReduced[CA_540_FIELDS.useTaxBalance]).toBe("0");
    expect(refundReduced[CA_540_FIELDS.paymentsAfterIsr]).toBe("700");
    expect(refundReduced[CA_540_FIELDS.overpayment]).toBe("200");
    expect(refundReduced[CA_540_FIELDS.taxDue]).toBe("0");
    expect(refundReduced[CA_540_FIELDS.amountOwed]).toBe("0");
    expect(refundReduced[CA_540_FIELDS.refund]).toBe("200");
    const noIsr = mappedFor(0, 10_000, 0);
    expect(noIsr[CA_540_FIELDS.isrPenalty]).toBeUndefined();
    expect(noIsr[CA_540_FIELDS.isrBalance]).toBeUndefined();
    expect(noIsr[CA_540_FIELDS.amountOwed]).toBe("0");
    const isr = mappedFor(0, 10_000, 0, 30_000);
    expect(isr[CA_540_FIELDS.isrPenalty]).toBe("300");
    expect(isr[CA_540_FIELDS.paymentsBalance]).toBe("100");
    expect(isr[CA_540_FIELDS.isrBalance]).toBe("200");
    expect(isr[CA_540_FIELDS.paymentsAfterIsr]).toBe("0");
    expect(Number(isr[CA_540_FIELDS.amountOwed]) - Number(noIsr[CA_540_FIELDS.amountOwed])).toBe(200);
    expect(isr[CA_540_FIELDS.amountOwed]).toBe("200");
  });

  it("relabels the settlement line when use tax flips a refund into an amount owed", () => {
    const settled = (refundCents: number, useTaxCents: number) =>
      applyCaUseTaxSettlement(
        {
          code: "CA",
          name: "California",
          status: "calculated",
          formName: "Form 540",
          taxableIncomeCents: 0,
          totalTaxCents: 0,
          withholdingCents: 0,
          estimatedPaymentsCents: 0,
          refundCents,
          amountOwedCents: 0,
          lines: [{ line: "115", label: "State-only refund", amountCents: refundCents }],
          warnings: [],
        } satisfies StateReturnResult,
        useTaxCents,
      );
    const crossed = settled(5_000, 10_000);
    expect(crossed.refundCents).toBe(0);
    expect(crossed.amountOwedCents).toBe(5_000);
    expect(crossed.lines[0]).toMatchObject({ line: "114", label: "State-only amount owed", amountCents: 5_000 });
    const stillRefund = settled(20_000, 5_000);
    expect(stillRefund.refundCents).toBe(15_000);
    expect(stillRefund.amountOwedCents).toBe(0);
    expect(stillRefund.lines[0]).toMatchObject({ line: "115", label: "State-only refund", amountCents: 15_000 });
    const exactlySettled = settled(10_000, 10_000);
    expect(exactlySettled.refundCents).toBe(0);
    expect(exactlySettled.amountOwedCents).toBe(0);
    expect(exactlySettled.paymentsAdjustmentCents).toBe(-10_000);
    runProperty({
      name: "CA_USE_TAX_SETTLEMENT_LABEL",
      runs: 40,
      baseSeed: 0xca_b1_2025,
      generate: (rng) => ({ refund: rng.int(0, 500), useTax: rng.int(1, 1_000) }),
      check: ({ refund, useTax }) => {
        const result = settled(refund * 100, useTax * 100);
        expect(sumSafeCents([result.refundCents, -result.amountOwedCents])).toBe(sumSafeCents([refund * 100, -(useTax * 100)]));
        expect(result.paymentsAdjustmentCents).toBe(-(useTax * 100));
        if (result.amountOwedCents > 0) {
          expect(result.refundCents).toBe(0);
          expect(result.lines[0]).toMatchObject({ line: "114", label: "State-only amount owed", amountCents: result.amountOwedCents });
        }
        if (result.refundCents > 0) {
          expect(result.amountOwedCents).toBe(0);
          expect(result.lines[0]).toMatchObject({ line: "115", label: "State-only refund", amountCents: result.refundCents });
        }
      },
    });
  });

  it("exports gross Form 540 line 64 with full refundable credits in line 78 when CalEITC and YCTC partly offset tax", () => {
    const input = caReturn("single", 20_000, {
      isoBargainElementCents: 10_000_000,
      w2s: [
        {
          id: "w",
          owner: "primary" as const,
          employer: "Synthetic Employer",
          box1WagesCents: 2_000_000,
          box2FedWithheldCents: 100_000,
          state: "CA",
          box16StateWagesCents: 2_000_000,
          box17StateWithheldCents: 50_000,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, age: 4 }],
      },
    });
    const result = calculateReturn(input);
    const s = result.state;
    const grossCents = line(result, "64");
    const refundableCents = sumSafeCents([line(result, "75"), line(result, "76")]);
    expect(grossCents).toBeGreaterThan(refundableCents);
    expect(refundableCents).toBeGreaterThan(0);
    expect(s.totalTaxCents).toBeGreaterThan(0);
    expect(s.totalTaxCents).toBeLessThan(grossCents);
    const mapped = mapCa540Fields(input, s, result);
    expect(mapped.text[CA_540_FIELDS.totalTax]).toBe(String(Math.round(grossCents / 100)));
    expect(mapped.text[CA_540_FIELDS.calEitc]).toBe(String(Math.round(line(result, "75") / 100)));
    expect(mapped.text[CA_540_FIELDS.yctc]).toBe(String(Math.round(line(result, "76") / 100)));
    expect(Number(mapped.text[CA_540_FIELDS.totalPayments]) - Number(mapped.text[CA_540_FIELDS.totalTax])).toBe(
      Number(mapped.text[CA_540_FIELDS.refund]) - Number(mapped.text[CA_540_FIELDS.amountOwed]),
    );
    expect(result.invariants).toEqual([]);
  });

  it("warns instead of silently dropping use tax on Form 540NR, which has no use-tax line", () => {
    const input = caReturn("single", 125_000, {
      caUseTaxCents: 12_300,
      partYearStates: [{ state: "CA", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const result = calculateReturn(input);
    const row = result.stateReturns?.find((entry) => entry.code === "CA");
    expect(row?.formName).toBe("Form 540NR");
    expect(row?.lines.find((entry) => entry.line === "NR USE")?.amountCents).toBe(12_300);
    const mapped = mapCa540NrFields(input, row!, result, input.partYearStates?.[0]);
    expect(mapped.warnings.some((warning) => warning.startsWith("CA_540NR_USE_TAX_NOT_ON_FORM"))).toBe(true);
    expect(mapped.warnings.some((warning) => warning.includes("$123"))).toBe(true);
    expect(Number(mapped.text[CA_540NR_FIELDS.totalPayments]) - Number(mapped.text[CA_540NR_FIELDS.totalTax])).toBe(
      Number(mapped.text[CA_540NR_FIELDS.refund]) - Number(mapped.text[CA_540NR_FIELDS.amountOwed]),
    );
    expect(
      Number(mapped.text[CA_540NR_FIELDS.refund]) -
        Number(mapped.text[CA_540NR_FIELDS.amountOwed]) -
        (Number(row?.refundCents ?? 0) - Number(row?.amountOwedCents ?? 0)) / 100,
    ).toBe(123);
    expect(result.invariants).toEqual([]);
  });

  it("charges a full-year CA nonresident $0 early-distribution tax and warns on part-year sourcing instead", () => {
    const early = [
      {
        id: "r",
        payer: "Plan",
        owner: "primary" as const,
        box1GrossDistributionCents: 1_000_000,
        box2aTaxableAmountCents: 1_000_000,
        box7DistributionCode: "1",
        recipientUnderAge59Half: true,
      },
    ];
    const nonresident = calculateReturn(
      caReturn("single", 100_000, {
        form1099Rs: early,
        partYearStates: [{ state: "CA", residency: "nonresident", apportionmentRatio: 0.5 }],
      }),
    );
    const nonresidentRow = nonresident.stateReturns?.find((entry) => entry.code === "CA");
    expect(nonresidentRow?.lines.find((entry) => entry.line === "NR EARLY")?.amountCents ?? 0).toBe(0);
    expect(nonresidentRow?.warnings.map((warning) => warning.code)).not.toContain("CA_540NR_EARLY_DISTRIBUTION_SOURCING");
    const partYear = calculateReturn(
      caReturn("single", 100_000, {
        form1099Rs: early,
        partYearStates: [{ state: "CA", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const partYearRow = partYear.stateReturns?.find((entry) => entry.code === "CA");
    const partYearEarly = partYearRow?.lines.find((entry) => entry.line === "NR EARLY")?.amountCents ?? 0;
    expect(partYearRow?.totalTaxCents).toBe(sumSafeCents([nonresidentRow?.totalTaxCents ?? 0, partYearEarly]));
    expect(partYearRow?.lines.find((entry) => entry.line === "NR EARLY")?.amountCents).toBeGreaterThan(0);
    expect(partYearRow?.warnings.map((warning) => warning.code)).toContain("CA_540NR_EARLY_DISTRIBUTION_SOURCING");
    expect(partYear.invariants).toEqual([]);
  });

  it("folds apportioned AMT, early-distribution tax, and full use tax into Form 540NR total tax instead of dropping them", () => {
    const result = calculateReturn(
      caReturn("single", 200_000, {
        isoBargainElementCents: 40_000_000,
        caUseTaxCents: 12_300,
        partYearStates: [{ state: "CA", residency: "part_year", apportionmentRatio: 0.5 }],
        form1099Rs: [
          {
            id: "r",
            payer: "Plan",
            owner: "primary",
            box1GrossDistributionCents: 2_000_000,
            box2aTaxableAmountCents: 2_000_000,
            box7DistributionCode: "1",
            recipientUnderAge59Half: true,
          },
        ],
      }),
    );
    const row = result.stateReturns?.find((entry) => entry.code === "CA");
    expect(row?.formName).toBe("Form 540NR");
    const nrLine = (id: string) => row?.lines.find((entry) => entry.line === id)?.amountCents ?? 0;
    expect(nrLine("NR AMT")).toBeGreaterThan(0);
    expect(nrLine("NR EARLY")).toBe(25_000);
    expect(nrLine("NR USE")).toBe(12_300);
    expect(row?.totalTaxCents).toBe(sumSafeCents([nrLine("40"), nrLine("72"), nrLine("NR AMT"), nrLine("NR EARLY")]));
    expect(row?.totalTaxCents).toBe(2_108_800);
    expect(nrLine("39")).toBe(0);
    expect(row?.paymentsAdjustmentCents).toBe(-12_300);
    expect(row?.warnings.map((warning) => warning.code)).toContain("CA_540NR_EARLY_DISTRIBUTION_SOURCING");
    expect(result.invariants).toEqual([]);
  });

  it("includes other taxes in California itemized deductions", () => {
    const itemize = (otherTaxesCents: number) =>
      calculateReturn(caReturn("single", 100_000, { scheduleA: { realEstateTaxesCents: 1_500_000, otherTaxesCents } }));
    expect(line(itemize(500_000), "18") - line(itemize(0), "18")).toBe(500_000);
  });
});
