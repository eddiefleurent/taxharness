import * as fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computeQuarterlyEstimatedTax } from "../../src/export/federal/f1040es-fields.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { formatUsd } from "../../src/tax/core/money.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance, type LineProvenance } from "../../src/tax/index.js";
import { DeductionsEditor } from "../../src/ui/review/DeductionsEditor.js";
import { deductionComparison } from "../../src/ui/review/deduction-edits.js";
import { VouchersCard } from "../../src/ui/review/VouchersCard.js";
import { factEditTarget, lineEditTargets } from "../../src/ui/shared/provenance-edit-targets.js";
import { QBI_ANCHOR, SCHEDULE_A_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";

const dollars = (amount: number): number => amount * 100;

function oracle12fCents(filingStatus: FilingStatus, agiCents: number, cashCents: number, deductionUsed: "standard" | "itemized"): number {
  if (deductionUsed !== "standard" || cashCents <= 0 || agiCents <= 0) return 0;
  const statutoryCapCents = filingStatus === "mfj" ? dollars(2_000) : dollars(1_000);
  const agiLimitCents = Math.floor((agiCents * 3 + 2) / 5);
  return Math.min(cashCents, statutoryCapCents, agiLimitCents);
}

function make2026Return(params: {
  filingStatus: FilingStatus;
  wagesCents: number;
  tipsCents: number;
  overtimeCents: number;
  autoLoanCents: number;
  charityCashCents: number;
  mortgageInterestCents?: number;
  qbiNetCents?: number;
}): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    filingStatus: params.filingStatus,
    state: "none",
    roundingMode: "cents",
    ...(params.filingStatus === "mfs" ? { spouseItemizes: false } : {}),
    w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Co", box1WagesCents: params.wagesCents, box2FedWithheldCents: 0 }],
    ...(params.mortgageInterestCents ? { scheduleA: { mortgageInterestCents: params.mortgageInterestCents } } : {}),
    obbbDeductions: {
      qualifiedTipsCents: params.tipsCents,
      qualifiedOvertimeCents: params.overtimeCents,
      qualifiedAutoLoanInterestCents: params.autoLoanCents,
      nonItemizerCharitableCashCents: params.charityCashCents,
    },
    ...(params.qbiNetCents
      ? {
          qbiTrades: [{ name: "Synthetic Studio", qbiCents: params.qbiNetCents, w2WagesCents: 0, ubiaCents: 0, isSstb: false }],
          scheduleCNetProfitCents: params.qbiNetCents,
        }
      : {}),
  };
}

