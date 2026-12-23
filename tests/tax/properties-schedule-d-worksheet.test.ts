import { describe, expect, it } from "vitest";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { calculateQdcgTax, calculateScheduleDTaxWorksheet, taxTableMidpointCents } from "../../src/tax/brackets.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/form-1040x.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function oracleRound(num: bigint, den: bigint, mode: RoundingMode): number {
  if (num <= 0n) return 0;
  if (mode === "wholeDollar") {
    return Number(((num + 50n * den) / (100n * den)) * 100n);
  }
  return Number((2n * num + den) / (2n * den));
}

function oracleOrdinaryTax(taxableCents: number, year: TaxYear, status: FilingStatus, mode: RoundingMode): number {
  const { ordinaryBrackets } = taxParamsFor(year, status).federal;
  const effective = mode === "wholeDollar" && taxableCents < 10_000_000 ? taxTableMidpointCents(taxableCents) : taxableCents;
  if (effective <= 0) return 0;
  let num = 0n;
  let prev = 0;
  for (const bracket of ordinaryBrackets) {
    if (effective <= prev) break;
    const upper = bracket.upToCents === Number.POSITIVE_INFINITY ? effective : Math.min(effective, bracket.upToCents);
    const slice = upper - prev;
    if (slice > 0) {
      num += BigInt(slice) * BigInt(Math.round(bracket.rate * 100));
    }
    prev = upper;
  }
  return oracleRound(num, 100n, mode);
}

function oracleScheduleDTaxWorksheet(
  line1TaxableCents: number,
  line10NetCapGainCents: number,
  schDLine19Unrecap1250Cents: number,
  schDLine18Rate28Cents: number,
  year: TaxYear,
  status: FilingStatus,
  mode: RoundingMode,
  qualifyingSurvivingSpouse = false,
  line9CapCents = line10NetCapGainCents,
): { ordinaryTaxCents: number; preferentialTaxCents: number; incomeTaxCents: number } {
  const { ordinaryBrackets, ltcgBrackets } = taxParamsFor(year, status, qualifyingSurvivingSpouse).federal;
  const line46RegularTax = oracleOrdinaryTax(line1TaxableCents, year, status, mode);
  const line10 = Math.max(0, line10NetCapGainCents);
  if (line1TaxableCents <= 0 || line10 <= 0) {
    return { ordinaryTaxCents: line46RegularTax, preferentialTaxCents: 0, incomeTaxCents: line46RegularTax };
  }
  const line9 = Math.min(line10, Math.max(0, line9CapCents));
  const s1250 = Math.min(line9, Math.max(0, schDLine19Unrecap1250Cents));
  const rate28 = Math.max(0, schDLine18Rate28Cents);
  const line11 = s1250 + rate28;
  const line12 = Math.min(line9, line11);
  const line13 = line10 - line12;
  const line14 = Math.max(0, line1TaxableCents - line13);
  const line15 = ltcgBrackets[0]?.upToCents ?? 0;
  const line16 = Math.min(line1TaxableCents, line15);
  const line17 = Math.min(line14, line16);
  const line18 = Math.max(0, line1TaxableCents - line10);
  const line19 = ordinaryBrackets[3]?.upToCents ?? 0;
  const line20 = Math.min(line14, line19);
  const line21 = Math.max(line18, line20);
  const line22 = Math.max(0, line16 - line17);
  const line24 = Math.min(line1TaxableCents, line13);
  const line25 = line22;
  const line26 = Math.max(0, line24 - line25);
  const line27 = ltcgBrackets[1]?.upToCents ?? 0;
  const line28 = Math.min(line1TaxableCents, line27);
  const line29 = line21 + line22;
  const line30 = Math.max(0, line28 - line29);
  const line31 = Math.min(line26, line30);
  const line33 = line25 + line31;
  const line34 = Math.max(0, line24 - line33);
  const ltcgTax =
    mode === "wholeDollar"
      ? oracleRound(BigInt(line31) * 15n, 100n, mode) + oracleRound(BigInt(line34) * 20n, 100n, mode)
      : oracleRound(BigInt(line31) * 15n + BigInt(line34) * 20n, 100n, mode);
  const line37 = line10 + line21;
  const line38 = line1TaxableCents;
  const line39 = Math.max(0, line37 - line38);
  const line40 = Math.max(0, s1250 - line39);
  const line41 = oracleRound(BigInt(line40) * 25n, 100n, mode);
  const line42 = line21 + line22 + line31 + line34 + line40;
  const line43 = Math.max(0, line1TaxableCents - line42);
  const line44 = oracleRound(BigInt(line43) * 28n, 100n, mode);
  const line45Ordinary = oracleOrdinaryTax(line21, year, status, mode);
  const preferential = ltcgTax + line41 + line44;
  const line45Total = line45Ordinary + preferential;
  if (line46RegularTax < line45Total) {
    return { ordinaryTaxCents: line46RegularTax, preferentialTaxCents: 0, incomeTaxCents: line46RegularTax };
  }
  return { ordinaryTaxCents: line45Ordinary, preferentialTaxCents: preferential, incomeTaxCents: line45Total };
}

