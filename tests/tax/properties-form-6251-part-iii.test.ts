import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { FORM_8801_FIELDS, mapForm8801Fields } from "../../src/export/federal/f8801-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type Status = FilingStatus | "qss";
type Year = 2025 | 2026;

const STATUSES: readonly Status[] = ["single", "mfj", "hoh", "mfs", "qss"];
const YEARS: readonly Year[] = [2025, 2026];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

interface StatutoryAmtTable {
  exemptionCents: number;
  phaseoutStartCents: number;
  phaseoutPercent: bigint;
  rate28ThresholdCents: number;
  ltcg0TopCents: number;
  ltcg15TopCents: number;
}

const STATUTORY_TABLES: Record<Year, Record<Status, StatutoryAmtTable>> = {
  2025: {
    single: {
      exemptionCents: 8_810_000,
      phaseoutStartCents: 62_635_000,
      phaseoutPercent: 25n,
      rate28ThresholdCents: 23_910_000,
      ltcg0TopCents: 4_835_000,
      ltcg15TopCents: 53_340_000,
    },
    mfj: {
      exemptionCents: 13_700_000,
      phaseoutStartCents: 125_270_000,
      phaseoutPercent: 25n,
      rate28ThresholdCents: 23_910_000,
      ltcg0TopCents: 9_670_000,
      ltcg15TopCents: 60_005_000,
    },
    hoh: {
      exemptionCents: 8_810_000,
      phaseoutStartCents: 62_635_000,
      phaseoutPercent: 25n,
      rate28ThresholdCents: 23_910_000,
      ltcg0TopCents: 6_475_000,
      ltcg15TopCents: 56_670_000,
    },
    mfs: {
      exemptionCents: 6_850_000,
      phaseoutStartCents: 62_635_000,
      phaseoutPercent: 25n,
      rate28ThresholdCents: 11_955_000,
      ltcg0TopCents: 4_835_000,
      ltcg15TopCents: 30_000_000,
    },
    qss: {
      exemptionCents: 13_700_000,
      phaseoutStartCents: 125_270_000,
      phaseoutPercent: 25n,
      rate28ThresholdCents: 23_910_000,
      ltcg0TopCents: 9_670_000,
      ltcg15TopCents: 60_005_000,
    },
  },
  2026: {
    single: {
      exemptionCents: 9_010_000,
      phaseoutStartCents: 50_000_000,
      phaseoutPercent: 50n,
      rate28ThresholdCents: 24_450_000,
      ltcg0TopCents: 4_945_000,
      ltcg15TopCents: 54_550_000,
    },
    mfj: {
      exemptionCents: 14_020_000,
      phaseoutStartCents: 100_000_000,
      phaseoutPercent: 50n,
      rate28ThresholdCents: 24_450_000,
      ltcg0TopCents: 9_890_000,
      ltcg15TopCents: 61_370_000,
    },
    hoh: {
      exemptionCents: 9_010_000,
      phaseoutStartCents: 50_000_000,
      phaseoutPercent: 50n,
      rate28ThresholdCents: 24_450_000,
      ltcg0TopCents: 6_620_000,
      ltcg15TopCents: 57_960_000,
    },
    mfs: {
      exemptionCents: 7_010_000,
      phaseoutStartCents: 50_000_000,
      phaseoutPercent: 50n,
      rate28ThresholdCents: 12_225_000,
      ltcg0TopCents: 4_945_000,
      ltcg15TopCents: 30_685_000,
    },
    qss: {
      exemptionCents: 14_020_000,
      phaseoutStartCents: 100_000_000,
      phaseoutPercent: 50n,
      rate28ThresholdCents: 24_450_000,
      ltcg0TopCents: 9_890_000,
      ltcg15TopCents: 61_370_000,
    },
  },
};

function roundRational(num: bigint, den: bigint, mode: RoundingMode): number {
  if (mode === "wholeDollar") {
    return Number(((num + 50n * den) / (100n * den)) * 100n);
  }
  return Number((2n * num + den) / (2n * den));
}

function oracleAmtBracketTax(amountCents: number, rate28ThresholdCents: number, mode: RoundingMode): number {
  const low = BigInt(Math.min(amountCents, rate28ThresholdCents));
  const high = BigInt(Math.max(0, amountCents - rate28ThresholdCents));
  return roundRational(low * 26n + high * 28n, 100n, mode);
}

