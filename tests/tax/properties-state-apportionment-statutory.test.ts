import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  bigApply,
  bigBrackets,
  bigLine,
  bigMnSchedule,
  bigOhTax,
  bigPerBracket,
  bigRoundRatio,
  EXPECTED_FORMS,
  FED_STD_DED,
  GREAT_LAKES_SOUTHWEST_STATES,
  IN_RATE,
  MI_EX,
  MI_RATE,
  MN_DED,
  MN_DED_LIM,
  MN_EDGES,
  MN_RATES,
  MN_SCHEDULE_BASES,
  MN_TABLE_CEILING,
  RATIO_SCALE,
  wage,
} from "../helpers/properties-state-apportionment-statutory-helpers.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("Great Lakes and Southwest statutory part-year and nonresident apportionment (PA, OH, MI, AZ, IN, MN)", () => {
  it("enforces form names, ratio endpoints, clamping, balance closure, and monotonicity across all 6 states", () => {
    for (const state of GREAT_LAKES_SOUTHWEST_STATES) {
      runProperty({
        name: `${state} apportionment endpoints and monotonicity`,
        runs: 40,
        baseSeed: 0x74_0000 + state.charCodeAt(0) * 101 + state.charCodeAt(1),
        generate: (rng) => {
          const lowBp = rng.int(100, 5_000);
          return {
            taxYear: rng.pick(TAX_YEARS),
            filingStatus: rng.pick(FILING_STATUSES),
            residency: rng.pick(["part_year", "nonresident"] as const),
            mode: rng.pick(ROUNDING_MODES),
            wagesCents: rng.cents(45_000, 350_000),
            treasuryCents: rng.bool() ? rng.cents(0, 5_000) : 0,
            withheldCents: rng.cents(0, 15_000),
            lowBp,
            highBp: rng.int(lowBp, 9_900),
            excessCents: rng.cents(5_000, 50_000),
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
          const runWith = (entry: NonNullable<TaxReturnInputDraft["partYearStates"]>[number]) =>
            calculateReturn({ ...base, partYearStates: [entry] }).stateReturns![0]!;

          const zeroRow = runWith({ state, residency, apportionmentRatio: 0 });
          expect(zeroRow.formName).toBe(EXPECTED_FORMS[state][residency]);
          expect(zeroRow.apportionmentRatio).toBe(0);
          expect(zeroRow.taxableIncomeCents).toBe(0);
          expect(zeroRow.totalTaxCents).toBe(0);

          const fullRow = runWith({ state, residency, apportionmentRatio: 1 });
          expect(fullRow.apportionmentRatio).toBe(1);
          expect(fullRow.taxableIncomeCents).toBe(resident.state.taxableIncomeCents);
          expect(fullRow.totalTaxCents).toBe(resident.state.totalTaxCents);

          const clampedHigh = runWith({ state, residency, stateSourceIncomeCents: wagesCents + treasuryCents + excessCents });
          expect(clampedHigh.apportionmentRatio).toBe(1);
          if (state === "OH" || state === "MN") {
            expect(clampedHigh.totalTaxCents).toBe(resident.state.totalTaxCents);
          } else {
            expect(clampedHigh.totalTaxCents).toBeGreaterThanOrEqual(resident.state.totalTaxCents);
          }

          const lowRow = runWith({ state, residency, apportionmentRatio: lowBp / 10_000 });
          const highRow = runWith({ state, residency, apportionmentRatio: highBp / 10_000 });
          const unit = mode === "wholeDollar" ? 100 : 1;
          expect(lowRow.totalTaxCents % unit).toBe(0);
          expect(highRow.totalTaxCents % unit).toBe(0);
          expect(lowRow.totalTaxCents).toBeGreaterThanOrEqual(0);
          expect(highRow.totalTaxCents).toBeLessThanOrEqual(resident.state.totalTaxCents);
          expect(highRow.totalTaxCents).toBeGreaterThanOrEqual(lowRow.totalTaxCents);
          expect(lowRow.refundCents - lowRow.amountOwedCents).toBe(lowRow.withholdingCents - lowRow.totalTaxCents);
          expect(Math.min(lowRow.refundCents, lowRow.amountOwedCents)).toBe(0);
        },
      });
    }
  });

  it("matches independent BigInt statutory formulas for PA, OH, MI, AZ, IN, and MN", () => {
    runProperty({
      name: "Great Lakes and Southwest statutory BigInt oracles across years, statuses, and rounding modes",
      runs: 150,
      baseSeed: 0x74_0100,
      generate: (rng) => ({
        state: rng.pick(GREAT_LAKES_SOUTHWEST_STATES),
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        residency: rng.pick(["part_year", "nonresident"] as const),
        mode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(15_000, 420_000),
        interestCents: rng.bool(0.5) ? rng.cents(1_000, 1_300_000) : 0,
        treasuryCents: rng.bool(0.4) ? rng.cents(0, 8_000) : 0,
        ratioBp: rng.int(100, 9_900),
      }),
      check: ({ state, taxYear, filingStatus, residency, mode, wagesCents, interestCents, treasuryCents, ratioBp }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state,
          roundingMode: mode,
          w2s: [wage("w", state, wagesCents)],
          ...(interestCents + treasuryCents > 0
            ? { form1099Ints: [{ id: "i", payer: "B", box1InterestCents: interestCents, box3UsTreasuryInterestCents: treasuryCents }] }
            : {}),
        };
        const app = calculateReturn({ ...draft, partYearStates: [{ state, residency, apportionmentRatio: ratioBp / 10_000 }] });
        const row = app.stateReturns![0]!;
        const scale = RATIO_SCALE[state];
        const r = bigRoundRatio(BigInt(ratioBp), 10_000n, scale);
        expect(row.formName).toBe(EXPECTED_FORMS[state][residency]);
        expect(row.apportionmentRatio).toBe(Number(r) / Number(scale));

        const lineWages = bigLine(wagesCents, mode);
        const lineInt = bigLine(interestCents, mode);
        const lineTotInt = bigLine(interestCents + treasuryCents, mode);
        const lineTsy = state === "OH" || state === "MN" ? bigLine(treasuryCents, mode) : lineTotInt - lineInt;
        const lineAgi = lineWages + lineTotInt;
        const worldAfterTsy = Math.max(0, lineAgi - lineTsy);
        const filers = filingStatus === "mfj" ? 2 : 1;

        if (state === "PA") {
          const paTaxable = bigApply(lineWages + lineInt, r, scale, mode);
          expect(row.taxableIncomeCents).toBe(paTaxable);
          expect(row.totalTaxCents).toBe(bigApply(paTaxable, 30_700n, 1_000_000n, mode));
        } else if (state === "OH") {
          const magi = lineAgi - lineTsy;
          const exDisallowed = (taxYear === 2025 && magi >= 75_000_000) || (taxYear === 2026 && magi >= 50_000_000);
          const perFiler = magi <= 4_000_000 ? 240_000 : magi <= 8_000_000 ? 215_000 : 190_000;
          const ex = exDisallowed ? 0 : perFiler * filers;
          const fullTaxable = Math.max(0, magi - ex);
          const residentTax = bigOhTax(fullTaxable, taxYear, mode);
          const ohSource = bigApply(worldAfterTsy, r, scale, mode);
          const nonOh = Math.max(0, worldAfterTsy - ohSource);
          const nrcRatio = worldAfterTsy > 0 ? (BigInt(nonOh) * 10_000n) / BigInt(worldAfterTsy) : 10_000n - r;
          const nrcCredit = bigApply(residentTax, nrcRatio, 10_000n, mode);
          expect(row.taxableIncomeCents).toBe(bigApply(fullTaxable, r, scale, mode));
          expect(row.totalTaxCents).toBe(Math.max(0, residentTax - nrcCredit));
          for (const lineCode of ["IT 1040 8c", "NRC 14", "NRC 15", "NRC 16", "NRC 17", "NRC 20", "IT 1040 9"]) {
            expect(row.lines.some((l) => l.line === lineCode)).toBe(true);
          }
        } else if (state === "MI") {
          const miSource = bigApply(worldAfterTsy, r, scale, mode);
          const proratedEx = bigApply(MI_EX[taxYear] * filers, r, scale, mode);
          const miTaxable = Math.max(0, miSource - proratedEx);
          expect(row.taxableIncomeCents).toBe(miTaxable);
          expect(row.totalTaxCents).toBe(bigApply(miTaxable, MI_RATE[taxYear], 1_000_000n, mode));
        } else if (state === "AZ") {
          const azSource = bigApply(worldAfterTsy, r, scale, mode);
          const stdDed = FED_STD_DED[taxYear][filingStatus];
          const azDed = residency === "part_year" ? stdDed : bigApply(stdDed, r, scale, mode);
          const azTaxable = Math.max(0, azSource - azDed);
          const edge = filingStatus === "mfj" || filingStatus === "hoh" ? 5_730_500 : 2_865_300;
          const azTax =
            taxYear === 2022 ? bigBrackets(azTaxable, [edge], [25_500, 29_800], mode) : bigApply(azTaxable, 25_000n, 1_000_000n, mode);
          expect(row.taxableIncomeCents).toBe(azTaxable);
          expect(row.totalTaxCents).toBe(azTax);
          expect(row.lines.some((l) => l.line === "55")).toBe(true);
          expect(row.lines.some((l) => l.line === "56")).toBe(true);
        } else if (state === "IN") {
          const inSource = bigApply(worldAfterTsy, r, scale, mode);
          const proratedEx = bigApply(100_000 * filers, r, scale, mode);
          const inTaxable = Math.max(0, inSource - proratedEx);
          expect(row.taxableIncomeCents).toBe(inTaxable);
          expect(row.totalTaxCents).toBe(bigApply(inTaxable, IN_RATE[taxYear], 1_000_000n, mode));
          expect(row.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(true);
        } else {
          const baseDed = MN_DED[taxYear][filingStatus];
          const lim = MN_DED_LIM[taxYear];
          const start = filingStatus === "mfs" ? lim.mfsStart : lim.start;
          const maxRed = bigApply(baseDed, 80n, 100n, "cents");
          let red = 0;
          if (lineAgi > start) {
            if (lim.full !== undefined && lineAgi > lim.full) {
              red = maxRed;
            } else {
              const ten = filingStatus === "mfs" ? lim.mfsTen : lim.ten;
              const b3 = Math.min(lineAgi, ten ?? lineAgi) - start;
              const b10 = ten === undefined ? 0 : Math.max(0, lineAgi - ten);
              red = Math.min(maxRed, bigApply(b3, 3n, 100n, "cents") + bigApply(b10, 10n, 100n, "cents"));
            }
          }
          const stdDed = baseDed - bigLine(red, mode);
          const fullTaxable = Math.max(0, worldAfterTsy - stdDed);
          const mnCeiling = MN_TABLE_CEILING[taxYear];
          const mnBases = MN_SCHEDULE_BASES[taxYear]?.[filingStatus];
          const fullRegTax =
            fullTaxable <= 0
              ? 0
              : fullTaxable < mnCeiling
                ? fullTaxable < 2_000
                  ? 0
                  : bigBrackets(Math.floor(fullTaxable / 10_000) * 10_000 + 5_000, MN_EDGES[taxYear][filingStatus], MN_RATES, "wholeDollar")
                : mnBases !== undefined
                  ? bigMnSchedule(fullTaxable, MN_EDGES[taxYear][filingStatus], MN_RATES, mnBases, mode)
                  : mode === "wholeDollar"
                    ? bigBrackets(fullTaxable, MN_EDGES[taxYear][filingStatus], MN_RATES, "wholeDollar")
                    : bigPerBracket(fullTaxable, MN_EDGES[taxYear][filingStatus], MN_RATES, mode);
          const mnSource = bigApply(worldAfterTsy, r, scale, mode);
          const belowNrMin = mnSource < MN_DED[taxYear].single;
          const mnTaxable = belowNrMin ? 0 : bigApply(fullTaxable, r, scale, mode);
          const mnRegTax = belowNrMin ? 0 : bigApply(fullRegTax, r, scale, mode);
          const totalNii = Math.max(0, lineInt);
          const excessNii = taxYear >= 2024 ? Math.max(0, totalNii - 100_000_000) : 0;
          const fullSurtax = bigLine(bigApply(excessNii, 10_000n, 1_000_000n, "cents"), mode);
          const totalNonNii = Math.max(0, worldAfterTsy - totalNii);
          const mnAllocNii = belowNrMin ? 0 : Math.min(totalNii, Math.max(0, mnSource - totalNonNii));
          const mnNiiRatio = totalNii > 0 && mnAllocNii > 0 ? bigRoundRatio(BigInt(mnAllocNii), BigInt(totalNii), 100_000n) : 0n;
          const mnSurtax = excessNii > 0 && mnNiiRatio > 0n ? bigApply(fullSurtax, mnNiiRatio, 100_000n, mode) : 0;
          expect(row.taxableIncomeCents).toBe(mnTaxable);
          expect(row.totalTaxCents).toBe(mnRegTax + mnSurtax);
          expect(row.lines.some((l) => l.line === "M1NR 32")).toBe(true);
          expect(row.warnings.some((w) => w.code === "MN_NIIT_APPORTIONMENT_REVIEW")).toBe(excessNii > 0);
        }
      },
    });
  });
});
