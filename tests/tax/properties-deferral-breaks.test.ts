import { describe, expect, it } from "vitest";
import { reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { d } from "../../src/tax/core/params-years.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const baseSingle = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "none" as const,
  roundingMode: "cents" as const,
  w2s: [{ id: "w1", owner: "primary" as const, employer: "Synthetic", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
};

describe("Form 6252 installment sale income (IRC §453)", () => {
  it("property: multi-year installment recognition conserves total gross profit to the exact cent", () => {
    runProperty({
      name: "Form 6252 multi-year installment conservation and ratio bounds",
      runs: 30,
      baseSeed: 0x6252_2025,
      generate: (rng) => {
        const basis = d(rng.int(50_000, 300_000));
        const expenses = d(rng.int(0, 20_000));
        const profit = d(rng.int(20_000, 400_000));
        const sellingPrice = basis + expenses + profit;
        const mortgage = d(rng.int(0, Math.floor((basis + expenses) / 100)));
        const contractPrice = sellingPrice - mortgage;
        const p1 = Math.floor((contractPrice * rng.int(10, 40)) / 100);
        const p2 = Math.floor(((contractPrice - p1) * rng.int(20, 60)) / 100);
        const p3 = contractPrice - p1 - p2;
        return { basis, expenses, profit, sellingPrice, mortgage, contractPrice, p1, p2, p3 };
      },
      check: ({ basis, expenses, profit, sellingPrice, mortgage, contractPrice, p1, p2, p3 }) => {
        const y1 = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form6252: {
              sellingPriceCents: sellingPrice,
              mortgagesAssumedCents: mortgage,
              adjustedBasisCents: basis,
              sellingExpensesCents: expenses,
              paymentsReceivedCurrentYearCents: p1,
              isYearOfSale: true,
              term: "long",
            },
          }),
        );
        const y2 = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form6252: {
              sellingPriceCents: sellingPrice,
              mortgagesAssumedCents: mortgage,
              adjustedBasisCents: basis,
              sellingExpensesCents: expenses,
              paymentsReceivedCurrentYearCents: p2,
              priorYearPaymentsReceivedCents: p1,
              isYearOfSale: false,
              term: "long",
            },
          }),
        );
        const y3 = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form6252: {
              sellingPriceCents: sellingPrice,
              mortgagesAssumedCents: mortgage,
              adjustedBasisCents: basis,
              sellingExpensesCents: expenses,
              paymentsReceivedCurrentYearCents: p3,
              priorYearPaymentsReceivedCents: p1 + p2,
              isYearOfSale: false,
              term: "long",
            },
          }),
        );

        const f1 = y1.federal.form6252!;
        const f2 = y2.federal.form6252!;
        const f3 = y3.federal.form6252!;

        expect(f1.contractPriceCents).toBe(contractPrice);
        expect(f1.grossProfitCents).toBe(profit);
        expect(f1.grossProfitRatio).toBeGreaterThanOrEqual(0);
        expect(f1.grossProfitRatio).toBeLessThanOrEqual(1);
        expect(f1.recognizedInstallmentGainCents + f1.remainingDeferredGainCents).toBe(profit);
        expect(f1.recognizedInstallmentGainCents + f2.recognizedInstallmentGainCents + f3.recognizedInstallmentGainCents).toBe(profit);
        expect(f3.remainingDeferredGainCents).toBe(0);
        expect(y1.federal.scheduleD.netLongTermGainLossCents).toBe(f1.recognizedInstallmentGainCents);
        expect(y1.invariants).toEqual([]);
        expect(y2.invariants).toEqual([]);
        expect(y3.invariants).toEqual([]);
        for (const res of [y1, y2, y3]) {
          expect(() => reconcileTransferSheet(res, buildFilingTransferSheet(res))).not.toThrow();
        }
      },
    });
  });

  it("property: §453(i) depreciation recapture is recognized in full in year of sale and excluded from installment gross profit", () => {
    runProperty({
      name: "Form 6252 year-of-sale §1245/§1250 recapture and Schedule D flow",
      runs: 25,
      baseSeed: 0x6252_0453,
      generate: (rng) => {
        const basis = d(rng.int(40_000, 150_000));
        const expenses = d(rng.int(0, 15_000));
        const recapture = d(rng.int(5_000, 60_000));
        const capitalGain = d(rng.int(10_000, 150_000));
        const sellingPrice = basis + expenses + recapture + capitalGain;
        const downPayment = d(rng.int(10_000, Math.floor(sellingPrice / 200)));
        return { basis, expenses, recapture, capitalGain, sellingPrice, downPayment };
      },
      check: ({ basis, expenses, recapture, capitalGain, sellingPrice, downPayment }) => {
        const baseline = calculateReturn(TaxReturnInputSchema.parse(baseSingle));
        const yearOfSale = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form6252: {
              sellingPriceCents: sellingPrice,
              adjustedBasisCents: basis,
              sellingExpensesCents: expenses,
              depreciationRecaptureCents: recapture,
              paymentsReceivedCurrentYearCents: downPayment,
              isYearOfSale: true,
              propertyType: "section1231",
              term: "long",
            },
          }),
        );
        const continuing = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form6252: {
              sellingPriceCents: sellingPrice,
              adjustedBasisCents: basis,
              sellingExpensesCents: expenses,
              depreciationRecaptureCents: recapture,
              paymentsReceivedCurrentYearCents: sellingPrice - downPayment,
              priorYearPaymentsReceivedCents: downPayment,
              isYearOfSale: false,
              propertyType: "section1231",
              term: "long",
            },
          }),
        );

        const y1 = yearOfSale.federal.form6252!;
        const y2 = continuing.federal.form6252!;
        expect(y1.ordinaryRecaptureCents).toBe(recapture);
        expect(y1.grossProfitCents).toBe(capitalGain);
        expect(yearOfSale.federal.form4797OrdinaryLossCents).toBe(recapture);
        expect(yearOfSale.federal.scheduleD.netLongTermGainLossCents).toBe(y1.recognizedInstallmentGainCents);
        expect(yearOfSale.federal.agiCents - baseline.federal.agiCents).toBe(recapture + y1.recognizedInstallmentGainCents);
        expect(y2.ordinaryRecaptureCents).toBe(0);
        expect(continuing.federal.form4797OrdinaryLossCents).toBe(0);
        expect(y1.recognizedInstallmentGainCents + y2.recognizedInstallmentGainCents).toBe(capitalGain);
        expect(yearOfSale.invariants).toEqual([]);
        expect(() => reconcileTransferSheet(yearOfSale, buildFilingTransferSheet(yearOfSale))).not.toThrow();
      },
    });
  });

  it("handles mortgage exceeding basis, prior-year ratio override, short-term routing, unrecaptured §1250, and advisory warnings", () => {
    const excessMortgage = calculateReturn(
      TaxReturnInputSchema.parse({
        ...baseSingle,
        form6252: {
          sellingPriceCents: d(400_000),
          mortgagesAssumedCents: d(250_000),
          adjustedBasisCents: d(180_000),
          sellingExpensesCents: d(20_000),
          paymentsReceivedCurrentYearCents: d(30_000),
          isYearOfSale: true,
          relatedParty: true,
        },
      }),
    );
    const em = excessMortgage.federal.form6252!;
    expect(em.excessMortgageOverBasisCents).toBe(d(50_000));
    expect(em.contractPriceCents).toBe(d(200_000));
    expect(em.grossProfitCents).toBe(d(200_000));
    expect(em.grossProfitRatio).toBe(1);
    expect(em.currentYearTotalPaymentsCents).toBe(d(80_000));
    expect(em.recognizedInstallmentGainCents).toBe(d(80_000));
    expect(em.remainingDeferredGainCents).toBe(d(120_000));
    expect(excessMortgage.warnings.some((w) => w.code === "FORM_6252_RELATED_PARTY_DISPOSITION_RULE")).toBe(true);
    expect(excessMortgage.invariants).toEqual([]);
    expect(() => reconcileTransferSheet(excessMortgage, buildFilingTransferSheet(excessMortgage))).not.toThrow();

    const continuingOverride = calculateReturn(
      TaxReturnInputSchema.parse({
        ...baseSingle,
        form6252: { isYearOfSale: false, term: "short", paymentsReceivedCurrentYearCents: d(40_000), priorYearGrossProfitPercent: 35 },
      }),
    );
    expect(continuingOverride.federal.form6252?.recognizedShortTermGainCents).toBe(d(14_000));
    expect(continuingOverride.federal.scheduleD.netShortTermGainLossCents).toBe(d(14_000));
    expect(continuingOverride.invariants).toEqual([]);
    expect(() => reconcileTransferSheet(continuingOverride, buildFilingTransferSheet(continuingOverride))).not.toThrow();

    const highEarnerBase = {
      ...baseSingle,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Synthetic", box1WagesCents: d(400_000), box2FedWithheldCents: 0 }],
    };
    const regularLtcg = calculateReturn(
      TaxReturnInputSchema.parse({
        ...highEarnerBase,
        form6252: {
          sellingPriceCents: d(500_000),
          adjustedBasisCents: d(300_000),
          paymentsReceivedCurrentYearCents: d(100_000),
          isYearOfSale: true,
        },
      }),
    );
    const with1250 = calculateReturn(
      TaxReturnInputSchema.parse({
        ...highEarnerBase,
        form6252: {
          sellingPriceCents: d(500_000),
          adjustedBasisCents: d(300_000),
          paymentsReceivedCurrentYearCents: d(100_000),
          unrecapturedSection1250GainCents: d(40_000),
          isYearOfSale: true,
        },
      }),
    );
    expect(with1250.federal.form6252?.recognizedUnrecaptured1250GainCents).toBe(d(40_000));
    expect(with1250.federal.incomeTaxCents).toBeGreaterThan(regularLtcg.federal.incomeTaxCents);
    expect(with1250.invariants).toEqual([]);
  });
});