function oracleForm6251PartThree(
  year: Year,
  status: Status,
  mode: RoundingMode,
  amtTaxableExcessCents: number,
  taxableIncomeCents: number,
  netCapitalGainCents: number,
  unrecaptured1250Cents: number,
  rate28GainCents: number,
) {
  const table = STATUTORY_TABLES[year][status];
  const line12 = Math.max(0, amtTaxableExcessCents);
  const ncg = Math.max(0, netCapitalGainCents);
  const line14 = unrecaptured1250Cents;
  const line15 = ncg - rate28GainCents;
  const line13 = line15 - line14;
  const line22 = Math.min(line12, line13);
  const line36 = Math.min(line14, line12 - line22);
  const line16 = line22 + line36;
  const line17 = Math.max(0, line12 - ncg + rate28GainCents);
  const line18 = oracleAmtBracketTax(line17, table.rate28ThresholdCents, mode);
  const line19 = table.ltcg0TopCents;
  const line20 = Math.max(0, taxableIncomeCents - line13);
  const line21 = Math.max(0, line19 - line20);
  const line23 = Math.min(line21, line22);
  const line24 = line22 - line23;
  const line25 = table.ltcg15TopCents;
  const line26 = line21;
  const joint = status === "mfj" || status === "qss";
  const limit = year === 2025 ? (joint ? 394600 : 197300) : joint ? 403550 : status === "hoh" ? 201750 : 201775;
  const line27 = [Math.max(0, taxableIncomeCents - ncg), d(limit), line20].sort((a, b) => a - b)[1] ?? 0;
  const line28 = line26 + line27;
  const line29 = Math.max(0, line25 - line28);
  const line33 = Math.max(0, line24 - line29);
  const line30 = line24 - line33;
  const line31 = roundRational(BigInt(line30) * 15n, 100n, mode);
  const line32 = line22 - line33;
  const line34 = roundRational(BigInt(line33), 5n, mode);
  const line35 = line12 - line36;
  const line37 = roundRational(BigInt(line36) * 25n, 100n, mode);
  const line38 = line18 + line31 + line34 + line37;
  const line39 = oracleAmtBracketTax(line12, table.rate28ThresholdCents, mode);
  const line40 = Math.min(line38, line39);
  return {
    lines: [
      line12,
      line13,
      line14,
      line15,
      line16,
      line17,
      line18,
      line19,
      line20,
      line21,
      line22,
      line23,
      line24,
      line25,
      line26,
      line27,
      line28,
      line29,
      line30,
      line31,
      line32,
      line33,
      line34,
      line35,
      line36,
      line37,
      line38,
      line39,
      line40,
    ] as const,
    line13,
    line14,
    line15,
    line16,
    line17,
    line20,
    line22,
    line36,
    line37,
    line38,
    line39,
    line40,
  };
}

function oracleAmtExcess(year: Year, status: Status, mode: RoundingMode, rawAmtiCents: number): number {
  const table = STATUTORY_TABLES[year][status];
  const zeroAt = BigInt(table.phaseoutStartCents) + (BigInt(table.exemptionCents) * 100n) / table.phaseoutPercent;
  const mfsAdjustment =
    status === "mfs"
      ? Math.min(
          table.exemptionCents,
          roundRational(BigInt(Math.max(0, Number(BigInt(rawAmtiCents) - zeroAt))) * table.phaseoutPercent, 100n, mode),
        )
      : 0;
  const amti = rawAmtiCents + mfsAdjustment;
  const reduction = roundRational(BigInt(Math.max(0, amti - table.phaseoutStartCents)) * table.phaseoutPercent, 100n, mode);
  const exemption = Math.max(0, table.exemptionCents - reduction);
  return Math.max(0, amti - exemption);
}

const d = (dollars: number) => Math.round(dollars * 100);

function field(n: number) {
  const key = FORM_6251_FIELDS.partThree[n];
  if (!key) throw new Error("Missing Part III field");
  return key;
}

