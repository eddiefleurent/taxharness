import { describe, expect, it } from "vitest";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS, mapAz140NrFields, mapAz140PyFields } from "../../src/export/states/az-pynr-field-maps.js";
import { AZ_140_FIELDS, mapAz140Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";

const d = (dollars: number) => dollars * 100;

function azW2(wagesCents: number) {
  return {
    id: "w-az",
    owner: "primary" as const,
    employer: "Sonoran Synthetic LLC",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    state: "AZ",
    box17StateWithheldCents: 0,
  };
}

function capLot(id: string, term: "short" | "long", gainLossCents: number) {
  return {
    id,
    source: "1099-b" as const,
    broker: "Synthetic Brokerage",
    description: `${term}-${id}`,
    term,
    proceedsCents: Math.max(gainLossCents, 0),
    costBasisCents: gainLossCents < 0 ? -gainLossCents : 0,
  };
}

const FULL_OFFSET_SINGLE_150K: Record<TaxYear, { taxableCents: number; taxCents: number; uncappedUnderstatementCents: number }> = {
  2022: { taxableCents: d(137_050), taxCents: 396_088, uncappedUnderstatementCents: d(745) },
  2023: { taxableCents: d(136_150), taxCents: 340_375, uncappedUnderstatementCents: d(625) },
  2024: { taxableCents: d(135_400), taxCents: 338_500, uncappedUnderstatementCents: d(625) },
  2025: { taxableCents: d(134_250), taxCents: 335_625, uncappedUnderstatementCents: d(625) },
  2026: { taxableCents: d(133_900), taxCents: 334_750, uncappedUnderstatementCents: d(625) },
};

const PARTIAL_OFFSET_SINGLE_190K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(167_050), taxCents: 485_488 },
  2023: { taxableCents: d(166_150), taxCents: 415_375 },
  2024: { taxableCents: d(165_400), taxCents: 413_500 },
  2025: { taxableCents: d(164_250), taxCents: 410_625 },
  2026: { taxableCents: d(163_900), taxCents: 409_750 },
};

const NET_LOSS_SINGLE_147K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(134_050), taxCents: 387_148 },
  2023: { taxableCents: d(133_150), taxCents: 332_875 },
  2024: { taxableCents: d(132_400), taxCents: 331_000 },
  2025: { taxableCents: d(131_250), taxCents: 328_125 },
  2026: { taxableCents: d(130_900), taxCents: 327_250 },
};

const NO_ST_LOSS_SINGLE_250K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(212_050), taxCents: 619_588 },
  2023: { taxableCents: d(211_150), taxCents: 527_875 },
  2024: { taxableCents: d(210_400), taxCents: 526_000 },
  2025: { taxableCents: d(209_250), taxCents: 523_125 },
  2026: { taxableCents: d(208_900), taxCents: 522_250 },
};

const POS_ST_GAIN_SINGLE_280K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(242_050), taxCents: 708_988 },
  2023: { taxableCents: d(241_150), taxCents: 602_875 },
  2024: { taxableCents: d(240_400), taxCents: 601_000 },
  2025: { taxableCents: d(239_250), taxCents: 598_125 },
  2026: { taxableCents: d(238_900), taxCents: 597_250 },
};

const PY_FULL_OFFSET_HALF_100K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(37_050), taxCents: 98_088 },
  2023: { taxableCents: d(36_150), taxCents: 90_375 },
  2024: { taxableCents: d(35_400), taxCents: 88_500 },
  2025: { taxableCents: d(34_250), taxCents: 85_625 },
  2026: { taxableCents: d(33_900), taxCents: 84_750 },
};

const NR_FULL_OFFSET_HALF_100K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(43_525), taxCents: 117_384 },
  2023: { taxableCents: d(43_075), taxCents: 107_688 },
  2024: { taxableCents: d(42_700), taxCents: 106_750 },
  2025: { taxableCents: d(42_125), taxCents: 105_313 },
  2026: { taxableCents: d(41_950), taxCents: 104_875 },
};

const PY_PARTIAL_OFFSET_HALF_140K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(52_050), taxCents: 142_788 },
  2023: { taxableCents: d(51_150), taxCents: 127_875 },
  2024: { taxableCents: d(50_400), taxCents: 126_000 },
  2025: { taxableCents: d(49_250), taxCents: 123_125 },
  2026: { taxableCents: d(48_900), taxCents: 122_250 },
};

const NR_PARTIAL_OFFSET_HALF_140K: Record<TaxYear, { taxableCents: number; taxCents: number }> = {
  2022: { taxableCents: d(58_525), taxCents: 162_084 },
  2023: { taxableCents: d(58_075), taxCents: 145_188 },
  2024: { taxableCents: d(57_700), taxCents: 144_250 },
  2025: { taxableCents: d(57_125), taxCents: 142_813 },
  2026: { taxableCents: d(56_950), taxCents: 142_375 },
};

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

