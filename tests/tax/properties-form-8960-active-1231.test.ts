import { describe, expect, it } from "vitest";
import { FORM_8960_FIELDS, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const d = (dollars: number): number => dollars * 100;
const w2 = (box1WagesCents: number) => ({ id: "w1", owner: "primary" as const, employer: "OpCo", box1WagesCents, box2FedWithheldCents: 0 });
const lot = (gainLossCents: number, taxYear: number) => ({
  id: "lot-1",
  source: "1099-b" as const,
  broker: "Brokerage",
  description: "Index ETF",
  dateAcquired: `${taxYear - 2}-01-15`,
  dateSold: `${taxYear}-06-15`,
  term: "long" as const,
  basisReportedToIrs: true,
  proceedsCents: gainLossCents >= 0 ? d(500_000) + gainLossCents : d(500_000),
  costBasisCents: gainLossCents >= 0 ? d(500_000) : d(500_000) - gainLossCents,
});

const THRESHOLD_BY_STATUS: Record<FilingStatus, number> = { single: d(200_000), hoh: d(200_000), mfj: d(250_000), mfs: d(125_000) };

function roundNiitRate(baseCents: number, mode: RoundingMode): number {
  const clamped = Math.max(0, baseCents);
  if (mode === "cents") return Number((BigInt(clamped) * 38n + 500n) / 1000n);
  return Number(((BigInt(clamped) * 38n + 50_000n) / 100_000n) * 100n);
}

function oracleForm8960(params: {
  filingStatus: FilingStatus;
  mode: RoundingMode;
  agiCents: number;
  interestCents: number;
  line5aCents: number;
  activeNonTrading1231GainCents: number;
}) {
  const exclusionCents = Math.min(Math.max(0, params.line5aCents), Math.max(0, params.activeNonTrading1231GainCents));
  const line5bCents = exclusionCents > 0 ? -exclusionCents : 0;
  const line5dCents = params.line5aCents + line5bCents;
  const line8Cents = params.interestCents + line5dCents;
  const line12Cents = Math.max(0, line8Cents);
  const thresholdCents = THRESHOLD_BY_STATUS[params.filingStatus];
  const line15Cents = Math.max(0, params.agiCents - thresholdCents);
  const line16Cents = Math.min(line12Cents, line15Cents);
  const line17Cents = roundNiitRate(line16Cents, params.mode);
  return { line5aCents: params.line5aCents, line5bCents, line5dCents, line8Cents, line12Cents, line15Cents, line16Cents, line17Cents };
}

function runAndMap(draft: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(parsed);
  expect(result.invariants).toEqual([]);
  const form = mapForm8960Fields(parsed, result);
  expect(form.divergence).toBeUndefined();
  return { parsed, result, form };
}

describe("Form 8960 Line 5b exclusion for active K-1 Section 1231 gains", () => {
  it("excludes active non-trading S-Corp and Partnership K-1 Section 1231 gains across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const { result, form } = runAndMap({
        taxYear,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [w2(d(200_000))],
        scheduleK1s: [
          {
            id: "k1-active-scorp",
            entityName: "Active S-Corp",
            form: "1120S",
            materialParticipation: true,
            netSection1231GainCents: d(200_000),
          },
        ],
      });
      expect(result.federal.agiCents).toBe(d(400_000));
      expect(result.federal.scheduleD.allowableCapitalGainLossCents).toBe(d(200_000));
      expect(result.federal.niitCents).toBe(0);
      expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe("200,000");
      expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBe("-200,000");
      expect(form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe("0");
      expect(form.text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe("0");
      expect(form.text[FORM_8960_FIELDS.line12NetInvestmentIncome]).toBe("0");
      expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe("0");
    }

    runProperty({
      name: "active non-trading K-1 Section 1231 gain excluded on Line 5b",
      runs: 25,
      baseSeed: 0x8960_05b1,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        form: rng.pick(["1120S", "1065"] as const),
        wagesDollars: rng.int(150_000, 350_000),
        gainDollars: rng.int(10_000, 300_000),
      }),
      check: ({ taxYear, filingStatus, roundingMode, form: k1Form, wagesDollars, gainDollars }) => {
        const wagesCents = d(wagesDollars);
        const gainCents = d(gainDollars);
        const { result, form } = runAndMap({
          taxYear,
          filingStatus,
          state: "none",
          roundingMode,
          w2s: [w2(wagesCents)],
          scheduleK1s: [
            { id: "k1-active", entityName: "Active Trade", form: k1Form, materialParticipation: true, netSection1231GainCents: gainCents },
          ],
        });
        const expected = oracleForm8960({
          filingStatus,
          mode: roundingMode,
          agiCents: wagesCents + gainCents,
          interestCents: 0,
          line5aCents: gainCents,
          activeNonTrading1231GainCents: gainCents,
        });
        expect(result.federal.niitCents).toBe(expected.line17Cents);
        expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(expected.line5aCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBe(formatIrsDollarString(expected.line5bCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(formatIrsDollarString(expected.line5dCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expected.line17Cents, roundingMode));
      },
    });
  });

  it("keeps passive K-1 Section 1231 gains and trading-business K-1 Section 1231 gains in NII", () => {
    runProperty({
      name: "passive K-1 Section 1231 gain remains subject to NIIT with no Line 5b adjustment",
      runs: 15,
      baseSeed: 0x8960_05b2,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        form: rng.pick(["1120S", "1065"] as const),
        gainDollars: rng.int(50_000, 250_000),
      }),
      check: ({ taxYear, roundingMode, form: k1Form, gainDollars }) => {
        const wagesCents = d(250_000);
        const gainCents = d(gainDollars);
        const { result, form } = runAndMap({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [w2(wagesCents)],
          scheduleK1s: [
            {
              id: "k1-passive",
              entityName: "Passive Partnership",
              form: k1Form,
              materialParticipation: false,
              netSection1231GainCents: gainCents,
            },
          ],
        });
        const expected = oracleForm8960({
          filingStatus: "single",
          mode: roundingMode,
          agiCents: wagesCents + gainCents,
          interestCents: 0,
          line5aCents: gainCents,
          activeNonTrading1231GainCents: 0,
        });
        expect(result.federal.niitCents).toBe(expected.line17Cents);
        expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(expected.line5aCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBeUndefined();
        expect(form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(formatIrsDollarString(expected.line5dCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expected.line17Cents, roundingMode));
      },
    });

    runProperty({
      name: "trading-business K-1 Section 1231 gain remains subject to NIIT under IRC 1411(c)(2)",
      runs: 10,
      baseSeed: 0x8960_05b3,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        gainDollars: rng.int(50_000, 250_000),
      }),
      check: ({ taxYear, roundingMode, gainDollars }) => {
        const wagesCents = d(250_000);
        const gainCents = d(gainDollars);
        const { result, form } = runAndMap({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [w2(wagesCents)],
          form4797Section1231GainCents: gainCents,
          k1s: [
            {
              entityName: "Commodities Trading LP",
              entityType: "P",
              tradingFinancialInstrumentsOrCommodities: true,
              nonpassiveSection1231GainCents: gainCents,
            },
          ],
        });
        const expected = oracleForm8960({
          filingStatus: "single",
          mode: roundingMode,
          agiCents: wagesCents + gainCents,
          interestCents: 0,
          line5aCents: gainCents,
          activeNonTrading1231GainCents: 0,
        });
        expect(result.federal.niitCents).toBe(expected.line17Cents);
        expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(expected.line5aCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBeUndefined();
        expect(form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(formatIrsDollarString(expected.line5dCents, roundingMode));
      },
    });
  });

  it("caps Line 5b when capital losses offset active Section 1231 gains and ignores active Section 1231 losses", () => {
    runProperty({
      name: "capital gains and losses interact accurately with Line 5b cap",
      runs: 25,
      baseSeed: 0x8960_05b4,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        active1231Dollars: rng.int(50_000, 200_000),
        personalCapDollars: rng.int(-250_000, 100_000),
        interestDollars: rng.int(5_000, 50_000),
      }),
      check: ({ taxYear, roundingMode, active1231Dollars, personalCapDollars, interestDollars }) => {
        const wagesCents = d(250_000);
        const active1231Cents = d(active1231Dollars);
        const personalCapCents = d(personalCapDollars);
        const interestCents = d(interestDollars);
        const netCapCents = active1231Cents + personalCapCents;
        const line5aCents = Math.max(-d(3_000), netCapCents);
        const { result, form } = runAndMap({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [w2(wagesCents)],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interestCents }],
          capitalLots: [lot(personalCapCents, taxYear)],
          scheduleK1s: [
            {
              id: "k1-active-cap",
              entityName: "Active S-Corp",
              form: "1120S",
              materialParticipation: true,
              netSection1231GainCents: active1231Cents,
            },
          ],
        });
        const expected = oracleForm8960({
          filingStatus: "single",
          mode: roundingMode,
          agiCents: wagesCents + interestCents + line5aCents,
          interestCents,
          line5aCents,
          activeNonTrading1231GainCents: active1231Cents,
        });
        expect(result.federal.niitCents).toBe(expected.line17Cents);
        if (expected.line5bCents !== 0) {
          expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBe(formatIrsDollarString(expected.line5bCents, roundingMode));
        } else {
          expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBeUndefined();
        }
        if (line5aCents !== 0) {
          expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(expected.line5aCents, roundingMode));
          expect(form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(formatIrsDollarString(expected.line5dCents, roundingMode));
        }
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expected.line17Cents, roundingMode));
      },
    });

    const { result, form } = runAndMap({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [w2(d(300_000))],
      capitalLots: [lot(d(40_000), 2025)],
      scheduleK1s: [
        {
          id: "k1-active-loss",
          entityName: "Active Loss S-Corp",
          form: "1120S",
          materialParticipation: true,
          netSection1231GainCents: -d(25_000),
        },
      ],
    });
    const expectedLossCase = oracleForm8960({
      filingStatus: "single",
      mode: "wholeDollar",
      agiCents: d(300_000) + d(40_000) - d(25_000),
      interestCents: 0,
      line5aCents: d(40_000),
      activeNonTrading1231GainCents: 0,
    });
    expect(result.federal.niitCents).toBe(expectedLossCase.line17Cents);
    expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe("40,000");
    expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBeUndefined();
    expect(form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe("40,000");
  });

  it("caps Line 5b at net Section 1231 Schedule D gain after offsetting Section 1231 losses and 1231(c) recapture", () => {
    runProperty({
      name: "offsetting Section 1231 losses and 1231(c) recapture do not shield personal capital gains",
      runs: 25,
      baseSeed: 0x8960_05b5,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        active1231Dollars: rng.int(100_000, 250_000),
        other1231LossDollars: rng.int(0, 200_000),
        recaptureDollars: rng.int(0, 200_000),
        personalLtcgDollars: rng.int(20_000, 180_000),
      }),
      check: ({ taxYear, roundingMode, active1231Dollars, other1231LossDollars, recaptureDollars, personalLtcgDollars }) => {
        const wagesCents = d(250_000);
        const active1231Cents = d(active1231Dollars);
        const other1231LossCents = d(other1231LossDollars);
        const recaptureCents = d(recaptureDollars);
        const personalLtcgCents = d(personalLtcgDollars);
        const net1231Cents = active1231Cents - other1231LossCents;
        const recapturedCents = Math.min(Math.max(0, net1231Cents), recaptureCents);
        const net1231ScheduleDGainCents = Math.max(0, net1231Cents) - recapturedCents;
        const line5aCents = personalLtcgCents + net1231ScheduleDGainCents;
        const { result, form } = runAndMap({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [w2(wagesCents)],
          capitalLots: [lot(personalLtcgCents, taxYear)],
          form4797Section1231GainCents: -other1231LossCents,
          priorNonrecapturedSection1231LossCents: recaptureCents,
          scheduleK1s: [
            {
              id: "k1-active-1231",
              entityName: "Active OpCo",
              form: "1120S",
              materialParticipation: true,
              netSection1231GainCents: active1231Cents,
            },
          ],
        });
        const expected = oracleForm8960({
          filingStatus: "single",
          mode: roundingMode,
          agiCents: wagesCents + personalLtcgCents + net1231Cents,
          interestCents: 0,
          line5aCents,
          activeNonTrading1231GainCents: Math.min(active1231Cents, net1231ScheduleDGainCents),
        });
        expect(result.federal.niitCents).toBe(expected.line17Cents);
        expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(expected.line5aCents, roundingMode));
        if (expected.line5bCents !== 0) {
          expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBe(formatIrsDollarString(expected.line5bCents, roundingMode));
        } else {
          expect(form.text[FORM_8960_FIELDS.line5bAdjustment]).toBeUndefined();
        }
        expect(form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(formatIrsDollarString(expected.line5dCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expected.line17Cents, roundingMode));
      },
    });
  });
});