describe("Form 6251 Part III and PDF export parity", () => {
  it("rounds four cents in each of the 15% and 20% bands on separate IRS lines", () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 54914996, box2FedWithheldCents: 0 }],
      form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: 8, box1bQualifiedDividendsCents: 8 }],
      isoBargainElementCents: 1000000,
    });
    const mapped = mapForm6251Fields(parsed, calculateReturn(parsed));
    expect(mapped.text[field(30)]).toBe("0.04");
    expect(mapped.text[field(31)]).toBe("0.01");
    expect(mapped.text[field(33)]).toBe("0.04");
    expect(mapped.text[field(34)]).toBe("0.01");
  });

  it("matches the 2025 single-filer Case A reproduction with $100,000 Form 6252 Section 1250 gain", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: d(200_000), box2FedWithheldCents: 0 }],
      isoBargainElementCents: d(200_000),
      form6252: {
        description: "Installment sale",
        sellingPriceCents: d(100_000),
        adjustedBasisCents: 0,
        paymentsReceivedCurrentYearCents: d(100_000),
        unrecapturedSection1250GainCents: d(100_000),
      },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(parsed);
    const form = result.federal.form6251;
    if (!form) throw new Error("Expected Form 6251");
    expect(result.invariants).toEqual([]);
    expect(form.tentativeMinimumTaxCents).toBe(d(107_550));
    expect(form.amtCents).toBe(d(45_613.5));
    expect(result.federal.amtCents).toBe(d(45_613.5));
    expect(form.unrecapturedSection1250GainCents).toBe(d(100_000));

    const mapped = mapForm6251Fields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[field(13)]).toBe("0.00");
    expect(mapped.text[field(14)]).toBe("100,000.00");
    expect(mapped.text[field(15)]).toBe("100,000.00");
    expect(mapped.text[field(20)]).toBe("284,250.00");
    expect(mapped.text[field(27)]).toBe("197,300.00");
    expect(mapped.text[field(22)]).toBe("0.00");
    expect(mapped.text[field(36)]).toBe("100,000.00");
    expect(mapped.text[field(37)]).toBe("25,000.00");
    expect(mapped.text[field(40)]).toBe("107,550.00");
    expect(mapped.text[FORM_6251_FIELDS.line7]).toBe("107,550.00");
  });

  it("matches the 2025 single-filer Form 8801 reproduction with $100,000 Form 6252 Section 1250 gain", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: d(400_000), box2FedWithheldCents: 0 }],
      priorYearAmtCreditCents: d(35_000),
      form6252: {
        description: "Installment sale",
        sellingPriceCents: d(100_000),
        adjustedBasisCents: 0,
        paymentsReceivedCurrentYearCents: d(100_000),
        unrecapturedSection1250GainCents: d(100_000),
      },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(parsed);
    const form = result.federal.form6251;
    if (!form) throw new Error("Expected Form 6251");
    expect(result.invariants).toEqual([]);
    expect(form.tentativeMinimumTaxCents).toBe(d(107_550));
    expect(form.priorYearAmtCreditUsedCents).toBe(d(21_484.75));
    expect(form.amtCreditCarryforwardOutCents).toBe(d(13_515.25));
    expect(result.federal.priorYearAmtCreditUsedCents).toBe(d(21_484.75));
    expect(result.federal.amtCreditCarryforwardOutCents).toBe(d(13_515.25));

    const mapped6251 = mapForm6251Fields(parsed, result);
    expect(mapped6251.divergence).toBeUndefined();
    expect(mapped6251.text[field(14)]).toBe("100,000.00");
    expect(mapped6251.text[field(37)]).toBe("25,000.00");
    expect(mapped6251.text[FORM_6251_FIELDS.line9TentativeMinimumTax]).toBe("107,550.00");

    const mapped8801 = mapForm8801Fields(parsed, result);
    expect(mapped8801.divergence).toBeUndefined();
    expect(mapped8801.text[FORM_8801_FIELDS.line23TentativeMinimumTax]).toBe("107,550.00");
    expect(mapped8801.text[FORM_8801_FIELDS.line25MinimumTaxCredit]).toBe("21,484.75");
    expect(mapped8801.text[FORM_8801_FIELDS.line26CarryforwardOut]).toBe("13,515.25");
  });

  it("matches the independent IRS Form 6251 Part III worksheet across all statuses, years, rounding modes, and gain mixes", () => {
    runProperty({
      name: "form-6251-part-iii-independent-oracle",
      runs: 250,
      baseSeed: 0x6251_1250,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        wages: rng.int(10_000, 600_000) * 100,
        iso: rng.pick([0, rng.int(50_000, 350_000) * 100]),
        qdiv: rng.pick([0, rng.int(1_000, 400_000) * 100]),
        plainLtcg: rng.pick([0, rng.int(1_000, 400_000) * 100]),
        s1250: rng.pick([0, rng.int(1_000, 200_000) * 100]),
        rate28: rng.pick([0, rng.int(1_000, 150_000) * 100]),
        priorMtc: rng.pick([0, rng.int(1_000, 80_000) * 100]),
      }),
      check: ({ year, status, mode, wages, iso, qdiv, plainLtcg, s1250, rate28, priorMtc }) => {
        const installmentGain = plainLtcg + s1250 + rate28;
        const draft: TaxReturnInputDraft = {
          taxYear: year,
          filingStatus: status === "qss" ? "mfj" : status,
          ...(status === "qss" && { qualifyingSurvivingSpouse: true }),
          roundingMode: mode,
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          ...(qdiv > 0 && {
            form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: qdiv, box1bQualifiedDividendsCents: qdiv }],
          }),
          ...(installmentGain > 0 && {
            form6252: {
              description: "Mixed capital gain sale",
              sellingPriceCents: installmentGain,
              adjustedBasisCents: 0,
              paymentsReceivedCurrentYearCents: installmentGain,
              unrecapturedSection1250GainCents: s1250,
              rate28GainCents: rate28,
            },
          }),
          isoBargainElementCents: iso,
          priorYearAmtCreditCents: priorMtc,
        };
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);
        expect(result.invariants).toEqual([]);
        const form = result.federal.form6251;
        if (!form) return;

        const rawAmti = form.amtiCents - form.mfsHighIncomeAdjustmentCents;
        const expectedExcess = oracleAmtExcess(year, status, mode, rawAmti);
        expect(form.amtTaxableExcessCents).toBe(expectedExcess);

        const expectedPart3 = oracleForm6251PartThree(
          year,
          status,
          mode,
          expectedExcess,
          result.federal.taxableIncomeCents,
          qdiv + installmentGain,
          s1250,
          rate28,
        );
        expect(form.tentativeMinimumTaxBeforeFtcCents).toBe(expectedPart3.line40);
        expect(form.tentativeMinimumTaxCents).toBe(expectedPart3.line40);
        expect(form.amtCents).toBe(Math.max(0, expectedPart3.line40 - result.federal.incomeTaxCents));

        const expectedCreditLimit = Math.max(0, (form.form8801NetRegularTaxCents ?? 0) - expectedPart3.line40);
        const expectedUsed = Math.min(priorMtc, expectedCreditLimit);
        expect(form.priorYearAmtCreditUsedCents).toBe(expectedUsed);
        expect(form.amtCreditCarryforwardOutCents).toBe(priorMtc - expectedUsed);

        const mapped6251 = mapForm6251Fields(parsed, result);
        expect(mapped6251.divergence).toBeUndefined();
        expect(mapped6251.text[FORM_6251_FIELDS.line7]).toBe(formatIrsDollarString(expectedPart3.line40, mode));
        if (expectedPart3.line16 > 0) {
          for (const [offset, amount] of expectedPart3.lines.entries()) {
            const lineNum = offset + 12;
            expect(mapped6251.text[field(lineNum)]).toBe(formatIrsDollarString(amount, mode));
          }
        } else {
          expect(mapped6251.text[field(12)]).toBeUndefined();
        }

        if (priorMtc > 0) {
          const mapped8801 = mapForm8801Fields(parsed, result);
          expect(mapped8801.divergence).toBeUndefined();
          expect(mapped8801.text[FORM_8801_FIELDS.line23TentativeMinimumTax]).toBe(formatIrsDollarString(expectedPart3.line40, mode));
          expect(mapped8801.text[FORM_8801_FIELDS.line25MinimumTaxCredit]).toBe(formatIrsDollarString(expectedUsed, mode));
          expect(mapped8801.text[FORM_8801_FIELDS.line26CarryforwardOut]).toBe(formatIrsDollarString(priorMtc - expectedUsed, mode));
        }
      },
    });
  });

  it("keeps 28% rate gain in Line 17 (excluded from Lines 13 and 15) with zero export divergences", () => {
    runProperty({
      name: "form-6251-part-iii-rate28-exclusion",
      runs: 80,
      baseSeed: 0x6251_2800,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        wages: rng.int(100_000, 400_000) * 100,
        iso: rng.int(100_000, 300_000) * 100,
        rate28: rng.int(10_000, 200_000) * 100,
        s1250: rng.pick([0, rng.int(10_000, 100_000) * 100]),
      }),
      check: ({ year, status, mode, wages, iso, rate28, s1250 }) => {
        const totalGain = rate28 + s1250;
        const draft: TaxReturnInputDraft = {
          taxYear: year,
          filingStatus: status === "qss" ? "mfj" : status,
          ...(status === "qss" && { qualifyingSurvivingSpouse: true }),
          roundingMode: mode,
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          isoBargainElementCents: iso,
          form6252: {
            description: "Collectibles and 1250 sale",
            sellingPriceCents: totalGain,
            adjustedBasisCents: 0,
            paymentsReceivedCurrentYearCents: totalGain,
            unrecapturedSection1250GainCents: s1250,
            rate28GainCents: rate28,
          },
        };
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);
        const form = result.federal.form6251;
        if (!form) throw new Error("Expected Form 6251");
        const expected = oracleForm6251PartThree(
          year,
          status,
          mode,
          form.amtTaxableExcessCents,
          result.federal.taxableIncomeCents,
          totalGain,
          s1250,
          rate28,
        );
        expect(expected.line13).toBe(0);
        expect(expected.line15).toBe(s1250);
        expect(form.tentativeMinimumTaxBeforeFtcCents).toBe(expected.line40);
        expect(form.rate28GainCents).toBe(rate28);
        const mapped = mapForm6251Fields(parsed, result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[FORM_6251_FIELDS.line7]).toBe(formatIrsDollarString(expected.line40, mode));
      },
    });
  });
});