describe("Arizona LTCG subtraction cap (A.R.S. 43-1022(25) / Form 140 Line 24 Worksheet)", () => {
  it("eliminates the 25% LTCG subtraction on Form 140 and PDF export when short-term losses fully offset long-term gains (2022-2026)", () => {
    for (const taxYear of YEARS) {
      const input: TaxReturnInputDraft = {
        taxYear,
        state: "AZ",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [azW2(d(150_000))],
        capitalLots: [capLot("lt", "long", d(100_000)), capLot("st", "short", -d(100_000))],
      };
      const result = calculateReturn(input);
      const wagesOnly = calculateReturn({ taxYear, state: "AZ", filingStatus: "single", roundingMode: "cents", w2s: [azW2(d(150_000))] });
      const expected = FULL_OFFSET_SINGLE_150K[taxYear];
      expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(d(100_000));
      expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(0);
      expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
      expect(result.state.totalTaxCents).toBe(expected.taxCents);
      expect(result.state.totalTaxCents).toBe(wagesOnly.state.totalTaxCents);
      expect(expected.uncappedUnderstatementCents).toBe(taxYear === 2022 ? d(745) : d(625));
      const pdf = mapAz140Fields(input, result.state, result);
      expect(pdf.text[AZ_140_FIELDS.ltcgSubtraction]).toBe("0");
    }
  });

  it("caps the 25% LTCG subtraction at federal net capital gain on partial short-term loss offset (2022-2026)", () => {
    for (const taxYear of YEARS) {
      const input: TaxReturnInputDraft = {
        taxYear,
        state: "AZ",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [azW2(d(150_000))],
        capitalLots: [capLot("lt", "long", d(100_000)), capLot("st", "short", -d(60_000))],
      };
      const result = calculateReturn(input);
      const expected = PARTIAL_OFFSET_SINGLE_190K[taxYear];
      expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(d(100_000));
      expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(d(40_000));
      expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
      expect(result.state.totalTaxCents).toBe(expected.taxCents);
      const pdf = mapAz140Fields(input, result.state, result);
      expect(pdf.text[AZ_140_FIELDS.ltcgSubtraction]).toBe("10000");
    }
  });

  it("clamps the LTCG subtraction to zero without going negative on net capital loss and carryforward offsets (2022-2026)", () => {
    for (const taxYear of YEARS) {
      const currentYearLossInput: TaxReturnInputDraft = {
        taxYear,
        state: "AZ",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [azW2(d(150_000))],
        capitalLots: [capLot("lt", "long", d(40_000)), capLot("st", "short", -d(70_000))],
      };
      const carryforwardLossInput: TaxReturnInputDraft = {
        taxYear,
        state: "AZ",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [azW2(d(150_000))],
        capitalLots: [capLot("lt", "long", d(50_000))],
        priorShortTermLossCarryforwardCents: d(80_000),
      };
      const expected = NET_LOSS_SINGLE_147K[taxYear];
      for (const input of [currentYearLossInput, carryforwardLossInput]) {
        const result = calculateReturn(input);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBeGreaterThan(0);
        expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(-d(30_000));
        expect(result.federal.agiCents).toBe(d(147_000));
        expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
        expect(result.state.totalTaxCents).toBe(expected.taxCents);
        const pdf = mapAz140Fields(input, result.state, result);
        expect(pdf.text[AZ_140_FIELDS.ltcgSubtraction]).toBe("0");
      }
    }
  });

  it("preserves the full 25% LTCG subtraction when short-term gain is zero or positive (2022-2026)", () => {
    for (const taxYear of YEARS) {
      const noStInput: TaxReturnInputDraft = {
        taxYear,
        state: "AZ",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [azW2(d(150_000))],
        capitalLots: [capLot("lt", "long", d(100_000))],
      };
      const noStResult = calculateReturn(noStInput);
      expect(noStResult.state.taxableIncomeCents).toBe(NO_ST_LOSS_SINGLE_250K[taxYear].taxableCents);
      expect(noStResult.state.totalTaxCents).toBe(NO_ST_LOSS_SINGLE_250K[taxYear].taxCents);
      expect(mapAz140Fields(noStInput, noStResult.state, noStResult).text[AZ_140_FIELDS.ltcgSubtraction]).toBe("25000");

      const posStInput: TaxReturnInputDraft = {
        taxYear,
        state: "AZ",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [azW2(d(150_000))],
        capitalLots: [capLot("lt", "long", d(100_000)), capLot("st", "short", d(30_000))],
      };
      const posStResult = calculateReturn(posStInput);
      expect(posStResult.state.taxableIncomeCents).toBe(POS_ST_GAIN_SINGLE_280K[taxYear].taxableCents);
      expect(posStResult.state.totalTaxCents).toBe(POS_ST_GAIN_SINGLE_280K[taxYear].taxCents);
      expect(mapAz140Fields(posStInput, posStResult.state, posStResult).text[AZ_140_FIELDS.ltcgSubtraction]).toBe("25000");
    }
  });

  it("caps prorated LTCG subtraction on Form 140PY, Form 140NR, and their PDF exports at 50% apportionment (2022-2026)", () => {
    for (const taxYear of YEARS) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const entry = { state: "AZ" as const, residency, apportionmentRatio: 0.5 };
        const fullOffsetInput: TaxReturnInputDraft = {
          taxYear,
          state: "AZ",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [azW2(d(100_000))],
          capitalLots: [capLot("lt", "long", d(100_000)), capLot("st", "short", -d(100_000))],
          partYearStates: [entry],
        };
        const fullOffsetResult = calculateReturn(fullOffsetInput);
        const fullOffsetRow = fullOffsetResult.stateReturns?.[0];
        if (!fullOffsetRow) throw new Error("Missing Arizona return for fullOffsetRow");
        const fullExpected = residency === "part_year" ? PY_FULL_OFFSET_HALF_100K[taxYear] : NR_FULL_OFFSET_HALF_100K[taxYear];
        expect(fullOffsetRow.formName).toBe(residency === "part_year" ? "Form 140PY" : "Form 140NR");
        expect(fullOffsetRow.taxableIncomeCents).toBe(fullExpected.taxableCents);
        expect(fullOffsetRow.totalTaxCents).toBe(fullExpected.taxCents);

        const partialOffsetInput: TaxReturnInputDraft = {
          taxYear,
          state: "AZ",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [azW2(d(100_000))],
          capitalLots: [capLot("lt", "long", d(100_000)), capLot("st", "short", -d(60_000))],
          partYearStates: [entry],
        };
        const partialOffsetResult = calculateReturn(partialOffsetInput);
        const partialOffsetRow = partialOffsetResult.stateReturns?.[0];
        if (!partialOffsetRow) throw new Error("Missing Arizona return for partialOffsetRow");
        const partialExpected = residency === "part_year" ? PY_PARTIAL_OFFSET_HALF_140K[taxYear] : NR_PARTIAL_OFFSET_HALF_140K[taxYear];
        expect(partialOffsetRow.taxableIncomeCents).toBe(partialExpected.taxableCents);
        expect(partialOffsetRow.totalTaxCents).toBe(partialExpected.taxCents);

        if (residency === "part_year") {
          expect(mapAz140PyFields(fullOffsetInput, fullOffsetRow, fullOffsetResult, entry).text[AZ_140PY_FIELDS.ltcgSubtraction37]).toBe(
            "0",
          );
          expect(
            mapAz140PyFields(partialOffsetInput, partialOffsetRow, partialOffsetResult, entry).text[AZ_140PY_FIELDS.ltcgSubtraction37],
          ).toBe("5000");
        } else {
          expect(mapAz140NrFields(fullOffsetInput, fullOffsetRow, fullOffsetResult, entry).text[AZ_140NR_FIELDS.ltcgSubtraction38]).toBe(
            "0",
          );
          expect(
            mapAz140NrFields(partialOffsetInput, partialOffsetRow, partialOffsetResult, entry).text[AZ_140NR_FIELDS.ltcgSubtraction38],
          ).toBe("5000");
        }
      }
    }
  });

  it("handles missing federal.scheduleD safely in Form 140, Form 140PY, and Form 140NR PDF exports", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [azW2(d(100_000))],
    };
    const base = calculateReturn(input);
    const withoutScheduleD: TaxCalculationResult = Object.assign({}, base, {
      federal: Object.assign({}, base.federal, { scheduleD: undefined }),
    });
    expect(mapAz140Fields(input, base.state, withoutScheduleD).text[AZ_140_FIELDS.ltcgSubtraction]).toBe("0");

    const pyEntry = { state: "AZ" as const, residency: "part_year" as const, apportionmentRatio: 0.5 };
    const pyInput: TaxReturnInputDraft = { ...input, partYearStates: [pyEntry] };
    const pyResult = calculateReturn(pyInput);
    const pyRow = pyResult.stateReturns?.[0];
    expect(pyRow?.formName).toBe("Form 140PY");
    if (pyRow) {
      const pyWithoutScheduleD: TaxCalculationResult = Object.assign({}, pyResult, {
        federal: Object.assign({}, pyResult.federal, { scheduleD: undefined }),
      });
      expect(mapAz140PyFields(pyInput, pyRow, pyWithoutScheduleD, pyEntry).text[AZ_140PY_FIELDS.ltcgSubtraction37]).toBe("0");
    }

    const nrEntry = { state: "AZ" as const, residency: "nonresident" as const, apportionmentRatio: 0.5 };
    const nrInput: TaxReturnInputDraft = { ...input, partYearStates: [nrEntry] };
    const nrResult = calculateReturn(nrInput);
    const nrRow = nrResult.stateReturns?.[0];
    expect(nrRow?.formName).toBe("Form 140NR");
    if (nrRow) {
      const nrWithoutScheduleD: TaxCalculationResult = Object.assign({}, nrResult, {
        federal: Object.assign({}, nrResult.federal, { scheduleD: undefined }),
      });
      expect(mapAz140NrFields(nrInput, nrRow, nrWithoutScheduleD, nrEntry).text[AZ_140NR_FIELDS.ltcgSubtraction38]).toBe("0");
    }
  });
});
