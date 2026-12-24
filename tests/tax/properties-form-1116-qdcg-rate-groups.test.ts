import { describe, expect, it } from "vitest";
import type { RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  IRS_AMT_28_THRESHOLD_CENTS,
  IRS_LTCG_THRESHOLDS_CENTS,
  IRS_TOP_24_CEILING_CENTS,
  oracleForm1116Worksheet,
  oracleRoundLine,
  oracleRoundQuotient,
  ROUNDING_MODES,
  STATUS_SPECS,
  type StatusSpec,
  TAX_YEARS,
} from "../helpers/form-1116-qdcg-oracle.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing expected Form 1116 or Form 6251 result");
  return value;
}

function makeDraft(
  taxYear: TaxYear,
  spec: StatusSpec,
  roundingMode: RoundingMode,
  overrides: Partial<TaxReturnInputDraft>,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: spec.filingStatus,
    ...(spec.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
    roundingMode,
    w2s: [],
    form1099Divs: [],
    ...overrides,
  };
}

function irsScheduleDRateGroupsOracle(args: {
  taxYear: TaxYear;
  statusKey: StatusSpec["key"];
  line18Cents: number;
  netCapitalGainCents: number;
  scheduleDLine10Cents: number;
  unrecaptured1250Cents: number;
  rate28Cents: number;
}) {
  const top24 = IRS_TOP_24_CEILING_CENTS[args.taxYear][args.statusKey];
  const cap = Math.min(args.netCapitalGainCents, Math.max(0, args.scheduleDLine10Cents));
  const line11 = Math.min(cap, Math.max(0, args.unrecaptured1250Cents));
  const line10b = Math.min(cap - line11, Math.max(0, args.rate28Cents));
  const line13 = Math.min(args.line18Cents, args.netCapitalGainCents - line11 - line10b);
  const line19 = Math.max(0, args.line18Cents - args.netCapitalGainCents);
  const line20 = Math.max(line19, Math.min(top24, args.line18Cents - line13));
  const absorbed = args.netCapitalGainCents + line20 - args.line18Cents;
  const line35 = Math.max(0, line11 - absorbed);
  const line38 = Math.max(0, args.line18Cents - line20 - line13 - line35);
  return { worldwideNcgCents: line13, worldwide25Cents: line35, worldwide28Cents: line38, line19, line20 };
}

