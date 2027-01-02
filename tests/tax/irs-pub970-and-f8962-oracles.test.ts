import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { calculateForm8863, type Form8863Input } from "../../src/tax/core/form-8863.js";
import { calculateForm8962, Form8962InputSchema } from "../../src/tax/core/form-8962.js";
import { applicableFigureBpsFor, repaymentCapCentsFor } from "../../src/tax/core/form-8962-helpers.js";
import { FORM_8962_YEAR_PARAMS } from "../../src/tax/core/form-8962-params.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { FilingStatus } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function eval8863(status: FilingStatus, agiDollars: number, taxLimitDollars: number, input: Form8863Input) {
  return calculateForm8863(input, taxParamsFor(2025, status), d(agiDollars), d(taxLimitDollars), makeLineMath("wholeDollar"));
}

function eval8962(status: FilingStatus, agiDollars: number, input: z.input<typeof Form8962InputSchema>, taxExemptInterestDollars = 0) {
  return calculateForm8962(
    Form8962InputSchema.parse(input),
    taxParamsFor(2025, status),
    d(agiDollars),
    d(taxExemptInterestDollars),
    makeLineMath("wholeDollar"),
  );
}

describe("IRS Pub 970 (2025) AOTC and LLC worked examples", () => {
  it("matches Pub 970 Ch. 2 Bill examples (no scholarship, excluded scholarship, and $4,000 included in income)", () => {
    const billBase = eval8863("single", 39_250, 2_585, {
      students: [{ id: "bill", creditType: "aotc", qualifiedExpensesCents: d(5_600), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(billBase.tentativeAotcCents).toBe(d(2_500));
    expect(billBase.phasedOutAotcCents).toBe(d(2_500));
    expect(billBase.refundableAotcCents).toBe(d(1_000));
    expect(billBase.nonrefundableAotcTentativeCents).toBe(d(1_500));
    expect(billBase.nonrefundableCreditCents).toBe(d(1_500));

    const billExcluded = eval8863("single", 39_250, 2_585, {
      students: [{ id: "bill", creditType: "aotc", qualifiedExpensesCents: 0, meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(billExcluded.phasedOutAotcCents).toBe(0);
    expect(billExcluded.refundableAotcCents).toBe(0);
    expect(billExcluded.nonrefundableCreditCents).toBe(0);

    const billIncluded = eval8863("single", 43_250, 3_065, {
      students: [{ id: "bill", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(billIncluded.phasedOutAotcCents).toBe(d(2_500));
    expect(billIncluded.refundableAotcCents).toBe(d(1_000));
    expect(billIncluded.nonrefundableCreditCents).toBe(d(1_500));

    const ret = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(39_250), box2FedWithheldCents: 0 }],
      form8863: { students: [{ id: "bill", creditType: "aotc", qualifiedExpensesCents: d(5_600) }] },
    });
    expect(ret.invariants).toEqual([]);
    expect(ret.federal.incomeTaxCents).toBe(d(2_585));
    expect(ret.federal.educationNonrefundableCreditCents).toBe(d(1_500));
    expect(ret.federal.educationRefundableCreditCents).toBe(d(1_000));
    expect(ret.federal.totalTaxCents).toBe(d(1_085));
    expect(ret.federal.refundOrOwedCents).toBe(d(-85));
  });

  it.each([
    [0, 500, 24_125, 51, 200, 51],
    [5_500, 6_000, 29_625, 603, 1_000, 603],
    [3_500, 4_000, 27_625, 403, 1_000, 403],
    [1_500, 2_000, 25_625, 201, 800, 201],
  ] as const)(
    "matches Pub 970 Ch. 2 Example 5 (Jane scholarship coordination: $%i included -> $%i expenses, $%i AGI)",
    (_included, adjExpenses, agi, taxBeforeCredits, expectedRefundable, expectedNonrefundable) => {
      const { result } = eval8863("hoh", agi, taxBeforeCredits, {
        students: [{ id: "jane", creditType: "aotc", qualifiedExpensesCents: d(adjExpenses), meetsAotcEligibility: true }],
        underAge24KiddieTaxIneligible: false,
      });
      expect(result.refundableAotcCents).toBe(d(expectedRefundable));
      expect(result.nonrefundableCreditCents).toBe(d(expectedNonrefundable));
      expect(result.refundableAotcCents + result.nonrefundableCreditCents).toBe(d(expectedRefundable + expectedNonrefundable));
    },
  );

  it("matches Pub 970 Ch. 2 Jack & Kay, MFJ $165,000 phaseout, and kiddie-tax refundable restriction", () => {
    const jackKay = eval8863("mfj", 70_000, 5_000, {
      students: [{ id: "child", creditType: "aotc", qualifiedExpensesCents: d(4_300), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(jackKay.phasedOutAotcCents).toBe(d(2_500));
    expect(jackKay.refundableAotcCents).toBe(d(1_000));
    expect(jackKay.nonrefundableCreditCents).toBe(d(1_500));

    const mfjPhaseout = eval8863("mfj", 165_000, 10_000, {
      students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(5_000), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(mfjPhaseout.tentativeAotcCents).toBe(d(2_500));
    expect(mfjPhaseout.phasedOutAotcCents).toBe(d(1_875));
    expect(mfjPhaseout.refundableAotcCents).toBe(d(750));
    expect(mfjPhaseout.nonrefundableAotcTentativeCents).toBe(d(1_125));
    expect(mfjPhaseout.nonrefundableCreditCents).toBe(d(1_125));

    const kiddieRestricted = eval8863("single", 40_000, 3_000, {
      students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: true,
    }).result;
    expect(kiddieRestricted.refundableAotcCents).toBe(0);
    expect(kiddieRestricted.nonrefundableAotcTentativeCents).toBe(d(2_500));
    expect(kiddieRestricted.nonrefundableCreditCents).toBe(d(2_500));
  });

  it("matches Pub 970 Ch. 3 LLC examples (Judy, Bruce & Toni, recapture, MFJ $161,000 phaseout, and mixed AOTC+LLC)", () => {
    const judyBase = eval8863("single", 30_600, 1_547, {
      students: [{ id: "judy", creditType: "llc", qualifiedExpensesCents: d(4_500), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(judyBase.phasedOutLlcCents).toBe(d(900));
    expect(judyBase.nonrefundableCreditCents).toBe(d(900));

    const judyExcluded = eval8863("single", 30_600, 1_547, {
      students: [{ id: "judy", creditType: "llc", qualifiedExpensesCents: d(3_000), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(judyExcluded.phasedOutLlcCents).toBe(d(600));
    expect(judyExcluded.nonrefundableCreditCents).toBe(d(600));

    const judyIncluded = eval8863("single", 32_100, 1_727, {
      students: [{ id: "judy", creditType: "llc", qualifiedExpensesCents: d(4_500), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(judyIncluded.phasedOutLlcCents).toBe(d(900));
    expect(judyIncluded.nonrefundableCreditCents).toBe(d(900));

    const recaptureBefore = eval8863("mfj", 80_000, 5_000, {
      students: [{ id: "c1", creditType: "llc", qualifiedExpensesCents: d(9_300), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    const recaptureAfter = eval8863("mfj", 80_000, 5_000, {
      students: [{ id: "c1", creditType: "llc", qualifiedExpensesCents: d(6_400), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(recaptureBefore.nonrefundableCreditCents).toBe(d(1_860));
    expect(recaptureAfter.nonrefundableCreditCents).toBe(d(1_280));
    expect(recaptureBefore.nonrefundableCreditCents - recaptureAfter.nonrefundableCreditCents).toBe(d(580));

    const bruceToni = eval8863("mfj", 75_000, 5_000, {
      students: [{ id: "toni", creditType: "llc", qualifiedExpensesCents: d(5_000), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(bruceToni.phasedOutLlcCents).toBe(d(1_000));

    const mfjLlcPhaseout = eval8863("mfj", 161_000, 10_000, {
      students: [{ id: "s1", creditType: "llc", qualifiedExpensesCents: d(6_600), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(mfjLlcPhaseout.tentativeLlcCents).toBe(d(1_320));
    expect(mfjLlcPhaseout.phasedOutLlcCents).toBe(d(1_254));
    expect(mfjLlcPhaseout.nonrefundableCreditCents).toBe(d(1_254));

    const mixed = eval8863("mfj", 100_000, 10_000, {
      students: [
        { id: "s-aotc", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true },
        { id: "s-llc", creditType: "llc", qualifiedExpensesCents: d(5_000), meetsAotcEligibility: true },
      ],
      underAge24KiddieTaxIneligible: false,
    }).result;
    expect(mixed.refundableAotcCents).toBe(d(1_000));
    expect(mixed.nonrefundableCreditCents).toBe(d(2_500));

    const mfsBlocked = eval8863("mfs", 40_000, 4_000, {
      students: [{ id: "s1", creditType: "llc", qualifiedExpensesCents: d(5_000), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    });
    expect(mfsBlocked.result.nonrefundableCreditCents).toBe(0);
    expect(mfsBlocked.warnings.map((w) => w.code)).toEqual(["FORM_8863_MFS_INELIGIBLE"]);
  });
});

describe("IRS Form 8962 Instructions (2025) PTC worked examples and tables", () => {
  it("matches i8962 Tables 1-1, 1-2, 1-3 FPL values, Worksheet 2 truncation, Table 2 figures, and Table 5 caps", () => {
    const fpl = FORM_8962_YEAR_PARAMS[2025].fpl;
    expect(fpl.contiguous.baseCents + 10 * fpl.contiguous.incrementCents).toBe(d(68_860));
    expect(fpl.alaska.baseCents + 10 * fpl.alaska.incrementCents).toBe(d(86_110));
    expect(fpl.hawaii.baseCents + 10 * fpl.hawaii.incrementCents).toBe(d(79_210));

    expect(
      eval8962("single", 15_035, {
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
      }).result.fplPercent,
    ).toBe(99);
    expect(
      eval8962("single", 27_958, {
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
      }).result.fplPercent,
    ).toBe(185);
    expect(
      eval8962("single", 60_194, {
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
      }).result.fplPercent,
    ).toBe(399);
    expect(
      eval8962("single", 60_240, {
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
      }).result.fplPercent,
    ).toBe(400);
    expect(
      eval8962("single", 60_241, {
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
      }).result.fplPercent,
    ).toBe(401);

    const table2Anchors: readonly [number, number][] = [
      [120, 0],
      [150, 0],
      [151, 4],
      [175, 100],
      [200, 200],
      [225, 300],
      [250, 400],
      [275, 500],
      [300, 600],
      [325, 663],
      [350, 725],
      [375, 788],
      [380, 800],
      [399, 848],
      [400, 850],
      [401, 850],
    ];
    for (const [pct, expectedBps] of table2Anchors) {
      expect(applicableFigureBpsFor(2025, pct)).toBe(expectedBps);
    }

    expect(repaymentCapCentsFor(2025, "single", 199)).toBe(d(375));
    expect(repaymentCapCentsFor(2025, "single", 200)).toBe(d(975));
    expect(repaymentCapCentsFor(2025, "single", 299)).toBe(d(975));
    expect(repaymentCapCentsFor(2025, "single", 300)).toBe(d(1_625));
    expect(repaymentCapCentsFor(2025, "single", 399)).toBe(d(1_625));
    expect(repaymentCapCentsFor(2025, "single", 400)).toBeNull();
    expect(repaymentCapCentsFor(2025, "other", 199)).toBe(d(750));
    expect(repaymentCapCentsFor(2025, "other", 250)).toBe(d(1_950));
    expect(repaymentCapCentsFor(2025, "other", 380)).toBe(d(3_250));
    expect(repaymentCapCentsFor(2025, "other", 400)).toBeNull();
  });

  it("matches i8962 Allocation Situation 4 Example 1 (Joe: 380% FPL, $6,214 contribution, $3,386 PTC, $1,690 excess APTC)", () => {
    const joeInput: z.input<typeof Form8962InputSchema> = {
      familySize: 2,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(10_400), slcspCents: d(9_600), aptcCents: d(5_076) },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    };
    const joeHoh = eval8962("hoh", 77_672, joeInput).result;
    expect(joeHoh.fplCents).toBe(d(20_440));
    expect(joeHoh.fplPercent).toBe(380);
    expect(joeHoh.applicableFigureBps).toBe(800);
    expect(joeHoh.annualContributionCents).toBe(d(6_214));
    expect(joeHoh.totalPtcCents).toBe(d(3_386));
    expect(joeHoh.netPremiumTaxCreditCents).toBe(0);
    expect(joeHoh.excessAptcCents).toBe(d(1_690));
    expect(joeHoh.repaymentCapCents).toBe(d(3_250));
    expect(joeHoh.excessAptcRepaymentCents).toBe(d(1_690));

    const joeSingle = eval8962("single", 77_672, joeInput).result;
    expect(joeSingle.repaymentCapCents).toBe(d(1_625));
    expect(joeSingle.excessAptcRepaymentCents).toBe(d(1_625));

    const ret = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(77_672), box2FedWithheldCents: 0 }],
      form8962: joeInput,
    });
    expect(ret.invariants).toEqual([]);
    expect(ret.federal.excessAptcRepaymentCents).toBe(d(1_690));
    expect(ret.federal.totalTaxCents).toBe(ret.federal.incomeTaxCents + d(1_690));
  });

  it("matches i8962 Allocation Situation 2 Examples 1-2 (John MFS repayment cap vs Nancy Exception 2)", () => {
    const johnLow = eval8962("mfs", 25_000, {
      familySize: 1,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(7_000), slcspCents: d(7_000), aptcCents: d(4_250) },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    });
    expect(johnLow.result.mfsIneligible).toBe(true);
    expect(johnLow.result.totalPtcCents).toBe(0);
    expect(johnLow.result.excessAptcCents).toBe(d(4_250));
    expect(johnLow.result.repaymentCapCents).toBe(d(750));
    expect(johnLow.result.excessAptcRepaymentCents).toBe(d(750));
    expect(johnLow.warnings.map((w) => w.code)).toEqual(["FORM_8962_MFS_INELIGIBLE"]);

    const johnMid = eval8962("mfs", 38_000, {
      familySize: 1,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(7_000), slcspCents: d(7_000), aptcCents: d(4_250) },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    }).result;
    expect(johnMid.repaymentCapCents).toBe(d(1_950));
    expect(johnMid.excessAptcRepaymentCents).toBe(d(1_950));

    const johnHigh = eval8962("mfs", 60_240, {
      familySize: 1,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(7_000), slcspCents: d(7_000), aptcCents: d(4_250) },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    }).result;
    expect(johnHigh.repaymentCapCents).toBeNull();
    expect(johnHigh.excessAptcRepaymentCents).toBe(d(4_250));

    const nancy = eval8962("mfs", 22_590, {
      familySize: 1,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(5_000), slcspCents: d(4_800), aptcCents: d(3_250) },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: true,
    });
    expect(nancy.result.mfsIneligible).toBe(false);
    expect(nancy.result.eligible).toBe(true);
    expect(nancy.result.fplPercent).toBe(150);
    expect(nancy.result.annualContributionCents).toBe(0);
    expect(nancy.result.totalPtcCents).toBe(d(4_800));
    expect(nancy.result.netPremiumTaxCreditCents).toBe(d(1_550));
    expect(nancy.warnings).toEqual([]);
  });

  it("matches i8962 Allocation Situation 3 (Gary & Jim, no APTC) and Line 10 monthly SLCSP MEC change (Mike & Susan)", () => {
    const gary = eval8962("hoh", 51_640, {
      familySize: 3,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(10_000), slcspCents: d(12_000), aptcCents: 0 },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    }).result;
    expect(gary.fplPercent).toBe(200);
    expect(gary.annualContributionCents).toBe(d(1_033));
    expect(gary.totalPtcCents).toBe(d(10_000));
    expect(gary.netPremiumTaxCreditCents).toBe(d(10_000));

    const jim = eval8962("single", 30_120, {
      familySize: 1,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(5_000), slcspCents: d(6_000), aptcCents: 0 },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    }).result;
    expect(jim.fplPercent).toBe(200);
    expect(jim.annualContributionCents).toBe(d(602));
    expect(jim.totalPtcCents).toBe(d(5_000));
    expect(jim.netPremiumTaxCreditCents).toBe(d(5_000));

    const mikeSusanAnnual = eval8962("mfj", 40_880, {
      familySize: 2,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: d(9_600), slcspCents: d(10_200), aptcCents: d(8_400) },
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    }).result;
    expect(mikeSusanAnnual.annualContributionCents).toBe(d(818));
    expect(mikeSusanAnnual.monthlyContributionCents).toBe(d(68));
    expect(mikeSusanAnnual.totalPtcCents).toBe(d(9_382));
    expect(mikeSusanAnnual.netPremiumTaxCreditCents).toBe(d(982));

    const mikeSusanMonthly = eval8962("mfj", 40_880, {
      familySize: 2,
      region: "contiguous",
      months: [
        ...Array.from({ length: 7 }, () => ({ enrollmentPremiumsCents: d(800), slcspCents: d(850), aptcCents: d(700) })),
        ...Array.from({ length: 5 }, () => ({ enrollmentPremiumsCents: d(800), slcspCents: d(400), aptcCents: d(700) })),
      ],
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
    }).result;
    expect(mikeSusanMonthly.totalPtcCents).toBe(7 * d(782) + 5 * d(332));
    expect(mikeSusanMonthly.totalAptcCents).toBe(d(8_400));
    expect(mikeSusanMonthly.excessAptcCents).toBe(d(8_400) - (7 * d(782) + 5 * d(332)));
    expect(mikeSusanMonthly.excessAptcRepaymentCents).toBe(d(1_266));
  });
});
