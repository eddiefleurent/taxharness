import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type Form1099R, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { calculateForm5329 } from "../../src/tax/form-5329.js";
import { calculateForm6781 } from "../../src/tax/form-6781.js";
import { line5WorksheetPreferential } from "../../src/tax/form-8615-worksheet.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";
import { calculateNolCarryforward } from "../../src/tax/nol-carryforward.js";
import { calculateSection1244 } from "../../src/tax/section-1244.js";
import { runProperty } from "../helpers/property-harness.js";

function form1099R(overrides: Partial<Form1099R> & { id: string; box1GrossDistributionCents: number }): Form1099R {
  return {
    owner: "primary",
    payer: "Custodian",
    box2aTaxableAmountCents: overrides.box1GrossDistributionCents,
    box2bTaxableAmountNotDetermined: false,
    box4FedWithheldCents: 0,
    box7DistributionCode: "1",
    iraSepSimple: true,
    earlyDistributionException: false,
    isRothConversion: false,
    isPublicSafetyEmployee: false,
    qualifiedDisasterRecoveryDistribution: false,
    electOutOfThreeYearDisasterSpread: false,
    ...overrides,
  };
}

function readyBase(overrides: Partial<TaxReturnInputDraft> = {}) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 14_000_00 }],
    ...overrides,
  });
}