describe("Regular Form 1116 QDCG 25% and 28% rate groups", () => {
  it("removes the $298.39 and $464.18 credit overstatements in the 2024 Single reproduction cases", () => {
    const singleSpec = required(STATUS_SPECS[0]);
    const baseOverrides: Partial<TaxReturnInputDraft> = {
      w2s: [{ id: "w1", owner: "primary", employer: "US Corp", box1WagesCents: 60_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i1", payer: "Foreign Bank", box1InterestCents: 5_000_000, box6ForeignTaxPaidCents: 1_600_000 }],
      foreignPassiveIncomeCents: 5_000_000,
      foreignQualifiedDividendsAndLtcgCents: 0,
    };

    const res25 = calculateReturn(
      makeDraft(2024, singleSpec, "cents", {
        ...baseOverrides,
        form6252: {
          description: "Depreciable realty",
          sellingPriceCents: 10_000_000,
          adjustedBasisCents: 0,
          paymentsReceivedCurrentYearCents: 10_000_000,
          unrecapturedSection1250GainCents: 10_000_000,
        },
      }),
    );
    expect(res25.invariants).toEqual([]);
    const f25 = required(res25.federal.form1116);
    const reduction25 = oracleRoundQuotient(10_000_000n * 12n, 37n, "cents");
    const expectedLine18For25 = f25.worldwideTaxableIncomeCents - reduction25;
    expect(f25.qdcgAdjustmentApplied).toBe(true);
    expect(f25.adjustedWorldwideTaxableIncomeCents).toBe(expectedLine18For25);

    const legacyLine18For25 = f25.worldwideTaxableIncomeCents - oracleRoundQuotient(10_000_000n * 17n, 37n, "cents");
    const legacyLim25 = oracleRoundQuotient(
      BigInt(res25.federal.incomeTaxCents) * BigInt(f25.netForeignPassiveIncomeCents),
      BigInt(legacyLine18For25),
      "cents",
    );
    const oracle25 = oracleForm1116Worksheet({
      taxYear: 2024,
      statusKey: "single",
      mode: "cents",
      foreignGrossCents: 5_000_000,
      foreignTaxCents: 1_600_000,
      foreignQdcgCents: 0,
      worldwideGrossCents: f25.worldwideGrossIncomeCents,
      deductionCents: res25.federal.deductionCents,
      line18TaxableIncomeCents: f25.worldwideTaxableIncomeCents,
      worldwideNcgCents: 0,
      worldwide25Cents: 10_000_000,
      taxBeforeCreditCents: res25.federal.incomeTaxCents,
    });
    expect(f25.limitationCents).toBe(oracle25.limitationCents);
    expect(f25.allowedCreditCents).toBe(oracle25.allowedCreditCents);
    expect(Math.min(1_600_000, legacyLim25) - f25.allowedCreditCents).toBe(29_839);

    const res28 = calculateReturn(
      makeDraft(2024, singleSpec, "cents", {
        ...baseOverrides,
        form6252: {
          description: "Collectibles sale",
          sellingPriceCents: 10_000_000,
          adjustedBasisCents: 0,
          paymentsReceivedCurrentYearCents: 10_000_000,
          rate28GainCents: 10_000_000,
        },
      }),
    );
    expect(res28.invariants).toEqual([]);
    const f28 = required(res28.federal.form1116);
    const reduction28 = oracleRoundQuotient(10_000_000n * 9n, 37n, "cents");
    const expectedLine18For28 = f28.worldwideTaxableIncomeCents - reduction28;
    expect(f28.qdcgAdjustmentApplied).toBe(true);
    expect(f28.adjustedWorldwideTaxableIncomeCents).toBe(expectedLine18For28);

    const legacyLine18For28 = f28.worldwideTaxableIncomeCents - oracleRoundQuotient(10_000_000n * 17n, 37n, "cents");
    const legacyLim28 = oracleRoundQuotient(
      BigInt(res28.federal.incomeTaxCents) * BigInt(f28.netForeignPassiveIncomeCents),
      BigInt(legacyLine18For28),
      "cents",
    );
    const oracle28 = oracleForm1116Worksheet({
      taxYear: 2024,
      statusKey: "single",
      mode: "cents",
      foreignGrossCents: 5_000_000,
      foreignTaxCents: 1_600_000,
      foreignQdcgCents: 0,
      worldwideGrossCents: f28.worldwideGrossIncomeCents,
      deductionCents: res28.federal.deductionCents,
      line18TaxableIncomeCents: f28.worldwideTaxableIncomeCents,
      worldwideNcgCents: 0,
      worldwide28Cents: 10_000_000,
      taxBeforeCreditCents: res28.federal.incomeTaxCents,
    });
    expect(f28.limitationCents).toBe(oracle28.limitationCents);
    expect(f28.allowedCreditCents).toBe(oracle28.allowedCreditCents);
    expect(Math.min(1_600_000, legacyLim28) - f28.allowedCreditCents).toBe(47_847);
  });

  it("matches independent worksheet oracle with 25%, 28%, combined 15%/20%/25%/28% gains, and 24% bracket absorption across 2022-2026", () => {
    runProperty({
      name: "form-1116-regular-qdcg-25-and-28-rate-groups",
      runs: 220,
      baseSeed: 0x1116_2528,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const statusSpec = rng.pick(STATUS_SPECS);
        const mode = rng.pick(ROUNDING_MODES);
        const basket = rng.pick(["passive", "general", "foreignBranch", "section951a"] as const);
        const scenario = rng.pick(["only25", "only28", "combined15202528", "absorb24"] as const);
        const top24 = IRS_TOP_24_CEILING_CENTS[taxYear][statusSpec.key];
        const twentyStart = IRS_LTCG_THRESHOLDS_CENTS[taxYear][statusSpec.key][1];
        const wagesCents =
          scenario === "absorb24"
            ? Math.max(5_000_000, top24 - rng.int(1_500_000, 6_000_000))
            : scenario === "combined15202528"
              ? twentyStart - rng.int(500_000, 2_500_000)
              : top24 + rng.int(6_000_000, 25_000_000);
        const s1250Cents = scenario === "only28" ? 0 : rng.int(2_000_000, 12_000_000);
        const rate28Cents = scenario === "only25" ? 0 : rng.int(2_000_000, 12_000_000);
        const extraLtcgCents = scenario === "combined15202528" ? rng.int(4_000_000, 10_000_000) : 0;
        const foreignQdcgCents = scenario === "absorb24" ? rng.int(2_500_000, 5_000_000) : rng.bool(0.5) ? 0 : rng.int(500_000, 4_000_000);
        const foreignOrdCents = rng.int(1_500_000, 6_000_000);
        const foreignTaxCents = rng.int(400_000, 3_000_000);
        return {
          taxYear,
          statusSpec,
          mode,
          basket,
          scenario,
          wagesCents,
          s1250Cents,
          rate28Cents,
          extraLtcgCents,
          foreignQdcgCents,
          foreignOrdCents,
          foreignTaxCents,
        };
      },
      check: ({
        taxYear,
        statusSpec,
        mode,
        basket,
        wagesCents,
        s1250Cents,
        rate28Cents,
        extraLtcgCents,
        foreignQdcgCents,
        foreignOrdCents,
        foreignTaxCents,
      }) => {
        const foreignGrossCents = foreignOrdCents + foreignQdcgCents;
        const qualDivsCents = foreignQdcgCents + extraLtcgCents;
        const totalForm6252GainCents = s1250Cents + rate28Cents;
        const basketFields: Partial<TaxReturnInputDraft> =
          basket === "passive"
            ? {
                form1099Divs: [
                  {
                    id: "d-pass",
                    payer: "Global ETF",
                    box1aOrdinaryDividendsCents: qualDivsCents + foreignOrdCents,
                    box1bQualifiedDividendsCents: qualDivsCents,
                    box7ForeignTaxPaidCents: foreignTaxCents,
                    foreignPassiveIncomeCents: foreignGrossCents,
                    foreignQualifiedDividendsAndLtcgCents: foreignQdcgCents,
                  },
                ],
              }
            : {
                ...(qualDivsCents > 0 && {
                  form1099Divs: [
                    {
                      id: "d-us",
                      payer: "US ETF",
                      box1aOrdinaryDividendsCents: qualDivsCents,
                      box1bQualifiedDividendsCents: qualDivsCents,
                      box7ForeignTaxPaidCents: 0,
                    },
                  ],
                }),
                ...(basket === "general" && {
                  foreignGeneralIncomeCents: foreignGrossCents,
                  foreignGeneralTaxPaidCents: foreignTaxCents,
                  ...(foreignQdcgCents > 0 && { foreignGeneralQdcgCents: foreignQdcgCents }),
                }),
                ...(basket === "foreignBranch" && {
                  foreignBranchIncomeCents: foreignGrossCents,
                  foreignBranchTaxPaidCents: foreignTaxCents,
                  ...(foreignQdcgCents > 0 && { foreignBranchQdcgCents: foreignQdcgCents }),
                }),
                ...(basket === "section951a" && {
                  foreignSection951aIncomeCents: foreignGrossCents,
                  foreignSection951aTaxPaidCents: foreignTaxCents,
                  ...(foreignQdcgCents > 0 && { foreignSection951aQdcgCents: foreignQdcgCents }),
                }),
              };

        const res = calculateReturn(
          makeDraft(taxYear, statusSpec, mode, {
            w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            ...basketFields,
            form6252: {
              description: "Installment property",
              sellingPriceCents: totalForm6252GainCents,
              adjustedBasisCents: 0,
              paymentsReceivedCurrentYearCents: totalForm6252GainCents,
              ...(s1250Cents > 0 && { unrecapturedSection1250GainCents: s1250Cents }),
              ...(rate28Cents > 0 && { rate28GainCents: rate28Cents }),
            },
          }),
        );
        expect(res.invariants).toEqual([]);
        const actual =
          basket === "passive"
            ? required(res.federal.form1116)
            : basket === "general"
              ? required(res.federal.form1116General)
              : basket === "foreignBranch"
                ? required(res.federal.form1116ForeignBranch)
                : required(res.federal.form1116Section951a);
        const scheduleDLine10Cents = oracleRoundLine(totalForm6252GainCents, mode);
        const netCapitalGainCents = res.federal.qualifiedDividendsCents + scheduleDLine10Cents;
        const rateGroups = irsScheduleDRateGroupsOracle({
          taxYear,
          statusKey: statusSpec.key,
          line18Cents: actual.worldwideTaxableIncomeCents,
          netCapitalGainCents,
          scheduleDLine10Cents,
          unrecaptured1250Cents: oracleRoundLine(s1250Cents, mode),
          rate28Cents: oracleRoundLine(rate28Cents, mode),
        });
        const oracle = oracleForm1116Worksheet({
          taxYear,
          statusKey: statusSpec.key,
          mode,
          foreignGrossCents,
          foreignTaxCents,
          foreignQdcgCents,
          worldwideGrossCents: actual.worldwideGrossIncomeCents,
          deductionCents: res.federal.deductionCents,
          line18TaxableIncomeCents: actual.worldwideTaxableIncomeCents,
          worldwideNcgCents: rateGroups.worldwideNcgCents,
          worldwide25Cents: rateGroups.worldwide25Cents,
          worldwide28Cents: rateGroups.worldwide28Cents,
          taxBeforeCreditCents: res.federal.incomeTaxCents,
        });
        expect(actual.qdcgAdjustmentApplied).toBe(oracle.qdcgAdjustmentApplied);
        expect(actual.adjustedForeignPassiveIncomeCents).toBe(oracle.adjustedForeignIncomeCents);
        expect(actual.adjustedWorldwideTaxableIncomeCents).toBe(oracle.adjustedLine18Cents);
        expect(actual.limitationCents).toBe(oracle.limitationCents);
        expect(actual.allowedCreditCents).toBe(oracle.allowedCreditCents);
      },
    });
  });

  it("applies 9/37 reduction on regular Form 1116 while keeping AMT Form 1116 unreduced for 28% gain", () => {
    const singleSpec = required(STATUS_SPECS[0]);
    for (const taxYear of TAX_YEARS) {
      const rate28Thr = IRS_AMT_28_THRESHOLD_CENTS[taxYear].single;
      const res = calculateReturn(
        makeDraft(taxYear, singleSpec, "cents", {
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
          isoBargainElementCents: 15_000_000,
          form6252: {
            description: "Collectibles gain",
            sellingPriceCents: 10_000_000,
            adjustedBasisCents: 0,
            paymentsReceivedCurrentYearCents: 10_000_000,
            rate28GainCents: 10_000_000,
          },
          foreignGeneralIncomeCents: 8_000_000,
          foreignGeneralTaxPaidCents: 3_000_000,
        }),
      );
      expect(res.invariants).toEqual([]);
      const regular = required(res.federal.form1116General);
      const expectedRegAdjLine18 = regular.worldwideTaxableIncomeCents - oracleRoundQuotient(10_000_000n * 9n, 37n, "cents");
      expect(regular.qdcgAdjustmentApplied).toBe(true);
      expect(regular.adjustedWorldwideTaxableIncomeCents).toBe(expectedRegAdjLine18);

      const f6251 = required(res.federal.form6251);
      expect(f6251.amtTaxableExcessCents).toBeGreaterThan(rate28Thr);
      const unadjustedAmtLimit = oracleRoundQuotient(
        BigInt(f6251.tentativeMinimumTaxBeforeFtcCents) * BigInt(8_000_000),
        BigInt(f6251.amtiCents),
        "cents",
      );
      expect(f6251.amtForeignTaxCreditCents).toBe(Math.min(3_000_000, unadjustedAmtLimit));
    }
  });

  it("respects the Schedule D rate-gain cap when short-term loss reduces Schedule D line 10 below 25%/28% gains", () => {
    const singleSpec = required(STATUS_SPECS[0]);
    const res = calculateReturn(
      makeDraft(2024, singleSpec, "cents", {
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 60_000_000, box2FedWithheldCents: 0 }],
        form1099Divs: [
          {
            id: "d1",
            payer: "US ETF",
            box1aOrdinaryDividendsCents: 5_000_000,
            box1bQualifiedDividendsCents: 5_000_000,
            box7ForeignTaxPaidCents: 0,
          },
        ],
        capitalLots: [
          {
            id: "st-loss",
            source: "1099-b",
            broker: "Broker",
            description: "ST loss",
            dateAcquired: "2024-01-10",
            dateSold: "2024-06-10",
            proceedsCents: 2_000_000,
            costBasisCents: 7_000_000,
            term: "short",
          },
        ],
        form6252: {
          description: "Installment sale",
          sellingPriceCents: 10_000_000,
          adjustedBasisCents: 0,
          paymentsReceivedCurrentYearCents: 10_000_000,
          unrecapturedSection1250GainCents: 6_000_000,
          rate28GainCents: 4_000_000,
        },
        foreignGeneralIncomeCents: 5_000_000,
        foreignGeneralTaxPaidCents: 1_600_000,
      }),
    );
    expect(res.invariants).toEqual([]);
    const general = required(res.federal.form1116General);
    const oracle = oracleForm1116Worksheet({
      taxYear: 2024,
      statusKey: "single",
      mode: "cents",
      foreignGrossCents: 5_000_000,
      foreignTaxCents: 1_600_000,
      foreignQdcgCents: 0,
      worldwideGrossCents: general.worldwideGrossIncomeCents,
      deductionCents: res.federal.deductionCents,
      line18TaxableIncomeCents: general.worldwideTaxableIncomeCents,
      worldwideNcgCents: 5_000_000,
      worldwide25Cents: 5_000_000,
      worldwide28Cents: 0,
      taxBeforeCreditCents: res.federal.incomeTaxCents,
    });
    expect(general.qdcgAdjustmentApplied).toBe(true);
    expect(general.adjustedWorldwideTaxableIncomeCents).toBe(oracle.adjustedLine18Cents);
    expect(general.limitationCents).toBe(oracle.limitationCents);
    expect(general.allowedCreditCents).toBe(oracle.allowedCreditCents);
  });
});
