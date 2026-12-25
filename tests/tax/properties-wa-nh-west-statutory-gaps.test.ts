import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing expected form value");
  return value;
}
const roundedShare = (amount: number, numerator: number, denominator: number) => Math.round((amount * numerator) / denominator);
const child: "child" = "child";
const dollars = (n: number): number => n * 100;
const warningCodes = (res: ReturnType<typeof calculateReturn>): string[] => res.warnings.map((w) => w.code);

describe("WA, NH, and West state statutory gap properties", () => {
  it("NH stacks $1,200 age 65+ and $1,200 blind exemptions separately for primary and joint spouse", () => {
    const nhRates: Record<number, number> = { 2022: 5, 2023: 4, 2024: 3 };
    runProperty({
      name: "NH stacked senior and blind exemptions",
      runs: 120,
      baseSeed: 0x71_0001,
      generate: (rng) => ({
        taxYear: rng.pick<2022 | 2023 | 2024>([2022, 2023, 2024]),
        filingStatus: rng.pick<"single" | "mfj" | "hoh" | "mfs">(["single", "mfj", "hoh", "mfs"]),
        primarySenior: rng.bool(0.5),
        primaryBlind: rng.bool(0.5),
        spouseSenior: rng.bool(0.5),
        spouseBlind: rng.bool(0.5),
        incomeDollars: rng.int(0, 60_000),
      }),
      check: ({ taxYear, filingStatus, primarySenior, primaryBlind, spouseSenior, spouseBlind, incomeDollars }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "NH",
          w2s: [],
          primaryAge: primarySenior ? 67 : 40,
          primaryBlind,
          spouseAge: spouseSenior ? 68 : 40,
          spouseBlind,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(incomeDollars) }],
        };
        const res = calculateReturn(input);
        const joint = filingStatus === "mfj";
        const baseDollars = joint ? 4_800 : 2_400;
        const extraCount = (primarySenior ? 1 : 0) + (primaryBlind ? 1 : 0) + (joint ? (spouseSenior ? 1 : 0) + (spouseBlind ? 1 : 0) : 0);
        const expectedExemptionCents = dollars(baseDollars + extraCount * 1_200);
        const expectedTaxableCents = Math.max(0, dollars(incomeDollars) - expectedExemptionCents);
        const expectedTaxCents = roundedShare(expectedTaxableCents, required(nhRates[taxYear]), 100);
        expect(res.invariants).toEqual([]);
        expect(res.state.lines.find((l) => l.line === "dp10-exemption")?.amountCents).toBe(expectedExemptionCents);
        expect(res.state.totalTaxCents).toBe(expectedTaxCents);
        expect(warningCodes(res)).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
      },
    });
  });

  it("NH clamps nhExemptMunicipalInterestCents to municipal interest and emits NH_INTEREST_DIVIDENDS_TAX only for unreviewed muni interest above full exemption", () => {
    const nhRates: Record<number, number> = { 2022: 5, 2023: 4, 2024: 3 };
    runProperty({
      name: "NH municipal interest exemption and warning",
      runs: 120,
      baseSeed: 0x71_0002,
      generate: (rng) => ({
        taxYear: rng.pick<2022 | 2023 | 2024>([2022, 2023, 2024]),
        filingStatus: rng.pick<"single" | "mfj">(["single", "mfj"]),
        primarySenior: rng.bool(0.4),
        primaryBlind: rng.bool(0.4),
        box1Dollars: rng.int(0, 15_000),
        muniDollars: rng.int(1, 15_000),
        exemptInputDollars: rng.int(0, 25_000),
      }),
      check: ({ taxYear, filingStatus, primarySenior, primaryBlind, box1Dollars, muniDollars, exemptInputDollars }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "NH",
          w2s: [],
          primaryAge: primarySenior ? 66 : 45,
          primaryBlind,
          form1099Ints: [
            { id: "i1", payer: "Broker", box1InterestCents: dollars(box1Dollars), box8TaxExemptInterestCents: dollars(muniDollars) },
          ],
        };
        const fullExemptionDollars = (filingStatus === "mfj" ? 4_800 : 2_400) + ((primarySenior ? 1 : 0) + (primaryBlind ? 1 : 0)) * 1_200;
        const unreviewed = calculateReturn(base);
        expect(warningCodes(unreviewed).includes("NH_INTEREST_DIVIDENDS_TAX")).toBe(box1Dollars + muniDollars > fullExemptionDollars);

        const reviewed = calculateReturn({ ...base, nhExemptMunicipalInterestCents: dollars(exemptInputDollars) });
        expect(warningCodes(reviewed)).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
        const clampedExemptDollars = Math.min(muniDollars, exemptInputDollars);
        const expectedIncomeDollars = box1Dollars + muniDollars - clampedExemptDollars;
        const expectedTaxableCents = dollars(Math.max(0, expectedIncomeDollars - fullExemptionDollars));
        expect(reviewed.state.lines.find((l) => l.line === "dp10-income")?.amountCents).toBe(dollars(expectedIncomeDollars));
        expect(reviewed.state.totalTaxCents).toBe(roundedShare(expectedTaxableCents, required(nhRates[taxYear]), 100));
      },
    });
  });

  it("WA preserves Schedule D installment gains when reviewing a carryforward", () => {
    for (const taxYear of TAX_YEARS) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "WA",
        w2s: [],
        waCapitalGainsConfirmed: true,
        waPost2021LossCarryforwardCents: 0,
        priorLongTermLossCarryforwardCents: dollars(100_000),
        form6252: {
          sellingPriceCents: dollars(1_000_000),
          adjustedBasisCents: dollars(200_000),
          paymentsReceivedCurrentYearCents: dollars(500_000),
          isYearOfSale: true,
          term: "long",
        },
      });
      expect(result.state.lines.find((l) => l.line === "wa-gross")?.amountCents).toBe(dollars(400_000));
    }
  });

  it("WA models post-2021 loss carryforwards, exempt loss add-backs, and other statutory deductions while preserving fallback when unset", () => {
    const waDeductions: Record<TaxYear, number> = { 2022: 250_000, 2023: 262_000, 2024: 270_000, 2025: 278_000, 2026: 290_000 };
    runProperty({
      name: "WA carryforwards and statutory deductions",
      runs: 100,
      baseSeed: 0x71_0003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        currentGainDollars: rng.int(100_000, 1_600_000),
        priorCarryforwardDollars: rng.int(0, 300_000),
        post2021CarryforwardDollars: rng.int(0, 250_000),
        exemptGainDollars: rng.int(0, 200_000),
        exemptLossDollars: rng.int(0, 150_000),
        otherDeductionsDollars: rng.int(0, 100_000),
      }),
      check: ({
        taxYear,
        currentGainDollars,
        priorCarryforwardDollars,
        post2021CarryforwardDollars,
        exemptGainDollars,
        exemptLossDollars,
        otherDeductionsDollars,
      }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "WA",
          w2s: [],
          priorLongTermLossCarryforwardCents: dollars(priorCarryforwardDollars),
          capitalLots: [
            {
              id: "l1",
              source: "1099-b",
              broker: "Broker",
              description: "Stock",
              term: "long",
              proceedsCents: dollars(currentGainDollars),
              costBasisCents: 0,
            },
          ],
          waCapitalGainsConfirmed: true,
          waExemptCapitalGainsCents: dollars(exemptGainDollars),
        };
        const fallback = calculateReturn(base);
        const fallbackGross = Math.max(currentGainDollars - priorCarryforwardDollars, currentGainDollars);
        expect(fallback.state.lines.find((l) => l.line === "wa-gross")?.amountCents).toBe(dollars(fallbackGross));

        const detailed = calculateReturn({
          ...base,
          waPost2021LossCarryforwardCents: dollars(post2021CarryforwardDollars),
          waExemptLossOffsetCents: dollars(exemptLossDollars),
          waOtherDeductionsCents: dollars(otherDeductionsDollars),
        });
        const allowedLoss = taxYear === 2022 ? 0 : Math.min(priorCarryforwardDollars, post2021CarryforwardDollars);
        const gross = currentGainDollars - allowedLoss;
        expect(detailed.state.lines.find((l) => l.line === "wa-gross")?.amountCents).toBe(dollars(gross));
        const netNonExempt = Math.max(0, gross - exemptGainDollars + exemptLossDollars);
        const taxable = Math.max(0, netNonExempt - required(waDeductions[taxYear]) - otherDeductionsDollars);
        const baseTax = roundedShare(dollars(taxable), 7, 100);
        const surtax = taxYear >= 2025 ? roundedShare(dollars(Math.max(0, taxable - 1_000_000)), 29, 1_000) : 0;
        expect(detailed.invariants).toEqual([]);
        expect(detailed.state.totalTaxCents).toBe(baseTax + surtax);
        expect(detailed.state.lines.some((l) => l.line === "wa-carryforward")).toBe(allowedLoss > 0);
        expect(detailed.state.lines.some((l) => l.line === "wa-exempt-loss")).toBe(exemptLossDollars > 0);
        expect(detailed.state.lines.some((l) => l.line === "wa-other-deductions")).toBe(otherDeductionsDollars > 0);
      },
    });
  });

  it("WA limits MFS returns to 50% default standard deduction across 2022-2026 while preserving full deduction for non-MFS and QSS", () => {
    const fullDeductions: Record<TaxYear, number> = { 2022: 250_000, 2023: 262_000, 2024: 270_000, 2025: 278_000, 2026: 290_000 };
    const mfsDefaults: Record<TaxYear, number> = { 2022: 125_000, 2023: 131_000, 2024: 135_000, 2025: 139_000, 2026: 145_000 };
    const makeWaGain = (
      taxYear: TaxYear,
      filingStatus: FilingStatus,
      gainCents: number,
      extra?: Partial<TaxReturnInputDraft>,
    ): TaxReturnInputDraft => ({
      taxYear,
      filingStatus,
      state: "WA",
      w2s: [],
      capitalLots:
        gainCents !== 0
          ? [
              {
                id: "l1",
                source: "1099-b",
                broker: "Broker",
                description: "Stock",
                term: "long",
                proceedsCents: Math.max(0, gainCents),
                costBasisCents: Math.max(0, -gainCents),
              },
            ]
          : [],
      ...extra,
    });

    const repro2025 = calculateReturn(makeWaGain(2025, "mfs", dollars(400_000), { waCapitalGainsConfirmed: true }));
    expect(repro2025.invariants).toEqual([]);
    expect(repro2025.state.lines.find((l) => l.line === "wa-deduction")?.amountCents).toBe(dollars(139_000));
    expect(repro2025.state.totalTaxCents).toBe(dollars(18_270));
    expect(warningCodes(repro2025)).toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
    expect(warningCodes(repro2025)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");

    runProperty({
      name: "WA MFS default deduction and non-MFS invariance",
      runs: 120,
      baseSeed: 0x71_0008,
      generate: (rng) => {
        const filingStatus = rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus,
          qualifyingSurvivingSpouse: filingStatus === "mfj" && rng.bool(0.5),
          gainDollars: rng.bool(0.15) ? 0 : rng.bool(0.1) ? -rng.int(1, 50_000) : rng.int(1, 1_500_000),
          confirmed: rng.bool(0.5),
          ignoredMfsAllocDollars: rng.int(0, 200_000),
        };
      },
      check: ({ taxYear, filingStatus, qualifyingSurvivingSpouse, gainDollars, confirmed, ignoredMfsAllocDollars }) => {
        const expectedDeduction = dollars(filingStatus === "mfs" ? required(mfsDefaults[taxYear]) : required(fullDeductions[taxYear]));
        const input = makeWaGain(taxYear, filingStatus, dollars(gainDollars), {
          ...(qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          waCapitalGainsConfirmed: confirmed,
          ...(filingStatus !== "mfs" ? { waMfsStandardDeductionCents: dollars(ignoredMfsAllocDollars) } : {}),
        });
        const res = calculateReturn(input);
        const readinessCodes = filingReadiness(input, res).reasons.map((r) => r.code);
        expect(res.invariants).toEqual([]);
        expect(warningCodes(res).includes("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED")).toBe(filingStatus === "mfs" && gainDollars > 0);
        expect(readinessCodes).not.toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
        const expectExciseWarning = !confirmed && dollars(gainDollars) > expectedDeduction;
        expect(warningCodes(res).includes("WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(expectExciseWarning);
        expect(readinessCodes.includes("WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(expectExciseWarning);
        if (confirmed) {
          const taxableCents = Math.max(0, dollars(gainDollars) - expectedDeduction);
          const baseTax = roundedShare(taxableCents, 7, 100);
          const surtax = taxYear >= 2025 ? roundedShare(Math.max(0, taxableCents - dollars(1_000_000)), 29, 1_000) : 0;
          expect(res.state.lines.find((l) => l.line === "wa-deduction")?.amountCents).toBe(expectedDeduction);
          expect(res.state.totalTaxCents).toBe(baseTax + surtax);
        }
      },
    });
  });

  it("WA clamps explicit waMfsStandardDeductionCents to the combined couple cap, respects wholeDollar rounding, and clears WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED", () => {
    const fullDeductions: Record<TaxYear, number> = { 2022: 250_000, 2023: 262_000, 2024: 270_000, 2025: 278_000, 2026: 290_000 };
    runProperty({
      name: "WA MFS explicit allocation clamping and couple cap",
      runs: 120,
      baseSeed: 0x71_0009,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        gainCents: rng.int(100_000, 1_500_000) * 100,
        allocCents: rng.bool(0.15) ? 0 : rng.int(0, 400_000) * 100 + rng.int(0, 99),
        roundingMode: rng.pick<"cents" | "wholeDollar">(["cents", "wholeDollar"]),
      }),
      check: ({ taxYear, gainCents, allocCents, roundingMode }) => {
        const capCents = dollars(required(fullDeductions[taxYear]));
        const rateTax = (base: number, num: bigint, den: bigint): number =>
          roundingMode === "wholeDollar"
            ? Number(((BigInt(base) * num + 50n * den) / (100n * den)) * 100n)
            : Number((2n * BigInt(base) * num + den) / (2n * den));
        const roundedAllocCents = roundingMode === "wholeDollar" ? Math.round(allocCents / 100) * 100 : allocCents;
        const clampedAllocCents = Math.min(capCents, Math.max(0, roundedAllocCents));
        const makeMfs = (shareCents: number, confirmed: boolean): TaxReturnInputDraft => ({
          taxYear,
          filingStatus: "mfs",
          state: "WA",
          roundingMode,
          w2s: [],
          capitalLots: [
            {
              id: "l1",
              source: "1099-b",
              broker: "Broker",
              description: "Stock",
              term: "long",
              proceedsCents: gainCents,
              costBasisCents: 0,
            },
          ],
          waMfsStandardDeductionCents: shareCents,
          waCapitalGainsConfirmed: confirmed,
        });

        const confirmedRes = calculateReturn(makeMfs(allocCents, true));
        expect(confirmedRes.invariants).toEqual([]);
        expect(warningCodes(confirmedRes)).not.toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
        expect(confirmedRes.state.lines.find((l) => l.line === "wa-deduction")?.amountCents).toBe(clampedAllocCents);
        const taxableCents = Math.max(0, gainCents - clampedAllocCents);
        const surtaxBaseCents = taxYear >= 2025 ? Math.max(0, taxableCents - dollars(1_000_000)) : 0;
        expect(confirmedRes.state.totalTaxCents).toBe(rateTax(taxableCents, 7n, 100n) + rateTax(surtaxBaseCents, 29n, 1_000n));

        const unconfirmedRes = calculateReturn(makeMfs(allocCents, false));
        expect(warningCodes(unconfirmedRes)).not.toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
        expect(warningCodes(unconfirmedRes).includes("WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(gainCents > clampedAllocCents);

        const spouseBRes = calculateReturn(makeMfs(capCents - clampedAllocCents, true));
        const spouseADed = required(confirmedRes.state.lines.find((l) => l.line === "wa-deduction")).amountCents;
        const spouseBDed = required(spouseBRes.state.lines.find((l) => l.line === "wa-deduction")).amountCents;
        expect(spouseADed + spouseBDed).toBe(capCents);
      },
    });
  });

  it("OR applies the 2025+ OBBB SALT cap MAGI phaseout on Schedule OR-A itemized deductions", () => {
    runProperty({
      name: "OR OBBB SALT MAGI phaseout",
      runs: 100,
      baseSeed: 0x71_0004,
      generate: (rng) => ({
        taxYear: rng.pick<2025 | 2026>([2025, 2026]),
        filingStatus: rng.pick<"single" | "mfj" | "hoh" | "mfs">(["single", "mfj", "hoh", "mfs"]),
        wagesDollars: rng.int(200_000, 750_000),
        realEstateDollars: rng.int(15_000, 50_000),
        mortgageDollars: rng.int(10_000, 25_000),
      }),
      check: ({ taxYear, filingStatus, wagesDollars, realEstateDollars, mortgageDollars }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "OR",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              state: "OR",
              box1WagesCents: dollars(wagesDollars),
              box2FedWithheldCents: 0,
              box16StateWagesCents: dollars(wagesDollars),
              box17StateWithheldCents: 0,
            },
          ],
          scheduleA: { realEstateTaxesCents: dollars(realEstateDollars), mortgageInterestCents: dollars(mortgageDollars) },
        };
        const res = calculateReturn(input);
        const mfs = filingStatus === "mfs";
        const baseCap = taxYear === 2026 ? (mfs ? 20_200 : 40_400) : mfs ? 20_000 : 40_000;
        const threshold = taxYear === 2026 ? (mfs ? 252_500 : 505_000) : mfs ? 250_000 : 500_000;
        const floor = mfs ? 5_000 : 10_000;
        const excessCents = Math.max(0, dollars(wagesDollars - threshold));
        const reductionCents = roundedShare(excessCents, mfs ? 15 : 30, 100);
        const expectedCapCents = Math.max(dollars(floor), dollars(baseCap) - reductionCents);
        const expectedItemizedCents = Math.min(dollars(realEstateDollars), expectedCapCents) + dollars(mortgageDollars);
        expect(res.invariants).toEqual([]);
        expect(res.state.lines.find((l) => l.line === "16")?.amountCents).toBe(expectedItemizedCents);
      },
    });
  });

  it("HI Form N-15 applies the 7.25% LTCG cap when stateSourceLongTermCapitalGainCents is set and clears HI_PART_YEAR_LTCG_SOURCE_REVIEW", () => {
    runProperty({
      name: "HI Form N-15 sourced LTCG cap",
      runs: 60,
      baseSeed: 0x71_0005,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(60_000, 150_000),
        gainCents: rng.cents(100_000, 400_000),
        residency: rng.pick<"part_year" | "nonresident">(["part_year", "nonresident"]),
      }),
      check: ({ taxYear, wagesCents, gainCents, residency }) => {
        const makeInput = (term: "short" | "long", sourcedLtcg?: number): TaxReturnInputDraft => ({
          taxYear,
          filingStatus: "single",
          state: "HI",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              state: "HI",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box16StateWagesCents: wagesCents,
              box17StateWithheldCents: 0,
            },
          ],
          capitalLots: [
            { id: "l1", source: "1099-b", broker: "Broker", description: "Stock", term, proceedsCents: gainCents, costBasisCents: 0 },
          ],
          partYearStates: [
            {
              state: "HI",
              residency,
              stateSourceIncomeCents: wagesCents + gainCents,
              ...(sourcedLtcg !== undefined ? { stateSourceLongTermCapitalGainCents: sourcedLtcg } : {}),
            },
          ],
        });
        const shortTerm = required(calculateReturn(makeInput("short")).stateReturns?.[0]);
        const unsourced = required(calculateReturn(makeInput("long")).stateReturns?.[0]);
        const zeroSourced = required(calculateReturn(makeInput("long", 0)).stateReturns?.[0]);
        const fullSourced = required(calculateReturn(makeInput("long", gainCents)).stateReturns?.[0]);

        expect(unsourced.warnings.map((w) => w.code)).toContain("HI_PART_YEAR_LTCG_SOURCE_REVIEW");
        expect(unsourced.totalTaxCents).toBe(shortTerm.totalTaxCents);

        expect(zeroSourced.warnings.map((w) => w.code)).not.toContain("HI_PART_YEAR_LTCG_SOURCE_REVIEW");
        expect(zeroSourced.totalTaxCents).toBe(shortTerm.totalTaxCents);

        expect(fullSourced.warnings.map((w) => w.code)).not.toContain("HI_PART_YEAR_LTCG_SOURCE_REVIEW");
        expect(fullSourced.totalTaxCents).toBeLessThan(shortTerm.totalTaxCents);
      },
    });
  });

  it("MT 2024+ Schedule II apportions ordinary and LTCG taxes with separate BigInt ratios and handles all-LTCG zero denominators", () => {
    const singleLowerEdge: Record<number, number> = { 2024: dollars(20_500), 2025: dollars(21_100), 2026: dollars(47_500) };
    const topRateMillionths: Record<number, number> = { 2024: 59_000, 2025: 59_000, 2026: 56_500 };
    const clampedBigInt = (taxCents: number, numCents: number, denCents: number): number => {
      if (denCents <= 0 || numCents <= 0) return 0;
      if (numCents >= denCents) return taxCents;
      return roundedShare(taxCents, Math.round((numCents * 1e6) / denCents), 1e6);
    };

    runProperty({
      name: "MT 2024+ Schedule II dual ratios",
      runs: 80,
      baseSeed: 0x71_0006,
      generate: (rng) => ({
        taxYear: rng.pick<2024 | 2025 | 2026>([2024, 2025, 2026]),
        wagesCents: rng.cents(50_000, 180_000),
        ltcgCents: rng.cents(50_000, 180_000),
        mtWagesRatioBp: rng.int(0, 10_000),
        mtLtcgRatioBp: rng.int(0, 10_000),
        residency: rng.pick<"part_year" | "nonresident">(["part_year", "nonresident"]),
      }),
      check: ({ taxYear, wagesCents, ltcgCents, mtWagesRatioBp, mtLtcgRatioBp, residency }) => {
        const mtWagesCents = Math.floor((wagesCents * mtWagesRatioBp) / 10_000);
        const mtLtcgCents = Math.floor((ltcgCents * mtLtcgRatioBp) / 10_000);
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "MT",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              state: "MT",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box16StateWagesCents: mtWagesCents,
              box17StateWithheldCents: 0,
            },
          ],
          form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: ltcgCents }],
          partYearStates: [
            {
              state: "MT",
              residency,
              stateSourceIncomeCents: mtWagesCents + mtLtcgCents,
              stateSourceLongTermCapitalGainCents: mtLtcgCents,
            },
          ],
        };
        const res = calculateReturn(base);
        const row = required(res.stateReturns?.[0]);
        expect(res.invariants).toEqual([]);
        expect(row.warnings.map((w) => w.code)).not.toContain("MT_PART_YEAR_LTCG_RATIO_REVIEW");

        const residentTaxable = required(row.lines.find((l) => l.line === "Base")).amountCents;
        const ltcgTaxable = Math.min(residentTaxable, ltcgCents);
        const ordTaxable = residentTaxable - ltcgTaxable;
        const edge = required(singleLowerEdge[taxYear]);
        const ordTax =
          roundedShare(Math.min(ordTaxable, edge), 47_000, 1_000_000) +
          roundedShare(Math.max(0, ordTaxable - edge), required(topRateMillionths[taxYear]), 1_000_000);
        const lowerRoom = Math.max(0, edge - ordTaxable);
        const ltcgLower = Math.min(ltcgTaxable, lowerRoom);
        const ltcgUpper = ltcgTaxable - ltcgLower;
        const ltcgTax = roundedShare(ltcgLower, 30_000, 1_000_000) + roundedShare(ltcgUpper, 41_000, 1_000_000);
        const expectedTotal = clampedBigInt(ordTax, mtWagesCents, wagesCents) + clampedBigInt(ltcgTax, mtLtcgCents, ltcgCents);
        expect(row.totalTaxCents).toBe(expectedTotal);
      },
    });

    const allLtcg: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MT",
      w2s: [],
      form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: dollars(100_000) }],
      partYearStates: [
        {
          state: "MT",
          residency: "nonresident",
          stateSourceIncomeCents: dollars(50_000),
          stateSourceLongTermCapitalGainCents: dollars(50_000),
        },
      ],
    };
    const allLtcgResident = calculateReturn({ ...allLtcg, partYearStates: undefined });
    const allLtcgRes = calculateReturn(allLtcg);
    const allLtcgRow = required(allLtcgRes.stateReturns?.[0]);
    expect(allLtcgRes.invariants).toEqual([]);
    expect(allLtcgRow.warnings.map((w) => w.code)).not.toContain("MT_PART_YEAR_LTCG_RATIO_REVIEW");
    expect(allLtcgRow.totalTaxCents).toBe(roundedShare(allLtcgResident.state.totalTaxCents, 1, 2));
  });

  it("WV caps claimable dependent exemptions at $500 and excludes a single claimable joint spouse from the $2,000 count", () => {
    runProperty({
      name: "WV claimable dependent exemption cap",
      runs: 80,
      baseSeed: 0x71_0007,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesDollars: rng.int(25_000, 120_000),
        nonJointStatus: rng.pick<"single" | "hoh" | "mfs">(["single", "hoh", "mfs"]),
        deps: rng.int(0, 3),
        claimablePrimaryOnly: rng.bool(0.5),
      }),
      check: ({ taxYear, wagesDollars, nonJointStatus, deps, claimablePrimaryOnly }) => {
        const makeWv = (filingStatus: FilingStatus, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft => ({
          taxYear,
          filingStatus,
          state: "WV",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              state: "WV",
              box1WagesCents: dollars(wagesDollars),
              box2FedWithheldCents: 0,
              box16StateWagesCents: dollars(wagesDollars),
              box17StateWithheldCents: 0,
            },
          ],
          ...extra,
        });

        const nonJointDependent = calculateReturn(makeWv(nonJointStatus, { primaryClaimable: true }));
        const nonJointLine6 = required(nonJointDependent.state.lines.find((l) => l.line === "6"));
        expect(nonJointLine6.amountCents).toBe(dollars(500));
        expect(nonJointLine6.label).toBe("West Virginia dependent exemption ($500)");

        const jointBothClaimable = calculateReturn(makeWv("mfj", { primaryClaimable: true, spouseClaimable: true }));
        const jointBothLine6 = required(jointBothClaimable.state.lines.find((l) => l.line === "6"));
        expect(jointBothLine6.amountCents).toBe(dollars(500));
        expect(jointBothLine6.label).toBe("West Virginia dependent exemption ($500)");

        const dependents = Array.from({ length: deps }, (_, i) => ({
          id: `dep-${i}`,
          firstName: "Dep",
          lastName: "Test",
          relationship: child,
          age: 10,
          qualifyingChildUnder17: true,
        }));
        const jointOneClaimable = calculateReturn(
          makeWv("mfj", {
            primaryClaimable: claimablePrimaryOnly,
            spouseClaimable: !claimablePrimaryOnly,
            ...(deps > 0 ? { federalDependentCredits: { dependents } } : {}),
          }),
        );
        const jointOneLine6 = required(jointOneClaimable.state.lines.find((l) => l.line === "6"));
        expect(jointOneLine6.amountCents).toBe(dollars((1 + deps) * 2_000));
        expect(jointOneLine6.label).toBe(`West Virginia personal exemptions (${1 + deps})`);
      },
    });
  });
});
