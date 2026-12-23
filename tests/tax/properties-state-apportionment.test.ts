import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { hasWageReciprocity, isReverseCreditPair } from "../../src/tax/states/other-state-credit-warnings.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const STATUTORY_BASELINE_STATES = ["MA", "MD", "IL", "GA", "CO", "OR"] as const;
type StatutoryBaselineState = (typeof STATUTORY_BASELINE_STATES)[number];

const EXPECTED_FORMS: Record<StatutoryBaselineState, { part_year: string; nonresident: string }> = {
  MA: { part_year: "Form 1-NR/PY", nonresident: "Form 1-NR/PY" },
  MD: { part_year: "Form 502", nonresident: "Form 505" },
  IL: { part_year: "Form IL-1040 (Schedule NR)", nonresident: "Form IL-1040 (Schedule NR)" },
  GA: { part_year: "Form 500 (Schedule 3)", nonresident: "Form 500 (Schedule 3)" },
  CO: { part_year: "Form DR 0104PN", nonresident: "Form DR 0104PN" },
  OR: { part_year: "Form OR-40-P", nonresident: "Form OR-40-N" },
};

const RATIO_SCALE: Record<StatutoryBaselineState, bigint> = {
  MA: 10_000n,
  MD: 1_000_000n,
  IL: 1_000n,
  GA: 10_000n,
  CO: 10_000n,
  OR: 1_000n,
};

function wage(id: string, state: string, box1WagesCents: number, box17StateWithheldCents = 0) {
  return { id, owner: "primary" as const, employer: "Co", state, box1WagesCents, box2FedWithheldCents: 0, box17StateWithheldCents };
}

function bigRoundRatio(num: bigint, den: bigint, scale: bigint): bigint {
  if (den <= 0n || num <= 0n) return 0n;
  if (num >= den) return scale;
  return (2n * num * scale + den) / (2n * den);
}

function bigApply(cents: number, num: bigint, den: bigint, mode: RoundingMode): number {
  const a = BigInt(cents);
  if (a === 0n || num === 0n) return 0;
  if (mode === "wholeDollar") return Number(((a * num + 50n * den) / (100n * den)) * 100n);
  return Number((2n * a * num + den) / (2n * den));
}

function bigBrackets(taxableCents: number, edgesCents: readonly number[], rates: readonly number[], mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  let total = 0n;
  for (let i = 0; i < rates.length; i++) {
    const upper = i < edgesCents.length ? Math.min(taxableCents, edgesCents[i]!) : taxableCents;
    total += BigInt(upper - lower) * BigInt(rates[i]!);
    if (upper === taxableCents) break;
    lower = upper;
  }
  return mode === "wholeDollar" ? Number(((total + 50_000_000n) / 100_000_000n) * 100n) : Number((total + 500_000n) / 1_000_000n);
}

function bigLine(cents: number, mode: RoundingMode): number {
  return mode === "wholeDollar" ? Math.round(cents / 100) * 100 : cents;
}

const MD_SINGLE_EDGES = [100_000, 200_000, 300_000, 10_000_000, 12_500_000, 15_000_000, 25_000_000, 50_000_000, 100_000_000];
const MD_JOINT_EDGES = [100_000, 200_000, 300_000, 15_000_000, 17_500_000, 22_500_000, 30_000_000, 60_000_000, 120_000_000];
const MD_RATES = [20_000, 30_000, 40_000, 47_500, 50_000, 52_500, 55_000, 57_500, 62_500, 65_000];

function bigMdTableTax(taxableCents: number, filingStatus: FilingStatus, taxYear: TaxYear, mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  const large = filingStatus === "mfj" || filingStatus === "hoh";
  const recent = taxYear >= 2025;
  const edges = large ? MD_JOINT_EDGES : MD_SINGLE_EDGES;
  const midpoint =
    taxableCents >= 10_000_000
      ? taxableCents
      : taxableCents < 5_000
        ? 0
        : taxableCents < 7_500
          ? 6_250
          : taxableCents < 10_000
            ? 8_750
            : taxableCents - (taxableCents % 5_000) + 2_500;
  return bigBrackets(
    midpoint,
    recent ? edges : edges.slice(0, 7),
    recent ? MD_RATES : MD_RATES.slice(0, 8),
    taxableCents < 10_000_000 ? "wholeDollar" : mode,
  );
}

