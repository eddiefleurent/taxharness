import { describe, expect, it } from "vitest";
import { calculateEarnedIncomeCredit, EarnedIncomeCreditInputSchema } from "../../src/tax/core/eic.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { FilingStatus } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type Quad = readonly [number, number, number, number];

interface EicTableRow {
  lo: number;
  hi: number;
  singleOrHoh: Quad;
  mfj: Quad;
  kinkTiers?: readonly number[];
}

const d = (dollars: number): number => Math.round(dollars * 100);

const PUB_596_2025_EIC_TABLE_SAMPLE: readonly EicTableRow[] = [
  { lo: 1, hi: 50, singleOrHoh: [2, 9, 10, 11], mfj: [2, 9, 10, 11] },
  { lo: 50, hi: 100, singleOrHoh: [6, 26, 30, 34], mfj: [6, 26, 30, 34] },
  { lo: 200, hi: 250, singleOrHoh: [17, 77, 90, 101], mfj: [17, 77, 90, 101] },
  { lo: 500, hi: 550, singleOrHoh: [40, 179, 210, 236], mfj: [40, 179, 210, 236] },
  { lo: 1000, hi: 1050, singleOrHoh: [78, 349, 410, 461], mfj: [78, 349, 410, 461] },
  { lo: 2200, hi: 2250, singleOrHoh: [170, 757, 890, 1001], mfj: [170, 757, 890, 1001] },
  { lo: 4000, hi: 4050, singleOrHoh: [308, 1369, 1610, 1811], mfj: [308, 1369, 1610, 1811] },
  { lo: 6000, hi: 6050, singleOrHoh: [461, 2049, 2410, 2711], mfj: [461, 2049, 2410, 2711] },
  { lo: 8400, hi: 8450, singleOrHoh: [645, 2865, 3370, 3791], mfj: [645, 2865, 3370, 3791] },
  { lo: 8450, hi: 8500, singleOrHoh: [649, 2882, 3390, 3814], mfj: [649, 2882, 3390, 3814], kinkTiers: [0] },
  { lo: 8500, hi: 8550, singleOrHoh: [649, 2899, 3410, 3836], mfj: [649, 2899, 3410, 3836] },
  { lo: 9500, hi: 9550, singleOrHoh: [649, 3239, 3810, 4286], mfj: [649, 3239, 3810, 4286] },
  { lo: 10600, hi: 10650, singleOrHoh: [649, 3613, 4250, 4781], mfj: [649, 3613, 4250, 4781] },
  { lo: 10650, hi: 10700, singleOrHoh: [645, 3630, 4270, 4804], mfj: [649, 3630, 4270, 4804] },
  { lo: 12650, hi: 12700, singleOrHoh: [492, 4310, 5070, 5704], mfj: [649, 4310, 5070, 5704] },
  { lo: 12700, hi: 12750, singleOrHoh: [488, 4328, 5090, 5726], mfj: [649, 4328, 5090, 5726], kinkTiers: [1] },
  { lo: 12750, hi: 12800, singleOrHoh: [484, 4328, 5110, 5749], mfj: [649, 4328, 5110, 5749] },
  { lo: 15000, hi: 15050, singleOrHoh: [312, 4328, 6010, 6761], mfj: [649, 4328, 6010, 6761] },
  { lo: 17700, hi: 17750, singleOrHoh: [105, 4328, 7090, 7976], mfj: [649, 4328, 7090, 7976] },
  { lo: 17750, hi: 17800, singleOrHoh: [102, 4328, 7110, 7999], mfj: [646, 4328, 7110, 7999] },
  { lo: 17800, hi: 17850, singleOrHoh: [98, 4328, 7130, 8021], mfj: [642, 4328, 7130, 8021] },
  { lo: 17850, hi: 17900, singleOrHoh: [94, 4328, 7152, 8046], mfj: [638, 4328, 7152, 8046], kinkTiers: [2, 3] },
  { lo: 17900, hi: 17950, singleOrHoh: [90, 4328, 7152, 8046], mfj: [634, 4328, 7152, 8046] },
  { lo: 19050, hi: 19100, singleOrHoh: [2, 4328, 7152, 8046], mfj: [546, 4328, 7152, 8046] },
  { lo: 19150, hi: 19200, singleOrHoh: [0, 4328, 7152, 8046], mfj: [538, 4328, 7152, 8046] },
  { lo: 23300, hi: 23350, singleOrHoh: [0, 4328, 7152, 8046], mfj: [221, 4328, 7152, 8046] },
  { lo: 23350, hi: 23400, singleOrHoh: [0, 4324, 7147, 8041], mfj: [217, 4328, 7152, 8046] },
  { lo: 23400, hi: 23450, singleOrHoh: [0, 4316, 7136, 8030], mfj: [213, 4328, 7152, 8046] },
  { lo: 26150, hi: 26200, singleOrHoh: [0, 3877, 6557, 7451], mfj: [3, 4328, 7152, 8046] },
  { lo: 26250, hi: 26300, singleOrHoh: [0, 3861, 6536, 7430], mfj: [0, 4328, 7152, 8046] },
  { lo: 30400, hi: 30450, singleOrHoh: [0, 3197, 5662, 6556], mfj: [0, 4328, 7152, 8046] },
  { lo: 30450, hi: 30500, singleOrHoh: [0, 3189, 5651, 6545], mfj: [0, 4328, 7152, 8046], kinkTiers: [1, 2, 3] },
  { lo: 30500, hi: 30550, singleOrHoh: [0, 3181, 5641, 6535], mfj: [0, 4319, 7140, 8034] },
  { lo: 33000, hi: 33050, singleOrHoh: [0, 2782, 5114, 6008], mfj: [0, 3920, 6614, 7508] },
  { lo: 33550, hi: 33600, singleOrHoh: [0, 2694, 4999, 5893], mfj: [0, 3832, 6498, 7392] },
  { lo: 38000, hi: 38050, singleOrHoh: [0, 1983, 4061, 4955], mfj: [0, 3121, 5561, 6455] },
  { lo: 40000, hi: 40050, singleOrHoh: [0, 1663, 3640, 4534], mfj: [0, 2801, 5140, 6034] },
  { lo: 45000, hi: 45050, singleOrHoh: [0, 864, 2587, 3481], mfj: [0, 2002, 4087, 4981] },
  { lo: 50000, hi: 50050, singleOrHoh: [0, 65, 1534, 2428], mfj: [0, 1203, 3034, 3928] },
  { lo: 50350, hi: 50400, singleOrHoh: [0, 9, 1461, 2355], mfj: [0, 1147, 2960, 3854] },
  { lo: 50450, hi: 50500, singleOrHoh: [0, 0, 1439, 2333], mfj: [0, 1131, 2939, 3833] },
  { lo: 54000, hi: 54050, singleOrHoh: [0, 0, 692, 1586], mfj: [0, 564, 2191, 3085] },
  { lo: 57250, hi: 57300, singleOrHoh: [0, 0, 7, 901], mfj: [0, 45, 1507, 2401] },
  { lo: 57350, hi: 57400, singleOrHoh: [0, 0, 0, 880], mfj: [0, 29, 1486, 2380] },
  { lo: 57500, hi: 57550, singleOrHoh: [0, 0, 0, 849], mfj: [0, 5, 1454, 2348] },
  { lo: 57600, hi: 57650, singleOrHoh: [0, 0, 0, 828], mfj: [0, 0, 1433, 2327] },
  { lo: 60000, hi: 60050, singleOrHoh: [0, 0, 0, 322], mfj: [0, 0, 928, 1822] },
  { lo: 61500, hi: 61550, singleOrHoh: [0, 0, 0, 6], mfj: [0, 0, 612, 1506] },
  { lo: 61600, hi: 61650, singleOrHoh: [0, 0, 0, 0], mfj: [0, 0, 591, 1485] },
  { lo: 64350, hi: 64400, singleOrHoh: [0, 0, 0, 0], mfj: [0, 0, 12, 906] },
  { lo: 64450, hi: 64500, singleOrHoh: [0, 0, 0, 0], mfj: [0, 0, 0, 885] },
  { lo: 66500, hi: 66550, singleOrHoh: [0, 0, 0, 0], mfj: [0, 0, 0, 453] },
  { lo: 68600, hi: 68650, singleOrHoh: [0, 0, 0, 0], mfj: [0, 0, 0, 11] },
];

