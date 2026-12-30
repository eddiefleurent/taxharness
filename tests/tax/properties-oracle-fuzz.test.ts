import { describe, expect, it } from "vitest";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { STATE_CODES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { ALL_FILING_STATES, stateSupport } from "../../src/tax/states/registry.js";
import { generateOracleReturn, ORACLE_TAX_YEARS, shrinkOracleReturn } from "../helpers/oracle-generator.js";
import { type ReferenceFederal, referenceFederal } from "../helpers/oracle-reference.js";
import { type BoundaryExpectation, IRS_BOUNDARY_VECTORS } from "../helpers/oracle-vectors.js";
import { runProperty, SeededRng } from "../helpers/property-harness.js";

const FUZZ_RUNS = 400;
const WHOLE_DOLLAR_RUNS = 150;
const STATE_RUNS = 120;
const WHOLE_DOLLAR_TOLERANCE_CENTS = 5_000;

function federalMismatches(engine: TaxCalculationResult, ref: ReferenceFederal): string[] {
  const f = engine.federal;
  const pairs: [string, number, number][] = [
    ["agiCents", f.agiCents, ref.agiCents],
    ["deductionCents", f.deductionCents, ref.deductionCents],
    ["qbiDeductionCents", f.qbiDeductionCents, ref.qbiDeductionCents],
    ["taxableIncomeCents", f.taxableIncomeCents, ref.taxableIncomeCents],
    ["incomeTaxCents", f.incomeTaxCents, ref.incomeTaxCents],
    ["foreignTaxCreditCents", f.foreignTaxCreditCents, ref.foreignTaxCreditCents],
    ["seTaxCents", f.seTaxCents, ref.seTaxCents],
    ["deductibleHalfSeTaxCents", f.deductibleHalfSeTaxCents, ref.deductibleHalfSeTaxCents],
    ["niitCents", f.niitCents, ref.niitCents],
    ["additionalMedicareTaxCents", f.additionalMedicareTaxCents, ref.additionalMedicareTaxCents],
    ["allowedCapitalLossCents", f.scheduleD.allowableCapitalGainLossCents, ref.allowedCapitalLossCents],
    ["capitalLossCarryforwardCents", f.scheduleD.capitalLossCarryforwardCents, ref.capitalLossCarryforwardCents],
    ["childTaxCreditAndOdcCents", f.childTaxCreditAndOdcCents, ref.childTaxCreditAndOdcCents],
    ["additionalChildTaxCreditCents", f.additionalChildTaxCreditCents, ref.additionalChildTaxCreditCents],
    ["totalTaxCents", f.totalTaxCents, ref.totalTaxCents],
    ["refundOrOwedCents", f.refundOrOwedCents, ref.refundOrOwedCents],
  ];
  const mismatches = pairs
    .filter(([, actual, expected]) => actual !== expected)
    .map(([name, actual, expected]) => `${name} engine=${actual} reference=${expected}`);
  const finding = f.dependentCredits.finding;
  const actualStatus = finding === undefined ? "supported" : finding.code;
  const expectedStatus = ref.dependentStatus === "none" ? "supported" : ref.dependentStatus;
  if (actualStatus !== expectedStatus) mismatches.push(`dependentStatus engine=${actualStatus} reference=${expectedStatus}`);
  return mismatches;
}

function checkDifferential(draft: TaxReturnInputDraft): void {
  const engine = calculateReturn(draft);
  if (engine.invariants.length > 0) throw new Error(`invariants fired: ${JSON.stringify(engine.invariants)}`);
  const mismatches = federalMismatches(engine, referenceFederal(draft));
  if (mismatches.length > 0) throw new Error(mismatches.join("\n"));
}

function expectationMismatches(actual: Record<string, number>, expected: BoundaryExpectation): string[] {
  return Object.entries(expected)
    .filter(([key, value]) => actual[key] !== value)
    .map(([key, value]) => `${key} expected=${value} actual=${actual[key]}`);
}

function engineBoundaryView(result: TaxCalculationResult): Record<string, number> {
  const f = result.federal;
  return {
    agiCents: f.agiCents,
    taxableIncomeCents: f.taxableIncomeCents,
    incomeTaxCents: f.incomeTaxCents,
    niitCents: f.niitCents,
    additionalMedicareTaxCents: f.additionalMedicareTaxCents,
    seTaxCents: f.seTaxCents,
    deductibleHalfSeTaxCents: f.deductibleHalfSeTaxCents,
    qbiDeductionCents: f.qbiDeductionCents,
    childTaxCreditAndOdcCents: f.childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents: f.additionalChildTaxCreditCents,
    foreignTaxCreditCents: f.foreignTaxCreditCents,
    totalTaxCents: f.totalTaxCents,
    refundOrOwedCents: f.refundOrOwedCents,
    allowedCapitalLossCents: f.scheduleD.allowableCapitalGainLossCents,
    capitalLossCarryforwardCents: f.scheduleD.capitalLossCarryforwardCents,
  };
}

describe("oracle fuzz: seeded differential against clean-room federal reference", () => {
  it("matches the engine on hundreds of generated returns across statuses, years, dependents, and income sources", () => {
    runProperty({
      name: "engine equals clean-room federal reference (cents rounding)",
      runs: FUZZ_RUNS,
      baseSeed: 0x5eed_0001,
      generate: (rng: SeededRng) => generateOracleReturn(rng),
      check: checkDifferential,
      shrink: shrinkOracleReturn,
    });
  });

  it.each([
    [-1_100_000, 0],
    [-697_699, 11_487],
    [0, 38_000],
    [697_699, 64_513],
  ])("counts a direct Section 1231 amount of %i cents once on Form 8960 line 5a", (form4797Section1231GainCents, expectedNiit) => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2022,
      filingStatus: "mfs",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "int", payer: "Synthetic Bank", box1InterestCents: 1_000_000 }],
      form4797Section1231GainCents,
    };
    expect(calculateReturn(draft).federal.niitCents).toBe(expectedNiit);
    expect(referenceFederal(draft).niitCents).toBe(expectedNiit);
  });

  it("exercises every dimension the fuzzer claims to cover", () => {
    const drafts = Array.from({ length: FUZZ_RUNS }, (_, i) => generateOracleReturn(new SeededRng(0x5eed_0001 + i)));
    const years = new Set(drafts.map((draft) => draft.taxYear));
    const statuses = new Set(drafts.map((draft) => draft.filingStatus));
    const dependentCounts = new Set(drafts.map((draft) => draft.federalDependentCredits?.dependents?.length ?? 0));
    const lots = drafts.flatMap((draft) => draft.capitalLots ?? []);
    const coverage = {
      shortLots: lots.some((lot) => lot.term === "short"),
      longLots: lots.some((lot) => lot.term === "long"),
      washSales: lots.some((lot) => (lot.washSaleDisallowedCents ?? 0) > 0),
      qualifiedDividends: drafts.some((draft) => (draft.form1099Divs ?? []).some((div) => (div.box1bQualifiedDividendsCents ?? 0) > 0)),
      treasuryInterest: drafts.some((draft) => (draft.form1099Ints ?? []).some((int) => (int.box3UsTreasuryInterestCents ?? 0) > 0)),
      scheduleE: drafts.some((draft) => (draft.scheduleEOrdinaryIncomeCents ?? 0) !== 0),
      scheduleC: drafts.some((draft) => (draft.scheduleCNetProfitCents ?? 0) > 0),
      qbiSstb: drafts.some((draft) => draft.qbiIsSstb === true),
      carryovers: drafts.some((draft) => (draft.priorLongTermLossCarryforwardCents ?? 0) > 0),
      unsupportedYearDependents: drafts.some(
        (draft) => draft.taxYear !== 2025 && (draft.federalDependentCredits?.dependents?.length ?? 0) > 0,
      ),
    };
    expect(years).toEqual(new Set(ORACLE_TAX_YEARS));
    expect(statuses).toEqual(new Set(["single", "mfj", "hoh", "mfs"]));
    expect(dependentCounts).toEqual(new Set([0, 1, 2, 3, 4]));
    expect(Object.values(coverage).every(Boolean), JSON.stringify(coverage)).toBe(true);
  });

  it("keeps whole-dollar output on whole dollars and within a bounded rounding distance of cents output", () => {
    runProperty({
      name: "wholeDollar mode is whole-dollar aligned and close to cents mode",
      runs: WHOLE_DOLLAR_RUNS,
      baseSeed: 0x5eed_2000,
      generate: (rng: SeededRng) => generateOracleReturn(rng, { roundingMode: "wholeDollar" }),
      check: (draft) => {
        const whole = calculateReturn(draft).federal;
        const cents = calculateReturn({ ...draft, roundingMode: "cents" }).federal;
        for (const [name, value] of [
          ["incomeTaxCents", whole.incomeTaxCents],
          ["totalTaxCents", whole.totalTaxCents],
          ["refundOrOwedCents", whole.refundOrOwedCents],
        ] as const) {
          if (value % 100 !== 0) throw new Error(`${name}=${value} is not whole-dollar aligned`);
        }
        const drift = Math.abs(whole.totalTaxCents - cents.totalTaxCents);
        if (drift > WHOLE_DOLLAR_TOLERANCE_CENTS)
          throw new Error(`wholeDollar totalTax drift ${drift} cents exceeds ${WHOLE_DOLLAR_TOLERANCE_CENTS}`);
      },
      shrink: shrinkOracleReturn,
    });
  });

  it("resolves every state code and reports its support status consistently", () => {
    runProperty({
      name: "state dimension resolves for every code and refund/owed never both positive",
      runs: STATE_RUNS,
      baseSeed: 0x5eed_4000,
      generate: (rng: SeededRng) => generateOracleReturn(rng, { state: rng.pick(STATE_CODES) }),
      check: (draft) => {
        const result = calculateReturn(draft);
        const state = result.state;
        if (state.code !== draft.state) throw new Error(`state code ${state.code} != ${draft.state}`);
        const expectedStatus =
          (state.code === "NH" || state.code === "WA") && state.totalTaxCents > 0 ? "calculated" : stateSupport(state.code);
        if (state.status !== expectedStatus) throw new Error(`status ${state.status} mismatch`);
        if (state.refundCents > 0 && state.amountOwedCents > 0) throw new Error("state refund and amount owed both positive");
      },
    });
    const fixed = generateOracleReturn(new SeededRng(0x5eed_4fff));
    for (const code of STATE_CODES) {
      const result = calculateReturn({ ...fixed, state: code });
      expect(result.state.code).toBe(code);
      expect(result.invariants).toEqual([]);
      expect(result.state.totalTaxCents).toBeGreaterThanOrEqual(0);
    }
    expect(ALL_FILING_STATES.length + 1).toBe(STATE_CODES.length);
  });

  it("keeps the federal QBI threshold for married filing separately within published indexing rounding of half the married-joint amount", () => {
    for (const taxYear of ORACLE_TAX_YEARS) {
      const mfj = taxParamsFor(taxYear, "mfj").federal.qbiThresholdCents;
      const mfs = taxParamsFor(taxYear, "mfs").federal.qbiThresholdCents;
      expect(Math.abs(mfs * 2 - mfj), `${taxYear} MFS QBI threshold`).toBeLessThanOrEqual(5_000);
    }
  });
});

