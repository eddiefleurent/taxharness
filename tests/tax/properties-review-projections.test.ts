import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  buildSanitizedCrossCheckReport,
  comparablePacketLines,
  compareAgainstFiled1040,
  form1040BalanceLines,
  form1040CrossCheckLineSpecs,
  form1040DeductionLines,
  form1040LineLabels,
} from "../../src/tax/index.js";
import { LiveAnnouncerProvider } from "../../src/ui/components/primitives.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { buildTaxWaterfall } from "../../src/ui/review/tax-waterfall.js";

const dollars = (amount: number): number => amount * 100;

function crossYearReturn(
  taxYear: 2024 | 2025 | 2026,
  wagesCents: number,
  withheldCents: number,
  capGainCents: number,
  tipsCents: number,
  charityCents: number,
  qbiReceiptsCents: number,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
    capitalLots:
      capGainCents !== 0
        ? [
            {
              id: "lot1",
              source: "1099-b",
              broker: "Synthetic Broker",
              description: "Index ETF",
              term: "long",
              proceedsCents: Math.max(0, capGainCents) + dollars(10_000),
              costBasisCents: Math.max(0, -capGainCents) + dollars(10_000),
            },
          ]
        : [],
    obbbDeductions: { qualifiedTipsCents: tipsCents, nonItemizerCharitableCashCents: charityCents },
    scheduleCBusinesses: qbiReceiptsCents > 0 ? [{ id: "b1", businessName: "Consulting", grossReceiptsCents: qbiReceiptsCents }] : [],
  };
}