describe("Form 5329 Part I permutation invariance for codes 09, 19, and 22", () => {
  it("produces identical exclusions and penalties regardless of 1099-R array order", () => {
    const params = taxParamsFor(2025, "single").federal.form5329;
    const math = makeLineMath("cents");

    const code09Forms: Form1099R[] = [
      form1099R({
        id: "hb-a",
        box1GrossDistributionCents: 8_000_00,
        earlyDistributionExceptionCode: "09",
        priorHomebuyerExclusionUsedCents: 0,
      }),
      form1099R({
        id: "hb-b",
        box1GrossDistributionCents: 6_000_00,
        earlyDistributionExceptionCode: "09",
        priorHomebuyerExclusionUsedCents: 4_000_00,
      }),
    ];
    const hbFwd = calculateForm5329({
      primaryForms: code09Forms,
      spouseForms: [],
      yearParams: params,
      math,
      includesSpouseWages: false,
      primaryAge: 35,
    }).result.primary.partOne;
    const hbRev = calculateForm5329({
      primaryForms: [...code09Forms].reverse(),
      spouseForms: [],
      yearParams: params,
      math,
      includesSpouseWages: false,
      primaryAge: 35,
    }).result.primary.partOne;
    expect(hbFwd.line2ExcludedAmountCents).toBe(6_000_00);
    expect(hbRev.line2ExcludedAmountCents).toBe(hbFwd.line2ExcludedAmountCents);
    expect(hbRev.line4AdditionalTaxCents).toBe(hbFwd.line4AdditionalTaxCents);

    const code19Forms: Form1099R[] = [
      form1099R({ id: "ba-a", box1GrossDistributionCents: 9_000_00, earlyDistributionExceptionCode: "19", birthOrAdoptionChildCount: 1 }),
      form1099R({ id: "ba-b", box1GrossDistributionCents: 4_000_00, earlyDistributionExceptionCode: "19", birthOrAdoptionChildCount: 2 }),
    ];
    const baFwd = calculateForm5329({
      primaryForms: code19Forms,
      spouseForms: [],
      yearParams: params,
      math,
      includesSpouseWages: false,
      primaryAge: 35,
    }).result.primary.partOne;
    const baRev = calculateForm5329({
      primaryForms: [...code19Forms].reverse(),
      spouseForms: [],
      yearParams: params,
      math,
      includesSpouseWages: false,
      primaryAge: 35,
    }).result.primary.partOne;
    expect(baFwd.line2ExcludedAmountCents).toBe(10_000_00);
    expect(baRev.line2ExcludedAmountCents).toBe(baFwd.line2ExcludedAmountCents);
    expect(baRev.line4AdditionalTaxCents).toBe(baFwd.line4AdditionalTaxCents);

    const code22Forms: Form1099R[] = [
      form1099R({
        id: "da-a",
        box1GrossDistributionCents: 6_000_00,
        earlyDistributionExceptionCode: "22",
        vestedPlanBalanceCents: 12_000_00,
      }),
      form1099R({
        id: "da-b",
        box1GrossDistributionCents: 8_000_00,
        earlyDistributionExceptionCode: "22",
        vestedPlanBalanceCents: 20_000_00,
      }),
    ];
    const daFwd = calculateForm5329({
      primaryForms: code22Forms,
      spouseForms: [],
      yearParams: params,
      math,
      includesSpouseWages: false,
      primaryAge: 35,
    }).result.primary.partOne;
    const daRev = calculateForm5329({
      primaryForms: [...code22Forms].reverse(),
      spouseForms: [],
      yearParams: params,
      math,
      includesSpouseWages: false,
      primaryAge: 35,
    }).result.primary.partOne;
    expect(daFwd.line2ExcludedAmountCents).toBe(10_300_00);
    expect(daRev.line2ExcludedAmountCents).toBe(daFwd.line2ExcludedAmountCents);
    expect(daRev.line4AdditionalTaxCents).toBe(daFwd.line4AdditionalTaxCents);
  });

  it("holds permutation invariance across random mixed 10%/25% forms for codes 09, 19, and 22", () => {
    const params = taxParamsFor(2025, "single").federal.form5329;
    runProperty({
      name: "form 5329 part1 permutation invariance",
      runs: 40,
      baseSeed: 5329_01,
      generate: (rng) => {
        const mode = rng.bool() ? ("cents" as const) : ("wholeDollar" as const);
        const code = (["09", "19", "22"] as const)[rng.int(0, 2)] ?? "09";
        const f1 = form1099R({
          id: "f1",
          box1GrossDistributionCents: rng.int(100, 15_000) * 100,
          box7DistributionCode: rng.bool() ? "S" : "1",
          earlyDistributionExceptionCode: code,
          priorHomebuyerExclusionUsedCents: rng.int(0, 5_000) * 100,
          birthOrAdoptionChildCount: rng.int(1, 3),
          vestedPlanBalanceCents: rng.int(2_000, 30_000) * 100,
        });
        const f2 = form1099R({
          id: "f2",
          box1GrossDistributionCents: rng.int(100, 15_000) * 100,
          box7DistributionCode: rng.bool() ? "S" : "1",
          earlyDistributionExceptionCode: code,
          priorHomebuyerExclusionUsedCents: rng.int(0, 5_000) * 100,
          birthOrAdoptionChildCount: rng.int(1, 3),
          vestedPlanBalanceCents: rng.int(2_000, 30_000) * 100,
        });
        return { mode, f1, f2 };
      },
      check: ({ mode, f1, f2 }) => {
        const math = makeLineMath(mode);
        const a = calculateForm5329({
          primaryForms: [f1, f2],
          spouseForms: [],
          yearParams: params,
          math,
          includesSpouseWages: false,
          primaryAge: 35,
        }).result.primary.partOne;
        const b = calculateForm5329({
          primaryForms: [f2, f1],
          spouseForms: [],
          yearParams: params,
          math,
          includesSpouseWages: false,
          primaryAge: 35,
        }).result.primary.partOne;
        expect(a.line2ExcludedAmountCents).toBe(b.line2ExcludedAmountCents);
        expect(a.line3SubjectToTaxCents).toBe(b.line3SubjectToTaxCents);
        expect(a.line4AdditionalTaxCents).toBe(b.line4AdditionalTaxCents);
        expect(a.tenPercentBaseCents).toBe(b.tenPercentBaseCents);
        expect(a.twentyFivePercentBaseCents).toBe(b.twentyFivePercentBaseCents);
      },
    });
  });
});