function evalEic(
  status: FilingStatus,
  children: number,
  earnedDollars: number,
  agiDollars = earnedDollars,
  investmentDollars = 0,
  separatedMfs = false,
) {
  return calculateEarnedIncomeCredit(
    EarnedIncomeCreditInputSchema.parse({ qualifyingChildrenCount: children, mfsSeparatedSpouseException: separatedMfs }),
    taxParamsFor(2025, status),
    { earnedIncomeCents: d(earnedDollars), combatPayCents: 0, agiCents: d(agiDollars), investmentIncomeCents: d(investmentDollars) },
    makeLineMath("wholeDollar"),
  );
}

describe("IRS Pub 596 (2025) EIC Table and worked examples", () => {
  it.each([
    [2022, "single", 0, 11075, 413],
    [2022, "single", 3, 20175, 6925],
    [2023, "mfj", 3, 38725, 5196],
  ] as const)("matches published %i phaseout values", (year, status, children, income, expected) => {
    const cents = d(income);
    const result = calculateEarnedIncomeCredit(
      EarnedIncomeCreditInputSchema.parse({ qualifyingChildrenCount: children }),
      taxParamsFor(year, status),
      { earnedIncomeCents: cents, agiCents: cents, combatPayCents: 0, investmentIncomeCents: 0 },
      makeLineMath("wholeDollar"),
    );
    expect(result.result.creditCents).toBe(d(expected));
  });
  it("matches all 424 sampled non-kink and kink-bounded Pub 596 EIC Table cells across Single/HoH and MFJ x 0/1/2/3+ children", () => {
    const math = makeLineMath("wholeDollar");
    for (const row of PUB_596_2025_EIC_TABLE_SAMPLE) {
      const midpointDollars = row.lo === 1 ? 25 : row.lo + 25;
      for (const status of ["single", "hoh", "mfj"] as const) {
        const expectedQuad = status === "mfj" ? row.mfj : row.singleOrHoh;
        for (let children = 0; children <= 3; children++) {
          const expectedCents = d(expectedQuad[children]!);
          const actualCents = calculateEarnedIncomeCredit(
            EarnedIncomeCreditInputSchema.parse({ qualifyingChildrenCount: children }),
            taxParamsFor(2025, status),
            { earnedIncomeCents: d(midpointDollars), combatPayCents: 0, agiCents: d(midpointDollars), investmentIncomeCents: 0 },
            math,
          ).result.creditCents;
          expect(actualCents, `${row.lo}-${row.hi} ${status} c=${children}`).toBe(expectedCents);
        }
      }
      expect(evalEic("single", 4, midpointDollars).result.creditCents).toBe(evalEic("single", 3, midpointDollars).result.creditCents);
      expect(evalEic("mfj", 5, midpointDollars).result.creditCents).toBe(evalEic("mfj", 3, midpointDollars).result.creditCents);
    }
  });

  it("matches the 2025 EIC Table star footnote for separated MFS spouses with qualifying children", () => {
    for (const row of PUB_596_2025_EIC_TABLE_SAMPLE) {
      if (row.kinkTiers) continue;
      const midpoint = row.lo === 1 ? 25 : row.lo + 25;
      for (let children = 1; children <= 3; children++) {
        const separated = evalEic("mfs", children, midpoint, midpoint, 0, true);
        expect(separated.result.creditCents).toBe(d(row.singleOrHoh[children]!));
        expect(separated.warnings).toEqual([]);
      }
      const mfsNoChild = evalEic("mfs", 0, midpoint, midpoint, 0, true);
      expect(mfsNoChild.result.creditCents).toBe(0);
      expect(mfsNoChild.result.disqualifiedReason).toBe("mfs_ineligible");
    }
  });

  it.each([
    ["single", 0, 19100, 19104, 0, 19102],
    ["mfj", 0, 26200, 26214, 1, 26207],
    ["single", 1, 50400, 50434, 3, 50417],
    ["single", 2, 57300, 57310, 1, 57305],
    ["mfj", 1, 57550, 57554, 0, 57552],
    ["single", 3, 61550, 61555, 1, 61552],
    ["mfj", 2, 64400, 64430, 3, 64415],
    ["mfj", 3, 68650, 68675, 3, 68662],
  ] as const)(
    "matches all eight Pub 596 Table 1 and EIC Table footnote phaseout cutoffs (%s, %i children)",
    (status, children, _lo, cutoff, expectedFootnoteDollars, midpoint) => {
      expect(evalEic(status, children, midpoint).result.creditCents).toBe(d(expectedFootnoteDollars));
      expect(evalEic(status, children, cutoff).result.creditCents).toBe(0);
      expect(evalEic(status, children, cutoff - 1).result.creditCents).toBeLessThanOrEqual(d(6));
    },
  );

  it("matches Pub 596 Chapter 6 Detailed Example 1 (Jamie Smith, AGI exceeds childless limit)", () => {
    const standalone = evalEic("single", 0, 17_000, 24_400);
    expect(standalone.result.creditCents).toBe(0);

    const ret = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Part-time", box1WagesCents: d(17_000), box2FedWithheldCents: 0 }],
      form1099Rs: [
        {
          id: "r1",
          payer: "Pension",
          box1GrossDistributionCents: d(7_400),
          box2aTaxableAmountCents: d(7_400),
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false,
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 0 },
    });
    expect(ret.invariants).toEqual([]);
    expect(ret.federal.agiCents).toBe(d(24_400));
    expect(ret.federal.earnedIncomeCreditCents).toBe(0);
  });

  it("matches Pub 596 Chapter 6 Detailed Example 2 (Cameron and Jordan Grey, MFJ with 2 children)", () => {
    const atEarnedMidpoint = evalEic("mfj", 2, 33_025, 33_025, 525);
    expect(atEarnedMidpoint.result.creditCents).toBe(d(6_614));

    const atAgiMidpoint = evalEic("mfj", 2, 33_030, 33_575, 525);
    expect(atAgiMidpoint.result.creditCents).toBe(d(6_498));

    const ret = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [
        { id: "w1", owner: "primary", employer: "E1", box1WagesCents: d(15_000), box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "E2", box1WagesCents: d(18_030), box2FedWithheldCents: 0 },
      ],
      form1099Ints: [{ id: "i1", payer: "Savings", box1InterestCents: d(525) }],
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
    });
    expect(ret.invariants).toEqual([]);
    expect(ret.federal.agiCents).toBe(d(33_555));
    expect(ret.federal.earnedIncomeCreditCents).toBe(d(6_498));
  });

  it("enforces Pub 596 Rule 6 investment limit ($11,950) and EIC Worksheet Step 6 min(earned, AGI) rule", () => {
    const atLimit = evalEic("single", 1, 15_000, 26_950, 11_950);
    expect(atLimit.result.disqualifiedReason).toBe(undefined);
    expect(atLimit.result.creditCents).toBe(d(3_749));

    const overLimit = evalEic("single", 1, 15_000, 26_951, 11_951);
    expect(overLimit.result.creditCents).toBe(0);
    expect(overLimit.result.disqualifiedReason).toBe("investment_income_limit");
    expect(overLimit.warnings.map((w) => w.code)).toEqual(["EIC_INVESTMENT_INCOME_LIMIT"]);

    const worksheetSmaller = evalEic("single", 0, 5_000, 15_000);
    expect(worksheetSmaller.result.phaseInCents).toBe(d(384));
    expect(worksheetSmaller.result.creditCents).toBe(d(312));
  });
});
