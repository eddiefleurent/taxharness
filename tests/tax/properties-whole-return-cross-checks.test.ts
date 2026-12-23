import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040NetBalanceCents } from "../../src/tax/form-1040-balance.js";

const d = (dollars: number): bigint => BigInt(dollars) * 100n;
const n = (cents: bigint): number => Number(cents);
const minB = (a: bigint, b: bigint): bigint => (a > b ? b : a);

const mulHalfUp = (a: bigint, num: bigint, den: bigint): bigint =>
  a >= 0n ? (2n * a * num + den) / (2n * den) : -((2n * -a * num + den) / (2n * den));

const roundDollar = (cents: bigint): bigint => (cents >= 0n ? ((cents + 50n) / 100n) * 100n : -(((-cents + 50n) / 100n) * 100n));

function progressiveTax(taxable: bigint, brackets: readonly (readonly [number, bigint])[], topRate: bigint, perSliceRound = false): bigint {
  let prev = 0n;
  let total = 0n;
  for (const [upperDollars, rate] of brackets) {
    if (taxable <= prev) return total;
    const upper = d(upperDollars);
    const sliceTax = mulHalfUp((taxable < upper ? taxable : upper) - prev, rate, 1_000_000n);
    total += perSliceRound ? roundDollar(sliceTax) : sliceTax;
    prev = upper;
  }
  if (taxable <= prev) return total;
  const topTax = mulHalfUp(taxable - prev, topRate, 1_000_000n);
  return total + (perSliceRound ? roundDollar(topTax) : topTax);
}

const pairs = (uppers: readonly number[], rates: readonly bigint[]): readonly (readonly [number, bigint])[] =>
  uppers.map((u, i): readonly [number, bigint] => [u, rates[i] ?? 0n]);

const FED_STD: Record<TaxYear, Record<FilingStatus, bigint>> = {
  2022: { single: d(12_950), mfj: d(25_900), hoh: d(19_400), mfs: d(12_950) },
  2023: { single: d(13_850), mfj: d(27_700), hoh: d(20_800), mfs: d(13_850) },
  2024: { single: d(14_600), mfj: d(29_200), hoh: d(21_900), mfs: d(14_600) },
  2025: { single: d(15_750), mfj: d(31_500), hoh: d(23_625), mfs: d(15_750) },
  2026: { single: d(16_100), mfj: d(32_200), hoh: d(24_150), mfs: d(16_100) },
};
const FED_RATES = [100_000n, 120_000n, 220_000n, 240_000n, 320_000n, 350_000n] as const;
const FED_ORD: Record<TaxYear, Record<"single" | "mfj" | "hoh", readonly number[]>> = {
  2022: {
    single: [10_275, 41_775, 89_075, 170_050, 215_950, 539_900],
    mfj: [20_550, 83_550, 178_150, 340_100, 431_900, 647_850],
    hoh: [14_650, 55_900, 89_050, 170_050, 215_950, 539_900],
  },
  2023: {
    single: [11_000, 44_725, 95_375, 182_100, 231_250, 578_125],
    mfj: [22_000, 89_450, 190_750, 364_200, 462_500, 693_750],
    hoh: [15_700, 59_850, 95_350, 182_100, 231_250, 578_125],
  },
  2024: {
    single: [11_600, 47_150, 100_525, 191_950, 243_725, 609_350],
    mfj: [23_200, 94_300, 201_050, 383_900, 487_450, 731_200],
    hoh: [16_550, 63_100, 100_500, 191_950, 243_700, 609_350],
  },
  2025: {
    single: [11_925, 48_475, 103_350, 197_300, 250_525, 626_350],
    mfj: [23_850, 96_950, 206_700, 394_600, 501_050, 751_600],
    hoh: [17_000, 64_850, 103_350, 197_300, 250_500, 626_350],
  },
  2026: {
    single: [12_400, 50_400, 105_700, 201_775, 256_225, 640_600],
    mfj: [24_800, 100_800, 211_400, 403_550, 512_450, 768_700],
    hoh: [17_700, 67_450, 105_700, 201_775, 256_200, 640_600],
  },
};
const FED_LTCG: Record<TaxYear, Record<"single" | "mfj" | "hoh", readonly [number, number]>> = {
  2022: { single: [41_675, 459_750], mfj: [83_350, 517_200], hoh: [55_800, 488_500] },
  2023: { single: [44_625, 492_300], mfj: [89_250, 553_850], hoh: [59_750, 523_050] },
  2024: { single: [47_025, 518_900], mfj: [94_050, 583_750], hoh: [63_000, 551_350] },
  2025: { single: [48_350, 533_400], mfj: [96_700, 600_050], hoh: [64_750, 566_700] },
  2026: { single: [49_450, 545_500], mfj: [98_900, 613_700], hoh: [66_200, 579_600] },
};