const OR_EDGES: Record<TaxYear, readonly number[]> = {
  2022: [375_000, 945_000, 12_500_000],
  2023: [405_000, 1_020_000, 12_500_000],
  2024: [430_000, 1_075_000, 12_500_000],
  2025: [440_000, 1_110_000, 12_500_000],
  2026: [455_000, 1_140_000, 12_500_000],
};
const OR_RATES = [47_500, 67_500, 87_500, 99_000];

function orTableTax(taxableCents: number, edges: readonly number[]): number {
  const income =
    taxableCents < 2_000
      ? 0
      : taxableCents < 5_000
        ? 3_500
        : taxableCents < 10_000
          ? 7_500
          : taxableCents >= 5_000_000
            ? taxableCents
            : Math.floor(taxableCents / 10_000) * 10_000 + 5_000;
  if (income <= 0) return 0;
  let lower = 0;
  let total = 0n;
  for (const [index, rate] of OR_RATES.entries()) {
    const upper = index < edges.length ? Math.min(income, edges[index]!) : income;
    const slice = upper - lower;
    if (slice > 0) total += ((BigInt(slice) * BigInt(rate) + 50_000_000n) / 100_000_000n) * 100n;
    if (upper === income) break;
    lower = upper;
  }
  return Number(total);
}