describe("oracle fuzz: IRS Pub 17 / Rev. Proc. boundary vectors (hand-derived)", () => {
  for (const vector of IRS_BOUNDARY_VECTORS) {
    it(`${vector.id} (${vector.source})`, () => {
      const engine = calculateReturn(vector.draft);
      expect(engine.invariants).toEqual([]);
      const reference = referenceFederal(vector.draft);
      const referenceView: Record<string, number> = {
        agiCents: reference.agiCents,
        taxableIncomeCents: reference.taxableIncomeCents,
        incomeTaxCents: reference.incomeTaxCents,
        niitCents: reference.niitCents,
        additionalMedicareTaxCents: reference.additionalMedicareTaxCents,
        seTaxCents: reference.seTaxCents,
        deductibleHalfSeTaxCents: reference.deductibleHalfSeTaxCents,
        qbiDeductionCents: reference.qbiDeductionCents,
        childTaxCreditAndOdcCents: reference.childTaxCreditAndOdcCents,
        additionalChildTaxCreditCents: reference.additionalChildTaxCreditCents,
        foreignTaxCreditCents: reference.foreignTaxCreditCents,
        totalTaxCents: reference.totalTaxCents,
        refundOrOwedCents: reference.refundOrOwedCents,
        allowedCapitalLossCents: reference.allowedCapitalLossCents,
        capitalLossCarryforwardCents: reference.capitalLossCarryforwardCents,
      };
      expect(expectationMismatches(referenceView, vector.expected), "reference").toEqual([]);
      expect(expectationMismatches(engineBoundaryView(engine), vector.expected), "engine").toEqual([]);
    });
  }
});