const fedOrdTax = (y: TaxYear, s: "single" | "mfj" | "hoh", t: bigint) => progressiveTax(t, pairs(FED_ORD[y][s], FED_RATES), 370_000n);

function fedQualTax(y: TaxYear, s: "single" | "mfj" | "hoh", taxable: bigint, pref: bigint): bigint {
  const cap = pref < taxable ? pref : taxable;
  const ord = taxable - cap;
  const [z, f] = FED_LTCG[y][s];
  const at0 = d(z) > ord ? minB(cap, d(z) - ord) : 0n;
  const rem = cap - at0;
  const after0 = ord + at0;
  const at15 = d(f) > after0 ? (rem < d(f) - after0 ? rem : d(f) - after0) : 0n;
  return fedOrdTax(y, s, ord) + mulHalfUp(at15, 150_000n, 1_000_000n) + mulHalfUp(rem - at15, 200_000n, 1_000_000n);
}

const CA_STD: Record<2024 | 2025 | 2026, Record<"single" | "mfj" | "hoh", bigint>> = {
  2024: { single: d(5_540), mfj: d(11_080), hoh: d(11_080) },
  2025: { single: d(5_706), mfj: d(11_412), hoh: d(11_412) },
  2026: { single: d(5_900), mfj: d(11_800), hoh: d(11_800) },
};
const CA_EX: Record<2024 | 2025 | 2026, { p: bigint; dep: bigint }> = {
  2024: { p: d(149), dep: d(461) },
  2025: { p: d(153), dep: d(475) },
  2026: { p: d(158), dep: d(491) },
};
const CA_RATES_2026 = [10_000n, 20_000n, 40_000n, 60_000n, 80_000n, 93_000n, 103_000n, 113_000n] as const;
const CA_UP_2026: Record<"single" | "mfj" | "hoh", readonly number[]> = {
  single: [11_456, 27_157, 42_861, 59_498, 75_197, 384_109, 460_927, 768_213],
  mfj: [22_912, 54_314, 85_722, 118_996, 150_394, 768_218, 921_854, 1_536_426],
  hoh: [22_927, 54_316, 70_018, 86_654, 102_356, 522_385, 626_864, 1_044_771],
};
const ca2026Mid = (t: bigint): bigint => {
  if (t <= 0n) return 0n;
  if (t > d(100_000)) return t;
  const rowTop = minB(d(50) + ((t + d(50) - 1n) / d(100)) * d(100), d(100_000));
  const rowBelow = rowTop === d(100_000) ? d(99_950) : rowTop === d(50) ? 0n : rowTop - d(100);
  return (rowBelow + rowTop) / 2n;
};
const ca2026ScheduleTax = (s: "single" | "mfj" | "hoh", t: bigint): bigint =>
  roundDollar(progressiveTax(ca2026Mid(t), pairs(CA_UP_2026[s], CA_RATES_2026), 123_000n));
const ca540TableSingle = { 2024: d(4_726), 2025: d(4_604) };
const ca540TableHoh = { 2024: d(763), 2025: d(750) };

const NY_STD: Record<"single" | "mfj" | "hoh", bigint> = { single: d(8_000), mfj: d(16_050), hoh: d(11_200) };
const NY_UP: Record<"single" | "mfj" | "hoh", readonly number[]> = {
  single: [8_500, 11_700, 13_900, 80_650, 215_400, 1_077_550, 5_000_000, 25_000_000],
  mfj: [17_150, 23_600, 27_900, 161_550, 323_200, 2_155_350, 5_000_000, 25_000_000],
  hoh: [12_800, 17_650, 20_900, 107_650, 269_300, 1_616_450, 5_000_000, 25_000_000],
};
const NY_R24 = [40_000n, 45_000n, 52_500n, 55_000n, 60_000n, 68_500n, 96_500n, 103_000n] as const;
const NY_R26 = [39_000n, 44_000n, 51_500n, 54_000n, 59_000n, 68_500n, 96_500n, 103_000n] as const;
const nyTax = (y: 2024 | 2025 | 2026, s: "single" | "mfj" | "hoh", t: bigint) =>
  progressiveTax(t, pairs(NY_UP[s], y === 2026 ? NY_R26 : NY_R24), 109_000n);