describe("statutory multi-state part-year and nonresident apportionment", () => {
  it("reconciles official form names, ratio bounds, endpoints, and monotonicity across all 6 states", () => {
    for (const state of STATUTORY_BASELINE_STATES) {
      runProperty({
        name: `${state} statutory apportionment endpoints and monotonicity`,
        runs: 40,
        baseSeed: 0x73_0000 + state.charCodeAt(0) * 97 + state.charCodeAt(1),
        generate: (rng) => {
          const lowBp = rng.int(100, 5_000);
          return {
            taxYear: rng.pick(TAX_YEARS),
            filingStatus: rng.pick(FILING_STATUSES),
            residency: rng.pick(["part_year", "nonresident"] as const),
            mode: rng.pick(ROUNDING_MODES),
            wagesCents: rng.cents(10_000, 350_000),
            treasuryCents: rng.bool() ? rng.cents(0, 5_000) : 0,
            withheldCents: rng.cents(0, 15_000),
            lowBp,
            highBp: rng.int(lowBp, 9_900),
            excessCents: rng.cents(1_000, 50_000),
          };
        },
        check: ({ taxYear, filingStatus, residency, mode, wagesCents, treasuryCents, withheldCents, lowBp, highBp, excessCents }) => {
          const base: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state,
            roundingMode: mode,
            w2s: [wage("w", state, wagesCents, withheldCents)],
            ...(treasuryCents > 0
              ? { form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }] }
              : {}),
          };
          const resident = calculateReturn(base);
          const allDays = taxYear % 4 === 0 ? 366 : 365;
          const runWith = (entry: NonNullable<TaxReturnInputDraft["partYearStates"]>[number]) =>
            calculateReturn({ ...base, partYearStates: [entry] }).stateReturns![0]!;

          const zeroRow = runWith({ state, residency, apportionmentRatio: 0 });
          expect(zeroRow.formName).toBe(EXPECTED_FORMS[state][residency]);
          expect(zeroRow.apportionmentRatio).toBe(0);
          expect(zeroRow.taxableIncomeCents).toBe(0);
          expect(zeroRow.totalTaxCents).toBe(0);

          const fullRow = runWith({
            state,
            residency,
            apportionmentRatio: 1,
            ...(state === "MA" && residency === "part_year" ? { residentDays: allDays } : {}),
          });
          expect(fullRow.apportionmentRatio).toBe(1);
          expect(fullRow.taxableIncomeCents).toBe(resident.state.taxableIncomeCents);
          const expectedFullTaxCents =
            state === "CO"
              ? (fullRow.lines.find((rowLine) => rowLine.line === "PN 35")?.amountCents ?? resident.state.totalTaxCents)
              : state === "MD" && residency === "nonresident"
                ? resident.state.totalTaxCents + bigApply(resident.state.taxableIncomeCents, 22_500n, 1_000_000n, mode)
                : resident.state.totalTaxCents;
          expect(fullRow.totalTaxCents).toBe(expectedFullTaxCents);

          const clampedHigh = runWith({ state, residency, stateSourceIncomeCents: wagesCents + excessCents });
          expect(clampedHigh.apportionmentRatio).toBeLessThanOrEqual(1);
          expect(clampedHigh.apportionmentRatio).toBeGreaterThanOrEqual(0);
          if (state === "OR" && residency === "nonresident") {
            expect(clampedHigh.totalTaxCents).toBeGreaterThanOrEqual(resident.state.totalTaxCents);
          } else {
            expect(clampedHigh.totalTaxCents).toBeLessThanOrEqual(expectedFullTaxCents);
          }

          const lowRow = runWith({
            state,
            residency,
            apportionmentRatio: lowBp / 10_000,
            ...(state === "MA" && residency === "part_year" ? { residentDays: 180 } : {}),
          });
          const highRow = runWith({
            state,
            residency,
            apportionmentRatio: highBp / 10_000,
            ...(state === "MA" && residency === "part_year" ? { residentDays: 180 } : {}),
          });
          const unit = mode === "wholeDollar" ? 100 : 1;
          expect(lowRow.totalTaxCents % unit).toBe(0);
          expect(highRow.totalTaxCents % unit).toBe(0);
          expect(lowRow.totalTaxCents).toBeGreaterThanOrEqual(0);
          if (!(state === "MA" && residency === "part_year")) {
            expect(highRow.totalTaxCents).toBeLessThanOrEqual(expectedFullTaxCents + (mode === "wholeDollar" ? 100 : 1));
          }
          if (mode === "cents") {
            expect(highRow.totalTaxCents).toBeGreaterThanOrEqual(lowRow.totalTaxCents);
          }
          expect(lowRow.refundCents - lowRow.amountOwedCents).toBe(
            lowRow.withholdingCents + (lowRow.refundableCreditsCents ?? 0) - lowRow.totalTaxCents,
          );
          expect(Math.min(lowRow.refundCents, lowRow.amountOwedCents)).toBe(0);
        },
      });
    }
  });

  it("matches independent BigInt statutory formulas for MA Form 1-NR/PY including Part A, surtax, and LIC", () => {
    runProperty({
      name: "MA Form 1-NR/PY statutory BigInt oracle",
      runs: 80,
      baseSeed: 0x73_0100,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        residency: rng.pick(["part_year", "nonresident"] as const),
        mode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.pick([rng.cents(4_000, 18_000), rng.cents(30_000, 250_000), rng.cents(900_000, 1_500_000)]),
        stcgCents: rng.bool(0.6) ? rng.cents(0, 60_000) : 0,
        treasuryCents: rng.bool(0.4) ? rng.cents(0, 10_000) : 0,
        ratioBp: rng.int(100, 9_900),
        residentDays: rng.int(0, 365),
      }),
      check: ({ taxYear, filingStatus, residency, mode, wagesCents, stcgCents, treasuryCents, ratioBp, residentDays }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "MA",
          roundingMode: mode,
          w2s: [wage("w", "MA", wagesCents)],
          ...(treasuryCents > 0
            ? { form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }] }
            : {}),
          ...(stcgCents > 0
            ? {
                capitalLots: [
                  {
                    id: "st",
                    source: "1099-b",
                    broker: "B",
                    description: "ST",
                    term: "short",
                    proceedsCents: stcgCents,
                    costBasisCents: 0,
                  },
                ],
              }
            : {}),
          partYearStates: [
            { state: "MA", residency, apportionmentRatio: ratioBp / 10_000, ...(residency === "part_year" ? { residentDays } : {}) },
          ],
        };
        const result = calculateReturn(draft);
        const row = result.stateReturns![0]!;
        expect(row.formName).toBe("Form 1-NR/PY");
        const maAgi = Math.max(0, result.federal.agiCents - bigLine(treasuryCents, mode));
        const allDays = taxYear % 4 === 0 ? 366 : 365;
        const r = bigRoundRatio(BigInt(ratioBp), 10_000n, 10_000n);
        const exRatio = residency === "part_year" ? bigRoundRatio(BigInt(residentDays), BigInt(allDays), 10_000n) : r;
        const ex = { single: 440_000, mfs: 440_000, hoh: 680_000, mfj: 880_000 }[filingStatus];
        const fica = Math.min(200_000, bigApply(wagesCents, 62_000n, 1_000_000n, mode) + bigApply(wagesCents, 14_500n, 1_000_000n, mode));
        const sourcedAgi = bigApply(maAgi, r, 10_000n, mode);
        const proratedEx = bigApply(ex, exRatio, 10_000n, mode);
        const proratedFica = bigApply(fica, r, 10_000n, mode);
        const sourcedTaxable = Math.max(0, sourcedAgi - proratedEx - proratedFica);
        const partA = Math.min(bigApply(bigLine(stcgCents, mode), r, 10_000n, mode), sourcedTaxable);
        const partB = sourcedTaxable - partA;
        const stRate = taxYear === 2022 ? 120_000n : 85_000n;
        const surtaxThresh = (
          { 2023: 100_000_000, 2024: 105_375_000, 2025: 108_315_000, 2026: 110_775_000 } as Partial<Record<TaxYear, number>>
        )[taxYear];
        const surtax = surtaxThresh === undefined ? 0 : bigApply(Math.max(0, sourcedTaxable - surtaxThresh), 40_000n, 1_000_000n, mode);
        let expectedTax = bigApply(partB, 50_000n, 1_000_000n, mode) + bigApply(partA, stRate, 1_000_000n, mode) + surtax;
        const nts = ({ single: 800_000, hoh: 1_440_000, mfj: 1_640_000 } as Partial<Record<FilingStatus, number>>)[filingStatus];
        if (nts !== undefined) {
          if (maAgi <= nts) expectedTax = 0;
          else if (maAgi <= (nts * 7) / 4) expectedTax = Math.min(expectedTax, bigApply(maAgi - nts, 100_000n, 1_000_000n, mode));
        }
        expect(row.taxableIncomeCents).toBe(sourcedTaxable);
        expect(row.totalTaxCents).toBe(expectedTax);
      },
    });
  });

  it("matches independent BigInt statutory formulas for MD Form 505, IL Schedule NR, GA Schedule 3, CO DR 0104PN, and OR-40-P/N", () => {
    const gaBounds: Record<FilingStatus, readonly number[]> = {
      single: [75_000, 225_000, 375_000, 525_000, 700_000],
      mfj: [100_000, 300_000, 500_000, 700_000, 1_000_000],
      hoh: [100_000, 300_000, 500_000, 700_000, 1_000_000],
      mfs: [50_000, 150_000, 250_000, 350_000, 500_000],
    };
    const gaRates = [10_000, 20_000, 30_000, 40_000, 50_000, 57_500];
    runProperty({
      name: "MD, IL, GA, CO, OR statutory BigInt oracles",
      runs: 120,
      baseSeed: 0x73_0200,
      generate: (rng) => ({
        state: rng.pick(["MD", "IL", "GA", "CO", "OR"] as const),
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        residency: rng.pick(["part_year", "nonresident"] as const),
        mode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(15_000, 420_000),
        ltcgCents: rng.bool(0.5) ? rng.cents(0, 80_000) : 0,
        treasuryCents: rng.bool(0.4) ? rng.cents(0, 8_000) : 0,
        ratioBp: rng.int(100, 9_900),
      }),
      check: ({ state, taxYear, filingStatus, residency, mode, wagesCents, ltcgCents, treasuryCents, ratioBp }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state,
          roundingMode: mode,
          w2s: [wage("w", state, wagesCents)],
          ...(treasuryCents > 0
            ? { form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }] }
            : {}),
          ...(ltcgCents > 0
            ? {
                capitalLots: [
                  { id: "lt", source: "1099-b", broker: "B", description: "LT", term: "long", proceedsCents: ltcgCents, costBasisCents: 0 },
                ],
              }
            : {}),
        };
        const resident = calculateReturn(draft);
        const app = calculateReturn({ ...draft, partYearStates: [{ state, residency, apportionmentRatio: ratioBp / 10_000 }] });
        const row = app.stateReturns![0]!;
        const scale = RATIO_SCALE[state];
        const r = bigRoundRatio(BigInt(ratioBp), 10_000n, scale);
        expect(row.formName).toBe(EXPECTED_FORMS[state][residency]);
        expect(row.apportionmentRatio).toBe(Number(r) / Number(scale));

        const lineTsy = bigLine(treasuryCents, mode);
        const lineAgi = resident.federal.agiCents;
        const lineMap = (code: string) => resident.state.lines.find((l) => l.line === code)?.amountCents ?? 0;

        if (state === "MD") {
          const mdAgi = bigApply(lineMap("16"), r, scale, mode);
          const mdDed = bigApply(lineMap("17"), r, scale, mode);
          const mdEx = bigApply(lineMap("19"), r, scale, mode);
          const mdTaxable = Math.min(resident.state.taxableIncomeCents, Math.max(0, mdAgi - mdDed - mdEx));
          const nrFactor =
            resident.state.taxableIncomeCents > 0 ? bigRoundRatio(BigInt(mdTaxable), BigInt(resident.state.taxableIncomeCents), scale) : 0n;
          const bracketPart = bigApply(
            bigMdTableTax(resident.state.taxableIncomeCents, filingStatus, taxYear, mode),
            nrFactor,
            scale,
            mode,
          );
          const surtax =
            taxYear >= 2025 && lineAgi > 35_000_000
              ? bigApply(bigApply(bigLine(ltcgCents, mode), r, scale, mode), 20_000n, 1_000_000n, mode)
              : 0;
          const specialNrTax = residency === "nonresident" ? bigApply(mdTaxable, 22_500n, 1_000_000n, mode) : 0;
          expect(row.taxableIncomeCents).toBe(mdTaxable);
          expect(row.localTaxCents).toBe(specialNrTax);
          expect(row.totalTaxCents).toBe(
            residency === "part_year"
              ? bigMdTableTax(mdTaxable, filingStatus, taxYear, mode) + surtax
              : bracketPart + specialNrTax + surtax,
          );
        } else if (state === "IL") {
          const totalBase = Math.max(0, lineAgi - lineTsy);
          const exPer = { 2022: 242_500, 2023: 242_500, 2024: 277_500, 2025: 285_000, 2026: 292_500 }[taxYear];
          const allowance = lineAgi > (filingStatus === "mfj" ? 50_000_000 : 25_000_000) ? 0 : exPer * (filingStatus === "mfj" ? 2 : 1);
          const ilNet = Math.min(
            resident.state.taxableIncomeCents,
            Math.max(0, bigApply(totalBase, r, scale, mode) - bigApply(allowance, r, scale, mode)),
          );
          expect(row.taxableIncomeCents).toBe(ilNet);
          expect(row.totalTaxCents).toBe(bigApply(ilNet, 49_500n, 1_000_000n, mode));
        } else if (state === "GA") {
          const gaAgi = Math.max(0, lineAgi - lineTsy);
          const ded =
            taxYear >= 2026
              ? filingStatus === "mfj"
                ? 3_000_000
                : 1_500_000
              : taxYear >= 2024
                ? filingStatus === "mfj"
                  ? 2_400_000
                  : 1_200_000
                : filingStatus === "mfj"
                  ? 710_000
                  : filingStatus === "mfs"
                    ? 355_000
                    : 540_000;
          const ex = taxYear >= 2024 ? 0 : filingStatus === "mfj" ? 740_000 : filingStatus === "mfs" ? 370_000 : 270_000;
          const gaTaxable = Math.min(
            resident.state.taxableIncomeCents,
            Math.max(0, bigApply(gaAgi, r, scale, mode) - bigApply(ded + ex, r, scale, mode)),
          );
          const flat = ({ 2024: 53_900n, 2025: 51_900n, 2026: 49_900n } as Partial<Record<TaxYear, bigint>>)[taxYear];
          const gaTax =
            flat === undefined
              ? bigBrackets(gaTaxable, gaBounds[filingStatus], gaRates, mode)
              : bigApply(gaTaxable, flat, 1_000_000n, mode);
          expect(row.taxableIncomeCents).toBe(gaTaxable);
          expect(row.totalTaxCents).toBe(gaTax);
        } else if (state === "CO") {
          expect(row.taxableIncomeCents).toBe(bigApply(resident.state.taxableIncomeCents, r, scale, mode));
          const grossTaxCents = row.lines.find((rowLine) => rowLine.line === "PN 35")?.amountCents ?? resident.state.totalTaxCents;
          expect(row.totalTaxCents).toBe(bigApply(grossTaxCents, r, scale, mode));
        } else {
          const orTotal = Math.max(0, lineAgi - lineTsy);
          const fedSub = lineMap("10");
          const stdDed = lineMap("17");
          const exCredit = lineMap("25");
          const proratedCredit = bigApply(exCredit, r, scale, mode);
          const singleEdges = OR_EDGES[taxYear];
          const edges = filingStatus === "mfj" || filingStatus === "hoh" ? singleEdges.map((e) => e * 2) : singleEdges;
          const fullBracket = orTableTax(resident.state.taxableIncomeCents, edges);
          if (residency === "part_year") {
            expect(row.taxableIncomeCents).toBe(bigApply(resident.state.taxableIncomeCents, r, scale, mode));
            expect(row.totalTaxCents).toBe(Math.max(0, bigApply(fullBracket, r, scale, mode) - proratedCredit));
          } else {
            const orTaxable = Math.max(0, bigApply(orTotal, r, scale, mode) - bigApply(fedSub + stdDed, r, scale, mode));
            const orBracket = bigLine(orTableTax(orTaxable, edges), mode);
            expect(row.taxableIncomeCents).toBe(orTaxable);
            expect(row.totalTaxCents).toBe(Math.max(0, orBracket - proratedCredit));
          }
        }
      },
    });
  });

  it("enforces OSTC anti-double-taxation bounds and transfer-sheet closure across pairs of the 6 states", () => {
    runProperty({
      name: "OSTC caps and transfer sheet across MA/MD/IL/GA/CO/OR",
      runs: 80,
      baseSeed: 0x73_0300,
      generate: (rng) => {
        const [resState, nrState] = rng.shuffle(STATUTORY_BASELINE_STATES);
        return {
          resState: resState!,
          nrState: nrState!,
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          mode: rng.pick(ROUNDING_MODES),
          resResidency: rng.pick(["full_year", "part_year"] as const),
          resBp: rng.int(6_000, 9_500),
          nrBp: rng.int(1_500, 8_500),
          wagesCents: rng.cents(50_000, 300_000),
        };
      },
      check: ({ resState, nrState, taxYear, filingStatus, mode, resResidency, resBp, nrBp, wagesCents }) => {
        const resEntry =
          resResidency === "full_year"
            ? { state: resState, residency: "full_year" as const }
            : { state: resState, residency: "part_year" as const, apportionmentRatio: resBp / 10_000 };
        const result = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode: mode,
          state: resState,
          w2s: [
            wage("a", resState, Math.floor(wagesCents / 2), 200_000),
            wage("b", nrState, wagesCents - Math.floor(wagesCents / 2), 150_000),
          ],
          partYearStates: [resEntry, { state: nrState, residency: "nonresident", apportionmentRatio: nrBp / 10_000 }],
        });
        const rows = result.stateReturns!;
        const resRow = rows.find((r) => r.code === resState)!;
        const nrRow = rows.find((r) => r.code === nrState)!;
        if (isReverseCreditPair(resState, nrState)) {
          expect(resRow.otherStateTaxCreditCents).toBe(0);
          expect(nrRow.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
          expect(nrRow.otherStateTaxCreditCents).toBeLessThanOrEqual(nrRow.apportionedTaxBeforeCreditsCents);
          expect(nrRow.otherStateTaxCreditCents).toBeLessThanOrEqual(resRow.apportionedTaxBeforeCreditsCents);
        } else if (hasWageReciprocity(resState, nrState)) {
          expect(resRow.otherStateTaxCreditCents).toBe(0);
          expect(nrRow.otherStateTaxCreditCents).toBe(0);
        } else {
          expect(nrRow.otherStateTaxCreditCents).toBe(0);
          expect(resRow.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
          expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(resRow.apportionedTaxBeforeCreditsCents);
          expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(nrRow.apportionedTaxBeforeCreditsCents);
        }
        expect(resRow.totalTaxCents).toBe(resRow.apportionedTaxBeforeCreditsCents - resRow.otherStateTaxCreditCents);
        expect(nrRow.totalTaxCents).toBe(nrRow.apportionedTaxBeforeCreditsCents - nrRow.otherStateTaxCreditCents);
        expect(result.invariants).toEqual([]);
        const sheet = buildFilingTransferSheet(result);
        expect(sheet.some((line) => line.form === EXPECTED_FORMS[nrState].nonresident)).toBe(true);
      },
    });
  });

  it("preserves MA part-year prorated exemption, OR excess source income, and capital-gain estimate warnings", () => {
    const maResident = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      w2s: [wage("w", "MA", 10_000_000)],
      capitalLots: [
        { id: "st", source: "1099-b", broker: "B", description: "ST", term: "short", proceedsCents: 1_000_000, costBasisCents: 0 },
      ],
    });
    const maHalfYearAllMa = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      w2s: [wage("w", "MA", 10_000_000)],
      capitalLots: [
        { id: "st", source: "1099-b", broker: "B", description: "ST", term: "short", proceedsCents: 1_000_000, costBasisCents: 0 },
      ],
      partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 1, residentDays: 182 }],
    });
    expect(maHalfYearAllMa.stateReturns![0]!.taxableIncomeCents).toBeGreaterThan(maResident.state.taxableIncomeCents);

    const maProrated = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      w2s: [wage("w", "MA", 10_000_000)],
      capitalLots: [
        { id: "st", source: "1099-b", broker: "B", description: "ST", term: "short", proceedsCents: 1_000_000, costBasisCents: 0 },
      ],
      partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(maProrated.stateReturns![0]!.warnings.some((w) => w.code === "MA_PART_A_GAIN_PRORATED_ESTIMATE")).toBe(true);

    const mdProrated = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MD",
      w2s: [wage("w", "MD", 40_000_000)],
      capitalLots: [
        { id: "lt", source: "1099-b", broker: "B", description: "LT", term: "long", proceedsCents: 2_000_000, costBasisCents: 0 },
      ],
      partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(mdProrated.stateReturns![0]!.warnings.some((w) => w.code === "MD_CAP_GAIN_SURTAX_PRORATED_ESTIMATE")).toBe(true);

    const orResident = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "OR", w2s: [wage("w", "OR", 5_000_000)] });
    const orExcess = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      w2s: [wage("w", "OR", 5_000_000)],
      partYearStates: [{ state: "OR", residency: "nonresident", stateSourceIncomeCents: 8_000_000 }],
    });
    const orExcessRow = orExcess.stateReturns![0]!;
    expect(orExcessRow.apportionmentRatio).toBe(1);
    expect(orExcessRow.taxableIncomeCents).toBeGreaterThan(orResident.state.taxableIncomeCents);

    const orZeroWorld = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      w2s: [],
      partYearStates: [{ state: "OR", residency: "nonresident", stateSourceIncomeCents: 4_000_000 }],
    });
    expect(orZeroWorld.stateReturns![0]!.apportionmentRatio).toBe(1);
    expect(orZeroWorld.stateReturns![0]!.totalTaxCents).toBeGreaterThan(0);
  });
});