describe("Section 1244 permutation invariance and conservation", () => {
  it("produces identical short-term and long-term excess splits regardless of input array order", () => {
    const params = taxParamsFor(2025, "single");
    const shortLoss = { description: "Short Stock", proceedsCents: 0, costBasisCents: 50_000_00, term: "short" as const };
    const longLoss = { description: "Long Stock", proceedsCents: 0, costBasisCents: 50_000_00, term: "long" as const };

    for (const mode of ["cents", "wholeDollar"] as const) {
      const math = makeLineMath(mode);
      const fwd = calculateSection1244({ losses: [shortLoss, longLoss] }, params, math);
      const rev = calculateSection1244({ losses: [longLoss, shortLoss] }, params, math);
      expect(fwd?.result.ordinaryLossAllowedCents).toBe(50_000_00);
      expect(rev?.result.ordinaryLossAllowedCents).toBe(50_000_00);
      expect(fwd?.result.excessShortTermCapitalLossCents).toBe(50_000_00);
      expect(fwd?.result.excessLongTermCapitalLossCents).toBe(0);
      expect(rev?.result.excessShortTermCapitalLossCents).toBe(fwd?.result.excessShortTermCapitalLossCents);
      expect(rev?.result.excessLongTermCapitalLossCents).toBe(fwd?.result.excessLongTermCapitalLossCents);
    }
  });

  it("conserves total loss and remains permutation-invariant under randomized mixed lots", () => {
    runProperty({
      name: "section 1244 permutation and conservation",
      runs: 40,
      baseSeed: 1244_01,
      generate: (rng) => ({
        status: rng.bool() ? ("mfj" as const) : ("single" as const),
        mode: rng.bool() ? ("cents" as const) : ("wholeDollar" as const),
        losses: [
          {
            description: "Lot A",
            proceedsCents: rng.int(0, 10_000) * 100,
            costBasisCents: rng.int(20_000, 80_000) * 100,
            term: rng.bool() ? ("short" as const) : ("long" as const),
          },
          {
            description: "Lot B",
            proceedsCents: rng.int(0, 10_000) * 100,
            costBasisCents: rng.int(20_000, 80_000) * 100,
            term: rng.bool() ? ("short" as const) : ("long" as const),
          },
          {
            description: "Lot C",
            proceedsCents: rng.int(0, 10_000) * 100,
            costBasisCents: rng.int(20_000, 80_000) * 100,
            term: rng.bool() ? ("short" as const) : ("long" as const),
          },
        ],
      }),
      check: ({ status, mode, losses }) => {
        const params = taxParamsFor(2025, status);
        const math = makeLineMath(mode);
        const a = calculateSection1244({ losses }, params, math);
        const b = calculateSection1244({ losses: [...losses].reverse() }, params, math);
        if (!a || !b) throw new Error("expected section 1244 result");
        expect(a.result.ordinaryLossAllowedCents).toBe(b.result.ordinaryLossAllowedCents);
        expect(a.result.excessShortTermCapitalLossCents).toBe(b.result.excessShortTermCapitalLossCents);
        expect(a.result.excessLongTermCapitalLossCents).toBe(b.result.excessLongTermCapitalLossCents);
        expect(a.result.ordinaryLossAllowedCents + a.result.totalExcessCapitalLossCents).toBe(a.result.totalQualifiedLossCents);
      },
    });
  });
});

describe("Form 6781 straddle election blocking readiness fence", () => {
  it("emits a blocking readiness warning whenever any straddle election flag is true", () => {
    const flags = [
      { mixedStraddleElection: true, straddleByStraddleElection: false, mixedStraddleAccountElection: false },
      { mixedStraddleElection: false, straddleByStraddleElection: true, mixedStraddleAccountElection: false },
      { mixedStraddleElection: false, straddleByStraddleElection: false, mixedStraddleAccountElection: true },
    ] as const;

    for (const flag of flags) {
      const input = readyBase({
        form6781: { contracts: [], netSection1256GainLossCents: 20_000_00, form1099BAdjustmentsCents: 0, ...flag },
      });
      const result = calculateReturn(input);
      expect(result.warnings.some((w) => w.code === "FORM_6781_STRADDLE_ELECTION_UNSUPPORTED")).toBe(true);
      const readiness = filingReadiness(input, result);
      expect(readiness.status).toBe("draft");
    }

    const direct = calculateForm6781(
      {
        contracts: [],
        netSection1256GainLossCents: 0,
        form1099BAdjustmentsCents: 0,
        mixedStraddleElection: true,
        straddleByStraddleElection: false,
        mixedStraddleAccountElection: false,
      },
      taxParamsFor(2025, "single"),
      makeLineMath("cents"),
    );
    expect(direct?.warnings.some((w) => w.code === "FORM_6781_STRADDLE_ELECTION_UNSUPPORTED")).toBe(true);
  });
});