describe("property: IRS Schedule D Tax Worksheet matches independent line-by-line oracle (2022-2026)", () => {
  it("matches exact 2025 Single reproduction cases for Bug 1 ($101,569), Bug 2 ($14,114), and control ($41,147)", () => {
    const params = taxParamsFor(2025, "single");
    const bug1 = calculateScheduleDTaxWorksheet(d(580_000), d(400_000), d(50_000), params, "cents", 0);
    expect(bug1.incomeTaxCents).toBe(d(101_569));
    expect(bug1).toEqual(oracleScheduleDTaxWorksheet(d(580_000), d(400_000), d(50_000), 0, 2025, "single", "cents"));

    const bug2 = calculateScheduleDTaxWorksheet(d(100_000), d(80_000), 0, params, "cents", d(40_000));
    expect(bug2.incomeTaxCents).toBe(d(14_114));
    expect(bug2).toEqual(oracleScheduleDTaxWorksheet(d(100_000), d(80_000), 0, d(40_000), 2025, "single", "cents"));

    const control = calculateScheduleDTaxWorksheet(d(220_000), d(100_000), d(50_000), params, "cents", 0);
    expect(control.incomeTaxCents).toBe(d(41_147));
    expect(control).toEqual(oracleScheduleDTaxWorksheet(d(220_000), d(100_000), d(50_000), 0, 2025, "single", "cents"));

    const negOrdLow = calculateScheduleDTaxWorksheet(d(50_000), d(80_000), d(30_000), params, "cents", d(40_000));
    expect(negOrdLow.incomeTaxCents).toBe(480_900);
    expect(negOrdLow).toEqual(oracleScheduleDTaxWorksheet(d(50_000), d(80_000), d(30_000), d(40_000), 2025, "single", "cents"));

    const negOrdHigh = calculateScheduleDTaxWorksheet(d(300_000), d(320_000), d(250_000), params, "cents", d(50_000));
    expect(negOrdHigh).toEqual(oracleScheduleDTaxWorksheet(d(300_000), d(320_000), d(250_000), d(50_000), 2025, "single", "cents"));
  });

  it("zero-cent delta on 24%-ceiling crossings, 28% gains below 28% bracket, negative ordinary income, and combined 1250 + 28% across 2022-2026, all 5 statuses (including QSS), and both modes", () => {
    const statusVariants: readonly [FilingStatus, boolean][] = [
      ["single", false],
      ["mfj", false],
      ["hoh", false],
      ["mfs", false],
      ["mfj", true],
    ];
    for (const year of TAX_YEARS) {
      for (const [status, qss] of statusVariants) {
        const params = taxParamsFor(year, status, qss);
        const c24 = params.federal.ordinaryBrackets[3]?.upToCents ?? 0;
        const l0 = params.federal.ltcgBrackets[0]?.upToCents ?? 0;
        const l15 = params.federal.ltcgBrackets[1]?.upToCents ?? 0;
        const scenarios: readonly [number, number, number, number][] = [
          [c24 - d(15_000) + d(50_000) + (l15 - c24 + d(20_000)), d(50_000) + (l15 - c24 + d(20_000)), d(50_000), 0],
          [l0 + d(30_000), d(60_000), 0, d(30_000)],
          [c24 + d(120_000), d(150_000), d(40_000), d(50_000)],
          [c24 + d(40_000), d(90_000), d(30_000), d(30_000)],
          [c24 + d(200_000), d(200_000), d(80_000), d(70_000)],
          [d(50_000), d(80_000), d(30_000), d(40_000)],
          [c24 + d(50_000), c24 + d(100_000), d(100_000), d(100_000)],
          [c24 + d(100_000), c24 + d(120_000), c24 + d(50_000), d(50_000)],
          [d(85_000) + 49, d(45_000) + 37, d(12_000) + 19, d(18_000) + 23],
          [d(99_975), d(30_000), d(10_000), d(10_000)],
          [d(50_000), 0, d(10_000), d(5_000)],
          [0, d(10_000), d(5_000), d(5_000)],
        ];
        for (const mode of MODES) {
          for (const [ti, ncg, s1250, rate28] of scenarios) {
            const got = calculateScheduleDTaxWorksheet(ti, ncg, s1250, params, mode, rate28);
            const want = oracleScheduleDTaxWorksheet(ti, ncg, s1250, rate28, year, status, mode, qss);
            expect(got).toEqual(want);
            expect(got.ordinaryTaxCents + got.preferentialTaxCents).toBe(got.incomeTaxCents);
            expect(got.ordinaryTaxCents).toBeGreaterThanOrEqual(0);
            expect(got.preferentialTaxCents).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
  });

  it("matches calculateQdcgTax identically on the fast path when s1250 <= 0 and rate28 <= 0", () => {
    for (const year of TAX_YEARS) {
      for (const status of STATUSES) {
        const params = taxParamsFor(year, status);
        for (const mode of MODES) {
          for (const [ti, ncg] of [
            [d(40_000), d(15_000)],
            [d(250_000), d(100_000)],
            [d(700_000), d(400_000)],
          ] as const) {
            expect(calculateScheduleDTaxWorksheet(ti, ncg, 0, params, mode, 0)).toEqual(calculateQdcgTax(ti, ncg, params, mode));
            expect(calculateScheduleDTaxWorksheet(ti, ncg, -100, params, mode, -50)).toEqual(calculateQdcgTax(ti, ncg, params, mode));
          }
        }
      }
    }
  });

  it("randomized oracle differential across 2022-2026, all statuses, and both rounding modes", () => {
    runProperty({
      name: "schedule-d-worksheet-oracle-differential",
      runs: 400,
      baseSeed: 0x5c4d_1250,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        ti: rng.cents(0, 900_000),
        ncg: rng.cents(0, 900_000),
        s1250: rng.bool(0.2) ? 0 : rng.cents(0, 400_000),
        rate28: rng.bool(0.2) ? 0 : rng.cents(0, 400_000),
      }),
      check: (s) => {
        const params = taxParamsFor(s.year, s.status);
        const got = calculateScheduleDTaxWorksheet(s.ti, s.ncg, s.s1250, params, s.mode, s.rate28);
        const want = oracleScheduleDTaxWorksheet(s.ti, s.ncg, s.s1250, s.rate28, s.year, s.status, s.mode);
        expect(got).toEqual(want);
        expect(got.ordinaryTaxCents).toBeGreaterThanOrEqual(0);
        expect(got.preferentialTaxCents).toBeGreaterThanOrEqual(0);
        expect(got.ordinaryTaxCents + got.preferentialTaxCents).toBe(got.incomeTaxCents);
        const regular = oracleOrdinaryTax(s.ti, s.year, s.status, s.mode);
        expect(got.incomeTaxCents).toBeLessThanOrEqual(regular);
      },
    });
  });

  it("propagates exact Schedule D worksheet tax into Form 8615 Lines 9, 10, and 18 across 2022-2026", () => {
    for (const year of TAX_YEARS) {
      for (const mode of MODES) {
        const input: TaxReturnInputDraft = {
          taxYear: year,
          filingStatus: "single",
          primaryClaimable: true,
          roundingMode: mode,
          state: "none",
          form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: d(20_000) }],
          form8615: {
            childSubjectToKiddieTax: true,
            parentFilingStatus: "mfj",
            parentTaxableIncomeCents: d(100_000),
            parentQualifiedDividendsAndLtcgCents: d(20_000),
            parentRate28GainCents: d(5_000),
            parentUnrecapturedSection1250GainCents: d(5_000),
          },
        };
        const result = calculateReturn(input);
        const f = result.federal.form8615;
        if (!f) throw new Error("expected form8615 result");
        const wantLine10 = oracleScheduleDTaxWorksheet(d(100_000), d(20_000), d(5_000), d(5_000), year, "mfj", mode).incomeTaxCents;
        const wantLine9 = oracleScheduleDTaxWorksheet(
          d(100_000) + f.line5NetUnearnedIncomeCents,
          d(20_000),
          d(5_000),
          d(5_000),
          year,
          "mfj",
          mode,
        ).incomeTaxCents;
        expect(f.line10ParentTaxOnLine6Cents).toBe(wantLine10);
        expect(f.line9TaxOnLine8Cents).toBe(wantLine9);
        expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
        expect(result.invariants).toEqual([]);
      }
    }
  });

  it("applies Form 4952 investment interest election before the Schedule D Tax Worksheet when 28% rate gain is present", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", employer: "Co", owner: "primary", box1WagesCents: d(200_000), box2FedWithheldCents: 0 }],
      form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: d(40_000), box1bQualifiedDividendsCents: d(40_000) }],
      form6252: {
        description: "Collectible coin installment",
        sellingPriceCents: d(80_000),
        adjustedBasisCents: d(20_000),
        paymentsReceivedCurrentYearCents: d(80_000),
        rate28GainCents: d(60_000),
      },
      scheduleA: { mortgageInterestCents: d(15_000), investmentInterest: { expensesCents: d(20_000), electionCents: d(20_000) } },
    };
    const result = calculateReturn(input);
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(result.federal.form4952?.electedQualifiedDividendsAndLtcgCents).toBe(d(20_000));
    const expected = oracleScheduleDTaxWorksheet(
      result.federal.taxableIncomeCents,
      d(80_000),
      0,
      d(60_000),
      2025,
      "single",
      "cents",
      false,
      d(40_000),
    );
    expect(result.federal.incomeTaxCents).toBe(expected.incomeTaxCents);
    expect(result.federal.ordinaryTaxCents).toBe(expected.ordinaryTaxCents);
    expect(result.federal.preferentialTaxCents).toBe(expected.preferentialTaxCents);
    expect(result.invariants).toEqual([]);
  });
});

function oracleLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents" || cents === 0) return cents;
  const sign = cents < 0 ? -1 : 1;
  return sign * Number(((BigInt(Math.abs(cents)) + 50n) / 100n) * 100n);
}

interface DivSpec {
  box2a: number;
  box2b: number;
  box2d: number;
}

function oracleForm1099DivScheduleD(
  year: TaxYear,
  status: FilingStatus,
  mode: RoundingMode,
  wagesCents: number,
  divs: readonly DivSpec[],
  priorStLossCents: number,
  priorLtLossCents: number,
) {
  let sum2a = 0;
  let sum2b = 0;
  let sum2d = 0;
  for (const div of divs) {
    const c2b = Math.min(div.box2b, div.box2a);
    const c2d = Math.min(div.box2d, div.box2a - c2b);
    sum2a += div.box2a;
    sum2b += c2b;
    sum2d += c2d;
  }
  const box2aTotal = oracleLine(sum2a, mode);
  const box2bTotal = oracleLine(sum2b, mode);
  const box2dTotal = oracleLine(sum2d, mode);
  const netSt = -oracleLine(priorStLossCents, mode);
  const priorLt = oracleLine(priorLtLossCents, mode);
  const netLt = box2aTotal - priorLt;
  const combined = netSt + netLt;
  const bothGains = netLt > 0 && combined > 0;
  const prefCapGain = bothGains ? Math.min(netLt, combined) : 0;
  const netStLoss = Math.max(0, -netSt);
  const rate28 = box2dTotal > 0 ? Math.min(prefCapGain, Math.max(0, box2dTotal - netStLoss - priorLt)) : 0;
  const unrecap1250 =
    box2bTotal > 0 ? Math.min(prefCapGain, Math.max(0, Math.min(box2bTotal, box2bTotal + box2dTotal + netSt - priorLt))) : 0;
  const params = taxParamsFor(year, status);
  const allowableCap = combined >= 0 ? combined : -Math.min(-combined, params.federal.capitalLossDeductionLimitCents);
  const agi = oracleLine(wagesCents, mode) + allowableCap;
  const taxableIncome = Math.max(0, agi - params.federal.standardDeductionCents);
  const tax = oracleScheduleDTaxWorksheet(taxableIncome, prefCapGain, unrecap1250, rate28, year, status, mode);
  return { bothGains, rate28, unrecap1250, taxableIncome, tax };
}

