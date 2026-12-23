import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

interface GoldenFixture {
  input: TaxReturnInputDraft;
  expected: {
    federalAgiCents: number;
    federalTaxableIncomeCents: number;
    federalTotalTaxCents: number;
    federalRefundOrOwedCents: number;
    ncTaxableIncomeCents: number;
    ncTaxCents: number;
    ncRefundOrOwedCents: number;
    toleranceCents?: number;
  };
}

interface StateGoldenFixture {
  input: TaxReturnInputDraft;
  expected: {
    federalAgiCents?: number | undefined;
    federalTaxableIncomeCents?: number | undefined;
    federalTotalTaxCents?: number | undefined;
    federalRefundOrOwedCents?: number | undefined;
    stateTaxableIncomeCents: number;
    stateTotalTaxCents: number;
    stateRefundOrOwedCents: number;
    toleranceCents?: number | undefined;
  };
}

const stateGoldenFixtureSchema = z.object({
  input: TaxReturnInputSchema,
  expected: z.object({
    federalAgiCents: z.number().int().safe().optional(),
    federalTaxableIncomeCents: z.number().int().safe().optional(),
    federalTotalTaxCents: z.number().int().safe().optional(),
    federalRefundOrOwedCents: z.number().int().safe().optional(),
    stateTaxableIncomeCents: z.number().int().safe(),
    stateTotalTaxCents: z.number().int().safe(),
    stateRefundOrOwedCents: z.number().int().safe(),
    toleranceCents: z.number().int().safe().optional(),
  }),
});

function listPrivateStateGoldenFixtures(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? listPrivateStateGoldenFixtures(path) : entry.isFile() && entry.name.endsWith(".json") ? [path] : [];
    })
    .sort();
}

function assertStateGoldenFixture(fixture: StateGoldenFixture): void {
  const tol = fixture.expected.toleranceCents ?? 0;
  const res = calculateReturn(fixture.input);

  expect(res.invariants).toEqual([]);
  expect(res.state.status).toBe("calculated");
  if (fixture.input.state !== undefined) {
    expect(res.state.code).toBe(fixture.input.state);
  }
  if (fixture.input.filingStatus !== undefined) {
    expect(res.filingStatus).toBe(fixture.input.filingStatus);
  }
  if (fixture.expected.federalAgiCents !== undefined) {
    expect(Math.abs(res.federal.agiCents - fixture.expected.federalAgiCents)).toBeLessThanOrEqual(tol);
  }
  if (fixture.expected.federalTaxableIncomeCents !== undefined) {
    expect(Math.abs(res.federal.taxableIncomeCents - fixture.expected.federalTaxableIncomeCents)).toBeLessThanOrEqual(tol);
  }
  if (fixture.expected.federalTotalTaxCents !== undefined) {
    expect(Math.abs(res.federal.totalTaxCents - fixture.expected.federalTotalTaxCents)).toBeLessThanOrEqual(tol);
  }
  if (fixture.expected.federalRefundOrOwedCents !== undefined) {
    expect(Math.abs(res.federal.refundOrOwedCents - fixture.expected.federalRefundOrOwedCents)).toBeLessThanOrEqual(tol);
  }
  expect(Math.abs(res.state.taxableIncomeCents - fixture.expected.stateTaxableIncomeCents)).toBeLessThanOrEqual(tol);
  expect(Math.abs(res.state.totalTaxCents - fixture.expected.stateTotalTaxCents)).toBeLessThanOrEqual(tol);
  expect(Math.abs(res.state.refundCents - res.state.amountOwedCents - fixture.expected.stateRefundOrOwedCents)).toBeLessThanOrEqual(tol);
}

const GOLDEN_YEARS = [2022, 2023, 2024, 2025] as const;

describe("Golden Return Regression Harness (2022–2025)", () => {
  for (const year of GOLDEN_YEARS) {
    const fixturePath = resolve(process.cwd(), `tests/fixtures/private/${year}-golden.json`);
    it.skipIf(!existsSync(fixturePath))(`matches filed ${year} Federal 1040 + NC D-400 to $0.00 when private fixture exists`, () => {
      const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as GoldenFixture;
      const tol = fixture.expected.toleranceCents ?? 0;
      const res = calculateReturn(fixture.input);

      expect(res.invariants).toEqual([]);
      expect(Math.abs(res.federal.agiCents - fixture.expected.federalAgiCents)).toBeLessThanOrEqual(tol);
      expect(Math.abs(res.federal.taxableIncomeCents - fixture.expected.federalTaxableIncomeCents)).toBeLessThanOrEqual(tol);
      expect(Math.abs(res.federal.totalTaxCents - fixture.expected.federalTotalTaxCents)).toBeLessThanOrEqual(tol);
      expect(Math.abs(res.federal.refundOrOwedCents - fixture.expected.federalRefundOrOwedCents)).toBeLessThanOrEqual(tol);
      expect(Math.abs(res.state.taxableIncomeCents - fixture.expected.ncTaxableIncomeCents)).toBeLessThanOrEqual(tol);
      expect(Math.abs(res.state.totalTaxCents - fixture.expected.ncTaxCents)).toBeLessThanOrEqual(tol);
      expect(Math.abs(res.state.refundCents - res.state.amountOwedCents - fixture.expected.ncRefundOrOwedCents)).toBeLessThanOrEqual(tol);
    });
  }
});