function nyRecapTax(y: 2024 | 2025 | 2026, agi: bigint, taxable: bigint): bigint {
  const base = nyTax(y, "single", taxable);
  if (agi <= d(107_650) || agi > d(157_650)) return base;
  const benefit = mulHalfUp(taxable, y === 2026 ? 59_000n : 60_000n, 1_000_000n) - base;
  return base + mulHalfUp(benefit, mulHalfUp(agi - d(107_650), 10_000n, d(50_000)), 10_000n);
}

const NJ_JOINT = pairs(
  [20_000, 50_000, 70_000, 80_000, 150_000, 500_000, 1_000_000],
  [14_000n, 17_500n, 24_500n, 35_000n, 55_250n, 63_700n, 89_700n],
);
const VA_BR = pairs([3_000, 5_000, 17_000], [20_000n, 30_000n, 50_000n]);
const OR_STD = { 2024: d(4_420), 2025: d(4_560), 2026: d(4_685) };
const OR_EX = { 2024: d(249), 2025: d(256), 2026: d(263) };
const OR_UP = { 2024: [8_600, 21_500, 250_000], 2025: [8_800, 22_200, 250_000], 2026: [9_100, 22_800, 250_000] };
const OR_RATES = [47_500n, 67_500n, 87_500n] as const;

function orHohTax(y: 2024 | 2025 | 2026, t: bigint): bigint {
  const inc = t < d(20) ? 0n : t < d(50) ? d(35) : t < d(100) ? d(75) : t >= d(50_000) ? t : (t / d(100)) * d(100) + d(50);
  return progressiveTax(inc, pairs(OR_UP[y], OR_RATES), 99_000n, true);
}

const Y24_26 = [2024, 2025, 2026] as const;

const stateCase = (
  state: "CA" | "NY" | "NJ" | "MA",
  filingStatus: "single" | "mfj",
  w: number,
  int: number,
  div: number,
  qd: number,
  fedWh: number,
  stWh: number,
  extra: Partial<TaxReturnInputDraft> = {},
) => ({ state, filingStatus, w: d(w), int: d(int), div: d(div), qd: d(qd), fedWh: d(fedWh), stWh: d(stWh), extra });

const NON_NC_CASES = [
  stateCase("CA", "single", 90_000, 1_500, 2_000, 1_600, 13_000, 5_000),
  stateCase("NY", "single", 85_000, 1_000, 1_200, 800, 11_000, 4_200),
  stateCase("NJ", "mfj", 120_000, 2_000, 1_500, 1_000, 11_500, 4_000, { scheduleA: { realEstateTaxesCents: n(d(12_000)) } }),
  stateCase("MA", "single", 80_000, 1_000, 500, 500, 10_500, 3_800),
] as const;