describe("TY2026 Form 1040 line 12f separation in DeductionsEditor", () => {
  it("Property: DeductionsEditor separates TY2026 line 12f charity from Schedule 1-A total and matches the transfer sheet", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const, "hoh" as const, "mfs" as const),
        fc.integer({ min: 5_000, max: 140_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 8_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 100, max: 4_000 }),
        fc.boolean(),
        (filingStatus, wagesDollars, tipsDollars, overtimeDollars, autoDollars, charityDollars, forceItemize) => {
          const input = make2026Return({
            filingStatus,
            wagesCents: dollars(wagesDollars),
            tipsCents: dollars(tipsDollars),
            overtimeCents: dollars(overtimeDollars),
            autoLoanCents: dollars(autoDollars),
            charityCashCents: dollars(charityDollars),
            mortgageInterestCents: forceItemize ? dollars(45_000) : 0,
          });
          const result = calculateReturn(input);
          const expected12fCents = oracle12fCents(
            filingStatus,
            result.federal.agiCents,
            dollars(charityDollars),
            result.federal.deductionUsed,
          );
          const sheet = buildFilingTransferSheet(result);
          const sheet12f = sheet.find((row) => row.form === "Form 1040" && row.line === "12f")?.amountCents ?? 0;
          const sheet13a = sheet.find((row) => row.form === "Form 1040" && row.line === "13a (Sch 1-A)")?.amountCents ?? 0;
          expect(sheet12f).toBe(expected12fCents);

          const comparison = deductionComparison(input, result);
          if (!comparison) throw new Error("expected deductionComparison");
          expect(comparison.schedule1a.some((line) => line.key === "charity")).toBe(false);
          expect(comparison.schedule1aTotalCents).toBe(comparison.schedule1a.reduce((sum, line) => sum + line.cents, 0));
          expect(comparison.schedule1aTotalCents).toBe(sheet13a);
          expect(comparison.nonItemizerCharitableCents).toBe(expected12fCents);
          expect(comparison.schedule1aTotalCents + comparison.nonItemizerCharitableCents).toBe(result.federal.obbbDeductionsCents);

          const html = renderToStaticMarkup(createElement(DeductionsEditor, { input, result, onChange: () => undefined }));
          expect(html).not.toContain('data-testid="deductions-1a-charity"');
          expect(html).toContain(`data-testid="deductions-1a-total" data-cents="${sheet13a}"`);
          expect(html).toContain('data-testid="deductions-non-itemizer-charitable"');
          expect(html).toContain(`data-testid="deductions-12f-total" data-cents="${expected12fCents}"`);
        },
      ),
      { numRuns: 40, seed: 20260126 },
    );
  });

  it("cites Form 1040 line 12f rather than Schedule 1-A when non-itemizer charity makes standard deduction beat Schedule A", () => {
    const input = make2026Return({
      filingStatus: "single",
      wagesCents: dollars(80_000),
      tipsCents: 0,
      overtimeCents: 0,
      autoLoanCents: 0,
      charityCashCents: dollars(1_000),
      mortgageInterestCents: dollars(16_300),
    });
    const result = calculateReturn(input);
    expect(result.federal.deductionUsed).toBe("standard");
    const html = renderToStaticMarkup(createElement(DeductionsEditor, { input, result, onChange: () => undefined }));
    expect(html).not.toContain("Schedule 1-A charitable");
    expect(html).toContain("line 12f");
  });

  it("omits the TY2026 non-itemizer charitable fieldset in TY2025", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: dollars(70_000), box2FedWithheldCents: 0 }],
      obbbDeductions: { qualifiedTipsCents: dollars(2_000), nonItemizerCharitableCashCents: dollars(1_000) },
    };
    const result = calculateReturn(input);
    const html = renderToStaticMarkup(createElement(DeductionsEditor, { input, result, onChange: () => undefined }));
    expect(html).not.toContain('data-testid="deductions-non-itemizer-charitable"');
    expect(html).toContain(`data-testid="deductions-1a-total" data-cents="${dollars(2_000)}"`);
  });
});

