import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type FilingStatus, TAX_YEARS, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm461, taxParamsFor } from "../../src/tax/index.js";
import { lot, runProperty } from "../helpers/tax-property-harness.js";

const FORM_461_THRESHOLDS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { mfj: 540_000_00, single: 270_000_00, hoh: 270_000_00, mfs: 270_000_00 },
  2023: { mfj: 578_000_00, single: 289_000_00, hoh: 289_000_00, mfs: 289_000_00 },
  2024: { mfj: 610_000_00, single: 305_000_00, hoh: 305_000_00, mfs: 305_000_00 },
  2025: { mfj: 626_000_00, single: 313_000_00, hoh: 313_000_00, mfs: 313_000_00 },
  2026: { mfj: 512_000_00, single: 256_000_00, hoh: 256_000_00, mfs: 256_000_00 },
};

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const WARNING_CODE = "EXCESS_BUSINESS_LOSS_LIMITED_FORM_461";

function dollars(amount: number): number {
  return amount * 100;
}

function buildDraft(taxYear: TaxYear, filingStatus: FilingStatus, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(600_000), box2FedWithheldCents: 0 }],
    federalDependentCredits: { dependents: [] },
    ...overrides,
  };
}

interface Form461Section1231OracleInput {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  wagesCents: number;
  scheduleCNetProfitCents: number;
  section1231NetGainLossCents: number;
  priorNonrecaptured1231LossCents: number;
  nonBusinessCapitalGainLossCents: number;
}

function independentForm461Oracle(input: Form461Section1231OracleInput) {
  const capitalLossCapCents = input.filingStatus === "mfs" ? dollars(1_500) : dollars(3_000);

  let form4797OrdinaryCents = 0;
  let section1231CapitalGainCents = 0;
  if (input.section1231NetGainLossCents < 0) {
    form4797OrdinaryCents = input.section1231NetGainLossCents;
  } else if (input.section1231NetGainLossCents > 0) {
    const recapturedOrdinaryCents = Math.min(input.section1231NetGainLossCents, Math.max(0, input.priorNonrecaptured1231LossCents));
    form4797OrdinaryCents = recapturedOrdinaryCents;
    section1231CapitalGainCents = input.section1231NetGainLossCents - recapturedOrdinaryCents;
  }

  const combinedScheduleDCents = section1231CapitalGainCents + input.nonBusinessCapitalGainLossCents;
  const allowableCapitalGainLossCents = Math.max(combinedScheduleDCents, -capitalLossCapCents);

  const line2Cents = input.scheduleCNetProfitCents;
  const line3Cents = allowableCapitalGainLossCents;
  const line4Cents = form4797OrdinaryCents;
  const line5Cents = 0;
  const line6Cents = 0;
  const line8Cents = 0;
  const line9Cents = line2Cents + line3Cents + line4Cents + line5Cents + line6Cents + line8Cents;

  const businessCapitalGainInLine3Cents = line3Cents > 0 ? Math.min(section1231CapitalGainCents, line3Cents) : 0;
  const line10Cents = line3Cents > 0 ? line3Cents - businessCapitalGainInLine3Cents : 0;
  const line11Cents = line3Cents < 0 ? -line3Cents : 0;
  const line12Cents = line10Cents - line11Cents;
  const line13Cents = line12Cents === 0 ? 0 : -line12Cents;

  const line14Cents = line9Cents + line13Cents;
  const line15Cents = FORM_461_THRESHOLDS[input.taxYear][input.filingStatus];
  const line16Cents = line14Cents + line15Cents;
  const excessBusinessLossCents = line16Cents < 0 ? -line16Cents : 0;

  const agiCents =
    input.wagesCents + input.scheduleCNetProfitCents + form4797OrdinaryCents + allowableCapitalGainLossCents + excessBusinessLossCents;

  return {
    line2Cents,
    line3Cents,
    line4Cents,
    line5Cents,
    line6Cents,
    line8Cents,
    line9Cents,
    line10Cents,
    line11Cents,
    line12Cents,
    line13Cents,
    line14Cents,
    line15Cents,
    line16Cents,
    excessBusinessLossCents,
    agiCents,
  };
}

