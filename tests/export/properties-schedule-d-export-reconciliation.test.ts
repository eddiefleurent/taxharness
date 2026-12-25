import { describe, expect, it } from "vitest";
import { isScheduleDNotRequired, isScheduleDTriggered } from "../../src/export/federal/capital-form-amounts.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { FORM_8824_FIELDS, mapForm8824Fields } from "../../src/export/federal/f8824-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { buildPaperPacketAttachments } from "../../src/export/filing-plan/filing-plan-attachments.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { app } from "../../src/server/app.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mirrorGroups, mirrorTrace, traceForRow } from "../../src/ui/shared/form-preview-model.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => dollars * 100;

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000) }],
    ...overrides,
  };
}

describe("property: Schedule D export and Form 8824 Rev. Proc. 2005-14 reconciliation", () => {
  it("reconciles combined Section 121 and 1031 exchange with zero recognized gain and zero divergence", () => {
    const draft = baseDraft({
      homeSale: { salePriceCents: d(800_000), adjustedBasisCents: d(400_000), ownershipMonths: 36, useMonths: 36 },
      form8824: {
        propertyType: "capital",
        term: "long",
        isRealProperty: true,
        relinquishedBasisCents: d(400_000),
        likeKindFmvReceivedCents: d(750_000),
        cashBootReceivedCents: d(50_000),
        combinedSection121Exclusion: true,
      },
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);

    const form8824 = mapForm8824Fields(input, result);
    expect(form8824.divergence).toBeUndefined();
    expect(form8824.text[FORM_8824_FIELDS.line19RealizedGainOrLoss]).toBe("400,000.00");
    expect(form8824.text[FORM_8824_FIELDS.line20SmallerOfBootOrRealized]).toBe("0.00");
    expect(form8824.text[FORM_8824_FIELDS.line23RecognizedGain]).toBe("0.00");
    expect(form8824.text[FORM_8824_FIELDS.line24DeferredGainOrLoss]).toBe("150,000.00");
    expect(form8824.manualSteps.some((step) => step.code === "FORM_8824_SECTION_121_EXCLUSION_NOTE")).toBe(true);

    const scheduleD = mapScheduleDFields(input, result);
    expect(scheduleD.text[SCHEDULE_D_FIELDS.line10GainLoss]).toBeUndefined();
    expect(scheduleD.text[SCHEDULE_D_FIELDS.line15NetLongTerm]).toBe("0.00");

    const form1040 = mapForm1040Fields(input, result, new Set(["f8824"]));
    expect(() => reconcileOfficialPdfFields(input, result, { form1040, scheduleD, supportingForms: { f8824: [form8824] } })).not.toThrow();
  });

  it("reconciles combined Section 121 and 1031 exchanges across cash boot levels below and above the Section 121 cap", () => {
    runProperty({
      name: "combined-121-1031-pdf-reconciliation",
      runs: 60,
      baseSeed: 0x1211031,
      generate: (rng) => ({
        mode: rng.pick<RoundingMode>(["cents", "wholeDollar"]),
        basisDollars: rng.int(100_000, 400_000),
        gainDollars: rng.int(260_000, 600_000),
        cashBootDollars: rng.pick([50_000, 200_000, 250_000, 300_000, 420_000]),
      }),
      check: ({ mode, basisDollars, gainDollars, cashBootDollars }) => {
        const saleDollars = basisDollars + gainDollars;
        const effectiveBootDollars = Math.min(cashBootDollars, saleDollars - 10_000);
        const fmvDollars = saleDollars - effectiveBootDollars;
        const draft = baseDraft({
          roundingMode: mode,
          homeSale: { salePriceCents: d(saleDollars), adjustedBasisCents: d(basisDollars), ownershipMonths: 36, useMonths: 36 },
          form8824: {
            propertyType: "capital",
            term: "long",
            isRealProperty: true,
            relinquishedBasisCents: d(basisDollars),
            likeKindFmvReceivedCents: d(fmvDollars),
            cashBootReceivedCents: d(effectiveBootDollars),
            combinedSection121Exclusion: true,
          },
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const expectedExcludedDollars = Math.min(gainDollars, 250_000);
        const expectedRecognizedDollars = Math.min(
          Math.max(0, effectiveBootDollars - expectedExcludedDollars),
          Math.max(0, gainDollars - expectedExcludedDollars),
        );
        expect(result.federal.form8824?.recognizedGainCents).toBe(d(expectedRecognizedDollars));

        const form8824 = mapForm8824Fields(input, result);
        expect(form8824.divergence).toBeUndefined();
        expect(form8824.text[FORM_8824_FIELDS.line20SmallerOfBootOrRealized]).toBe(form8824.text[FORM_8824_FIELDS.line23RecognizedGain]);
        expect(form8824.manualSteps.some((step) => step.code === "FORM_8824_SECTION_121_EXCLUSION_NOTE")).toBe(true);

        const scheduleD = mapScheduleDFields(input, result);
        const form1040 = mapForm1040Fields(input, result, new Set(["f8824"]));
        expect(() =>
          reconcileOfficialPdfFields(input, result, { form1040, scheduleD, supportingForms: { f8824: [form8824] } }),
        ).not.toThrow();
      },
    });
  });

  it("prints IRC 1033 involuntary conversion gains on Schedule D, reconciles cleanly, attaches Schedule D, and clears Form 1040 Line 7b", () => {
    for (const mode of ["cents", "wholeDollar"] as const) {
      const draft = baseDraft({
        roundingMode: mode,
        form1099Divs: [{ id: "d1", payer: "Vanguard", box1aOrdinaryDividendsCents: d(500), box2aCapitalGainDistCents: d(1_000) }],
        involuntaryConversion: {
          propertyType: "business_or_investment",
          term: "long",
          insuranceOrCondemnationProceedsCents: d(300_000),
          adjustedBasisCents: d(100_000),
          replacementPropertyCostCents: d(250_000),
          electDeferral: true,
        },
      });
      const input = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.scheduleD.involuntaryConversionLongTermGainCents).toBe(d(50_000));

      const scheduleD = mapScheduleDFields(input, result);
      const expectedLine11 = mode === "wholeDollar" ? "50,000" : "50,000.00";
      const expectedLine15 = mode === "wholeDollar" ? "51,000" : "51,000.00";
      expect(scheduleD.text[SCHEDULE_D_FIELDS.line11Form4797]).toBe(expectedLine11);
      expect(scheduleD.text[SCHEDULE_D_FIELDS.line15NetLongTerm]).toBe(expectedLine15);

      const form1040 = mapForm1040Fields(input, result);
      expect(form1040.checkboxes[FORM_1040_FIELDS.line7bScheduleDNotRequired]).toBe(false);
      expect(isScheduleDTriggered(input, result)).toBe(true);
      expect(isScheduleDNotRequired(input, result)).toBe(false);
      expect(buildPaperPacketAttachments(input, result)).toContain("Schedule D (included in Federal packet)");
      expect(() => reconcileOfficialPdfFields(input, result, { form1040, scheduleD })).not.toThrow();
    }

    const noDistDraft = baseDraft({
      roundingMode: "cents",
      involuntaryConversion: {
        propertyType: "business_or_investment",
        term: "long",
        insuranceOrCondemnationProceedsCents: d(300_000),
        adjustedBasisCents: d(100_000),
        replacementPropertyCostCents: d(250_000),
        electDeferral: true,
      },
    });
    const noDistInput = TaxReturnInputSchema.parse(noDistDraft);
    const noDistResult = calculateReturn(noDistInput);
    const noDistSd = mapScheduleDFields(noDistInput, noDistResult);
    expect(noDistSd.text[SCHEDULE_D_FIELDS.line11Form4797]).toBe("50,000.00");
    expect(noDistSd.text[SCHEDULE_D_FIELDS.line15NetLongTerm]).toBe("50,000.00");
    expect(buildPaperPacketAttachments(noDistInput, noDistResult)).toContain("Schedule D (included in Federal packet)");
    expect(mapForm1040Fields(noDistInput, noDistResult).checkboxes[FORM_1040_FIELDS.line7bScheduleDNotRequired]).toBe(false);

    const shortTermDraft = baseDraft({
      roundingMode: "wholeDollar",
      involuntaryConversion: {
        propertyType: "business_or_investment",
        term: "short",
        insuranceOrCondemnationProceedsCents: d(300_000),
        adjustedBasisCents: d(100_000),
        replacementPropertyCostCents: d(250_000),
        electDeferral: true,
      },
    });
    const stInput = TaxReturnInputSchema.parse(shortTermDraft);
    const stResult = calculateReturn(stInput);
    expect(stResult.federal.scheduleD.involuntaryConversionShortTermGainCents).toBe(d(50_000));
    const stSd = mapScheduleDFields(stInput, stResult);
    expect(stSd.text[SCHEDULE_D_FIELDS.line4Form6252And8824ShortTerm]).toBe("50,000");
    expect(stSd.text[SCHEDULE_D_FIELDS.line7NetShortTerm]).toBe("50,000");
    expect(buildPaperPacketAttachments(stInput, stResult)).toContain("Schedule D (included in Federal packet)");
    expect(() =>
      reconcileOfficialPdfFields(stInput, stResult, { form1040: mapForm1040Fields(stInput, stResult), scheduleD: stSd }),
    ).not.toThrow();
  });

  it("includes Schedule D and clears Form 1040 Line 7b for special capital losses even with capital gain distributions", () => {
    const cases: Array<{ name: string; overrides: Partial<TaxReturnInputDraft> }> = [
      {
        name: "worthless security long-term",
        overrides: { worthlessSecurities: [{ description: "XYZ Corp", costBasisCents: d(4_000), term: "long" }] },
      },
      {
        name: "worthless security short-term",
        overrides: { worthlessSecurities: [{ description: "ABC Corp", costBasisCents: d(2_500), term: "short" }] },
      },
      {
        name: "nonbusiness bad debt",
        overrides: { nonbusinessBadDebts: [{ debtorName: "Borrower", description: "Personal loan", basisCents: d(3_000) }] },
      },
    ];

    for (const testCase of cases) {
      const draft = baseDraft({
        form1099Divs: [{ id: "d1", payer: "Vanguard", box1aOrdinaryDividendsCents: d(500), box2aCapitalGainDistCents: d(2_000) }],
        ...testCase.overrides,
      });
      const input = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(input);
      expect(result.invariants, testCase.name).toEqual([]);
      expect(isScheduleDTriggered(input, result), testCase.name).toBe(true);
      expect(isScheduleDNotRequired(input, result), testCase.name).toBe(false);
      expect(buildPaperPacketAttachments(input, result), testCase.name).toContain("Schedule D (included in Federal packet)");
      const form1040 = mapForm1040Fields(input, result);
      expect(form1040.checkboxes[FORM_1040_FIELDS.line7bScheduleDNotRequired], testCase.name).toBe(false);
      const scheduleD = mapScheduleDFields(input, result);
      expect(() => reconcileOfficialPdfFields(input, result, { form1040, scheduleD }), testCase.name).not.toThrow();
    }
  });

  it("includes pass-through basis gains in Form 8949 preview and filing plan even without capitalLots", () => {
    const draft = baseDraft({
      sCorpBases: [
        {
          id: "sb",
          entityName: "Alpha S-Corp",
          beginningStockBasisCents: d(5_000),
          distributionsCents: d(12_000),
          stockHeldOverOneYear: false,
        },
      ],
      partnershipBases: [
        { id: "pb", entityName: "Beta LP", beginningBasisCents: d(3_000), distributionsCents: d(9_500), interestHeldOverOneYear: true },
      ],
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);

    const plan = buildFilingPlan(input, result);
    const capSection = plan.sections.find((s) => s.id === "capital_gains");
    expect(capSection?.present).toBe(true);
    expect(capSection?.items.find((item) => item.label === "Box C (1 lots) Proceeds")?.amountCents).toBe(d(7_000));
    expect(capSection?.items.find((item) => item.label === "Box C Net gain/(loss)")?.amountCents).toBe(d(7_000));
    expect(capSection?.items.find((item) => item.label === "Box F (1 lots) Proceeds")?.amountCents).toBe(d(6_500));
    expect(capSection?.items.find((item) => item.label === "Box F Net gain/(loss)")?.amountCents).toBe(d(6_500));

    const preview = mirrorGroups(result, input).find((g) => g.form === "Form 8949");
    const boxCRow = preview?.entries.find((e) => e.label === "Page 1 · Part I · Box C total gain or loss");
    const boxFRow = preview?.entries.find((e) => e.label === "Page 1 · Part II · Box F total gain or loss");
    expect(boxCRow?.amountCents).toBe(d(7_000));
    expect(boxFRow?.amountCents).toBe(d(6_500));

    const traces = mirrorTrace(input, result);
    const boxCTrace = boxCRow ? traceForRow(boxCRow, traces) : undefined;
    const boxFTrace = boxFRow ? traceForRow(boxFRow, traces) : undefined;
    expect(boxCTrace?.amountCents).toBe(d(7_000));
    expect(boxCTrace?.given[0]?.source).toBe("input.sCorpBases");
    expect(boxFTrace?.amountCents).toBe(d(6_500));
    expect(boxFTrace?.given[0]?.source).toBe("input.partnershipBases");

    const deferredGroups = mirrorGroups(result, input, undefined, { includeForm8949: false });
    expect(deferredGroups.some((g) => g.form === "Form 8949")).toBe(true);
  });

  it("counts pass-through basis gain rows in the standalone Form 8949 PDF 50-sheet precheck and HTTP 413 payload", async () => {
    const lots = Array.from({ length: 550 }, (_, index) => ({
      id: `lot-${index}`,
      source: "1099-b" as const,
      broker: "Broker",
      description: `LOT ${index}`,
      term: "short" as const,
      covered: false,
      reportedOn1099B: false,
      dateAcquired: "2025-01-10",
      dateSold: "2025-06-15",
      proceedsCents: d(100),
      costBasisCents: d(90),
    }));
    const draft = baseDraft({
      capitalLots: lots,
      sCorpBases: [
        {
          id: "sb",
          entityName: "Alpha S-Corp",
          beginningStockBasisCents: d(5_000),
          distributionsCents: d(12_000),
          stockHeldOverOneYear: false,
        },
      ],
    });
    const response = await app.request("http://localhost/api/export/pdf?form=8949", {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
      body: JSON.stringify(draft),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "too_many_form_8949_sheets", sheetCount: 51, maxSheets: 50 });
  });
});