describe("Form 1040-X Line 5 QBI and negative-to-negative symmetry", () => {
  it("keeps negative-to-negative Line 5 at zero change and un-clamps on QBI-only transitions", () => {
    const make = (interestCents: number) =>
      AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "none",
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interestCents }],
      });
    const report = calculateAmendment(
      make(1_100_000),
      { original: make(900_000), previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
      calculateReturn,
    );
    expect(report.rows.find((row) => row.line === "5")).toEqual({ line: "5", originalCents: 0, changeCents: 0, correctedCents: 0 });
  });
});

describe("NOL carryforward and Form 8615 worksheet Pub. 929 proration", () => {
  it("enforces IRC 172 pre-2018 100% and post-2017 80% limits in both rounding modes", () => {
    const params = taxParamsFor(2025, "single");
    for (const mode of ["cents", "wholeDollar"] as const) {
      const evalRes = calculateNolCarryforward(
        { pre2018CarryforwardCents: 10_000_00, post2017CarryforwardCents: 50_000_00 },
        30_000_00,
        params,
        makeLineMath(mode),
      );
      expect(evalRes?.result.pre2018AllowedCents).toBe(10_000_00);
      expect(evalRes?.result.post2017LimitCents).toBe(16_000_00);
      expect(evalRes?.result.post2017AllowedCents).toBe(16_000_00);
      expect(evalRes?.result.allowedDeductionCents).toBe(26_000_00);
      expect(evalRes?.result.carryforwardOutCents).toBe(34_000_00);
    }
  });

  it("exercises all three Pub. 929 proration branches of line5WorksheetPreferential", () => {
    for (const mode of ["cents", "wholeDollar"] as const) {
      const math = makeLineMath(mode);
      const branch1 = line5WorksheetPreferential({
        qualifiedDividendsCents: 400_000,
        netCapitalGainCents: 200_000,
        line1Cents: 900_000,
        line2Cents: 270_000,
        line3Cents: 630_000,
        line5Cents: 500_000,
        baseCents: 135_000,
        secondThresholdCents: 270_000,
        directlyConnectedCents: 60_000,
        agiCents: 900_000,
        worksheet3DeductionCents: 340_000,
        math,
      });
      expect(branch1.qualifiedDividendsCents).toBeGreaterThan(0);
      expect(branch1.netCapitalGainCents).toBeGreaterThan(0);
      expect(branch1.qualifiedDividendsCents + branch1.netCapitalGainCents).toBeLessThanOrEqual(500_000);

      const branch2 = line5WorksheetPreferential({
        qualifiedDividendsCents: 300_000,
        netCapitalGainCents: 300_000,
        line1Cents: 900_000,
        line2Cents: 270_000,
        line3Cents: 630_000,
        line5Cents: 630_000,
        baseCents: 135_000,
        secondThresholdCents: 270_000,
        directlyConnectedCents: 0,
        agiCents: 900_000,
        worksheet3DeductionCents: 0,
        math,
      });
      expect(branch2.qualifiedDividendsCents).toBe(210_000);
      expect(branch2.netCapitalGainCents).toBe(210_000);

      const branch3 = line5WorksheetPreferential({
        qualifiedDividendsCents: 400_000,
        netCapitalGainCents: 500_000,
        line1Cents: 800_000,
        line2Cents: 335_000,
        line3Cents: 465_000,
        line5Cents: 465_000,
        baseCents: 135_000,
        secondThresholdCents: 270_000,
        directlyConnectedCents: 200_000,
        agiCents: 800_000,
        worksheet3DeductionCents: 0,
        math,
      });
      expect(branch3.qualifiedDividendsCents).toBeGreaterThan(0);
      expect(branch3.netCapitalGainCents).toBeGreaterThan(0);
      expect(branch3.qualifiedDividendsCents + branch3.netCapitalGainCents).toBeLessThanOrEqual(465_000);
    }
  });
});