describe("TY2026 Form 1040 lines 12f, 13a, and 13b provenance edit targets", () => {
  const bareTrace = (line: string, label = "", steps: LineProvenance["steps"] = []): LineProvenance => ({
    form: "Form 1040",
    line,
    label,
    amountCents: dollars(1_000),
    given: [],
    assumed: [],
    steps,
  });

  it("Property: live TY2026 provenance routes 12f to non-itemizer charity, 13a to Schedule 1-A, and 13b to QBI with rendered anchors", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const, "hoh" as const),
        fc.integer({ min: 45_000, max: 120_000 }),
        fc.integer({ min: 200, max: 5_000 }),
        fc.integer({ min: 200, max: 3_000 }),
        fc.integer({ min: 5_000, max: 30_000 }),
        (filingStatus, wagesDollars, tipsDollars, charityDollars, qbiDollars) => {
          const parsed = TaxReturnInputSchema.parse(
            make2026Return({
              filingStatus,
              wagesCents: dollars(wagesDollars),
              tipsCents: dollars(tipsDollars),
              overtimeCents: 0,
              autoLoanCents: 0,
              charityCashCents: dollars(charityDollars),
              qbiNetCents: dollars(qbiDollars),
            }),
          );
          const result = calculateReturn(parsed);
          const prov = buildReturnProvenance(parsed, result).federal;
          const line12f = prov.find((entry) => entry.form === "Form 1040" && entry.line === "12f");
          const line13a = prov.find((entry) => entry.form === "Form 1040" && entry.line === "13a");
          const line13b = prov.find((entry) => entry.form === "Form 1040" && entry.line === "13b");
          if (!line12f || !line13a || !line13b) throw new Error("expected TY2026 lines 12f, 13a, and 13b");

          const targets12f = lineEditTargets(line12f, prov);
          expect(targets12f).toHaveLength(1);
          expect(targets12f[0]?.anchor).toBe("review-section-obbb-nonItemizerCharitable");
          expect(targets12f[0]?.label).toMatch(/charitable/i);
          expect(targets12f[0]?.label).not.toMatch(/Schedule 1-A/i);

          const fact12f = line12f.given[0];
          if (!fact12f) throw new Error("expected 12f provenance fact");
          const factTarget12f = factEditTarget(fact12f);
          expect(factTarget12f?.anchor).toBe("review-section-obbb-nonItemizerCharitable");
          expect(factTarget12f?.label).toMatch(/charitable/i);
          expect(factTarget12f?.label).not.toMatch(/Schedule 1-A/i);

          const html = renderToStaticMarkup(createElement(DeductionsEditor, { input: parsed, result, onChange: () => undefined }));
          expect(html).toContain('id="review-section-obbb-nonItemizerCharitable"');

          const targets13a = lineEditTargets(line13a, prov);
          expect(targets13a).toEqual([{ anchor: "review-section-obbb", label: "Edit Schedule 1-A deductions in Review" }]);

          const targets13b = lineEditTargets(line13b, prov);
          expect(targets13b).toEqual([{ anchor: QBI_ANCHOR, label: "Edit QBI in Review" }]);
        },
      ),
      { numRuns: 25, seed: 20261301 },
    );
  });

  it("fixes TY2026 13a/13b fallback inversion while preserving TY2025 label and sibling disambiguation", () => {
    const bare13a = bareTrace("13a");
    const bare13b = bareTrace("13b");
    const bare12f = bareTrace("12f");
    expect(lineEditTargets(bare12f, [bare12f])).toEqual([
      { anchor: "review-section-obbb-nonItemizerCharitable", label: "Edit non-itemizer charitable deduction in Review" },
    ]);
    expect(lineEditTargets(bare13a, [bare13a])).toEqual([
      { anchor: "review-section-obbb", label: "Edit Schedule 1-A deductions in Review" },
    ]);
    expect(lineEditTargets(bare13b, [bare13b])).toEqual([{ anchor: QBI_ANCHOR, label: "Edit QBI in Review" }]);

    const ty2025Context = [bareTrace("12e"), bareTrace("24"), bare13a, bare13b];
    expect(lineEditTargets(bare13a, ty2025Context)).toEqual([{ anchor: QBI_ANCHOR, label: "Edit QBI in Review" }]);
    expect(lineEditTargets(bare13b, ty2025Context)).toEqual([
      { anchor: "review-section-obbb", label: "Edit Schedule 1-A deductions in Review" },
    ]);

    const schedAInput = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: dollars(50_000), box2FedWithheldCents: 0 }],
      scheduleA: { charitableCashCents: dollars(800) },
    });
    const schedAProv = buildReturnProvenance(schedAInput, calculateReturn(schedAInput)).federal;
    const schedA12f = schedAProv.find((entry) => entry.form === "Form 1040" && entry.line === "12f");
    if (!schedA12f) throw new Error("expected 12f trace for Schedule A cash fallback");
    expect(lineEditTargets(schedA12f, schedAProv)).toEqual([{ anchor: SCHEDULE_A_ANCHOR, label: "Edit Schedule A in Review" }]);
  });
});

describe("VouchersCard Form 1040-ES parity with computeQuarterlyEstimatedTax", () => {
  it("Property: VouchersCard matches computeQuarterlyEstimatedTax threshold, amount, and year across rounding modes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2025 as const, 2026 as const),
        fc.constantFrom("single" as const, "mfj" as const),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 10_000, max: 260_000 }),
        fc.integer({ min: 0, max: 60_000 }),
        (taxYear, filingStatus, roundingMode, wagesDollars, withheldDollars) => {
          const input: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state: "none",
            roundingMode,
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Co",
                box1WagesCents: dollars(wagesDollars),
                box2FedWithheldCents: dollars(withheldDollars),
              },
            ],
          };
          const result = calculateReturn(input);
          const expected = computeQuarterlyEstimatedTax(result);
          const html = renderToStaticMarkup(createElement(VouchersCard, { input, result }));
          expect(html.includes('data-testid="voucher-1040es-download"')).toBe(expected.thresholdMet);
          if (expected.thresholdMet) {
            expect(html).toContain(
              `Download Form 1040-ES — ${formatUsd(expected.totalEstimatedTaxCents)} for ${expected.estimatedTaxYear}`,
            );
          }
        },
      ),
      { numRuns: 30, seed: 10402026 },
    );
  });
});
