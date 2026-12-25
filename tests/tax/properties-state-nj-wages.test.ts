import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildStateLines } from "../../src/tax/provenance/line-provenance-state.js";
import { calculateStateReturn } from "../../src/tax/states/index.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function njLine(draft: TaxReturnInputDraft, line: string): number | undefined {
  return calculateReturn(draft).state.lines.find((row) => row.line === line)?.amountCents;
}

describe("NJ Line 15 wages from Box 16 and Box 12 (N.J.S.A. 54A:5-1(a), 54A:6-21, 54A:6-24)", () => {
  it("reproduces the 2025 single return with NJ Box 16 wages without double-counting Box 12", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-nj-1",
          owner: "primary",
          employer: "Acme NJ",
          state: "NJ",
          box1WagesCents: d(150_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(177_800),
          box17StateWithheldCents: 0,
          box12: [
            { code: "E", amountCents: d(23_500) },
            { code: "W", amountCents: d(4_300) },
          ],
        },
      ],
    });
    expect(result.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(177_800));
    expect(result.state.lines.find((row) => row.line === "29")?.amountCents).toBe(d(177_800));
    expect(result.state.taxableIncomeCents).toBe(d(176_800));
    expect(result.state.totalTaxCents).toBe(913_591);
  });

  it("prefers positive NJ Box 16 regardless of state casing or whitespace and does not add Box 12 on top", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-nj-ws",
          owner: "primary",
          employer: "Garden State Corp",
          state: " nj ",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(92_500),
          box17StateWithheldCents: 0,
          box12: [
            { code: "E", amountCents: d(10_000) },
            { code: "W", amountCents: d(3_000) },
          ],
        },
      ],
    };
    expect(njLine(draft, "15")).toBe(d(92_500));
    expect(njLine(draft, "29")).toBe(d(92_500));
  });

  it("falls back to Box 1 plus taxable Box 12 codes E, F, G, S, and W while excluding Code D when NJ Box 16 is zero", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-nj-zero-b16",
          owner: "primary",
          employer: "Zero Box 16 LLC",
          state: "NJ",
          box1WagesCents: d(100_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: 0,
          box17StateWithheldCents: 0,
          box12: [
            { code: "D", amountCents: d(15_000) },
            { code: "e", amountCents: d(5_000) },
            { code: "F", amountCents: d(2_000) },
            { code: "G", amountCents: d(3_000) },
            { code: "S", amountCents: d(1_500) },
            { code: " w ", amountCents: d(4_300) },
            { code: "DD", amountCents: d(12_000) },
          ],
        },
      ],
    };
    expect(njLine(draft, "15")).toBe(d(115_800));
    expect(njLine(draft, "29")).toBe(d(115_800));
  });

  it("ignores out-of-state Box 16 and applies NJ Box 12 add-backs to out-of-state W-2s", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-ny",
          owner: "primary",
          employer: "Manhattan Employer",
          state: "NY",
          box1WagesCents: d(120_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(145_000),
          box17StateWithheldCents: 0,
          box12: [
            { code: "D", amountCents: d(20_000) },
            { code: "E", amountCents: d(6_000) },
            { code: "W", amountCents: d(4_000) },
          ],
        },
      ],
    };
    expect(njLine(draft, "15")).toBe(d(130_000));
    expect(njLine(draft, "29")).toBe(d(130_000));
  });

  it("combines multiple W-2s using NJ Box 16 for NJ W-2s and Box 1 plus taxable Box 12 for out-of-state W-2s", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfj",
      hsa: { coverage: "family", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "NJ Co",
          state: "NJ",
          box1WagesCents: d(90_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(96_000),
          box17StateWithheldCents: 0,
          box12: [{ code: "W", amountCents: d(6_000) }],
        },
        {
          id: "w2-2",
          owner: "spouse",
          employer: "PA Co",
          state: "PA",
          box1WagesCents: d(70_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(85_000),
          box17StateWithheldCents: 0,
          box12: [
            { code: "D", amountCents: d(10_000) },
            { code: "G", amountCents: d(5_000) },
          ],
        },
      ],
    };
    expect(njLine(draft, "15")).toBe(d(171_000));
    expect(njLine(draft, "29")).toBe(d(171_000));
  });

  it("preserves non-W-2 federal wages and falls back to federal wages when there are no W-2s", () => {
    const math = makeLineMath("cents");
    const baseFederal = {
      agiCents: d(55_000),
      taxableIncomeCents: 0,
      totalFederalTaxCents: 0,
      federalIncomeTaxCents: 0,
      federalIncomeTaxAfterCreditsCents: 0,
      federalNetInvestmentIncomeTaxCents: 0,
      deductionCents: 0,
      qbiDeductionCents: 0,
      wagesCents: d(55_000),
      taxableInterestCents: 0,
      ordinaryDividendsCents: 0,
      usTreasuryInterestCents: 0,
      usTreasuryDividendCents: 0,
      netLongTermGainLossCents: 0,
      netShortTermGainLossCents: 0,
      combinedCapitalGainLossCents: 0,
      earnedIncomeCreditCents: 0,
      childAndDependentCareCreditCents: 0,
      childTaxCreditAndOdcCents: 0,
      additionalChildTaxCreditCents: 0,
    };

    const noW2 = calculateStateReturn(
      TaxReturnInputSchema.parse({ taxYear: 2025, state: "NJ", filingStatus: "single", w2s: [] }),
      baseFederal,
      math,
    );
    expect(noW2.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(55_000));

    const withNonW2Wages = calculateStateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        state: "NJ",
        filingStatus: "single",
        w2s: [
          {
            id: "w2-tips",
            owner: "primary",
            employer: "Diner",
            state: "NJ",
            box1WagesCents: d(50_000),
            box2FedWithheldCents: 0,
            box16StateWagesCents: d(53_000),
            box17StateWithheldCents: 0,
          },
        ],
      }),
      baseFederal,
      math,
    );
    expect(withNonW2Wages.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(58_000));
  });

  it("enforces NJ retirement exclusion cliffs and single-eligible-spouse attribution using NJ wages", () => {
    const baseRetiree: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 66,
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: d(20_000), owner: "primary" }],
    };

    const with401kUnderCliff = calculateReturn({
      ...baseRetiree,
      w2s: [
        {
          id: "w2-d",
          owner: "primary",
          employer: "PartTime",
          state: "NJ",
          box1WagesCents: d(2_500),
          box2FedWithheldCents: 0,
          box16StateWagesCents: 0,
          box12: [{ code: "D", amountCents: d(2_000) }],
        },
      ],
    });
    expect(with401kUnderCliff.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(2_500));
    expect(with401kUnderCliff.state.lines.find((row) => row.line === "28b")?.amountCents).toBe(d(22_500));

    const withHsaOverCliff = calculateReturn({
      ...baseRetiree,
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-w",
          owner: "primary",
          employer: "PartTime",
          state: "NJ",
          box1WagesCents: d(2_500),
          box2FedWithheldCents: 0,
          box16StateWagesCents: 0,
          box12: [{ code: "W", amountCents: d(1_000) }],
        },
      ],
    });
    expect(withHsaOverCliff.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(3_500));
    expect(withHsaOverCliff.state.lines.find((row) => row.line === "28b")).toBeUndefined();

    const pensionPhaseout = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 66,
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-p",
          owner: "primary",
          employer: "Corp",
          state: "NJ",
          box1WagesCents: d(40_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(41_000),
          box12: [{ code: "W", amountCents: d(1_000) }],
        },
      ],
      form1099Rs: [
        {
          id: "r-1",
          payer: "Pension",
          owner: "primary",
          box1GrossDistributionCents: d(60_000),
          box2aTaxableAmountCents: d(60_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
        },
      ],
    });
    expect(pensionPhaseout.state.lines.find((row) => row.line === "27")?.amountCents).toBe(d(101_000));
    expect(pensionPhaseout.state.lines.find((row) => row.line === "28a")?.amountCents).toBe(d(22_500));

    const singleEligibleSpouse = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 45,
      hsa: { coverage: "family", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Primary Co",
          state: "NJ",
          box1WagesCents: d(1_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(2_000),
          box12: [{ code: "W", amountCents: d(1_000) }],
        },
        {
          id: "w2-spouse",
          owner: "spouse",
          employer: "Spouse Co",
          state: "NJ",
          box1WagesCents: d(500),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(500),
        },
      ],
      form1099Ints: [{ id: "int-s", payer: "Bank", box1InterestCents: d(20_000), owner: "spouse" }],
    });
    expect(singleEligibleSpouse.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(2_500));
    expect(singleEligibleSpouse.state.lines.find((row) => row.line === "28b")?.amountCents).toBe(d(2_000));
  });

  it("applies wholeDollar rounding cleanly without leaking federal Box 1 rounding into NJ Box 16", () => {
    const roundedBox16 = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w2-round-1",
          owner: "primary",
          employer: "Round Co",
          state: "NJ",
          box1WagesCents: 5_000_050,
          box2FedWithheldCents: 0,
          box16StateWagesCents: 5_000_049,
          box17StateWithheldCents: 0,
        },
      ],
    });
    expect(roundedBox16.state.lines.find((row) => row.line === "15")?.amountCents).toBe(5_000_000);

    const roundedFallback = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w2-round-2",
          owner: "primary",
          employer: "Fallback Co",
          state: "NY",
          box1WagesCents: 5_000_025,
          box2FedWithheldCents: 0,
          box16StateWagesCents: 0,
          box12: [{ code: "W", amountCents: 100_025 }],
        },
      ],
    });
    expect(roundedFallback.state.lines.find((row) => row.line === "15")?.amountCents).toBe(5_100_100);
  });

  it("ignores spouse W-2 Box 16 and Box 12 on every non-joint return", () => {
    const statuses = [
      { filingStatus: "single" },
      { filingStatus: "mfs" },
      { filingStatus: "hoh" },
      { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
    ] as const;
    const primaryW2 = {
      id: "w2-p",
      owner: "primary" as const,
      employer: "Primary Co",
      state: "NJ",
      box1WagesCents: d(60_000),
      box2FedWithheldCents: 0,
      box16StateWagesCents: d(65_000),
      box17StateWithheldCents: 0,
    };
    const spouseW2 = {
      id: "w2-s",
      owner: "spouse" as const,
      employer: "Spouse Co",
      state: "NJ",
      box1WagesCents: d(80_000),
      box2FedWithheldCents: 0,
      box16StateWagesCents: d(95_000),
      box17StateWithheldCents: 0,
      box12: [
        { code: "E", amountCents: d(10_000) },
        { code: "W", amountCents: d(5_000) },
      ],
    };
    for (const status of statuses) {
      const withoutSpouse = calculateReturn({ taxYear: 2025, state: "NJ", ...status, w2s: [primaryW2] });
      const withSpouse = calculateReturn({ taxYear: 2025, state: "NJ", ...status, w2s: [primaryW2, spouseW2] });
      expect(withSpouse.state, JSON.stringify(status)).toEqual(withoutSpouse.state);
      expect(withSpouse.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(65_000));
    }
  });

  it("does not double-count taxable SIMPLE, 403(b), or SEP excess already in NJ Box 16 or Box 12 fallback", () => {
    runProperty({
      name: "NJ Line 15 excess NJ-taxable pre-tax deferral non-double-counting",
      runs: 40,
      baseSeed: 0x6e_4a01,
      generate: (rng) => ({
        code: rng.pick(["S", "E", "F"] as const),
        box1Dollars: rng.int(60_000, 140_000),
        excessDollars: rng.int(500, 8_000),
        useBox16: rng.bool(),
        extraCareDollars: rng.pick([0, rng.int(500, 3_000)]),
      }),
      check: ({ code, box1Dollars, excessDollars, useBox16, extraCareDollars }) => {
        const limitDollars = code === "S" ? 16_500 : 23_500;
        const deferralDollars = limitDollars + excessDollars;
        const stateWagesDollars = box1Dollars + deferralDollars;
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          state: "NJ",
          filingStatus: "single",
          primaryAge: 35,
          ...(extraCareDollars > 0 ? { employerDependentCareBenefitsCents: d(extraCareDollars) } : {}),
          w2s: [
            {
              id: "w2-excess",
              owner: "primary",
              employer: "Plan Corp",
              state: useBox16 ? "NJ" : "NY",
              box1WagesCents: d(box1Dollars),
              box2FedWithheldCents: 0,
              box16StateWagesCents: useBox16 ? d(stateWagesDollars) : 0,
              box17StateWithheldCents: 0,
              box12: [{ code, amountCents: d(deferralDollars) }],
            },
          ],
        };
        const result = calculateReturn(draft);
        expect(result.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(d(excessDollars));
        expect(result.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(stateWagesDollars + extraCareDollars));
        expect(result.state.lines.find((row) => row.line === "29")?.amountCents).toBe(d(stateWagesDollars + extraCareDollars));
      },
    });
  });

  it("includes excess 401(k) deferrals per owner without letting one spouse's SIMPLE cancel the other's 401(k) excess", () => {
    const mfjSplit = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfj",
      primaryAge: 35,
      spouseAge: 35,
      w2s: [
        {
          id: "w2-p-simple",
          owner: "primary",
          employer: "Primary Co",
          state: "NJ",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(100_000),
          box12: [{ code: "S", amountCents: d(20_000) }],
        },
        {
          id: "w2-s-401k-1",
          owner: "spouse",
          employer: "Spouse A",
          state: "NJ",
          box1WagesCents: d(70_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(70_000),
          box12: [{ code: "D", amountCents: d(15_000) }],
        },
        {
          id: "w2-s-401k-2",
          owner: "spouse",
          employer: "Spouse B",
          state: "NJ",
          box1WagesCents: d(70_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(70_000),
          box12: [{ code: "D", amountCents: d(12_000) }],
        },
      ],
    });
    expect(mfjSplit.federal.electiveDeferrals?.primary?.taxableExcessAddBackCents).toBe(d(3_500));
    expect(mfjSplit.federal.electiveDeferrals?.spouse?.taxableExcessAddBackCents).toBe(d(3_500));
    expect(mfjSplit.state.lines.find((row) => row.line === "15")?.amountCents).toBe(d(243_500));
    expect(mfjSplit.state.lines.find((row) => row.line === "29")?.amountCents).toBe(d(243_500));
  });

  it("explains NJ Line 15 from W-2 wages rather than taxable income or total tax", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 35,
      employerDependentCareBenefitsCents: d(1_500),
      w2s: [
        {
          id: "w2-nj-exp",
          owner: "primary",
          employer: "Garden State LLC",
          state: "NJ",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(100_000),
          box17StateWithheldCents: 0,
          box12: [{ code: "S", amountCents: d(20_000) }],
        },
      ],
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(parsed);
    const njLine15 = buildStateLines(parsed, result).NJ?.find((row) => row.line === "15");
    expect(njLine15?.amountCents).toBe(d(101_500));
    expect(njLine15?.given.some((fact) => fact.source === "input.w2s[0]" && fact.amountCents === d(100_000))).toBe(true);
    expect(njLine15?.given.some((fact) => fact.source === "federal.wagesCents" && fact.amountCents === d(1_500))).toBe(true);
    expect(njLine15?.steps[0]?.from.every((id) => !id.includes("taxable-income") && !id.includes("total-tax"))).toBe(true);

    const explained = dispatchReasoningTool("taxharness_explain_line", { input: draft, state: "NJ", line: "15" });
    expect(explained.isError).toBeUndefined();
    const payload = JSON.parse(explained.content[0]?.text ?? "{}") as {
      line: { form: string; line: string; label: string; amountCents: number; given: Array<{ source: string; amountCents?: number }> };
      graph: { upstream: Array<{ line: string }> };
    };
    expect(payload.line.form).toBe("Form NJ-1040");
    expect(payload.line.line).toBe("15");
    expect(payload.line.amountCents).toBe(d(101_500));
    expect(payload.line.label).toMatch(/wages/i);
    expect(payload.line.given.some((fact) => fact.source === "input.w2s[0]" && fact.amountCents === d(100_000))).toBe(true);
    expect(payload.graph.upstream).toEqual([]);
  });

  it("explains NJ Line 15 from federal wages when there are no W-2s", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      employerDependentCareBenefitsCents: d(2_000),
      w2s: [],
    };
    const explained = dispatchReasoningTool("taxharness_explain_line", { input: draft, state: "NJ", line: "15" });
    expect(explained.isError).toBeUndefined();
    const payload = JSON.parse(explained.content[0]?.text ?? "{}") as {
      line: { amountCents: number; given: Array<{ source: string; amountCents?: number }> };
      graph: { upstream: Array<{ line: string }> };
    };
    expect(payload.line.amountCents).toBe(d(2_000));
    expect(payload.line.given.map((fact) => [fact.source, fact.amountCents])).toEqual([["federal.wagesCents", d(2_000)]]);
    expect(payload.graph.upstream).toEqual([]);
  });
});
