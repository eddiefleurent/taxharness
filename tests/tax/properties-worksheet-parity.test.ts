import { describe, expect, it } from "vitest";
import { FORM_1116_FIELDS, form1116Triggered, mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { form6251Triggered, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { mapForm8995AFields } from "../../src/export/federal/f8995a-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);
const halfUpDiv = (num: bigint, den: bigint): number => Number((2n * num + den) / (2n * den));

describe("Worksheet parity independent-oracle properties (Forms 8995-A, 1116, 6251, 8582)", () => {
  it("extracts Schedule C and K-1 W-2 wages and UBIA automatically for Form 8995-A above threshold", () => {
    runProperty({
      name: "Form 8995-A Schedule C and K-1 W-2/UBIA extraction oracle",
      runs: 120,
      baseSeed: 0x8995_a001,
      generate: (rng) => ({
        wagesCents: rng.int(d(260_000), d(320_000)),
        schedCReceiptsCents: rng.int(d(80_000), d(180_000)),
        schedCWagesCents: rng.int(d(5_000), d(40_000)),
        schedCUbiaCents: rng.int(0, d(200_000)),
        k1WagesCents: rng.int(0, d(30_000)),
        k1UbiaCents: rng.int(0, d(150_000)),
      }),
      check: ({ wagesCents, schedCReceiptsCents, schedCWagesCents, schedCUbiaCents, k1WagesCents, k1UbiaCents }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          scheduleCBusinesses: [
            {
              id: "biz-1",
              owner: "primary",
              grossReceiptsCents: schedCReceiptsCents,
              wagesCents: schedCWagesCents,
              ubiaCents: schedCUbiaCents,
            },
          ],
          k1s: [{ id: "k1-1", entityName: "Partner LP", qbiW2WagesCents: k1WagesCents, qbiUbiaCents: k1UbiaCents }],
        });
        expect(res.invariants).toEqual([]);
        const totalW2 = BigInt(schedCWagesCents + k1WagesCents);
        const totalUbia = BigInt(schedCUbiaCents + k1UbiaCents);
        const netQbi = BigInt(Math.max(0, res.federal.scheduleCNetProfitCents - res.federal.deductibleHalfSeTaxCents));
        const tentative = halfUpDiv(netQbi, 5n);
        const limit50 = halfUpDiv(totalW2, 2n);
        const limit25Plus25 = halfUpDiv(totalW2, 4n) + halfUpDiv(totalUbia, 40n);
        const expectedLimit = Math.max(limit50, limit25Plus25);
        const tiBeforeQbi = res.federal.agiCents - res.federal.deductionCents - res.federal.obbbDeductionsCents;
        const incomeCap = halfUpDiv(BigInt(Math.max(0, tiBeforeQbi)), 5n);
        const expectedQbi = Math.min(Math.min(tentative, expectedLimit), incomeCap);

        expect(res.federal.qbiDeductionCents).toBe(expectedQbi);
      },
    });
  });

  it("extracts W-2 wages and UBIA for multi-trade Form 8995-A linked by trade id", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
      scheduleCBusinesses: [{ id: "sched-c-1", owner: "primary", grossReceiptsCents: d(120_000), wagesCents: d(20_000), ubiaCents: d(0) }],
      k1s: [{ id: "k1-a", entityName: "Alpha LLC", nonpassiveIncomeCents: d(50_000), qbiW2WagesCents: d(0), qbiUbiaCents: d(400_000) }],
      qbiTrades: [
        { id: "sched-c-1", name: "Consulting", qbiCents: d(100_000), isSstb: false, materialParticipation: true },
        { id: "k1-a", name: "Alpha LLC", qbiCents: d(50_000), isSstb: false, materialParticipation: true },
      ],
    });
    expect(res.invariants).toEqual([]);
    expect(res.federal.qbiTrades?.[0]?.componentCents).toBe(d(10_000));
    expect(res.federal.qbiTrades?.[1]?.componentCents).toBe(d(10_000));
    expect(res.federal.qbiDeductionCents).toBe(d(20_000));
  });

  it("models Form 1116 foreign branch and section 951A baskets with zero 951A carryover and regular-tax cap conservation", () => {
    runProperty({
      name: "Form 1116 foreign branch and section 951A independent oracle",
      runs: 120,
      baseSeed: 0x1116_951a,
      generate: (rng) => ({
        wagesCents: rng.int(d(80_000), d(200_000)),
        branchIncomeCents: rng.int(d(5_000), d(40_000)),
        branchTaxPaidCents: rng.int(d(500), d(15_000)),
        branchPriorCents: rng.int(0, d(5_000)),
        s951aIncomeCents: rng.int(d(5_000), d(40_000)),
        s951aTaxPaidCents: rng.int(d(500), d(15_000)),
      }),
      check: ({ wagesCents, branchIncomeCents, branchTaxPaidCents, branchPriorCents, s951aIncomeCents, s951aTaxPaidCents }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          foreignBranchIncomeCents: branchIncomeCents,
          foreignBranchTaxPaidCents: branchTaxPaidCents,
          priorForeignBranchTaxCreditCarryforwardCents: branchPriorCents,
          foreignSection951aIncomeCents: s951aIncomeCents,
          foreignSection951aTaxPaidCents: s951aTaxPaidCents,
        });
        expect(res.invariants).toEqual([]);
        const branch = res.federal.form1116ForeignBranch;
        const s951a = res.federal.form1116Section951a;
        const baskets = res.federal.form1116Baskets;
        if (!branch || !s951a || !baskets) throw new Error("Expected Form 1116 branch, section 951A, and basket summary");

        expect(branch.allowedCreditCents + branch.carryforwardOutCents).toBe(branchTaxPaidCents + branchPriorCents);
        expect(s951a.carryforwardOutCents).toBe(0);
        expect(res.federal.foreignTaxCreditCarryforwardOutCents).toBe(branch.carryforwardOutCents);
        expect(res.federal.foreignTaxCreditCents).toBe(branch.allowedCreditCents + s951a.allowedCreditCents);
        expect(res.federal.foreignTaxCreditCents).toBeLessThanOrEqual(res.federal.incomeTaxCents);
        expect(baskets.foreignBranchAllowedCreditCents).toBe(branch.allowedCreditCents);
        expect(baskets.section951aAllowedCreditCents).toBe(s951a.allowedCreditCents);
        if (s951aTaxPaidCents > s951a.allowedCreditCents) {
          expect(res.warnings.some((w) => w.code === "FTC_FORM_1116_SECTION_951A_NO_CARRYOVER")).toBe(true);
        }
      },
    });
  });

  it("applies structured Form 6251 AMT preference add-backs with exact AMTI conservation", () => {
    runProperty({
      name: "Form 6251 structured AMT preferences independent oracle",
      runs: 120,
      baseSeed: 0x6251_0001,
      generate: (rng) => ({
        wagesCents: rng.int(d(150_000), d(350_000)),
        depreciationAdjustmentCents: rng.int(-d(10_000), d(40_000)),
        passiveActivitiesAdjustmentCents: rng.int(-d(5_000), d(25_000)),
        lossLimitationsAdjustmentCents: rng.int(0, d(20_000)),
        depletionPreferenceCents: rng.int(0, d(30_000)),
        intangibleDrillingCostsCents: rng.int(0, d(30_000)),
        otherAdjustmentsCents: rng.int(-d(5_000), d(20_000)),
        taxRefundAdjustmentCents: rng.int(0, d(5_000)),
      }),
      check: (g) => {
        const baseline = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: g.wagesCents, box2FedWithheldCents: 0 }],
          isoBargainElementCents: d(1_000),
        });
        const withPrefs = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: g.wagesCents, box2FedWithheldCents: 0 }],
          isoBargainElementCents: d(1_000),
          amtPreferences: {
            depreciationAdjustmentCents: g.depreciationAdjustmentCents,
            passiveActivitiesAdjustmentCents: g.passiveActivitiesAdjustmentCents,
            lossLimitationsAdjustmentCents: g.lossLimitationsAdjustmentCents,
            depletionPreferenceCents: g.depletionPreferenceCents,
            intangibleDrillingCostsCents: g.intangibleDrillingCostsCents,
            otherAdjustmentsCents: g.otherAdjustmentsCents,
            taxRefundAdjustmentCents: g.taxRefundAdjustmentCents,
          },
        });
        expect(withPrefs.invariants).toEqual([]);
        const expectedDelta =
          g.depreciationAdjustmentCents +
          g.passiveActivitiesAdjustmentCents +
          g.lossLimitationsAdjustmentCents +
          g.depletionPreferenceCents +
          g.intangibleDrillingCostsCents +
          g.otherAdjustmentsCents -
          g.taxRefundAdjustmentCents;
        const base6251 = baseline.federal.form6251;
        const prefs6251 = withPrefs.federal.form6251;
        if (!base6251 || !prefs6251) throw new Error("Expected Form 6251 results");
        expect(prefs6251.amtiCents - base6251.amtiCents).toBe(expectedDelta);
        if (expectedDelta >= 0) {
          expect(withPrefs.federal.amtCents).toBeGreaterThanOrEqual(baseline.federal.amtCents);
        }
      },
    });
  });

  it("applies remaining IRC 469(i)(3)(E) MAGI exclusions on Form 8582 with exact loss conservation", () => {
    runProperty({
      name: "Form 8582 IRC 469(i)(3)(E) MAGI adjustments independent oracle",
      runs: 120,
      baseSeed: 0x8582_0469,
      generate: (rng) => ({
        wagesCents: rng.int(d(75_000), d(135_000)),
        rentalLossCents: rng.int(d(5_000), d(30_000)),
        savingsBondExclCents: rng.int(0, d(10_000)),
        foreignEarnedExclCents: rng.int(0, d(25_000)),
        foreignHousingExclCents: rng.int(0, d(10_000)),
        possessionExclCents: rng.int(0, d(10_000)),
      }),
      check: ({
        wagesCents,
        rentalLossCents,
        savingsBondExclCents,
        foreignEarnedExclCents,
        foreignHousingExclCents,
        possessionExclCents,
      }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          scheduleEOrdinaryIncomeCents: -rentalLossCents,
          scheduleEActiveRentalParticipation: true,
          form8582MagiAdjustments: {
            excludedSavingsBondInterestCents: savingsBondExclCents,
            foreignEarnedIncomeExclusionCents: foreignEarnedExclCents,
            foreignHousingExclusionCents: foreignHousingExclCents,
            possessionIncomeExclusionCents: possessionExclCents,
          },
        });
        expect(res.invariants).toEqual([]);
        const expectedMagi = wagesCents + savingsBondExclCents;
        const cap = Math.min(d(25_000), halfUpDiv(BigInt(Math.max(0, d(150_000) - expectedMagi)), 2n));
        const expectedAllowed = Math.min(rentalLossCents, cap);
        const expectedDisallowed = rentalLossCents - expectedAllowed;

        expect(res.federal.passiveLossAllowedCents).toBe(expectedAllowed);
        expect(res.federal.passiveLossDisallowedCents).toBe(expectedDisallowed);
        expect(res.federal.passiveLossAllowedCents + res.federal.passiveLossDisallowedCents).toBe(rentalLossCents);
      },
    });
  });

  it("reconciles PDF field mappings with zero divergence across Forms 8995-A, 1116, 6251, and 8582", () => {
    const qbiInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
      scheduleCBusinesses: [{ id: "biz-1", owner: "primary", grossReceiptsCents: d(120_000), wagesCents: d(20_000), ubiaCents: d(0) }],
    });
    expect(mapForm8995AFields(qbiInput, calculateReturn(qbiInput)).divergence).toBeUndefined();

    const ftcInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: d(180_000), box2FedWithheldCents: 0 }],
      foreignBranchIncomeCents: d(20_000),
      foreignBranchTaxPaidCents: d(2_000),
      foreignSection951aIncomeCents: d(15_000),
      foreignSection951aTaxPaidCents: d(3_000),
    });
    const ftcRes = calculateReturn(ftcInput);
    expect(form1116Triggered(ftcInput, ftcRes)).toBe(true);
    const ftcMapped = mapForm1116Fields(ftcInput, ftcRes);
    expect(ftcMapped.divergence).toBeUndefined();
    expect(ftcMapped.checkboxes[FORM_1116_FIELDS.categoryForeignBranch]).toBe(true);
    expect(ftcMapped.extraCopies?.[0]?.values.checkboxes[FORM_1116_FIELDS.categorySection951a]).toBe(true);

    const amtInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: d(250_000), box2FedWithheldCents: 0 }],
      amtPreferences: { depreciationAdjustmentCents: d(15_000), depletionPreferenceCents: d(10_000), taxRefundAdjustmentCents: d(2_000) },
    });
    const amtRes = calculateReturn(amtInput);
    expect(form6251Triggered(amtInput, amtRes)).toBe(true);
    expect(mapForm6251Fields(amtInput, amtRes).divergence).toBeUndefined();

    const palInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: d(105_000), box2FedWithheldCents: 0 }],
      scheduleEOrdinaryIncomeCents: -d(20_000),
      scheduleEActiveRentalParticipation: true,
      form8582MagiAdjustments: { excludedSavingsBondInterestCents: d(5_000), foreignEarnedIncomeExclusionCents: d(10_000) },
    });
    expect(mapForm8582Fields(palInput, calculateReturn(palInput)).divergence).toBeUndefined();
  });
});
