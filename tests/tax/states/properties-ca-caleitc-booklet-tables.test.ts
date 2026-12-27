import { describe, expect, it } from "vitest";
import { d } from "../../../src/tax/core/params-years.js";
import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { calculateCalEitcCents } from "../../../src/tax/states/jurisdictions/ca.js";
import { CA_YEARS } from "../../../src/tax/states/jurisdictions/ca-parameters.js";
import { FTB_3514_TABLE_2025 } from "../../fixtures/ca-caleitc-table-2025.js";
import { runProperty } from "../../helpers/property-harness.js";

type BookletYear = 2022 | 2023 | 2024;

const FTB_3514_TABLE_ROWS: Record<BookletYear, string> = {
  2022: `1001:67,296,349,392 4201:275,1221,1437,1616 4251:274,1236,1454,1635 4901:232,1423,1675,1884 4951:230,1438,1692,1903
    6351:217,1843,2168,2439 6401:217,1830,2185,2458 8901:194,1108,3035,3414 8951:193,1093,3037,3417 10701:177,587,2442,2747
    10751:177,578,2425,2728 11001:175,571,2340,2633 13001:156,510,1660,1868 15001:138,450,980,1103 16151:127,416,589,663
    16201:127,414,578,644 16351:125,410,572,586 16401:125,408,569,577 17001:120,390,544,552 18101:109,357,498,505
    19201:99,324,452,458 20301:89,291,406,411 21401:79,258,360,364 22501:69,224,313,317 23601:59,191,267,271
    24301:52,170,238,241 27351:24,79,110,111 27651:22,70,97,98 27951:19,61,85,85 28451:14,45,64,64 28951:10,30,43,43
    29451:5,15,22,21 29851:2,3,5,4 29901:1,2,3,2 29951:1,1,1,1`,
  2023: `1001:67,296,349,392 4351:285,1265,1488,1674 4401:282,1279,1505,1693 5051:240,1467,1726,1941 5101:237,1481,1743,1961
    6551:224,1900,2236,2515 6601:224,1887,2253,2534 9201:200,1135,3137,3529 9251:199,1121,3124,3515 11051:183,601,2512,2826
    11101:182,595,2495,2807 12501:169,553,2019,2271 14501:151,493,1339,1506 16651:131,428,608,684 16701:131,427,596,665
    16851:129,422,590,608 16901:129,421,587,595 18051:118,386,539,546 19701:103,337,470,476 20801:93,304,424,429
    21901:83,270,378,383 23001:73,237,331,336 24101:63,204,285,289 25201:53,171,239,242 26301:43,138,193,195
    27401:33,105,147,148 28501:22,72,100,101 29501:13,42,58,59 30201:7,21,29,29 30451:5,13,19,18 30751:2,4,6,6
    30851:1,1,2,1 30901:1,1,1,1`,
  2024: `1001:67,296,349,392 4501:294,1308,1539,1731 4551:291,1322,1556,1750 5251:245,1525,1794,2018 5301:245,1539,1811,2037
    6751:232,1958,2304,2592 6801:231,1954,2321,2611 9501:206,1174,3239,3644 9551:206,1160,3229,3633 11451:188,616,2583,2906
    11501:188,614,2566,2887 13001:174,569,2056,2314 15001:156,509,1376,1549 17201:136,443,628,707 17251:135,441,616,688
    17401:134,437,609,631 17451:133,435,607,615 18801:121,394,551,558 20001:110,358,500,507 21051:100,327,456,462
    22201:90,292,408,413 23251:80,261,364,368 24501:69,223,311,315 25501:59,193,269,273 26651:49,158,221,224
    27751:39,125,175,177 28801:29,94,131,132 29801:20,63,89,90 30801:11,33,47,47 31401:5,15,21,21 31801:2,3,5,4
    31851:1,2,3,2 31901:1,1,1,1`,
};

const FTB_3514_AGI_THRESHOLDS: Record<BookletYear, readonly number[]> = {
  2022: [4_248, 6_379, 8_954, 8_954],
  2023: [4_380, 6_577, 9_232, 9_232],
  2024: [4_525, 6_794, 9_537, 9_537],
};

const YEARS: readonly BookletYear[] = [2022, 2023, 2024];

const bookletRows = (year: BookletYear): { start: number; credits: number[] }[] =>
  FTB_3514_TABLE_ROWS[year]
    .trim()
    .split(/\s+/)
    .map((entry) => {
      const [start, credits] = entry.split(":");
      return { start: Number(start), credits: String(credits).split(",").map(Number) };
    });

function filer(taxYear: BookletYear, wages: number, children: number, interest = 0): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    primaryAge: 40,
    w2s: [{ id: "w", owner: "primary", employer: "E", state: "CA", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
    form1099Ints:
      interest > 0 ? [{ id: "i", owner: "primary", payer: "B", box1InterestCents: d(interest), box3UsTreasuryInterestCents: 0 }] : [],
    earnedIncomeCredit: { qualifyingChildrenCount: children },
  };
}

const calEitc = (input: TaxReturnInputDraft): number =>
  calculateReturn(input).state.lines.find((row) => row.line === "75")?.amountCents ?? 0;

describe("CA CalEITC uses the $50-band table printed in the FTB 3514 booklets", () => {
  it.each(YEARS)("matches every sampled %i booklet row at the bottom, middle, and top of its band", (year) => {
    const mismatches: string[] = [];
    for (const { start, credits } of bookletRows(year)) {
      credits.forEach((expected, children) => {
        for (const wages of [start, start + 24, start + 49]) {
          const actual = calEitc(filer(year, wages, children));
          if (actual !== d(expected)) mismatches.push(`${wages}/${children}: booklet ${expected}, engine ${actual / 100}`);
        }
      });
    }
    expect(mismatches).toEqual([]);
  });

  it("matches all 2,632 credits printed in the 2025 booklet table", () => {
    const unusedRate = (): number => Number.NaN;
    const mismatches = FTB_3514_TABLE_2025.flatMap((column, children) =>
      column.flatMap((expected, band) => {
        const incomeCents = d(band * 50 + 1);
        const actual = calculateCalEitcCents(incomeCents, incomeCents, children, CA_YEARS[2025], unusedRate);
        return actual === d(expected) ? [] : [`${band * 50 + 1}/${children}: booklet ${expected}, engine ${actual / 100}`];
      }),
    );
    expect(FTB_3514_TABLE_2025.flat()).toHaveLength(2_632);
    expect(mismatches).toEqual([]);
  });

  it("property: uses the smaller of the earned-income and AGI table credits once AGI reaches the worksheet threshold", () => {
    runProperty({
      name: "FTB 3514 worksheet Part II smaller-of comparison",
      runs: 60,
      baseSeed: 0x3514_2224,
      generate: (rng) => {
        const year = rng.pick(YEARS);
        const children = rng.int(0, 3);
        const rows = bookletRows(year);
        return { year, children, earned: rng.pick(rows.filter((r) => r.start < 20_000)), interest: rng.int(1, 3_000) };
      },
      check: ({ year, children, earned, interest }) => {
        const agi = earned.start + interest;
        const actual = calEitc(filer(year, earned.start, children, interest));
        const byEarned = d(earned.credits[children] ?? 0);
        if (agi < (FTB_3514_AGI_THRESHOLDS[year][children] ?? 0)) expect(actual).toBe(byEarned);
        else expect(actual).toBe(Math.min(byEarned, calEitc(filer(year, agi, children))));
      },
    });
  });
});