describe("property: Form 1099-DIV Boxes 2b and 2d route into Schedule D rate-gain totals (2022-2026)", () => {
  it("matches exact 2025 single $100,000 Box 2a ($50k Box 2b / $50k Box 2d) statutory income tax ($78,523)", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", employer: "Co", owner: "primary", box1WagesCents: d(250_000), box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "div-1",
          payer: "Fund",
          box1aOrdinaryDividendsCents: 0,
          box2aCapitalGainDistCents: d(100_000),
          box2bUnrecap1250GainCents: d(50_000),
          box2dCollectiblesGainCents: d(50_000),
        },
      ],
    };
    const result = calculateReturn(input);
    expect(result.federal.scheduleD.unrecapturedSection1250GainCents).toBe(d(50_000));
    expect(result.federal.scheduleD.rate28GainCents).toBe(d(50_000));
    expect(result.federal.incomeTaxCents).toBe(d(78_523));
    const mixed = calculateReturn({
      ...input,
      priorShortTermLossCarryforwardCents: d(10_000),
      priorLongTermLossCarryforwardCents: d(5_000),
    });
    expect(mixed.federal.scheduleD.rate28GainCents).toBe(d(35_000));
    expect(mixed.federal.scheduleD.unrecapturedSection1250GainCents).toBe(d(50_000));
    const fields = mapScheduleDFields(input, result);
    expect(fields.text[SCHEDULE_D_FIELDS.line18Rate28Gain]).toBe("50,000.00");
    expect(fields.text[SCHEDULE_D_FIELDS.line19Unrecaptured1250Gain]).toBe("50,000.00");
    const want = oracleForm1099DivScheduleD(
      2025,
      "single",
      "cents",
      d(250_000),
      [{ box2a: d(100_000), box2b: d(50_000), box2d: d(50_000) }],
      0,
      0,
    );
    expect(result.federal.incomeTaxCents).toBe(want.tax.incomeTaxCents);
    expect(result.federal.ordinaryTaxCents).toBe(want.tax.ordinaryTaxCents);
    expect(result.federal.preferentialTaxCents).toBe(want.tax.preferentialTaxCents);
    const mapped = mapScheduleDFields(input, result);
    expect(mapped.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(false);
    expect(result.invariants).toEqual([]);
  });

  it("clamps per-form Box 2b and Box 2d to Box 2a and reports Schedule D Tax Worksheet on Form 1040-X for Box 2b-only gains", () => {
    const clampedInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", employer: "Co", owner: "primary", box1WagesCents: d(250_000), box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "div-1",
          payer: "Malformed Fund",
          box1aOrdinaryDividendsCents: 0,
          box2aCapitalGainDistCents: d(40_000),
          box2bUnrecap1250GainCents: d(30_000),
          box2dCollectiblesGainCents: d(25_000),
        },
      ],
    };
    const clampedResult = calculateReturn(clampedInput);
    expect(clampedResult.federal.scheduleD.unrecapturedSection1250GainCents).toBe(d(30_000));
    expect(clampedResult.federal.scheduleD.rate28GainCents).toBe(d(10_000));
    expect(clampedResult.invariants).toEqual([]);

    const box2bOnlyBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", employer: "Co", owner: "primary", box1WagesCents: d(250_000), box2FedWithheldCents: 0 }],
    };
    const box2bOnlyAmended: TaxReturnInputDraft = {
      ...box2bOnlyBase,
      form1099Divs: [
        {
          id: "div-1",
          payer: "REIT",
          box1aOrdinaryDividendsCents: 0,
          box2aCapitalGainDistCents: d(50_000),
          box2bUnrecap1250GainCents: d(50_000),
        },
      ],
    };
    const box2bOnlyResult = calculateReturn(box2bOnlyAmended);
    expect(box2bOnlyResult.federal.scheduleD.unrecapturedSection1250GainCents).toBe(d(50_000));
    expect(box2bOnlyResult.federal.scheduleD.rate28GainCents).toBeUndefined();
    const mapped = mapScheduleDFields(box2bOnlyAmended, box2bOnlyResult);
    expect(mapped.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(false);
    const amendment = calculateAmendment(
      TaxReturnInputSchema.parse(box2bOnlyAmended),
      { original: box2bOnlyBase, previouslyAdjusted: false, reason: "income", confirmed: true, paidCents: 0, overpaymentCents: 0 },
      calculateReturn,
    );
    expect(amendment.taxMethod).toContain("Schedule D Tax Worksheet");
  });

  it("randomized end-to-end oracle differential across 2022-2026, all statuses, both modes, multiple 1099-DIVs, ST losses, and prior LT carryforwards", () => {
    runProperty({
      name: "form1099-div-box2b-box2d-schedule-d-oracle",
      runs: 200,
      baseSeed: 0x1099_2b2d,
      generate: (rng) => {
        const divCount = rng.int(1, 3);
        const divs: DivSpec[] = [];
        for (let i = 0; i < divCount; i++) {
          const box2a = rng.cents(0, 120_000);
          const malformed = rng.bool(0.15);
          const box2b = rng.bool(0.2) ? 0 : malformed ? rng.cents(0, 150_000) : rng.cents(0, Math.floor(box2a / 100));
          const rem = Math.max(0, box2a - box2b);
          const box2d = rng.bool(0.2) ? 0 : malformed ? rng.cents(0, 150_000) : rng.cents(0, Math.floor(rem / 100));
          divs.push({ box2a, box2b, box2d });
        }
        return {
          year: rng.pick(TAX_YEARS),
          status: rng.pick(STATUSES),
          mode: rng.pick(MODES),
          wagesCents: rng.cents(0, 450_000),
          divs,
          priorStLossCents: rng.bool(0.45) ? 0 : rng.cents(0, 80_000),
          priorLtLossCents: rng.bool(0.45) ? 0 : rng.cents(0, 80_000),
        };
      },
      check: (s) => {
        const input: TaxReturnInputDraft = {
          taxYear: s.year,
          filingStatus: s.status,
          roundingMode: s.mode,
          state: "none",
          w2s: [{ id: "w2-1", employer: "Co", owner: "primary", box1WagesCents: s.wagesCents, box2FedWithheldCents: 0 }],
          form1099Divs: s.divs.map((div, idx) => ({
            id: `div-${idx + 1}`,
            payer: `Fund ${idx + 1}`,
            box1aOrdinaryDividendsCents: 0,
            box2aCapitalGainDistCents: div.box2a,
            box2bUnrecap1250GainCents: div.box2b,
            box2dCollectiblesGainCents: div.box2d,
          })),
          priorShortTermLossCarryforwardCents: s.priorStLossCents,
          priorLongTermLossCarryforwardCents: s.priorLtLossCents,
        };
        const result = calculateReturn(input);
        const want = oracleForm1099DivScheduleD(s.year, s.status, s.mode, s.wagesCents, s.divs, s.priorStLossCents, s.priorLtLossCents);
        expect(result.federal.taxableIncomeCents).toBe(want.taxableIncome);
        expect(result.federal.scheduleD.rate28GainCents).toBe(want.rate28 > 0 ? want.rate28 : undefined);
        expect(result.federal.scheduleD.unrecapturedSection1250GainCents).toBe(want.unrecap1250 > 0 ? want.unrecap1250 : undefined);
        expect(result.federal.incomeTaxCents).toBe(want.tax.incomeTaxCents);
        expect(result.federal.ordinaryTaxCents).toBe(want.tax.ordinaryTaxCents);
        expect(result.federal.preferentialTaxCents).toBe(want.tax.preferentialTaxCents);
        const mapped = mapScheduleDFields(input, result);
        if (want.bothGains) {
          expect(mapped.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(want.rate28 === 0 && want.unrecap1250 === 0);
        } else {
          expect(mapped.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBeUndefined();
        }
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