describe("non-NC cents-mode returns (independent 2026 CA FTB oracle)", () => {
  for (const year of Y24_26) {
    for (const c of NON_NC_CASES) {
      it(`verifies ${c.state} ${year} ${c.filingStatus} W-2 + investment return`, () => {
        const fica = c.state === "MA" ? { socialSecurityTaxWithheldCents: n(d(4_960)), box6MedicareWithheldCents: n(d(1_160)) } : {};
        const res = calculateReturn({
          taxYear: year,
          filingStatus: c.filingStatus,
          state: c.state,
          roundingMode: "cents",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Co",
              state: c.state,
              box1WagesCents: n(c.w),
              box2FedWithheldCents: n(c.fedWh),
              box16StateWagesCents: n(c.w),
              box17StateWithheldCents: n(c.stWh),
              ...fica,
            },
          ],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: n(c.int), state: c.state }],
          form1099Divs: [
            { id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: n(c.div), box1bQualifiedDividendsCents: n(c.qd), state: c.state },
          ],
          ...c.extra,
        });
        expect(res.invariants).toEqual([]);
        const agi = c.w + c.int + c.div;
        const fedTaxable = agi - FED_STD[year][c.filingStatus];
        const fedTax = fedQualTax(year, c.filingStatus, fedTaxable, c.qd);
        expect(res.federal.agiCents).toBe(n(agi));
        expect(res.federal.taxableIncomeCents).toBe(n(fedTaxable));
        expect(res.federal.totalTaxCents).toBe(n(fedTax));
        expect(res.federal.refundOrOwedCents).toBe(n(c.fedWh - fedTax));
        expect(form1040NetBalanceCents(res.federal)).toBe(n(c.fedWh - fedTax));
        const stTaxable =
          c.state === "CA"
            ? agi - CA_STD[year].single
            : c.state === "NY"
              ? agi - NY_STD.single
              : c.state === "NJ"
                ? agi - d(2_000) - d(12_000)
                : agi - d(2_000) - d(4_400);
        const stTax =
          c.state === "CA"
            ? (year === 2026 ? ca2026ScheduleTax("single", stTaxable) : ca540TableSingle[year]) - CA_EX[year].p
            : c.state === "NY"
              ? nyTax(year, "single", stTaxable)
              : c.state === "NJ"
                ? progressiveTax(stTaxable, NJ_JOINT, 107_500n)
                : mulHalfUp(stTaxable, 50_000n, 1_000_000n);
        expect(res.state.status).toBe("calculated");
        expect(res.state.taxableIncomeCents).toBe(n(stTaxable));
        expect(res.state.totalTaxCents).toBe(n(stTax));
        expect(res.state.withholdingCents).toBe(n(c.stWh));
        expect(res.state.refundCents - res.state.amountOwedCents).toBe(n(c.stWh - stTax));
      });
    }
  }
  it("verifies official 2026 FTB Schedule Y worked example ($125,000 MFJ taxable income)", () => {
    const wages = d(125_000) + CA_STD[2026].mfj;
    const w2 = {
      id: "w1",
      owner: "primary" as const,
      employer: "Golden Corp",
      state: "CA" as const,
      box1WagesCents: n(wages),
      box2FedWithheldCents: n(d(12_000)),
      box16StateWagesCents: n(wages),
      box17StateWithheldCents: n(d(4_500)),
    };
    const res = calculateReturn({ taxYear: 2026, filingStatus: "mfj", state: "CA", roundingMode: "wholeDollar", w2s: [w2] });
    expect(res.invariants).toEqual([]);
    expect(ca2026ScheduleTax("mfj", d(125_000))).toBe(d(4_590));
    expect(res.state.taxableIncomeCents).toBe(n(d(125_000)));
    expect(res.state.lines.find((line) => line.line === "31")?.amountCents).toBe(n(d(4_590)));
    expect(res.state.lines.find((line) => line.line === "32")?.amountCents).toBe(n(2n * CA_EX[2026].p));
    expect(res.state.totalTaxCents).toBe(n(d(4_274)));
  });
});