describe("Form 8824 like-kind exchanges (IRC §1031)", () => {
  it("property: pure tax-free exchange recognizes zero gain and carries over adjusted basis", () => {
    runProperty({
      name: "Form 8824 pure tax-free exchange basis carryover and zero tax impact",
      runs: 25,
      baseSeed: 0x8824_0001,
      generate: (rng) => {
        const relinquishedBasis = d(rng.int(100_000, 600_000));
        const gain = d(rng.int(20_000, 500_000));
        const expenses = d(rng.int(0, 25_000));
        const fmvReceived = relinquishedBasis + gain + expenses;
        return { relinquishedBasis, gain, expenses, fmvReceived };
      },
      check: ({ relinquishedBasis, gain, expenses, fmvReceived }) => {
        const baseline = calculateReturn(TaxReturnInputSchema.parse(baseSingle));
        const exchanged = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form8824: { relinquishedBasisCents: relinquishedBasis, likeKindFmvReceivedCents: fmvReceived, exchangeExpensesCents: expenses },
          }),
        );
        const f8824 = exchanged.federal.form8824!;
        expect(f8824.realizedGainOrLossCents).toBe(gain);
        expect(f8824.recognizedGainCents).toBe(0);
        expect(f8824.deferredGainCents).toBe(gain);
        expect(f8824.newBasisCents).toBe(relinquishedBasis + expenses);
        expect(fmvReceived - f8824.newBasisCents).toBe(f8824.deferredGainCents);
        expect(exchanged.federal.agiCents).toBe(baseline.federal.agiCents);
        expect(exchanged.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);
        expect(exchanged.invariants).toEqual([]);
        expect(() => reconcileTransferSheet(exchanged, buildFilingTransferSheet(exchanged))).not.toThrow();
      },
    });
  });

  it("property: partial boot, mortgage boot netting, and universal basis conservation", () => {
    runProperty({
      name: "Form 8824 Reg. §1.1031(d)-2 boot netting and basis conservation",
      runs: 35,
      baseSeed: 0x8824_1031,
      generate: (rng) => {
        const relinquishedBasis = d(rng.int(80_000, 400_000));
        const fmvReceived = d(rng.int(150_000, 800_000));
        const cashBootReceived = d(rng.int(0, 80_000));
        const bootPaid = d(rng.int(0, 60_000));
        const liabilitiesRelieved = d(rng.int(0, 250_000));
        const liabilitiesAssumed = d(rng.int(0, 250_000));
        const exchangeExpenses = d(rng.int(0, 20_000));
        return { relinquishedBasis, fmvReceived, cashBootReceived, bootPaid, liabilitiesRelieved, liabilitiesAssumed, exchangeExpenses };
      },
      check: ({
        relinquishedBasis,
        fmvReceived,
        cashBootReceived,
        bootPaid,
        liabilitiesRelieved,
        liabilitiesAssumed,
        exchangeExpenses,
      }) => {
        const baseline = calculateReturn(TaxReturnInputSchema.parse(baseSingle));
        const exchanged = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form8824: {
              relinquishedBasisCents: relinquishedBasis,
              likeKindFmvReceivedCents: fmvReceived,
              cashBootReceivedCents: cashBootReceived,
              bootPaidCents: bootPaid,
              liabilitiesRelievedCents: liabilitiesRelieved,
              liabilitiesAssumedCents: liabilitiesAssumed,
              exchangeExpensesCents: exchangeExpenses,
            },
          }),
        );
        const f = exchanged.federal.form8824!;
        expect(f.recognizedGainCents).toBeGreaterThanOrEqual(0);
        expect(f.recognizedGainCents).toBeLessThanOrEqual(f.netBootReceivedCents);
        if (f.realizedGainOrLossCents >= 0) {
          expect(f.recognizedGainCents).toBeLessThanOrEqual(f.realizedGainOrLossCents);
          expect(f.recognizedGainCents + f.deferredGainCents).toBe(f.realizedGainOrLossCents);
          expect(fmvReceived - f.newBasisCents).toBe(f.deferredGainCents);
          expect(f.deferredLossCents).toBe(0);
        } else {
          expect(f.recognizedGainCents).toBe(0);
          expect(f.deferredGainCents).toBe(0);
          expect(f.deferredLossCents).toBe(-f.realizedGainOrLossCents);
          expect(fmvReceived - f.newBasisCents).toBe(f.realizedGainOrLossCents);
          expect(exchanged.warnings.some((w) => w.code === "FORM_8824_LOSS_NOT_RECOGNIZED")).toBe(true);
        }
        expect(exchanged.federal.scheduleD.netLongTermGainLossCents).toBe(f.recognizedLongTermGainCents);
        expect(exchanged.federal.agiCents - baseline.federal.agiCents).toBe(f.recognizedGainCents);
        expect(exchanged.invariants).toEqual([]);
        expect(() => reconcileTransferSheet(exchanged, buildFilingTransferSheet(exchanged))).not.toThrow();
      },
    });
  });

  it("enforces asymmetric Reg. §1.1031(d)-2 netting: cash paid & debt assumed offset debt relief, but debt assumed cannot offset cash received", () => {
    const cashOffsetsDebt = calculateReturn(
      TaxReturnInputSchema.parse({
        ...baseSingle,
        form8824: {
          relinquishedBasisCents: d(200_000),
          likeKindFmvReceivedCents: d(300_000),
          liabilitiesRelievedCents: d(150_000),
          liabilitiesAssumedCents: d(50_000),
          bootPaidCents: d(60_000),
          exchangeExpensesCents: d(10_000),
        },
      }),
    );
    const r1 = cashOffsetsDebt.federal.form8824!;
    expect(r1.netMortgageBootReceivedCents).toBe(d(40_000));
    expect(r1.netBootReceivedCents).toBe(d(30_000));
    expect(r1.realizedGainOrLossCents).toBe(d(130_000));
    expect(r1.recognizedGainCents).toBe(d(30_000));
    expect(r1.deferredGainCents).toBe(d(100_000));
    expect(r1.newBasisCents).toBe(d(200_000));
    expect(r1.likeKindFmvReceivedCents - r1.newBasisCents).toBe(r1.deferredGainCents);

    const debtCannotOffsetCash = calculateReturn(
      TaxReturnInputSchema.parse({
        ...baseSingle,
        form8824: {
          relinquishedBasisCents: d(300_000),
          likeKindFmvReceivedCents: d(650_000),
          cashBootReceivedCents: d(50_000),
          liabilitiesRelievedCents: d(100_000),
          liabilitiesAssumedCents: d(300_000),
        },
      }),
    );
    const r2 = debtCannotOffsetCash.federal.form8824!;
    expect(r2.netMortgageBootReceivedCents).toBe(0);
    expect(r2.netBootReceivedCents).toBe(d(50_000));
    expect(r2.realizedGainOrLossCents).toBe(d(200_000));
    expect(r2.recognizedGainCents).toBe(d(50_000));
    expect(r2.deferredGainCents).toBe(d(150_000));
    expect(r2.newBasisCents).toBe(d(500_000));
    expect(r2.likeKindFmvReceivedCents - r2.newBasisCents).toBe(r2.deferredGainCents);

    const withWarnings = calculateReturn(
      TaxReturnInputSchema.parse({
        ...baseSingle,
        form8824: {
          relinquishedBasisCents: d(100_000),
          likeKindFmvReceivedCents: d(200_000),
          cashBootReceivedCents: d(30_000),
          depreciationRecaptureCents: d(10_000),
          isRealProperty: false,
          relatedParty: true,
          combinedSection121Exclusion: true,
        },
      }),
    );
    expect(withWarnings.federal.form8824?.deferredGainCents).toBe(0);
    expect(withWarnings.federal.form8824?.recognizedGainCents).toBe(d(130_000));
    expect(withWarnings.federal.form8824?.ordinaryRecaptureCents).toBe(d(10_000));
    expect(withWarnings.federal.form4797OrdinaryLossCents).toBe(d(10_000));
    expect(withWarnings.federal.scheduleD.netLongTermGainLossCents).toBe(d(120_000));
    expect(withWarnings.warnings.some((w) => w.code === "FORM_8824_NON_REAL_PROPERTY_INELIGIBLE")).toBe(true);
    expect(withWarnings.warnings.some((w) => w.code === "FORM_8824_RELATED_PARTY_EXCHANGE")).toBe(true);
    expect(withWarnings.warnings.some((w) => w.code === "FORM_8824_SECTION_121_COMBINED_EXCHANGE")).toBe(true);
    expect(withWarnings.invariants).toEqual([]);
    expect(() => reconcileTransferSheet(withWarnings, buildFilingTransferSheet(withWarnings))).not.toThrow();
  });

  it("property: Rev. Rul. 72-456 exchange expenses reduce net boot with a zero floor across cash, mortgage, and section 121 exchanges", () => {
    runProperty({
      name: "Form 8824 exchange expenses reduce net boot oracle",
      runs: 60,
      baseSeed: 0x8824_7245,
      generate: (rng) => {
        const relinquishedBasis = d(rng.int(100_000, 400_000));
        const fmvReceived = d(rng.int(200_000, 900_000));
        const cashBootReceived = d(rng.int(0, 120_000));
        const bootPaid = d(rng.int(0, 60_000));
        const liabilitiesRelieved = d(rng.int(0, 250_000));
        const liabilitiesAssumed = d(rng.int(0, 250_000));
        const expensesExceedGrossBoot = rng.bool(0.35);
        const grossMortgageBoot = Math.max(0, liabilitiesRelieved - liabilitiesAssumed - bootPaid);
        const grossBoot = cashBootReceived + grossMortgageBoot;
        const exchangeExpenses = expensesExceedGrossBoot ? grossBoot + d(rng.int(1_000, 40_000)) : d(rng.int(0, 60_000));
        const combinedSection121 = rng.bool(0.4);
        const section121Cap = combinedSection121 ? d(rng.pick([0, 100_000, 250_000])) : 0;
        const unrecaptured1250 = combinedSection121 ? d(rng.int(0, 50_000)) : 0;
        return {
          relinquishedBasis,
          fmvReceived,
          cashBootReceived,
          bootPaid,
          liabilitiesRelieved,
          liabilitiesAssumed,
          exchangeExpenses,
          combinedSection121,
          section121Cap,
          unrecaptured1250,
        };
      },
      check: ({
        relinquishedBasis,
        fmvReceived,
        cashBootReceived,
        bootPaid,
        liabilitiesRelieved,
        liabilitiesAssumed,
        exchangeExpenses,
        combinedSection121,
        section121Cap,
        unrecaptured1250,
      }) => {
        const res = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            form8824: {
              relinquishedBasisCents: relinquishedBasis,
              likeKindFmvReceivedCents: fmvReceived,
              cashBootReceivedCents: cashBootReceived,
              bootPaidCents: bootPaid,
              liabilitiesRelievedCents: liabilitiesRelieved,
              liabilitiesAssumedCents: liabilitiesAssumed,
              exchangeExpensesCents: exchangeExpenses,
              unrecapturedSection1250GainCents: unrecaptured1250,
              combinedSection121Exclusion: combinedSection121,
              ...(combinedSection121 ? { section121ExclusionCapCents: section121Cap } : {}),
            },
          }),
        );
        const f = res.federal.form8824!;
        const oracleMortgageBoot = Math.max(0, liabilitiesRelieved - liabilitiesAssumed - bootPaid);
        const oracleNetBoot = Math.max(0, cashBootReceived + oracleMortgageBoot - exchangeExpenses);
        const oracleRealized =
          fmvReceived + cashBootReceived + liabilitiesRelieved - relinquishedBasis - bootPaid - liabilitiesAssumed - exchangeExpenses;
        const posRealized = Math.max(0, oracleRealized);
        const oracle121 =
          combinedSection121 && section121Cap > 0 && oracleRealized > 0
            ? Math.min(Math.max(0, posRealized - Math.min(posRealized, unrecaptured1250)), section121Cap)
            : 0;
        const gainAfter121 = Math.max(0, posRealized - oracle121);
        const bootAfter121 = Math.max(0, oracleNetBoot - oracle121);
        const oracleRecognized = oracleRealized > 0 ? Math.min(gainAfter121, bootAfter121) : 0;
        const oracleDeferredGain = gainAfter121 - oracleRecognized;
        const oracleDeferredLoss = Math.max(0, -oracleRealized);
        const oracleNewBasis = oracleRealized >= 0 ? fmvReceived - oracleDeferredGain : fmvReceived - oracleRealized;

        expect(f.netMortgageBootReceivedCents).toBe(oracleMortgageBoot);
        expect(f.netBootReceivedCents).toBe(oracleNetBoot);
        expect(f.netBootReceivedCents).toBeGreaterThanOrEqual(0);
        expect(f.realizedGainOrLossCents).toBe(oracleRealized);
        expect(f.section121ExcludedGainCents).toBe(oracle121);
        expect(f.recognizedGainCents).toBe(oracleRecognized);
        expect(f.deferredGainCents).toBe(oracleDeferredGain);
        expect(f.deferredLossCents).toBe(oracleDeferredLoss);
        expect(f.newBasisCents).toBe(oracleNewBasis);
        expect(res.invariants).toEqual([]);
        expect(() => reconcileTransferSheet(res, buildFilingTransferSheet(res))).not.toThrow();
      },
    });
  });
});
