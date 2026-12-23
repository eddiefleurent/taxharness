import { describe, expect, it } from "vitest";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  CapitalLotSchema,
  CentsSchema,
  Form1099DivSchema,
  Form1099IntSchema,
  NonNegativeCentsSchema,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn, mulRateHalfUp, roundToWholeDollarsCents } from "../../src/tax/engine.js";
import { NC_PARAMS } from "../../src/tax/states/index.js";
import {
  exactBigIntHalfUpCents,
  exactBigIntWholeDollarCents,
  ROUNDING_MODES,
  runProperty,
  TAX_YEARS,
} from "../helpers/tax-property-harness.js";

describe("Tax Engine Counterexample Property Tests (CE-2, 3, 4, 10, 11, 13, 14)", () => {
  it("CE-11: W-2 NC state withholding matches case-insensitively and ignores other states", () => {
    const ncVariants = ["NC", "nc", "Nc", "nC", " nc ", "\tNC\n"] as const;
    const otherStates = ["VA", "SC", "NY", "CA", "tx", ""] as const;

    runProperty<{ base: TaxReturnInputDraft; variant: TaxReturnInputDraft; expectedNcWithheld: number }>({
      name: "CE-11 Case-Insensitive NC Withholding",
      runs: 200,
      baseSeed: 0xce11_0001,
      generate: (rng) => {
        const roundingMode = rng.pick(ROUNDING_MODES);
        const w2Specs = Array.from({ length: rng.int(1, 5) }, (_, i) => ({
          id: `w2-${i}`,
          owner: rng.pick(["primary", "spouse"] as const),
          isNc: rng.bool(0.7),
          ncVariant: rng.pick(ncVariants),
          otherState: rng.pick(otherStates),
          wages: rng.int(100_000, 10_000_000),
          stateWithheld: rng.int(0, 500_000),
        }));

        const buildW2s = (canonical: boolean) =>
          w2Specs.map((s) => ({
            id: s.id,
            owner: s.owner,
            employer: "Employer",
            box1WagesCents: s.wages,
            box2FedWithheldCents: 0,
            state: s.isNc ? (canonical ? "NC" : s.ncVariant) : s.otherState,
            box17StateWithheldCents: s.stateWithheld,
          }));

        const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (c: number) => c;
        const primarySum = line(w2Specs.filter((s) => s.isNc && s.owner === "primary").reduce((acc, s) => acc + s.stateWithheld, 0));
        const spouseSum = line(w2Specs.filter((s) => s.isNc && s.owner === "spouse").reduce((acc, s) => acc + s.stateWithheld, 0));

        const taxYear = rng.pick(TAX_YEARS);
        return {
          base: { taxYear, state: "NC", roundingMode, w2s: buildW2s(true) },
          variant: { taxYear, state: "NC", roundingMode, w2s: buildW2s(false) },
          expectedNcWithheld: primarySum + spouseSum,
        };
      },
      check: ({ base, variant, expectedNcWithheld }) => {
        const resBase = calculateReturn(base);
        const resVar = calculateReturn(variant);
        expect(JSON.stringify(resVar)).toBe(JSON.stringify(resBase));
        expect(resVar.state.withholdingCents).toBe(expectedNcWithheld);
      },
    });
  });

  it("CE-13: All Zod cent schemas reject unsafe integers (|x| > MAX_SAFE_INTEGER) and non-integers", () => {
    const unsafeValues = [
      2 ** 53,
      2 ** 53 + 1,
      -(2 ** 53),
      -(2 ** 53) - 1,
      1e20,
      -1e20,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      12.5,
    ];

    for (const v of unsafeValues) {
      expect(CentsSchema.safeParse(v).success).toBe(false);
      expect(NonNegativeCentsSchema.safeParse(v).success).toBe(false);
    }
    expect(CentsSchema.safeParse(Number.MAX_SAFE_INTEGER).success).toBe(true);
    expect(CentsSchema.safeParse(-Number.MAX_SAFE_INTEGER).success).toBe(true);
    expect(NonNegativeCentsSchema.safeParse(Number.MAX_SAFE_INTEGER).success).toBe(true);
    expect(NonNegativeCentsSchema.safeParse(-1).success).toBe(false);

    const w2CentFields = [
      "box1WagesCents",
      "box2FedWithheldCents",
      "box3SsWagesCents",
      "box5MedicareWagesCents",
      "box6MedicareWithheldCents",
      "box16StateWagesCents",
      "box17StateWithheldCents",
    ] as const;
    for (const field of w2CentFields) {
      expect(
        W2Schema.safeParse({ id: "w", owner: "primary", employer: "E", box1WagesCents: 0, box2FedWithheldCents: 0, [field]: 2 ** 53 })
          .success,
      ).toBe(false);
    }

    const intCentFields = [
      "box1InterestCents",
      "box3UsTreasuryInterestCents",
      "box4FedWithheldCents",
      "box8TaxExemptInterestCents",
    ] as const;
    for (const field of intCentFields) {
      expect(Form1099IntSchema.safeParse({ id: "i", payer: "P", box1InterestCents: 0, [field]: 2 ** 53 }).success).toBe(false);
    }

    const divCentFields = [
      "box1aOrdinaryDividendsCents",
      "box1bQualifiedDividendsCents",
      "box2aCapitalGainDistCents",
      "box4FedWithheldCents",
      "section199aDividendsCents",
      "box7ForeignTaxPaidCents",
      "usTreasuryDividendCents",
    ] as const;
    for (const field of divCentFields) {
      expect(Form1099DivSchema.safeParse({ id: "d", payer: "P", box1aOrdinaryDividendsCents: 0, [field]: 2 ** 53 }).success).toBe(false);
    }

    const lotCentFields = ["proceedsCents", "costBasisCents", "washSaleDisallowedCents"] as const;
    for (const field of lotCentFields) {
      expect(
        CapitalLotSchema.safeParse({
          id: "l",
          source: "1099-b",
          broker: "B",
          description: "D",
          term: "short",
          proceedsCents: 0,
          costBasisCents: 0,
          [field]: 2 ** 53,
        }).success,
      ).toBe(false);
    }

    const topCentFields = [
      "priorShortTermLossCarryforwardCents",
      "priorLongTermLossCarryforwardCents",
      "scheduleCNetProfitCents",
      "priorQbiLossCarryforwardCents",
      "scheduleEOrdinaryIncomeCents",
      "form4797Section1231GainCents",
      "k1ShortTermCapitalGainCents",
      "k1LongTermCapitalGainCents",
      "adjustmentsToIncomeCents",
      "itemizedDeductionsCents",
      "fedEstimatedPaymentsCents",
      "ncEstimatedPaymentsCents",
    ] as const;
    for (const field of topCentFields) {
      expect(TaxReturnInputSchema.safeParse({ taxYear: 2025, [field]: 2 ** 53 }).success).toBe(false);
    }
  });

  it("CE-14: Rational rate multiplication matches exact BigInt half-up across all rates and tie cases", () => {
    const rates: ReadonlyArray<[bigint, bigint]> = [
      [9n, 1000n],
      [38n, 1000n],
      [499n, 10000n],
      [475n, 10000n],
      [45n, 1000n],
      [425n, 10000n],
      [399n, 10000n],
      [9235n, 10000n],
      [124n, 1000n],
      [29n, 1000n],
      [1n, 2n],
      [1n, 5n],
      [35n, 100n],
      [37n, 100n],
    ];

    runProperty<{ base: number; rateIdx: number }>({
      name: "CE-14 mulRateHalfUp Exact BigInt Oracle",
      runs: 1000,
      baseSeed: 0xce14_0001,
      generate: (rng) => {
        const rateIdx = rng.int(0, rates.length - 1);
        const [, den] = rates[rateIdx]!;
        const base = rng.bool(0.5) ? Number(den / 2n) + rng.int(0, 50) * Number(den) : rng.int(0, 100_000_000);
        return { base, rateIdx };
      },
      check: ({ base, rateIdx }) => {
        const [num, den] = rates[rateIdx]!;
        expect(mulRateHalfUp(base, num, den)).toBe(exactBigIntHalfUpCents(base, num, den));
      },
    });

    runProperty<{ taxYear: TaxYear; roundingMode: RoundingMode; excessCents: number; ncExtraCents: number }>({
      name: "CE-14 End-to-End Additional Medicare & NC Exact Rational Rounding",
      runs: 250,
      baseSeed: 0xce14_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        excessCents: rng.bool(0.5) ? rng.pick([500, 1_500, 2_500, 3_500, 4_500, 5_500, 50_000, 150_000]) : rng.int(0, 5_000_000),
        ncExtraCents: rng.int(0, 5_000_000),
      }),
      check: ({ taxYear, roundingMode, excessCents, ncExtraCents }) => {
        const params = taxParamsFor(taxYear, "mfj");
        const wages = params.federal.additionalMedicareThresholdCents + excessCents;
        const res = calculateReturn({
          taxYear,
          state: "NC",
          roundingMode,
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: wages,
              box2FedWithheldCents: 0,
              box5MedicareWagesCents: wages,
            },
          ],
          form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: ncExtraCents }],
        });

        const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (c: number) => c;
        const medBase = Math.max(0, line(wages) - params.federal.additionalMedicareThresholdCents);
        const expectedAddlMed =
          roundingMode === "wholeDollar" ? exactBigIntWholeDollarCents(medBase, 9n, 1000n) : exactBigIntHalfUpCents(medBase, 9n, 1000n);
        expect(res.federal.additionalMedicareTaxCents).toBe(expectedAddlMed);

        const ncRateDen = 10000n;
        const ncRateNum = BigInt(Math.round(NC_PARAMS[taxYear].flatRate * 10000));
        const expectedNcTax =
          roundingMode === "wholeDollar"
            ? exactBigIntWholeDollarCents(res.state.taxableIncomeCents, ncRateNum, ncRateDen)
            : exactBigIntHalfUpCents(res.state.taxableIncomeCents, ncRateNum, ncRateDen);
        expect(res.state.totalTaxCents).toBe(expectedNcTax);
      },
    });
  });

  it("CE-15: whole-dollar W-2 lines round the raw cent sum once, not each W-2 (Form 1040 instructions, Rounding Off to Whole Dollars)", () => {
    const wholeDollars = (cents: number): number => Math.floor((cents + 50) / 100) * 100;
    const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

    runProperty<{ taxYear: TaxYear; wages: number[]; withheld: number[]; medWages: number[]; medTax: number[] }>({
      name: "CE-15 Single Rounding Of Summed W-2 Boxes",
      runs: 250,
      baseSeed: 0xce15_0001,
      generate: (rng) => {
        const count = rng.int(2, 4);
        const cents = () => Array.from({ length: count }, () => rng.int(0, 30_000_000));
        const tieEnding = () => Array.from({ length: count }, () => rng.int(0, 90_000) * 100 + rng.pick([49, 50, 51]));
        const useTies = rng.bool(0.5);
        return {
          taxYear: rng.pick(TAX_YEARS),
          wages: useTies ? tieEnding() : cents(),
          withheld: useTies ? tieEnding() : cents(),
          medWages: useTies ? tieEnding() : cents(),
          medTax: useTies ? tieEnding() : cents(),
        };
      },
      check: ({ taxYear, wages, withheld, medWages, medTax }) => {
        const res = calculateReturn({
          taxYear,
          roundingMode: "wholeDollar",
          w2s: wages.map((box1, i) => ({
            id: `w2-${i}`,
            owner: "primary" as const,
            employer: `Employer ${i}`,
            box1WagesCents: box1,
            box2FedWithheldCents: withheld[i]!,
            box5MedicareWagesCents: medWages[i]!,
            box6MedicareWithheldCents: medTax[i]!,
            state: "NC",
          })),
        });
        expect(res.federal.wagesCents).toBe(wholeDollars(sum(wages)));
        const medicareWagesWhole = wholeDollars(sum(medWages));
        const medicareTaxOnWagesWhole = Math.floor((medicareWagesWhole * 145 + 500_000) / 1_000_000) * 100;
        const expectedAdditional = Math.max(0, wholeDollars(sum(medTax)) - medicareTaxOnWagesWhole);
        expect(res.federal.additionalMedicareWithheldCents).toBe(sum(medTax) > 0 ? expectedAdditional : 0);
        expect(res.federal.totalWithheldCents).toBe(wholeDollars(sum(withheld)) + res.federal.additionalMedicareWithheldCents);
      },
    });

    runProperty<{ wholes: number[] }>({
      name: "CE-15 Per-W-2 Rounding Alternative Differs",
      runs: 100,
      baseSeed: 0xce15_0002,
      generate: (rng) => ({ wholes: Array.from({ length: rng.int(2, 5) }, () => rng.int(0, 900_000)) }),
      check: ({ wholes }) => {
        const raws = wholes.map((whole) => whole * 100 + 49);
        const perFormTotal = sum(raws.map(wholeDollars));
        const rawTotal = wholeDollars(sum(raws));
        expect(perFormTotal).toBe(sum(wholes) * 100);
        expect(rawTotal).toBe(wholeDollars(sum(wholes) * 100 + raws.length * 49));
        expect(rawTotal).toBeGreaterThan(perFormTotal);
        const res = calculateReturn({
          taxYear: 2025,
          roundingMode: "wholeDollar",
          w2s: raws.map((raw, i) => ({
            id: `w2-${i}`,
            owner: "primary" as const,
            employer: `Employer ${i}`,
            box1WagesCents: raw,
            box2FedWithheldCents: raw,
            state: "NC",
          })),
        });
        expect(res.federal.wagesCents).toBe(rawTotal);
        expect(res.federal.wagesCents).not.toBe(perFormTotal);
        expect(res.federal.totalWithheldCents).toBe(rawTotal);
      },
    });

    const filed = calculateReturn({
      taxYear: 2025,
      roundingMode: "wholeDollar",
      w2s: [10_049, 20_049].map((box2, i) => ({
        id: `w2-${i}`,
        owner: "primary" as const,
        employer: `Employer ${i}`,
        box1WagesCents: 5_000_000,
        box2FedWithheldCents: box2,
        state: "NC",
      })),
    });
    expect(filed.federal.totalWithheldCents).toBe(30_100);
    expect(wholeDollars(10_049) + wholeDollars(20_049)).toBe(30_000);
  });
});