describe("Head of Household credits (independent 2026 CA FTB oracle; 2026 OR provisional)", () => {
  const ctc = { 2024: d(2_000), 2025: d(2_200), 2026: d(2_200) };
  const escc = { 2024: d(660), 2025: d(1_330), 2026: d(1_500) };
  const orKids = { 2024: d(1_000), 2025: d(1_050), 2026: d(1_050) };

  for (const year of Y24_26) {
    it(`verifies HoH CA ${year} CTC + ODC + CDCC + CA exemption credits`, () => {
      const wages = d(60_000);
      const res = calculateReturn({
        taxYear: year,
        filingStatus: "hoh",
        state: "CA",
        roundingMode: "cents",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Careful Corp",
            state: "CA",
            box1WagesCents: n(wages),
            box2FedWithheldCents: n(d(2_000)),
            box16StateWagesCents: n(wages),
            box17StateWithheldCents: n(d(1_200)),
          },
        ],
        dependentCareExpensesCents: n(d(6_000)),
        dependentCareQualifyingPersons: 2,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [
            { age: 3, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true },
            { age: 10, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true },
            { age: 19, tin: "other_timely_tin", meetsCitizenshipRequirement: true, qualifyingChildUnder17: false },
          ],
        },
      });
      expect(res.invariants).toEqual([]);
      const fedTaxable = wages - FED_STD[year].hoh;
      const fedGross = fedOrdTax(year, "hoh", fedTaxable);
      const cdcc = mulHalfUp(d(6_000), year >= 2026 ? 35n : 20n, 100n);
      const afterCdcc = fedGross > cdcc ? fedGross - cdcc : 0n;
      const ctcOdc = 2n * ctc[year] + d(500);
      expect(res.federal.taxableIncomeCents).toBe(n(fedTaxable));
      expect(res.federal.incomeTaxCents).toBe(n(fedGross));
      expect(res.federal.form2441?.creditCents).toBe(n(cdcc));
      expect(res.federal.totalTaxCents).toBe(n(afterCdcc > ctcOdc ? afterCdcc - ctcOdc : 0n));
      const caTaxable = wages - CA_STD[year].hoh;
      const caGross = year === 2026 ? ca2026ScheduleTax("hoh", caTaxable) : ca540TableHoh[year];
      const caEx = CA_EX[year].p + 3n * CA_EX[year].dep;
      expect(res.state.taxableIncomeCents).toBe(n(caTaxable));
      expect(res.state.totalTaxCents).toBe(n(caGross > caEx ? caGross - caEx : 0n));
    });

    it(`verifies HoH NY ${year} ESCC and OR ${year} Kids Credit`, () => {
      const wages = d(25_000);
      const deps = [
        {
          age: 2,
          tin: "work_ssn" as const,
          meetsCitizenshipRequirement: true,
          qualifyingChildUnder17: true,
          eicDetails: { qualifyingForEic: true, birthYear: year - 2 },
        },
        {
          age: 9,
          tin: "work_ssn" as const,
          meetsCitizenshipRequirement: true,
          qualifyingChildUnder17: true,
          eicDetails: { qualifyingForEic: true, birthYear: year - 9 },
        },
      ];
      const ny = calculateReturn({
        taxYear: year,
        filingStatus: "hoh",
        state: "NY",
        roundingMode: "cents",
        w2s: [{ id: "w1", owner: "primary", employer: "Metro Co", state: "NY", box1WagesCents: n(wages), box2FedWithheldCents: 0 }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: deps },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 2,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          isQualifyingChildOfAnother: false,
        },
      });
      expect(ny.invariants).toEqual([]);
      expect(ny.state.lines.find((line) => line.line === "63")?.amountCents).toBe(n(escc[year]));
      expect(ny.federal.earnedIncomeCredit?.creditCents ?? 0).toBeGreaterThan(0);

      const orRes = calculateReturn({
        taxYear: year,
        filingStatus: "hoh",
        state: "OR",
        roundingMode: "cents",
        w2s: [{ id: "w1", owner: "primary", employer: "Cascade Co", state: "OR", box1WagesCents: n(wages), box2FedWithheldCents: 0 }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: deps },
      });
      expect(orRes.invariants).toEqual([]);
      expect(orRes.federal.totalTaxCents).toBe(0);
      const orTaxable = wages - OR_STD[year];
      const orGross = orHohTax(year, orTaxable);
      const orAfterEx = orGross > 3n * OR_EX[year] ? orGross - 3n * OR_EX[year] : 0n;
      expect(orRes.state.taxableIncomeCents).toBe(n(orTaxable));
      expect(orRes.state.totalTaxCents).toBe(n(orAfterEx > orKids[year] ? orAfterEx - orKids[year] : 0n));
      expect(orRes.state.refundableCreditsCents).toBe(n(orKids[year] > orAfterEx ? orKids[year] - orAfterEx : 0n));
    });
  }
});

