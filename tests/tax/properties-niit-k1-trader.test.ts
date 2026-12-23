import { describe, expect, it } from "vitest";
import { FORM_8960_FIELDS, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const thresholdCents = d(200_000);

function oracleNiitCents(niiCents: number, agiCents: number, mode: RoundingMode): number {
  const baseCents = Math.max(0, Math.min(niiCents, agiCents - thresholdCents));
  if (mode === "cents") return Number((BigInt(baseCents) * 38n + 500n) / 1000n);
  return Number(((BigInt(baseCents) * 38n + 50_000n) / 100_000n) * 100n);
}

function runForm(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  const form = mapForm8960Fields(input, result);
  expect(form.divergence).toBeUndefined();
  return { input, result, form };
}

describe("Form 8960 active K-1 and section 475(f) trader net investment income", () => {
  it("excludes active non-passive K-1 profit from NII and reports it as a negative Form 8960 line 4b adjustment", () => {
    runProperty({
      name: "active K-1 owner on 500k income pays zero NIIT on active profit",
      runs: 8,
      baseSeed: 0x1411_0001,
      generate: (rng) => ({ roundingMode: rng.pick(["cents", "wholeDollar"] as const), entityType: rng.pick(["P", "S"] as const) }),
      check: ({ roundingMode, entityType }) => {
        const { result, form } = runForm({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode,
          k1s: [{ entityName: "Active Operations", entityType, nonpassiveIncomeCents: d(500_000) }],
        });
        expect(result.federal.agiCents).toBe(d(500_000));
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(500_000));
        expect(result.federal.niitCents).toBe(0);
        expect(form.text[FORM_8960_FIELDS.line4aRentalIncome]).toBe(formatIrsDollarString(d(500_000), roundingMode));
        expect(form.text[FORM_8960_FIELDS.line4bRentalAdjustment]).toBe(formatIrsDollarString(-d(500_000), roundingMode));
        expect(form.text[FORM_8960_FIELDS.line4cRentalIncome]).toBe(formatIrsDollarString(0, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe(formatIrsDollarString(0, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line12NetInvestmentIncome]).toBe(formatIrsDollarString(0, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(0, roundingMode));
      },
    });
    const { result } = runForm({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      k1s: [{ entityName: "Active S Corp", entityType: "S", nonpassiveIncomeCents: d(500_000) }],
    });
    expect(result.federal.niitCents).not.toBe(d(11_400));
  });

  it("keeps non-passive K-1 trading in financial instruments or commodities in NII", () => {
    runProperty({
      name: "trading K-1 remains subject to 3.8% NIIT",
      runs: 4,
      baseSeed: 0x1411_0002,
      generate: (rng) => ({ roundingMode: rng.pick(["cents", "wholeDollar"] as const) }),
      check: ({ roundingMode }) => {
        const { result } = runForm({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode,
          k1s: [
            {
              entityName: "Active Commodities LP",
              entityType: "P",
              nonpassiveIncomeCents: d(500_000),
              tradingFinancialInstrumentsOrCommodities: true,
            },
          ],
        });
        expect(result.federal.agiCents).toBe(d(500_000));
        expect(result.federal.niitCents).toBe(oracleNiitCents(d(500_000), d(500_000), roundingMode));
      },
    });
  });

  it("still taxes passive K-1 income at 3.8% above the MAGI threshold", () => {
    runProperty({
      name: "passive K-1 income remains subject to 3.8% NIIT",
      runs: 12,
      baseSeed: 0x1411_0003,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        incomeDollars: rng.pick([500_000, 500_000, 300_000, 750_000]),
      }),
      check: ({ roundingMode, incomeDollars }) => {
        const incomeCents = d(incomeDollars);
        const { result, form } = runForm({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode,
          k1s: [{ entityName: "Passive Holdings LP", entityType: "P", passiveIncomeCents: incomeCents }],
        });
        expect(result.federal.agiCents).toBe(incomeCents);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(incomeCents);
        expect(result.federal.niitCents).toBe(oracleNiitCents(incomeCents, incomeCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line4aRentalIncome]).toBe(formatIrsDollarString(incomeCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line4bRentalAdjustment]).toBeUndefined();
        expect(form.text[FORM_8960_FIELDS.line4cRentalIncome]).toBe(formatIrsDollarString(incomeCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(result.federal.niitCents, roundingMode));
      },
    });
    const { result } = runForm({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      k1s: [{ entityName: "Passive Fund LP", entityType: "P", passiveIncomeCents: d(500_000) }],
    });
    expect(result.federal.niitCents).toBe(d(11_400));
  });

  it("includes section 475(f) mark-to-market trader ordinary gains in NII and Form 8960 line 7", () => {
    runProperty({
      name: "section 475(f) trader gain above threshold pays 3.8% NIIT",
      runs: 12,
      baseSeed: 0x1411_0004,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        gainDollars: rng.pick([500_000, 500_000, 300_000, 750_000]),
      }),
      check: ({ roundingMode, gainDollars }) => {
        const gainCents = d(gainDollars);
        const { result, form } = runForm({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode,
          traderMtm: {
            hasSection475Election: true,
            electionDate: "2025-01-01",
            adjustments: [
              {
                description: "Mark-to-market trading gain",
                dateAcquired: "2025-01-02",
                dateSold: "2025-12-31",
                proceedsCents: gainCents,
                costBasisCents: 0,
              },
            ],
          },
        });
        expect(result.federal.agiCents).toBe(gainCents);
        expect(result.federal.form4797OrdinaryLossCents).toBe(gainCents);
        expect(result.federal.traderMtm?.netOrdinaryGainLossCents).toBe(gainCents);
        expect(result.federal.niitCents).toBe(oracleNiitCents(gainCents, gainCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line7OtherModifications]).toBe(formatIrsDollarString(gainCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe(formatIrsDollarString(gainCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(result.federal.niitCents, roundingMode));
      },
    });
    const { result, form } = runForm({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      traderMtm: {
        hasSection475Election: true,
        electionDate: "2025-01-01",
        adjustments: [
          {
            description: "Section 475(f) trading gain",
            dateAcquired: "2025-01-02",
            dateSold: "2025-12-31",
            proceedsCents: d(500_000),
            costBasisCents: 0,
          },
        ],
      },
    });
    expect(result.federal.niitCents).toBe(d(11_400));
    expect(form.text[FORM_8960_FIELDS.line7OtherModifications]).toBe("500,000");
    expect(form.text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe("500,000");
    expect(form.text[FORM_8960_FIELDS.line15Excess]).toBe("300,000");
    expect(form.text[FORM_8960_FIELDS.line16Base]).toBe("300,000");
    expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe("11,400");
  });
});
