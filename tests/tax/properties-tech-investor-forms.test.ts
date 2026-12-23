import { describe, expect, it } from "vitest";
import { form8949RowFields, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import {
  calculateEsppDisqualifyingAdjustment,
  form8949AdjustmentCents,
  form8949AdjustmentCode,
} from "../../src/tax/core/capital-adjustments.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { CapitalLotSchema, FILING_STATUSES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/engine.js";
import { FORM_2210_DE_MINIMIS_CENTS } from "../../src/tax/form-2210.js";
import { form1040LineLabels } from "../../src/tax/index.js";
import {
  applyRationalTestRate,
  makeRandomReturn,
  ROUNDING_MODES,
  runProperty,
  type SeededRng,
  TAX_YEARS,
} from "../helpers/property-harness.js";

function w2Entry(id: string, owner: "primary" | "spouse", wagesCents: number, withheldCents = 0, ssWagesCents = wagesCents) {
  return {
    id,
    owner,
    employer: "Tech Corp",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: withheldCents,
    box3SsWagesCents: ssWagesCents,
    state: "NC",
  };
}

describe("Initiative 1A: Tech investor federal forms property suite", () => {
  it("Form 6251/8801: preserves zero-ISO neutrality across all years, statuses, and rounding modes", () => {
    runProperty({
      name: "Form 6251 zero-ISO neutrality",
      runs: 120,
      baseSeed: 0x6251_0001,
      generate: (rng: SeededRng) => ({ ...makeRandomReturn(rng), filingStatus: rng.pick(FILING_STATUSES), state: "none" as const }),
      check: (base) => {
        const omitted = calculateReturn(base);
        const explicitZero = calculateReturn({ ...base, isoBargainElementCents: 0, priorYearAmtCreditCents: 0 });
        expect(explicitZero.federal.form6251).toEqual(omitted.federal.form6251);
        expect(explicitZero.federal.amtCents).toBe(omitted.federal.amtCents);
        expect(explicitZero.federal.priorYearAmtCreditUsedCents).toBe(0);
        expect(explicitZero.federal.amtCreditCarryforwardOutCents).toBe(0);
        expect(explicitZero.federal.totalTaxCents).toBe(omitted.federal.totalTaxCents);
        expect(explicitZero.federal.refundOrOwedCents).toBe(omitted.federal.refundOrOwedCents);
        expect(explicitZero.warnings).toEqual(omitted.warnings);
      },
    });
  });

  it("Form 6251: enforces AMT monotonicity, exemption phase-out (25% 2022-2025, 50% 2026), and LTCG rate cap", () => {
    runProperty({
      name: "Form 6251 monotonicity, phase-out, and LTCG cap",
      runs: 150,
      baseSeed: 0x6251_0002,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(80_000, 450_000),
        ltcgCents: rng.bool(0.6) ? rng.cents(10_000, 350_000) : 0,
        iso1Cents: rng.cents(5_000, 250_000),
        isoDeltaCents: rng.cents(1_000, 800_000),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, ltcgCents, iso1Cents, isoDeltaCents }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [w2Entry("w1", "primary", wagesCents)],
          capitalLots:
            ltcgCents > 0
              ? [
                  {
                    id: "lt1",
                    source: "1099-b",
                    broker: "Broker",
                    description: "Stock",
                    term: "long",
                    covered: true,
                    proceedsCents: ltcgCents + 100_000,
                    costBasisCents: 100_000,
                  },
                ]
              : [],
        };
        const r0 = calculateReturn(base);
        const r1 = calculateReturn({ ...base, isoBargainElementCents: iso1Cents });
        const r2 = calculateReturn({ ...base, isoBargainElementCents: iso1Cents + isoDeltaCents });

        expect(r1.invariants).toEqual([]);
        expect(r2.invariants).toEqual([]);
        const f1 = r1.federal.form6251!;
        const f2 = r2.federal.form6251!;
        expect(f1).toEqual(expect.objectContaining({ amtiCents: expect.any(Number) }));
        expect(f2).toEqual(expect.objectContaining({ amtiCents: expect.any(Number) }));

        expect(f2.amtiCents).toBeGreaterThanOrEqual(f1.amtiCents);
        expect(f2.exemptionCents).toBeLessThanOrEqual(f1.exemptionCents);
        expect(f2.amtTaxableExcessCents).toBeGreaterThanOrEqual(f1.amtTaxableExcessCents);
        expect(f2.tentativeMinimumTaxCents).toBeGreaterThanOrEqual(f1.tentativeMinimumTaxCents);
        expect(r2.federal.amtCents).toBeGreaterThanOrEqual(r1.federal.amtCents);
        expect(r1.federal.amtCents).toBeGreaterThanOrEqual(r0.federal.amtCents);
        expect(r2.federal.totalTaxCents).toBeGreaterThanOrEqual(r1.federal.totalTaxCents);
        expect(r1.federal.totalTaxCents).toBeGreaterThanOrEqual(r0.federal.totalTaxCents);

        const params = taxParamsFor(taxYear, filingStatus);
        const expectedRateNum = taxYear === 2026 ? 1n : 1n;
        const expectedRateDen = taxYear === 2026 ? 2n : 4n;
        const wholeDollar = roundingMode === "wholeDollar";
        const excess = Math.max(0, f2.amtiCents - params.federal.amt.phaseoutThresholdCents);
        const expectedReduction = applyRationalTestRate(excess, expectedRateNum, expectedRateDen, wholeDollar);
        expect(f2.exemptionReductionCents).toBe(expectedReduction);
        expect(f2.exemptionCents).toBe(Math.max(0, params.federal.amt.exemptionCents - expectedReduction));

        const raw26 = Math.min(f2.amtTaxableExcessCents, params.federal.amt.rate28ThresholdCents);
        const raw28 = Math.max(0, f2.amtTaxableExcessCents - params.federal.amt.rate28ThresholdCents);
        const uncappedRaw = applyRationalTestRate(raw26, 26n, 100n, wholeDollar) + applyRationalTestRate(raw28, 28n, 100n, wholeDollar);
        expect(f2.tentativeMinimumTaxBeforeFtcCents).toBeLessThanOrEqual(uncappedRaw + (wholeDollar ? 100 : 1));
        if (r2.federal.amtCents > 0) {
          expect(r2.warnings.some((w) => w.code === "AMT_FORM_6251_TRIGGERED")).toBe(true);
          const sheet = buildFilingTransferSheet(r2);
          const amtLine = `11 (Sch 2 L${form1040LineLabels(r2.federal.taxYear).schedule2Amt})`;
          expect(sheet.find((row) => row.form === "Form 6251" && row.line === amtLine)?.amountCents).toBe(r2.federal.amtCents);
        }
      },
    });
  });

  it("Form 6251: caps preferential LTCG strictly below flat 26%/28% TMT when large LTCG dominates AMTI", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const res = calculateReturn({
          taxYear,
          filingStatus,
          state: "none",
          w2s: [w2Entry("w1", "primary", 100_000_00)],
          capitalLots: [
            {
              id: "lt-big",
              source: "1099-b",
              broker: "Broker",
              description: "Founder shares",
              term: "long",
              covered: true,
              proceedsCents: 1_000_000_00,
              costBasisCents: 0,
            },
          ],
          isoBargainElementCents: 300_000_00,
        });
        const f = res.federal.form6251!;
        const params = taxParamsFor(taxYear, filingStatus);
        const slice26 = Math.min(f.amtTaxableExcessCents, params.federal.amt.rate28ThresholdCents);
        const slice28 = Math.max(0, f.amtTaxableExcessCents - params.federal.amt.rate28ThresholdCents);
        const uncapped = Math.round(slice26 * 0.26 + slice28 * 0.28);
        expect(f.tentativeMinimumTaxBeforeFtcCents).toBeLessThan(uncapped);
      }
    }
  });

  it("Form 8801: conserves prior-year AMT credit across used and carryforward out", () => {
    runProperty({
      name: "Form 8801 credit carryforward conservation",
      runs: 120,
      baseSeed: 0x8801_0001,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(120_000, 600_000),
        isoBargainElementCents: rng.bool(0.35) ? rng.cents(0, 250_000) : 0,
        priorYearAmtCreditCents: rng.cents(1_000, 120_000),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, isoBargainElementCents, priorYearAmtCreditCents }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [w2Entry("w1", "primary", wagesCents)],
          isoBargainElementCents,
          priorYearAmtCreditCents,
        };
        const res = calculateReturn(input);
        const f = res.federal.form6251!;
        const expectedAvailable =
          roundingMode === "wholeDollar" ? roundToWholeDollarsCents(priorYearAmtCreditCents) : priorYearAmtCreditCents;
        expect(res.invariants).toEqual([]);
        expect(f.priorYearAmtCreditAvailableCents).toBe(expectedAvailable);
        expect(res.federal.priorYearAmtCreditUsedCents + res.federal.amtCreditCarryforwardOutCents).toBe(expectedAvailable);
        expect(res.federal.priorYearAmtCreditUsedCents).toBeGreaterThanOrEqual(0);
        expect(res.federal.amtCreditCarryforwardOutCents).toBeGreaterThanOrEqual(0);
        if (res.federal.amtCents > 0) {
          expect(res.federal.priorYearAmtCreditUsedCents).toBe(0);
          expect(res.federal.amtCreditCarryforwardOutCents).toBe(expectedAvailable);
        }
        const withoutCredit = calculateReturn({ ...input, priorYearAmtCreditCents: 0 });
        if (isoBargainElementCents > 0) {
          expect(res.federal.totalTaxCents).toBe(withoutCredit.federal.totalTaxCents - res.federal.priorYearAmtCreditUsedCents);
        }
        const sheet = buildFilingTransferSheet(res);
        expect(sheet.find((row) => row.form === "Form 8801" && row.line === "25 (Sch 3 L6b)")?.amountCents).toBe(
          res.federal.priorYearAmtCreditUsedCents,
        );
        expect(sheet.find((row) => row.form === "Form 8801" && row.line === "26")?.amountCents).toBe(
          res.federal.amtCreditCarryforwardOutCents,
        );
      },
    });
  });

  it("ESPP disqualifying dispositions: adds code B basis adjustment without double-taxing W-2 ordinary income", () => {
    runProperty({
      name: "ESPP disqualifying disposition no double taxation",
      runs: 120,
      baseSeed: 0x0423_0001,
      generate: (rng: SeededRng) => {
        const purchasePriceCents = rng.cents(1_000, 40_000);
        const discountCents = rng.cents(100, 15_000);
        const purchaseDateFmvCents = purchasePriceCents + discountCents;
        const proceedsCents = rng.cents(500, 75_000);
        const term = rng.pick(["short", "long"] as const);
        return { purchasePriceCents, purchaseDateFmvCents, proceedsCents, term };
      },
      check: ({ purchasePriceCents, purchaseDateFmvCents, proceedsCents, term }) => {
        const espp = calculateEsppDisqualifyingAdjustment(purchaseDateFmvCents, purchasePriceCents);
        expect(espp.ordinaryIncomeCents).toBe(purchaseDateFmvCents - purchasePriceCents);
        expect(espp.adjustmentCents).toBe(-espp.ordinaryIncomeCents);
        expect(espp.adjustmentCode).toBe("B");

        const lot = CapitalLotSchema.parse({
          id: "espp-1",
          source: "1099-b",
          broker: "E*TRADE",
          description: "ESPP Disqualifying Sale",
          term,
          covered: true,
          proceedsCents,
          costBasisCents: purchasePriceCents,
          esppOrdinaryIncomeCents: espp.ordinaryIncomeCents,
        });
        expect(form8949AdjustmentCents(lot)).toBe(-espp.ordinaryIncomeCents);
        expect(form8949AdjustmentCode(lot)).toBe("B");

        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [w2Entry("w-espp", "primary", 100_000_00 + espp.ordinaryIncomeCents)],
          capitalLots: [lot],
        };
        const res = calculateReturn(input);
        expect(res.invariants).toEqual([]);
        const capitalGainLoss = res.federal.scheduleD.combinedCapitalGainLossCents;
        expect(capitalGainLoss).toBe(proceedsCents - purchaseDateFmvCents);
        expect(espp.ordinaryIncomeCents + capitalGainLoss).toBe(proceedsCents - purchasePriceCents);

        const { sheets } = mapForm8949Sheets(input, res);
        const part = term === "short" ? sheets[0]!.part1! : sheets[0]!.part2!;
        const fields = form8949RowFields(term === "short" ? 1 : 2, 0);
        expect(part.fields.text[fields.code]).toBe("B");

        const explicitLot = CapitalLotSchema.parse({ ...lot, adjustmentCents: -espp.ordinaryIncomeCents, adjustmentCode: "B" });
        expect(form8949AdjustmentCents(explicitLot)).toBe(-espp.ordinaryIncomeCents);
      },
    });
  });

  it("Form 8606: yields $0 taxable conversion with $0 pre-tax IRA balance and exact pro-rata ratio otherwise", () => {
    runProperty({
      name: "Form 8606 backdoor Roth pro-rata rule",
      runs: 140,
      baseSeed: 0x8606_0001,
      generate: (rng: SeededRng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        nondeductibleBasisCents: rng.cents(1_000, 14_000),
        priorBasisCents: rng.bool(0.3) ? rng.cents(0, 10_000) : 0,
        yearEndTraditionalIraValueCents: rng.bool(0.4) ? 0 : rng.cents(1_000, 200_000),
        rothConversionCents: rng.cents(1_000, 20_000),
        include1099R: rng.bool(0.5),
      }),
      check: ({
        roundingMode,
        nondeductibleBasisCents,
        priorBasisCents,
        yearEndTraditionalIraValueCents,
        rothConversionCents,
        include1099R,
      }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode,
          state: "none",
          w2s: [w2Entry("w1", "primary", 280_000_00)],
          form1099Rs: include1099R
            ? [
                {
                  id: "r-conv",
                  payer: "Vanguard",
                  box1GrossDistributionCents: rothConversionCents,
                  box2aTaxableAmountCents: rothConversionCents,
                  box7DistributionCode: "2",
                  iraSepSimple: true,
                  isRothConversion: true,
                },
              ]
            : [],
          form8606: { nondeductibleBasisCents, priorBasisCents, yearEndTraditionalIraValueCents, rothConversionCents },
        });
        expect(res.invariants).toEqual([]);
        const f = res.federal.form8606!;
        expect(f).toEqual(expect.objectContaining({ rothConversionCents: expect.any(Number) }));
        expect(f.nontaxableConversionCents + f.taxableConversionCents).toBe(f.rothConversionCents);
        expect(f.nontaxableConversionCents + f.remainingBasisCarryforwardCents).toBe(f.totalBasisCents);
        expect(res.federal.taxableIraAndPensionCents).toBe(f.taxableConversionCents);
        expect(res.federal.earlyDistributionPenaltyCents).toBe(0);
        expect(res.federal.niitCents).toBe(0);

        const wholeDollar = roundingMode === "wholeDollar";
        if (f.yearEndTraditionalIraValueCents === 0 && f.totalBasisCents >= f.rothConversionCents) {
          expect(f.taxableConversionCents).toBe(0);
          expect(f.nontaxableConversionCents).toBe(f.rothConversionCents);
          expect(res.warnings.some((w) => w.code === "FORM_8606_PRO_RATA_TAXABLE_CONVERSION")).toBe(false);
        } else if (f.totalIraValueCents > 0) {
          const expectedNontaxable = Math.min(
            f.rothConversionCents,
            f.totalBasisCents,
            applyRationalTestRate(
              f.rothConversionCents,
              BigInt(Math.min(f.totalBasisCents, f.totalIraValueCents)),
              BigInt(f.totalIraValueCents),
              wholeDollar,
            ),
          );
          expect(f.nontaxableConversionCents).toBe(expectedNontaxable);
          expect(f.taxableConversionCents).toBe(f.rothConversionCents - expectedNontaxable);
          if (f.taxableConversionCents > 0 && f.yearEndTraditionalIraValueCents > 0) {
            expect(res.warnings.some((w) => w.code === "FORM_8606_PRO_RATA_TAXABLE_CONVERSION")).toBe(true);
          }
        }
        const sheet = buildFilingTransferSheet(res);
        expect(sheet.find((row) => row.form === "Form 8606" && row.line === "18")?.amountCents).toBe(f.taxableConversionCents);
        expect(sheet.find((row) => row.form === "Form 8606" && row.line === "14")?.amountCents).toBe(f.remainingBasisCarryforwardCents);
      },
    });
  });

  it("1099-R, 1099-NEC, and 1099-MISC: integrates taxable income, 10% early penalty, SE tax, and withholding", () => {
    runProperty({
      name: "1099-R / 1099-NEC / 1099-MISC flow",
      runs: 100,
      baseSeed: 0x1099_0001,
      generate: (rng: SeededRng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        gross1099RCents: rng.cents(1_000, 40_000),
        earlyNoException: rng.bool(0.5),
        rollover: rng.bool(0.2),
        withheldRCents: rng.cents(0, 3_000),
        primaryNecCents: rng.cents(500, 60_000),
        spouseNecCents: rng.cents(500, 40_000),
        necWithheldCents: rng.cents(0, 5_000),
        miscOtherCents: rng.cents(100, 15_000),
        miscRentsCents: rng.cents(0, 12_000),
        miscWithheldCents: rng.cents(0, 1_000),
      }),
      check: ({
        filingStatus,
        gross1099RCents,
        earlyNoException,
        rollover,
        withheldRCents,
        primaryNecCents,
        spouseNecCents,
        necWithheldCents,
        miscOtherCents,
        miscRentsCents,
        miscWithheldCents,
      }) => {
        const code = rollover ? "G" : earlyNoException ? "1" : "7";
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus,
          state: "none",
          form1099Rs: [
            {
              id: "r1",
              payer: "Fidelity",
              box1GrossDistributionCents: gross1099RCents,
              box4FedWithheldCents: withheldRCents,
              box7DistributionCode: code,
            },
          ],
          form1099Necs: [
            {
              id: "n1",
              payer: "Client A",
              owner: "primary",
              box1NonemployeeCompensationCents: primaryNecCents,
              box4FedWithheldCents: necWithheldCents,
            },
            { id: "n2", payer: "Client B", owner: "spouse", box1NonemployeeCompensationCents: spouseNecCents, box4FedWithheldCents: 0 },
          ],
          form1099Miscs: [
            {
              id: "m1",
              payer: "Platform",
              box1RentsCents: miscRentsCents,
              box3OtherIncomeCents: miscOtherCents,
              box4FedWithheldCents: miscWithheldCents,
            },
          ],
        });
        expect(res.invariants).toEqual([]);
        const expectedTaxableR = rollover ? 0 : gross1099RCents;
        const expectedPenalty = !rollover && earlyNoException ? applyRationalTestRate(expectedTaxableR, 1n, 10n, false) : 0;
        expect(res.federal.taxableIraAndPensionCents).toBe(expectedTaxableR);
        expect(res.federal.earlyDistributionPenaltyCents).toBe(expectedPenalty);
        expect(res.warnings.some((w) => w.code === "FORM_1099R_EARLY_DISTRIBUTION_PENALTY")).toBe(expectedPenalty > 0);

        const expectedSchedC = filingStatus === "mfj" ? primaryNecCents + spouseNecCents : primaryNecCents;
        expect(res.federal.scheduleCNetProfitCents).toBe(expectedSchedC);
        expect(res.federal.seTaxCents).toBeGreaterThan(0);
        expect(res.federal.otherIncomeCents).toBe(miscOtherCents);
        expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(miscRentsCents);
        expect(res.federal.totalWithheldCents).toBe(sumSafeCents([withheldRCents, necWithheldCents, miscWithheldCents]));
        expect(res.federal.totalIncomeCents).toBe(sumSafeCents([expectedTaxableR, expectedSchedC, miscOtherCents, miscRentsCents]));

        const sheet = buildFilingTransferSheet(res);
        expect(sheet.find((row) => row.form === "Form 1040" && row.line === "Sch 1 L8z")?.amountCents).toBe(miscOtherCents);
      },
    });
  });

  it("Form 2210: enforces exact $150k/$75k MFS prior-year AGI cliffs and $1,000 de minimis threshold", () => {
    for (const filingStatus of FILING_STATUSES) {
      const cliffAgi = filingStatus === "mfs" ? 7_500_000 : 15_000_000;
      const baseWages = 250_000_00;
      const probe = calculateReturn({ taxYear: 2025, filingStatus, state: "none", w2s: [w2Entry("w1", "primary", baseWages, 0)] });
      const currentTax = probe.federal.totalTaxCents;
      const priorTax = 20_000_00;

      const atCliff = calculateReturn({
        taxYear: 2025,
        filingStatus,
        state: "none",
        w2s: [w2Entry("w1", "primary", baseWages, priorTax)],
        form2210: { priorYearTaxCents: priorTax, priorYearAgiCents: cliffAgi },
      });
      expect(atCliff.invariants).toEqual([]);
      expect(atCliff.federal.form2210?.priorYearSafeHarborPercent).toBe(100);
      expect(atCliff.federal.form2210?.safeHarborMet).toBe(true);
      expect(atCliff.warnings.some((w) => w.code === "FORM_2210_SAFE_HARBOR_MISSED")).toBe(false);

      const aboveCliff = calculateReturn({
        taxYear: 2025,
        filingStatus,
        state: "none",
        w2s: [w2Entry("w1", "primary", baseWages, priorTax)],
        form2210: { priorYearTaxCents: priorTax, priorYearAgiCents: cliffAgi + 1 },
      });
      expect(aboveCliff.invariants).toEqual([]);
      expect(aboveCliff.federal.form2210?.priorYearSafeHarborPercent).toBe(110);
      expect(aboveCliff.federal.form2210?.safeHarborMet).toBe(false);
      expect(aboveCliff.federal.form2210?.shortfallCents).toBe(2_000_00);
      expect(aboveCliff.warnings.some((w) => w.code === "FORM_2210_SAFE_HARBOR_MISSED")).toBe(true);

      const underDeMinimis = calculateReturn({
        taxYear: 2025,
        filingStatus,
        state: "none",
        w2s: [w2Entry("w1", "primary", baseWages, currentTax - (FORM_2210_DE_MINIMIS_CENTS - 1))],
        form2210: { priorYearTaxCents: currentTax * 2, priorYearAgiCents: cliffAgi + 100_000 },
      });
      expect(underDeMinimis.federal.form2210?.deMinimisExempt).toBe(true);
      expect(underDeMinimis.federal.form2210?.safeHarborMet).toBe(true);
      expect(underDeMinimis.warnings.some((w) => w.code === "FORM_2210_SAFE_HARBOR_MISSED")).toBe(false);

      const atDeMinimisLowWithheld = calculateReturn({
        taxYear: 2025,
        filingStatus,
        state: "none",
        w2s: [w2Entry("w1", "primary", 30_000_00, 0)],
        form2210: { priorYearTaxCents: 10_000_00, priorYearAgiCents: cliffAgi },
      });
      const smallTax = atDeMinimisLowWithheld.federal.totalTaxCents;
      if (smallTax >= FORM_2210_DE_MINIMIS_CENTS) {
        const atExact = calculateReturn({
          taxYear: 2025,
          filingStatus,
          state: "none",
          w2s: [w2Entry("w1", "primary", 30_000_00, smallTax - FORM_2210_DE_MINIMIS_CENTS)],
          form2210: { priorYearTaxCents: 10_000_00, priorYearAgiCents: cliffAgi },
        });
        expect(atExact.federal.form2210?.deMinimisExempt).toBe(false);
        expect(atExact.federal.form2210?.safeHarborMet).toBe(false);
        expect(atExact.warnings.some((w) => w.code === "FORM_2210_SAFE_HARBOR_MISSED")).toBe(true);
      }
    }
  });

  it("Form 2210: satisfies safe harbor iff de minimis OR >= 90% current tax OR >= 100%/110% prior tax", () => {
    runProperty({
      name: "Form 2210 generalized safe-harbor equivalence",
      runs: 120,
      baseSeed: 0x2210_0001,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.cents(40_000, 400_000),
        withheldPct: rng.int(0, 105),
        estimatedCents: rng.bool(0.4) ? rng.cents(0, 30_000) : 0,
        priorYearTaxCents: rng.cents(0, 90_000),
        priorYearAgiCents: rng.cents(30_000, 300_000),
      }),
      check: ({ taxYear, filingStatus, wagesCents, withheldPct, estimatedCents, priorYearTaxCents, priorYearAgiCents }) => {
        const baseTax = calculateReturn({ taxYear, filingStatus, state: "none", w2s: [w2Entry("w1", "primary", wagesCents, 0)] }).federal
          .totalTaxCents;
        const withheldCents = Math.floor((baseTax * withheldPct) / 100);
        const res = calculateReturn({
          taxYear,
          filingStatus,
          state: "none",
          w2s: [w2Entry("w1", "primary", wagesCents, withheldCents)],
          fedEstimatedPaymentsCents: estimatedCents,
          form2210: { priorYearTaxCents, priorYearAgiCents },
        });
        expect(res.invariants).toEqual([]);
        const f = res.federal.form2210!;
        const agiCliff = filingStatus === "mfs" ? 7_500_000 : 15_000_000;
        const highIncome = priorYearAgiCents > agiCliff;
        const expectedPriorThreshold = highIncome ? applyRationalTestRate(priorYearTaxCents, 11n, 10n, false) : priorYearTaxCents;
        const expectedCurrentThreshold = applyRationalTestRate(baseTax, 9n, 10n, false);
        const expectedDeMinimis = Math.max(0, baseTax - withheldCents) < FORM_2210_DE_MINIMIS_CENTS;
        const totalPaid = withheldCents + estimatedCents;
        const expectedSafe = expectedDeMinimis || totalPaid >= expectedCurrentThreshold || totalPaid >= expectedPriorThreshold;
        expect(f.safeHarborMet).toBe(expectedSafe);
        expect(res.warnings.some((w) => w.code === "FORM_2210_SAFE_HARBOR_MISSED")).toBe(!expectedSafe);
        const sheet = buildFilingTransferSheet(res);
        expect(sheet.find((row) => row.form === "Form 2210" && row.line === "9")?.amountCents).toBe(
          Math.min(expectedCurrentThreshold, expectedPriorThreshold),
        );
      },
    });
  });
});