describe("multistate part-year moves with apportionment and OSTC", () => {
  it("reconciles a 2025 NY -> CA mid-year move", () => {
    const half = d(60_000);
    const total = half + half;
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "cents",
      w2s: [
        {
          id: "ny",
          owner: "primary",
          employer: "NY Corp",
          state: "NY",
          box1WagesCents: n(half),
          box2FedWithheldCents: n(d(9_000)),
          box16StateWagesCents: n(half),
          box17StateWithheldCents: n(d(3_200)),
        },
        {
          id: "ca",
          owner: "primary",
          employer: "CA Corp",
          state: "CA",
          box1WagesCents: n(half),
          box2FedWithheldCents: n(d(9_000)),
          box16StateWagesCents: n(half),
          box17StateWithheldCents: n(d(2_900)),
        },
      ],
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: n(half), startDate: "2025-01-01", endDate: "2025-06-30" },
        { state: "CA", residency: "part_year", stateSourceIncomeCents: n(half), startDate: "2025-07-01", endDate: "2025-12-31" },
      ],
    });
    expect(res.invariants).toEqual([]);
    const nyRow = res.stateReturns?.find((r) => r.code === "NY");
    const caRow = res.stateReturns?.find((r) => r.code === "CA");
    const nyExp = mulHalfUp(nyRecapTax(2025, total, total - NY_STD.single), 1n, 2n);
    const caWT = total - CA_STD[2025].single;
    const caExp =
      mulHalfUp(
        half - mulHalfUp(CA_STD[2025].single, 1n, 2n),
        mulHalfUp(320_197n + mulHalfUp(caWT - d(72_724), 93n, 1000n), 10_000n, caWT),
        10_000n,
      ) - mulHalfUp(CA_EX[2025].p, 1n, 2n);
    expect(nyRow?.totalTaxCents).toBe(n(nyExp));
    expect(caRow?.totalTaxCents).toBe(n(caExp));
    expect((nyRow?.withholdingCents ?? 0) + (caRow?.withholdingCents ?? 0)).toBe(n(d(6_100)));
    expect(nyRow ? nyRow.refundCents - nyRow.amountOwedCents : 0).toBe(n(d(3_200) - nyExp));
    expect(caRow ? caRow.refundCents - caRow.amountOwedCents : 0).toBe(n(d(2_900) - caExp));
  });

  it("reconciles a 2025 NJ -> VA move and VA full-year OSTC against NJ", () => {
    const half = d(50_000);
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: "cents",
      w2s: [
        {
          id: "nj",
          owner: "primary",
          employer: "NJ Corp",
          state: "NJ",
          box1WagesCents: n(half),
          box2FedWithheldCents: n(d(7_000)),
          box16StateWagesCents: n(half),
          box17StateWithheldCents: n(d(1_800)),
        },
        {
          id: "va",
          owner: "primary",
          employer: "VA Corp",
          state: "VA",
          box1WagesCents: n(half),
          box2FedWithheldCents: n(d(7_000)),
          box16StateWagesCents: n(half),
          box17StateWithheldCents: n(d(2_400)),
        },
      ],
      partYearStates: [
        { state: "NJ", residency: "part_year", stateSourceIncomeCents: n(half), startDate: "2025-01-01", endDate: "2025-06-30" },
        {
          state: "VA",
          residency: "part_year",
          residentDays: 184,
          stateSourceIncomeCents: n(half),
          startDate: "2025-07-01",
          endDate: "2025-12-31",
        },
      ],
    });
    expect(res.invariants).toEqual([]);
    const njRow = res.stateReturns?.find((r) => r.code === "NJ");
    const vaRow = res.stateReturns?.find((r) => r.code === "VA");
    const vaTaxable = half - d(4_375) - mulHalfUp(d(930), 504n, 1_000n);
    const vaExp = roundDollar(progressiveTax(vaTaxable, VA_BR, 57_500n));
    expect(vaRow?.taxableIncomeCents).toBe(n(vaTaxable));
    expect(vaRow?.totalTaxCents).toBe(n(vaExp));
    expect(njRow?.totalTaxCents).toBe(n(roundDollar(mulHalfUp(d(49_525), 5525n, 100_000n) - 149_250n)));
    expect(njRow?.withholdingCents).toBe(n(d(1_800)));
    expect(vaRow?.withholdingCents).toBe(n(d(2_400)));
    expect(vaRow ? vaRow.refundCents - vaRow.amountOwedCents : 0).toBe(n(d(2_400) - vaExp));

    const ostc = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: "cents",
      w2s: [
        {
          id: "nj",
          owner: "primary",
          employer: "NJ Corp",
          state: "NJ",
          box1WagesCents: n(d(40_000)),
          box2FedWithheldCents: n(d(7_000)),
          box16StateWagesCents: n(d(40_000)),
          box17StateWithheldCents: n(d(1_500)),
        },
        {
          id: "va",
          owner: "primary",
          employer: "VA Corp",
          state: "VA",
          box1WagesCents: n(d(60_000)),
          box2FedWithheldCents: n(d(7_000)),
          box16StateWagesCents: n(d(60_000)),
          box17StateWithheldCents: n(d(3_000)),
        },
      ],
      partYearStates: [
        { state: "VA", residency: "full_year", otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: n(d(40_000)) }] },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: n(d(40_000)) },
      ],
    });
    expect(ostc.invariants).toEqual([]);
    const vaOstc = ostc.stateReturns?.find((r) => r.code === "VA")?.otherStateTaxCreditCents ?? 0;
    const njTax = ostc.stateReturns?.find((r) => r.code === "NJ")?.totalTaxCents ?? 0;
    const njNonresident = mulHalfUp(roundDollar(mulHalfUp(d(99_025), 637n, 10_000n) - 212_625n), 4n, 10n);
    expect(njTax).toBe(n(njNonresident));
    expect(vaOstc).toBe(n(njNonresident));
  });
});