describe("properties: Form 461 Section 1231 business capital gains (IRC 461(l)(3))", () => {
  it("offsets -$400,000 Schedule C loss with $200,000 Section 1231 gain across 2022-2026 with zero excess business loss", () => {
    for (const year of TAX_YEARS) {
      const input = buildDraft(year, "single", {
        w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(600_000), box2FedWithheldCents: 0 }],
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -dollars(400_000),
        form4797Section1231GainCents: dollars(200_000),
      });
      const result = calculateReturn(input);
      const f461 = result.federal.form461;
      expect(result.invariants, `${year}`).toEqual([]);
      expect(f461?.thresholdCents, `${year}`).toBe(FORM_461_THRESHOLDS[year].single);
      expect(f461?.worksheet.line2Cents, `${year}`).toBe(-dollars(400_000));
      expect(f461?.worksheet.line3Cents, `${year}`).toBe(dollars(200_000));
      expect(f461?.worksheet.line9Cents, `${year}`).toBe(-dollars(200_000));
      expect(f461?.worksheet.line10Cents, `${year}`).toBe(0);
      expect(f461?.worksheet.line11Cents, `${year}`).toBe(0);
      expect(f461?.worksheet.line12Cents, `${year}`).toBe(0);
      expect(f461?.worksheet.line13Cents, `${year}`).toBe(0);
      expect(f461?.worksheet.line14Cents, `${year}`).toBe(-dollars(200_000));
      expect(f461?.netBusinessIncomeCents, `${year}`).toBe(-dollars(200_000));
      expect(f461?.excessBusinessLossCents, `${year}`).toBe(0);
      expect(f461?.schedule1Line8pCents, `${year}`).toBe(0);
      expect(result.federal.agiCents, `${year}`).toBe(dollars(400_000));
      expect(result.federal.nolCarryforward, `${year}`).toBeUndefined();
      expect(
        result.warnings.some((w) => w.code === WARNING_CODE),
        `${year}`,
      ).toBe(false);
    }
  });

  it("caps included business capital gain at positive Form 461 line 3 when nonbusiness capital losses reduce or eliminate net gain", () => {
    for (const status of FILING_STATUSES) {
      const capLossLimit = status === "mfs" ? dollars(1_500) : dollars(3_000);

      const reducedInput = buildDraft(2025, status, {
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -dollars(700_000),
        form4797Section1231GainCents: dollars(200_000),
        capitalLots: [lot("nb-loss", "long", -dollars(120_000))],
      });
      const reduced = calculateReturn(reducedInput);
      const reducedExpected = independentForm461Oracle({
        taxYear: 2025,
        filingStatus: status,
        wagesCents: dollars(600_000),
        scheduleCNetProfitCents: -dollars(700_000),
        section1231NetGainLossCents: dollars(200_000),
        priorNonrecaptured1231LossCents: 0,
        nonBusinessCapitalGainLossCents: -dollars(120_000),
      });
      expect(reduced.invariants, `${status} reduced`).toEqual([]);
      expect(reduced.federal.form461?.worksheet.line3Cents, `${status} reduced`).toBe(dollars(80_000));
      expect(reduced.federal.form461?.worksheet.line10Cents, `${status} reduced`).toBe(0);
      expect(reduced.federal.form461?.worksheet.line11Cents, `${status} reduced`).toBe(0);
      expect(reduced.federal.form461?.worksheet.line14Cents, `${status} reduced`).toBe(-dollars(620_000));
      expect(reduced.federal.form461?.excessBusinessLossCents, `${status} reduced`).toBe(reducedExpected.excessBusinessLossCents);
      expect(reduced.federal.agiCents, `${status} reduced`).toBe(reducedExpected.agiCents);

      const negativeInput = buildDraft(2025, status, {
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -dollars(700_000),
        form4797Section1231GainCents: dollars(50_000),
        capitalLots: [lot("nb-big-loss", "short", -dollars(100_000))],
      });
      const negative = calculateReturn(negativeInput);
      const negativeExpected = independentForm461Oracle({
        taxYear: 2025,
        filingStatus: status,
        wagesCents: dollars(600_000),
        scheduleCNetProfitCents: -dollars(700_000),
        section1231NetGainLossCents: dollars(50_000),
        priorNonrecaptured1231LossCents: 0,
        nonBusinessCapitalGainLossCents: -dollars(100_000),
      });
      expect(negative.invariants, `${status} negative`).toEqual([]);
      expect(negative.federal.form461?.worksheet.line3Cents, `${status} negative`).toBe(-capLossLimit);
      expect(negative.federal.form461?.worksheet.line10Cents, `${status} negative`).toBe(0);
      expect(negative.federal.form461?.worksheet.line11Cents, `${status} negative`).toBe(capLossLimit);
      expect(negative.federal.form461?.worksheet.line13Cents, `${status} negative`).toBe(capLossLimit);
      expect(negative.federal.form461?.worksheet.line14Cents, `${status} negative`).toBe(-dollars(700_000));
      expect(negative.federal.form461?.excessBusinessLossCents, `${status} negative`).toBe(negativeExpected.excessBusinessLossCents);
      expect(negative.federal.agiCents, `${status} negative`).toBe(negativeExpected.agiCents);
    }
  });

  it("preserves identical Form 461 results when no Section 1231 gain is present and defaults businessCapitalGainCents to 0", () => {
    const returnWithout1231 = calculateReturn(
      buildDraft(2025, "single", {
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -dollars(400_000),
        capitalLots: [lot("nb-gain", "long", dollars(200_000))],
      }),
    );
    expect(returnWithout1231.invariants).toEqual([]);
    expect(returnWithout1231.federal.form461?.worksheet.line3Cents).toBe(dollars(200_000));
    expect(returnWithout1231.federal.form461?.worksheet.line10Cents).toBe(dollars(200_000));
    expect(returnWithout1231.federal.form461?.worksheet.line13Cents).toBe(-dollars(200_000));
    expect(returnWithout1231.federal.form461?.worksheet.line14Cents).toBe(-dollars(400_000));
    expect(returnWithout1231.federal.form461?.excessBusinessLossCents).toBe(dollars(87_000));
    expect(returnWithout1231.federal.form461?.schedule1Line8pCents).toBe(dollars(87_000));
    expect(returnWithout1231.federal.nolCarryforward?.carryforwardOutCents).toBe(dollars(87_000));

    const parsed = TaxReturnInputSchema.parse(buildDraft(2025, "single"));
    const direct = calculateForm461(
      parsed,
      taxParamsFor(2025, "single"),
      {
        capitalCents: dollars(200_000),
        scheduleCNetProfitCents: -dollars(400_000),
        scheduleFNetProfitCents: 0,
        section475fTraderMtmOrdinaryCents: 0,
        form4797OrdinaryCents: 0,
      },
      makeLineMath("cents"),
    );
    expect(direct.result.worksheet.line10Cents).toBe(dollars(200_000));
    expect(direct.result.netBusinessIncomeCents).toBe(-dollars(400_000));
    expect(direct.result.excessBusinessLossCents).toBe(dollars(87_000));
  });

  it("property: matches independent IRS Form 461 worksheet oracle across 2022-2026, all statuses, Section 1231 gains, recapture, and mixed capital gains/losses", () => {
    runProperty({
      name: "irs form 461 section 1231 business capital gain oracle",
      runs: 100,
      baseSeed: 0x461_1231,
      generate: (rng) => ({
        yearIndex: rng.int(0, TAX_YEARS.length - 1),
        statusIndex: rng.int(0, FILING_STATUSES.length - 1),
        wagesDollars: rng.int(400_000, 1_500_000),
        scheduleCLossDollars: rng.int(0, 900_000),
        section1231Dollars: rng.bool(0.85) ? rng.int(0, 500_000) : -rng.int(1_000, 100_000),
        priorNonrecaptured1231LossDollars: rng.bool(0.3) ? rng.int(0, 150_000) : 0,
        nonBusinessCapGainLossDollars: rng.bool(0.25) ? 0 : rng.int(-400_000, 400_000),
        nonBusinessIsShortTerm: rng.bool(),
      }),
      check: (sample) => {
        const year = TAX_YEARS[sample.yearIndex];
        const status = FILING_STATUSES[sample.statusIndex];
        if (year === undefined || status === undefined) return;

        const wagesCents = dollars(sample.wagesDollars);
        const scheduleCNetProfitCents = -dollars(sample.scheduleCLossDollars);
        const section1231NetGainLossCents = dollars(sample.section1231Dollars);
        const priorNonrecaptured1231LossCents = dollars(sample.priorNonrecaptured1231LossDollars);
        const nonBusinessCapitalGainLossCents = dollars(sample.nonBusinessCapGainLossDollars);

        const input = buildDraft(year, status, {
          w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          scheduleCOwner: "primary",
          scheduleCNetProfitCents,
          form4797Section1231GainCents: section1231NetGainLossCents,
          priorNonrecapturedSection1231LossCents: priorNonrecaptured1231LossCents,
          ...(nonBusinessCapitalGainLossCents !== 0
            ? { capitalLots: [lot("nb1", sample.nonBusinessIsShortTerm ? "short" : "long", nonBusinessCapitalGainLossCents)] }
            : {}),
        });

        const expected = independentForm461Oracle({
          taxYear: year,
          filingStatus: status,
          wagesCents,
          scheduleCNetProfitCents,
          section1231NetGainLossCents,
          priorNonrecaptured1231LossCents,
          nonBusinessCapitalGainLossCents,
        });

        const result = calculateReturn(input);
        const f461 = result.federal.form461;
        expect(result.invariants).toEqual([]);
        expect(f461?.thresholdCents).toBe(expected.line15Cents);
        if (!f461) return;

        expect(f461.worksheet.line2Cents).toBe(expected.line2Cents);
        expect(f461.worksheet.line3Cents).toBe(expected.line3Cents);
        expect(f461.worksheet.line4Cents).toBe(expected.line4Cents);
        expect(f461.worksheet.line5Cents).toBe(expected.line5Cents);
        expect(f461.worksheet.line6Cents).toBe(expected.line6Cents);
        expect(f461.worksheet.line8Cents).toBe(expected.line8Cents);
        expect(f461.worksheet.line9Cents).toBe(expected.line9Cents);
        expect(f461.worksheet.line10Cents).toBe(expected.line10Cents);
        expect(f461.worksheet.line11Cents).toBe(expected.line11Cents);
        expect(f461.worksheet.line12Cents).toBe(expected.line12Cents);
        expect(f461.worksheet.line13Cents).toBe(expected.line13Cents);
        expect(f461.worksheet.line14Cents).toBe(expected.line14Cents);
        expect(f461.worksheet.line15Cents).toBe(expected.line15Cents);
        expect(f461.worksheet.line16Cents).toBe(expected.line16Cents);

        expect(f461.worksheet.line9Cents + f461.worksheet.line13Cents).toBe(f461.worksheet.line14Cents);
        expect(f461.netBusinessIncomeCents).toBe(expected.line14Cents);
        expect(f461.excessBusinessLossCents).toBe(expected.excessBusinessLossCents);
        expect(f461.schedule1Line8pCents).toBe(expected.excessBusinessLossCents);
        expect(result.federal.agiCents).toBe(expected.agiCents);
        expect(result.warnings.some((w) => w.code === WARNING_CODE)).toBe(expected.excessBusinessLossCents > 0);
        if (expected.excessBusinessLossCents > 0) {
          expect(result.federal.nolCarryforward?.carryforwardOutCents).toBe(expected.excessBusinessLossCents);
          expect(result.federal.nolCarryforward?.post2017CarryforwardOutCents).toBe(expected.excessBusinessLossCents);
        } else {
          expect(result.federal.nolCarryforward).toBeUndefined();
        }
      },
    });
  });
});