const PRIVATE_STATES_DIR = resolve(process.cwd(), "tests/fixtures/private/states");
const PRIVATE_STATE_FIXTURES = listPrivateStateGoldenFixtures(PRIVATE_STATES_DIR);

describe("State-agnostic private golden returns", () => {
  if (PRIVATE_STATE_FIXTURES.length === 0) {
    it.skip("no private state fixtures found under tests/fixtures/private/states/", () => {
      expect(PRIVATE_STATE_FIXTURES).toEqual([]);
    });
  } else {
    for (const fixturePath of PRIVATE_STATE_FIXTURES) {
      const label = relative(PRIVATE_STATES_DIR, fixturePath);
      it(`matches private state fixture ${label}`, () => {
        const fixture = stateGoldenFixtureSchema.parse(JSON.parse(readFileSync(fixturePath, "utf8")));
        assertStateGoldenFixture(fixture);
      });
    }
  }

  it("validates any calculated state and filing status through the state-agnostic harness", () => {
    assertStateGoldenFixture({
      input: {
        taxYear: 2025,
        filingStatus: "hoh",
        state: "CA",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Co",
            box1WagesCents: 9500000,
            box2FedWithheldCents: 0,
            state: "CA",
            box16StateWagesCents: 9500000,
            box17StateWithheldCents: 350000,
          },
        ],
      },
      expected: { stateTaxableIncomeCents: 8358800, stateTotalTaxCents: 223600, stateRefundOrOwedCents: 126400 },
    });
    assertStateGoldenFixture({
      input: {
        taxYear: 2025,
        filingStatus: "mfs",
        state: "NY",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Co",
            box1WagesCents: 8000000,
            box2FedWithheldCents: 0,
            state: "NY",
            box16StateWagesCents: 8000000,
            box17StateWithheldCents: 400000,
          },
        ],
      },
      expected: { stateTaxableIncomeCents: 7200000, stateTotalTaxCents: 379500, stateRefundOrOwedCents: 20500 },
    });
  });
});

interface SingleGoldenFixture {
  input: TaxReturnInputDraft;
  expected: {
    wagesCents: number;
    taxableInterestCents: number;
    ordinaryDividendsCents: number;
    qualifiedDividendsCents: number;
    capitalGainOrLossCents: number;
    totalIncomeCents: number;
    federalAgiCents: number;
    federalDeductionCents: number;
    federalQbiDeductionCents: number;
    federalTaxableIncomeCents: number;
    federalIncomeTaxCents: number;
    foreignTaxCreditCents: number;
    federalTotalTaxCents: number;
    federalWithheldCents: number;
    totalPaymentsCents: number;
    federalRefundOrOwedCents: number;
    shortTermLossCarryforwardOutCents: number;
    longTermLossCarryforwardOutCents: number;
    toleranceCents?: number;
  };
}

const SINGLE_GOLDEN_YEARS = [2022, 2023, 2024, 2025] as const;

describe("Single-filer federal-only golden returns (2022–2025)", () => {
  for (const year of SINGLE_GOLDEN_YEARS) {
    const fixturePath = resolve(process.cwd(), `tests/fixtures/private/single-${year}-golden.json`);
    it.skipIf(!existsSync(fixturePath))(
      `matches filed ${year} Single Federal 1040 to $0.00 with state none when private fixture exists`,
      () => {
        const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as SingleGoldenFixture;
        const expected = fixture.expected;
        const res = calculateReturn(fixture.input);
        const federal = res.federal;

        expect(expected.toleranceCents ?? 0).toBe(0);
        expect(res.invariants).toEqual([]);
        expect(res.state).toMatchObject({ code: "none", status: "federal_only", totalTaxCents: 0 });
        expect(federal.wagesCents).toBe(expected.wagesCents);
        expect(federal.taxableInterestCents).toBe(expected.taxableInterestCents);
        expect(federal.ordinaryDividendsCents).toBe(expected.ordinaryDividendsCents);
        expect(federal.qualifiedDividendsCents).toBe(expected.qualifiedDividendsCents);
        expect(federal.scheduleD.allowableCapitalGainLossCents).toBe(expected.capitalGainOrLossCents);
        expect(federal.totalIncomeCents).toBe(expected.totalIncomeCents);
        expect(federal.agiCents).toBe(expected.federalAgiCents);
        expect(federal.deductionCents).toBe(expected.federalDeductionCents);
        expect(federal.qbiDeductionCents).toBe(expected.federalQbiDeductionCents);
        expect(federal.taxableIncomeCents).toBe(expected.federalTaxableIncomeCents);
        expect(federal.incomeTaxCents).toBe(expected.federalIncomeTaxCents);
        expect(federal.foreignTaxCreditCents).toBe(expected.foreignTaxCreditCents);
        expect(federal.totalTaxCents).toBe(expected.federalTotalTaxCents);
        expect(federal.totalWithheldCents).toBe(expected.federalWithheldCents);
        expect(federal.totalPaymentsCents).toBe(expected.totalPaymentsCents);
        expect(federal.refundOrOwedCents).toBe(expected.federalRefundOrOwedCents);
        expect(federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(expected.shortTermLossCarryforwardOutCents);
        expect(federal.scheduleD.longTermCapitalLossCarryforwardCents).toBe(expected.longTermLossCarryforwardOutCents);
      },
    );
  }
});