describe("complex multi-form federal interactions (2022-2026)", () => {
  for (const year of [2022, 2023, 2024, 2025, 2026] as const) {
    it(`conserves Schedule C + QBI + D + QD + Form 1116 + Code W HSA + 1099-G (${year})`, () => {
      const wages = d(90_000);
      const schedC = d(20_000);
      const ordDiv = d(2_000);
      const qualDiv = d(1_500);
      const foreignTax = d(400);
      const ltcg = d(5_000);
      const fedWh = d(22_000);
      const res = calculateReturn({
        taxYear: year,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Summit Inc",
            box1WagesCents: n(wages),
            box2FedWithheldCents: n(fedWh),
            box12: [{ code: "W", amountCents: n(d(3_000)) }],
          },
        ],
        hsa: { coverage: "self", directContributionsCents: 0 },
        scheduleCBusinesses: [{ id: "c1", businessName: "Advisory LLC", grossReceiptsCents: n(schedC) }],
        form1099Divs: [
          {
            id: "d1",
            payer: "Global Index",
            box1aOrdinaryDividendsCents: n(ordDiv),
            box1bQualifiedDividendsCents: n(qualDiv),
            box7ForeignTaxPaidCents: n(foreignTax),
            foreignPassiveIncomeCents: n(ordDiv),
          },
        ],
        capitalLots: [
          {
            id: "lot1",
            source: "1099-b",
            broker: "Index Broker",
            description: "ETF",
            term: "long",
            proceedsCents: n(d(15_000)),
            costBasisCents: n(d(10_000)),
          },
        ],
        form1099Gs: [{ id: "g1", box2StateLocalRefundCents: n(d(1_200)), box3RefundYear: year - 1 }],
        priorYearStateRefundWorksheet: {
          priorYearItemizedDeductions: true,
          priorYearSaltPaidCents: n(d(year === 2026 ? 42_000 : 12_000)),
          priorYearSaltCapCents: n(d(year === 2026 ? 40_000 : 10_000)),
          priorYearItemizedExcessOverStandardCents: n(d(5_000)),
        },
      });
      expect(res.invariants).toEqual([]);
      const f = res.federal;
      const seTax = mulHalfUp(mulHalfUp(schedC, 9235n, 10_000n), 153n, 1_000n);
      const halfSe = mulHalfUp(seTax, 1n, 2n);
      const totalInc = wages + schedC + ordDiv + ltcg;
      const agi = totalInc - halfSe;
      expect(f.totalIncomeCents).toBe(n(totalInc));
      expect(f.taxableStateTaxRefundCents ?? 0).toBe(0);
      expect(f.deductibleHalfSeTaxCents).toBe(n(halfSe));
      expect(f.agiCents).toBe(n(agi));
      const beforeQbi = agi - FED_STD[year].single;
      const qbiBase = schedC - halfSe;
      const qbiCap = beforeQbi - (qualDiv + ltcg);
      const qbi = mulHalfUp(minB(qbiBase, qbiCap), 20n, 100n);
      const taxable = beforeQbi - qbi;
      expect(f.qbiDeductionCents).toBe(n(qbi));
      expect(f.taxableIncomeCents).toBe(n(taxable));
      const incTax = fedQualTax(year, "single", taxable, qualDiv + ltcg);
      expect(f.incomeTaxCents).toBe(n(incTax));
      const allocStd = mulHalfUp(FED_STD[year].single, ordDiv, totalInc);
      const ftcCap = mulHalfUp(incTax, ordDiv > allocStd ? ordDiv - allocStd : 0n, taxable);
      const ftc = minB(foreignTax, ftcCap);
      expect(f.foreignTaxCreditCents).toBe(n(ftc));
      const totalTax = incTax - ftc + seTax;
      expect(f.totalTaxCents).toBe(n(totalTax));
      expect(f.refundOrOwedCents).toBe(n(fedWh - totalTax));
      expect(form1040NetBalanceCents(f)).toBe(n(fedWh - totalTax));
    });
  }
});
