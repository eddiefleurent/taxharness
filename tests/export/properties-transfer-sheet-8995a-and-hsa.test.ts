import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule12026Fields, SCHEDULE_1_2026_FIELDS } from "../../src/export/federal/f1040s1-fields-2026.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { d, form1040LineLabels } from "../../src/tax/core/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

describe("Form 8995 / 8995-A labeling and inline Schedule 1 Line 13 HSA deduction", () => {
  it("uses Form 8995-A iff qbiAboveThreshold in transfer sheet and filing plan across TY2025 and TY2026", () => {
    let sawBelow = 0;
    let sawAbove = 0;
    runProperty({
      name: "qbi-form-8995-vs-8995a-label-parity",
      runs: 40,
      baseSeed: 0x8995_a001,
      generate: (rng) => {
        const taxYear = rng.pick([2025, 2026] as const);
        const filingStatus = rng.pick(["single", "mfj", "hoh", "mfs"] as const);
        const above = rng.bool(0.5);
        const wagesCents = above
          ? d(filingStatus === "mfj" ? rng.int(440_000, 520_000) : rng.int(230_000, 310_000))
          : d(rng.int(40_000, 90_000));
        const qbiProfitCents = d(rng.int(20_000, 60_000));
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "none",
          roundingMode: rng.pick(ROUNDING_MODES),
          w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: d(20_000) }],
          qbiTrades: [
            { id: "t1", name: "Advisory Studio", qbiCents: qbiProfitCents, w2WagesCents: d(40_000), ubiaCents: 0, isSstb: false },
          ],
          scheduleCNetProfitCents: qbiProfitCents,
        };
        return draft;
      },
      check: (draft) => {
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
        const above = Boolean(result.federal.qbiAboveThreshold);
        if (above) sawAbove += 1;
        else sawBelow += 1;

        const expectedForm = above ? "Form 8995-A" : "Form 8995";
        const qbiLine = form1040LineLabels(draft.taxYear).qbi;

        const provenance = buildReturnProvenance(input, result);
        const provQbi = provenance.federal.find((entry) => entry.form === "Form 1040" && entry.line === qbiLine);
        expect(provQbi?.label).toBe(`Qualified business income deduction (${expectedForm})`);

        const sheet = buildFilingTransferSheet(result);
        const sheetQbi = sheet.find((row) => row.form === "Form 1040" && row.line === qbiLine);
        expect(sheetQbi?.label).toBe(`Qualified business income deduction (${expectedForm})`);
        expect(sheetQbi?.amountCents).toBe(result.federal.qbiDeductionCents);

        const plan = buildFilingPlan(draft, result);
        const seSection = plan.sections.find((s) => s.id === "self_employment");
        const qbiItem = seSection?.items.find((item) => item.label.startsWith("QBI deduction ("));
        expect(qbiItem?.label).toBe(`QBI deduction (${expectedForm})`);
        expect(qbiItem?.amountCents).toBe(result.federal.qbiDeductionCents);
      },
    });
    expect(sawBelow).toBeGreaterThan(0);
    expect(sawAbove).toBeGreaterThan(0);
  });

  it("emits inline Form 1040 Sch 1 L13 before Line 10 so inline Part II lines sum to Line 10", () => {
    runProperty({
      name: "transfer-sheet-inline-sch1-l13-hsa-sum",
      runs: 30,
      baseSeed: 0x1040_0013,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        hsaCents: d(rng.int(500, 4_000)),
        iraCents: rng.bool(0.7) ? d(rng.int(500, 5_000)) : 0,
        seProfitCents: rng.bool(0.7) ? d(rng.int(10_000, 35_000)) : 0,
        educatorCents: rng.bool(0.6) ? d(rng.int(100, 300)) : 0,
      }),
      check: (c) => {
        const draft: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode: c.roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(75_000), box2FedWithheldCents: d(10_000) }],
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: c.hsaCents },
          ...(c.iraCents > 0
            ? { iraDeduction: { primary: { traditionalContributionCents: c.iraCents, coveredByWorkplacePlan: false } } }
            : {}),
          ...(c.seProfitCents > 0 ? { scheduleCNetProfitCents: c.seProfitCents } : {}),
          ...(c.educatorCents > 0 ? { educatorExpenses: { primaryExpensesCents: c.educatorCents } } : {}),
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const sheet = buildFilingTransferSheet(result);

        const idxL13 = sheet.findIndex((row) => row.form === "Form 1040" && row.line === "Sch 1 L13");
        const idxL10 = sheet.findIndex((row) => row.form === "Form 1040" && row.line === "10");
        expect(idxL13).toBeGreaterThan(-1);
        expect(idxL10).toBeGreaterThan(idxL13);

        const inlineHsa = sheet[idxL13]!;
        expect(inlineHsa.amountCents).toBe(result.federal.hsa?.deductionCents);
        const f8889Row = sheet.find((row) => row.form === "Form 8889" && row.line === "13 (Sch 1 L13)");
        expect(f8889Row?.amountCents).toBe(inlineHsa.amountCents);

        const partTwoInline = sheet.filter((row) => row.form === "Form 1040" && /^Sch 1 L(1[1-9]|2\d[a-z]?)$/.test(row.line));
        expect(sumSafeCents(partTwoInline.map((row) => row.amountCents))).toBe(sheet[idxL10]!.amountCents);

        const s1 = c.taxYear === 2026 ? mapSchedule12026Fields(input, result) : mapSchedule1Fields(input, result);
        const F = c.taxYear === 2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS;
        expect(Number(s1.text[F.line13HsaDeduction]?.replace(/,/g, ""))).toBeGreaterThan(0);
        expect(() => reconcileTransferSheet(result, sheet, { f1040s1: s1 })).not.toThrow();
      },
    });
  });
});