describe("Canonical Form 1040 review projections across 2024, 2025, and 2026", () => {
  it("aligns cross-check, sanitized report, second-opinion packet lines, and MCP aliases across tax years", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024 as const, 2025 as const, 2026 as const),
        fc.integer({ min: dollars(20_000), max: dollars(160_000) }),
        fc.integer({ min: 0, max: dollars(40_000) }),
        fc.integer({ min: -dollars(5_000), max: dollars(20_000) }),
        (taxYear, wagesCents, withheldCents, capGainCents) => {
          const input = crossYearReturn(taxYear, wagesCents, withheldCents, capGainCents, 0, 0, 0);
          const result = calculateReturn(input);
          const expectedLabels = form1040LineLabels(taxYear);
          const expectedCapLine = taxYear >= 2025 ? "7a" : "7";
          const expectedAgiLine = taxYear >= 2025 ? "11a" : "11";
          const expectedDedLine = taxYear >= 2025 ? "12e" : "12";
          expect([expectedLabels.capitalGain, expectedLabels.agi, expectedLabels.deduction]).toEqual([
            expectedCapLine,
            expectedAgiLine,
            expectedDedLine,
          ]);

          const specs = form1040CrossCheckLineSpecs(taxYear);
          const report = compareAgainstFiled1040(result, {
            taxYear,
            line7CapitalGainLossCents: result.federal.scheduleD.allowableCapitalGainLossCents,
            line11AgiCents: result.federal.agiCents,
            line12DeductionCents: result.federal.deductionCents,
          });
          expect(report.rows.map((row) => row.line)).toEqual(specs.map((spec) => spec.line));
          expect(report.rows.find((row) => row.key === "line7CapitalGainLossCents")?.line).toBe(expectedCapLine);
          expect(report.rows.find((row) => row.key === "line11AgiCents")?.line).toBe(expectedAgiLine);
          expect(report.rows.find((row) => row.key === "line12DeductionCents")?.line).toBe(expectedDedLine);
          expect(report.summary.mismatchCount).toBe(0);

          const sanitized = buildSanitizedCrossCheckReport(result, { taxYear }, report);
          expect(sanitized.rows.map((row) => row.line)).toEqual(report.rows.map((row) => row.line));

          const packet = comparablePacketLines(TaxReturnInputSchema.parse(input), result);
          const f1040Lines = new Set(packet.filter((row) => row.form === "Form 1040").map((row) => row.line));
          expect(f1040Lines.has(expectedCapLine)).toBe(true);
          expect(f1040Lines.has(expectedAgiLine)).toBe(true);
          expect(f1040Lines.has(expectedDedLine)).toBe(true);

          const legacyMcp = dispatchCrossCheck({
            input,
            filedLines: {
              "7": result.federal.scheduleD.allowableCapitalGainLossCents,
              "11": result.federal.agiCents,
              "12": result.federal.deductionCents,
            },
          });
          const modernMcp = dispatchCrossCheck({
            input,
            filedLines: {
              "7a": result.federal.scheduleD.allowableCapitalGainLossCents,
              "11a": result.federal.agiCents,
              "12e": result.federal.deductionCents,
            },
          });
          expect(legacyMcp.isError).toBeUndefined();
          expect(modernMcp.isError).toBeUndefined();
          expect(legacyMcp.structuredContent).toEqual(modernMcp.structuredContent);
          expect(legacyMcp.structuredContent).toMatchObject({ matched: true, taxYear });
        },
      ),
      { numRuns: 30, seed: 20260415 },
    );
  });

  it("keeps cross-check lines 34 and 37 mutually exclusive and links waterfall penalty to line 38", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: dollars(15_000) }),
        fc.integer({ min: 0, max: dollars(30_000) }),
        fc.boolean(),
        (withheldCents, latePaymentCents, letIrsCalculatePenalty) => {
          const input: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Co",
                box1WagesCents: dollars(140_000),
                box2FedWithheldCents: withheldCents,
              },
            ],
            fedEstimatedPaymentsCents: latePaymentCents,
            form2210: {
              priorYearTaxCents: dollars(40_000),
              priorYearAgiCents: dollars(180_000),
              letIrsCalculatePenalty: letIrsCalculatePenalty ? true : undefined,
              penaltyTiming: {
                estimatedPayments: latePaymentCents > 0 ? [{ date: "2026-01-14", amountCents: latePaymentCents }] : [],
                asOfDate: "2026-04-15",
              },
            },
          };
          const result = calculateReturn(input);
          const balance = form1040BalanceLines(result.federal);
          const report = compareAgainstFiled1040(result, {
            line34RefundCents: balance.refundCents,
            line37AmountOwedCents: balance.owedCents,
          });
          const row34 = report.rows.find((row) => row.line === "34");
          const row37 = report.rows.find((row) => row.line === "37");
          expect(row34?.taxHarnessCents).toBe(balance.refundCents);
          expect(row37?.taxHarnessCents).toBe(balance.owedCents);
          expect((row34?.taxHarnessCents ?? 0) > 0 && (row37?.taxHarnessCents ?? 0) > 0).toBe(false);
          expect(report.summary.mismatchCount).toBe(0);

          const settlementSteps = buildTaxWaterfall(result.federal).at(-1)?.steps ?? [];
          const penaltyStep = settlementSteps.find((step) => step.label === "Estimated tax penalty");
          if (balance.penaltyCents > 0) {
            expect(penaltyStep?.line).toBe("38");
            expect(sumSafeCents([penaltyStep?.end ?? 0, -(penaltyStep?.start ?? 0)])).toBe(-balance.penaltyCents);
          } else {
            expect(penaltyStep).toBeUndefined();
          }
        },
      ),
      { numRuns: 30, seed: 221038 },
    );
  });

  it("separates 2026 non-itemizer charitable deductions from Schedule 1-A and QBI in buildTaxWaterfall", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: dollars(1_000), max: dollars(12_000) }),
        fc.integer({ min: dollars(100), max: dollars(1_000) }),
        fc.integer({ min: dollars(10_000), max: dollars(50_000) }),
        (tipsCents, charityCents, qbiReceiptsCents) => {
          const result = calculateReturn(
            crossYearReturn(2026, dollars(45_000), dollars(4_000), 0, tipsCents, charityCents, qbiReceiptsCents),
          );
          const incomeSteps = buildTaxWaterfall(result.federal)[0]?.steps ?? [];
          const expectedDeductions = form1040DeductionLines(result.federal).filter((row) => row.cents > 0);
          const charityStep = incomeSteps.find((step) => step.line === "12f");
          const scheduleOneAStep = incomeSteps.find((step) => step.line === "13a");
          const qbiStep = incomeSteps.find((step) => step.line === "13b");
          expect(charityStep?.label).toBe("Charitable deduction (non-itemizers)");
          expect(scheduleOneAStep?.label).toBe("Schedule 1-A deductions");
          expect(qbiStep?.label).toBe("Qualified business income deduction");
          expect(sumSafeCents([charityStep?.start ?? 0, -(charityStep?.end ?? 0)])).toBe(
            expectedDeductions.find((row) => row.kind === "nonItemizerCharitable")?.cents,
          );
          expect(sumSafeCents([scheduleOneAStep?.start ?? 0, -(scheduleOneAStep?.end ?? 0)])).toBe(
            expectedDeductions.find((row) => row.kind === "scheduleOneA")?.cents,
          );
          expect(sumSafeCents([qbiStep?.start ?? 0, -(qbiStep?.end ?? 0)])).toBe(
            expectedDeductions.find((row) => row.kind === "qbi")?.cents,
          );
          for (let i = 1; i < incomeSteps.length; i++) {
            const step = incomeSteps[i];
            if (step && step.tone !== "total") expect(step.start).toBe(incomeSteps[i - 1]?.end);
          }
          expect(incomeSteps.at(-1)?.end).toBe(result.federal.taxableIncomeCents);
        },
      ),
      { numRuns: 20, seed: 202612 },
    );
  });

  it("renders spouse-only and joint Form 8606 cards and Form 8995 vs 8995-A labels in SummaryCards", () => {
    const spouseOnly = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [
        { id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: dollars(120_000), box2FedWithheldCents: dollars(18_000) },
      ],
      form1099Rs: [
        {
          id: "r1",
          owner: "spouse",
          payer: "Synthetic IRA",
          box1GrossDistributionCents: dollars(7_000),
          box2aTaxableAmountCents: dollars(7_000),
          box7DistributionCode: "2",
          iraSepSimple: true,
        },
      ],
      spouseForm8606: { nondeductibleBasisCents: dollars(7_000), priorBasisCents: 0, yearEndTraditionalIraValueCents: 0 },
    });
    expect(spouseOnly.federal.form8606).toBeUndefined();
    expect(spouseOnly.federal.spouseForm8606?.taxableConversionCents).toBe(0);
    const spouseHtml = renderToStaticMarkup(createElement(SummaryCards, { result: spouseOnly }));
    expect(spouseHtml).toContain("summary-spouse-form8606-card");
    expect(spouseHtml).toContain("Form 8606 Roth Conversion (Spouse)");

    const both = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [
        { id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: dollars(120_000), box2FedWithheldCents: dollars(18_000) },
      ],
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "Synthetic IRA",
          box1GrossDistributionCents: dollars(6_000),
          box2aTaxableAmountCents: dollars(6_000),
          box7DistributionCode: "2",
          iraSepSimple: true,
        },
        {
          id: "r2",
          owner: "spouse",
          payer: "Synthetic IRA",
          box1GrossDistributionCents: dollars(7_000),
          box2aTaxableAmountCents: dollars(7_000),
          box7DistributionCode: "2",
          iraSepSimple: true,
        },
      ],
      form8606: { nondeductibleBasisCents: dollars(6_000), priorBasisCents: 0, yearEndTraditionalIraValueCents: 0 },
      spouseForm8606: { nondeductibleBasisCents: dollars(7_000), priorBasisCents: 0, yearEndTraditionalIraValueCents: 0 },
    });
    const bothHtml = renderToStaticMarkup(createElement(SummaryCards, { result: both }));
    expect(bothHtml).toContain("summary-form8606-card");
    expect(bothHtml).toContain("summary-spouse-form8606-card");
    expect(bothHtml).toContain("Form 8606 Roth Conversion (Primary)");
    expect(bothHtml).toContain("Form 8606 Roth Conversion (Spouse)");

    const belowThresholdQbi = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      scheduleCBusinesses: [{ id: "b1", businessName: "Shop", grossReceiptsCents: dollars(80_000) }],
    });
    expect(belowThresholdQbi.federal.qbiAboveThreshold).toBeUndefined();
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: belowThresholdQbi }))).toContain("QBI Deduction (Form 8995)");

    const aboveThresholdQbi = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      scheduleCBusinesses: [{ id: "b1", businessName: "Firm", grossReceiptsCents: dollars(350_000), wagesCents: dollars(120_000) }],
    });
    expect(aboveThresholdQbi.federal.qbiAboveThreshold).toBe(true);
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: aboveThresholdQbi }))).toContain("QBI Deduction (Form 8995-A)");
  });

  it("passes line 35a to onInspect when SummaryCards displays line 35a", async () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [
        { id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: dollars(140_000), box2FedWithheldCents: dollars(2_000) },
      ],
      fedEstimatedPaymentsCents: dollars(28_000),
      form2210: {
        priorYearTaxCents: dollars(40_000),
        priorYearAgiCents: dollars(180_000),
        penaltyTiming: { estimatedPayments: [{ date: "2026-01-14", amountCents: dollars(28_000) }], asOfDate: "2026-04-15" },
      },
    });
    const balance = form1040BalanceLines(result.federal);
    expect(balance.penaltyCents).toBeGreaterThan(0);
    expect(balance.refundCents).toBeGreaterThan(0);

    const win = new Window({ url: "http://localhost:5173/" });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event"] as const) {
      vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
    }
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const inspected: Array<[string, string]> = [];
    try {
      await act(async () => {
        root.render(
          createElement(
            LiveAnnouncerProvider,
            null,
            createElement(SummaryCards, {
              result,
              onInspect: (form, line) => {
                inspected.push([form, line]);
                return true;
              },
            }),
          ),
        );
      });
      expect(container.textContent).toContain("Form 1040 · line 35a");
      const button = container.querySelector<HTMLButtonElement>('button[aria-label*="line 35a"]');
      expect(button).not.toBeNull();
      await act(async () => button?.click());
      expect(inspected).toEqual([["Form 1040", "35a"]]);
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.unstubAllGlobals();
    }
  });
});
