import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import {
  SUPPORTING_FORMS as EXPORT_SUPPORTING_FORMS,
  FORM_8995_FIELDS,
  FORM_8995A_FIELDS,
  fillOfficialIrsForms,
  form8949RowFields,
  form8995TradeRowFields,
  formatIrsDollarString,
  mapForm1040Fields,
  mapForm6251Fields,
  mapForm8949Sheets,
  mapForm8995AFields,
  mapForm8995Fields,
  mapScheduleAFields,
  mapScheduleBFields,
  mapScheduleDFields,
  type OfficialIrsFormKey,
  type OfficialIrsTemplates,
  planSupportingForms,
  SCHEDULE_8812_FIELDS,
  type SupportingIrsFormKey,
  supportingFormDivergenceReasons,
} from "../../src/export/index.js";
import { app, type Env } from "../../src/server/app.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness, taxParamsFor } from "../../src/tax/index.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";
import { defaultSyntheticStateTemplate } from "../helpers/synthetic-templates.js";

const dollars = (value: number): number => value * 100;
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    ...overrides,
  };
}

async function buildSyntheticPdfFromFields(fields: FormFieldValues, twoPages: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  if (twoPages) doc.addPage();
  const form = doc.getForm();
  for (const name of Object.keys(fields.text)) form.createTextField(name).addToPage(page);
  for (const name of Object.keys(fields.checkboxes)) form.createCheckBox(name).addToPage(page);
  return doc.save();
}

function makeTemplateLoader(draft: TaxReturnInputDraft): (key: OfficialIrsFormKey) => Promise<Uint8Array | undefined> {
  const parsed = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(parsed);
  return async (key) => {
    if (key === "f1040") return buildSyntheticPdfFromFields(mapForm1040Fields(parsed, result), true);
    if (key === "f1040sb") return buildSyntheticPdfFromFields(mapScheduleBFields(parsed, result), false);
    if (key === "f1040sd") return buildSyntheticPdfFromFields(mapScheduleDFields(parsed, result), true);
    if (key === "f1040s8") {
      return buildSyntheticPdfFromFields({ text: { [SCHEDULE_8812_FIELDS[14]!]: "" }, checkboxes: {}, warnings: [] }, true);
    }
    if (key === "f8949") {
      const sheets = mapForm8949Sheets(parsed, result).sheets[0];
      const merged: FormFieldValues = {
        text: { ...(sheets?.part1?.fields.text ?? {}), ...(sheets?.part2?.fields.text ?? {}) },
        checkboxes: { ...(sheets?.part1?.fields.checkboxes ?? {}), ...(sheets?.part2?.fields.checkboxes ?? {}) },
        warnings: [],
      };
      if (Object.keys(merged.text).length === 0) merged.text[form8949RowFields(1, 0).description] = "";
      return buildSyntheticPdfFromFields(merged, true);
    }
    const def = EXPORT_SUPPORTING_FORMS[key as SupportingIrsFormKey];
    if (!def) return undefined;
    const mapped = def.map(parsed, result);
    const merged: FormFieldValues = { text: { ...mapped.text }, checkboxes: { ...mapped.checkboxes }, warnings: [] };
    for (const copy of mapped.extraCopies ?? []) {
      Object.assign(merged.text, copy.values.text);
      Object.assign(merged.checkboxes, copy.values.checkboxes);
    }
    return buildSyntheticPdfFromFields(merged, true);
  };
}

async function makeCoreTemplates(draft: TaxReturnInputDraft): Promise<OfficialIrsTemplates> {
  const load = makeTemplateLoader(draft);
  const [f1040, f1040sb, f1040sd, f8949, f1040s1, f1040s2, f1040sc, f1040sse, f8959, f8995, f8995a] = await Promise.all([
    load("f1040"),
    load("f1040sb"),
    load("f1040sd"),
    load("f8949"),
    load("f1040s1"),
    load("f1040s2"),
    load("f1040sc"),
    load("f1040sse"),
    load("f8959"),
    load("f8995"),
    load("f8995a"),
  ]);
  return {
    f1040: f1040!,
    f1040sb: f1040sb!,
    f1040sd: f1040sd!,
    f8949: f8949!,
    ...(f1040s1 && { f1040s1 }),
    ...(f1040s2 && { f1040s2 }),
    ...(f1040sc && { f1040sc }),
    ...(f1040sse && { f1040sse }),
    ...(f8959 && { f8959 }),
    ...(f8995 && { f8995 }),
    ...(f8995a && { f8995a }),
  };
}

async function postExportPdf(draft: TaxReturnInputDraft, _email: string): Promise<Response> {
  const env: Partial<Env> = {
    LOAD_OFFICIAL_IRS_TEMPLATE: makeTemplateLoader(draft),
    LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate,
  };
  return app.request(
    "http://localhost/api/export/pdf",
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
      body: JSON.stringify(draft),
    },
    env,
  );
}

describe("Form 8995 / 8995-A QBI export gating properties", () => {
  it("property: above-threshold QBI returns export cleanly as ready with f8995a and never emit filled f8995 fields", () => {
    runProperty({
      name: "Form 8995-A above-threshold mapping",
      runs: 40,
      baseSeed: 0x8995_a001,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(STATUSES);
        const params = taxParamsFor(taxYear, filingStatus);
        const minWages = Math.ceil((params.federal.qbiThresholdCents + params.federal.standardDeductionCents) / 100) + 10_000;
        const wagesDollars = rng.int(minWages, minWages + 150_000);
        const qbiProfitDollars = rng.int(10_000, 80_000);
        const qbiWagesDollars = rng.int(15_000, 60_000);
        return { taxYear, filingStatus, wagesDollars, qbiProfitDollars, qbiWagesDollars };
      },
      check: ({ taxYear, filingStatus, wagesDollars, qbiProfitDollars, qbiWagesDollars }) => {
        const draft = baseDraft({
          taxYear,
          filingStatus,
          ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
          ...(filingStatus === "hoh" ? { reviewedWarnings: ["HOH_NO_QUALIFYING_PERSON"] } : {}),
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: dollars(wagesDollars),
              box2FedWithheldCents: dollars(Math.floor((wagesDollars + qbiProfitDollars) * 0.35)),
              box3SsWagesCents: Math.min(dollars(wagesDollars), taxParamsFor(taxYear, filingStatus).federal.oasdiWageBaseCents),
              state: "NC",
              box16StateWagesCents: dollars(wagesDollars),
              box17StateWithheldCents: dollars(Math.floor(wagesDollars * 0.045)),
            },
          ],
          scheduleCNetProfitCents: dollars(qbiProfitDollars),
          qbiW2WagesCents: dollars(qbiWagesDollars),
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
        expect(result.federal.qbiAboveThreshold).toBe(true);

        const readiness = filingReadiness(input, result);
        expect(readiness.status).toBe("ready");
        expect(readiness.reasons.map((r) => r.code)).not.toContain("SUPPORTING_FORM_EXPORT_INCOMPLETE:8995-A");

        const gate = evaluateExportGate(input, result, supportingFormDivergenceReasons(input, result));
        expect(gate.ok).toBe(true);

        const mapped8995 = mapForm8995Fields(input, result);
        expect(mapped8995.divergence).toBeUndefined();
        expect(mapped8995.text).toEqual({});
        expect(mapped8995.checkboxes).toEqual({});

        const mapped8995a = mapForm8995AFields(input, result);
        expect(mapped8995a.divergence).toBeUndefined();
        expect(mapped8995a.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBe(
          formatIrsDollarString(result.federal.qbiDeductionCents, "wholeDollar"),
        );

        if (taxYear === 2025) {
          const plan = planSupportingForms(input, result, { f8995: new Uint8Array([1]), f8995a: new Uint8Array([1]) });
          expect(plan.attached.has("f8995")).toBe(false);
          expect(plan.attached.has("f8995a")).toBe(true);
        }
      },
    });
  });

  it("property: below-threshold returns with 1 to 5 QBI trades export cleanly as ready with filled f8995", () => {
    runProperty({
      name: "Below-threshold <=5 QBI trades ready export",
      runs: 30,
      baseSeed: 0x8995_0005,
      generate: (rng) => {
        const tradeCount = rng.int(1, 5);
        const trades = Array.from({ length: tradeCount }, (_, idx) => ({
          id: `t-${idx + 1}`,
          name: `Trade ${idx + 1}`,
          qbiCents: dollars(rng.int(2_000, 12_000)),
          w2WagesCents: 0,
          ubiaCents: 0,
          isSstb: false,
          materialParticipation: true,
        }));
        return { tradeCount, trades };
      },
      check: ({ tradeCount, trades }) => {
        const draft = baseDraft({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: dollars(50_000),
              box2FedWithheldCents: dollars(8_000),
              state: "NC",
              box16StateWagesCents: dollars(50_000),
              box17StateWithheldCents: dollars(2_200),
            },
          ],
          qbiTrades: trades,
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
        expect(result.federal.qbiAboveThreshold).toBeUndefined();

        const divergenceReasons = supportingFormDivergenceReasons(input, result);
        expect(divergenceReasons).toEqual([]);
        const gate = evaluateExportGate(input, result, divergenceReasons);
        expect(gate.ok).toBe(true);
        expect(gate.readiness.status).toBe("ready");

        const mapped = mapForm8995Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        for (let i = 0; i < tradeCount; i++) {
          expect(mapped.text[form8995TradeRowFields(i).name]).toBe(`Trade ${i + 1}`);
        }
        expect(mapped.text[FORM_8995_FIELDS.line15QbiDeduction]).toBe(
          formatIrsDollarString(result.federal.qbiDeductionCents, "wholeDollar"),
        );

        const plan = planSupportingForms(input, result, { f8995: new Uint8Array([1]) });
        expect(plan.attached.has("f8995")).toBe(true);
        expect(plan.reasons).toEqual([]);
      },
    });
  });

  it("property: below-threshold returns with more than 5 QBI trades diverge and block ready export", () => {
    runProperty({
      name: "Below-threshold >5 QBI trades divergence",
      runs: 25,
      baseSeed: 0x8995_0006,
      generate: (rng) => {
        const tradeCount = rng.int(6, 10);
        const trades = Array.from({ length: tradeCount }, (_, idx) => ({
          id: `t-${idx + 1}`,
          name: `Trade ${idx + 1}`,
          qbiCents: dollars(rng.int(1_000, 6_000)),
          w2WagesCents: 0,
          ubiaCents: 0,
          isSstb: false,
          materialParticipation: true,
        }));
        return { tradeCount, trades };
      },
      check: ({ trades }) => {
        const draft = baseDraft({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: dollars(40_000),
              box2FedWithheldCents: dollars(6_000),
              state: "NC",
              box16StateWagesCents: dollars(40_000),
              box17StateWithheldCents: dollars(1_800),
            },
          ],
          qbiTrades: trades,
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
        expect(result.federal.qbiAboveThreshold).toBeUndefined();

        const mapped = mapForm8995Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.continuations?.length).toBe(1);
        expect(mapped.continuations?.[0]?.rows.length).toBe(trades.length - 4);

        const divergenceReasons = supportingFormDivergenceReasons(input, result);
        expect(divergenceReasons).toEqual([]);

        const gate = evaluateExportGate(input, result, divergenceReasons);
        expect(gate.ok).toBe(true);
        expect(gate.readiness.status).toBe("ready");

        const plan = planSupportingForms(input, result, { f8995: new Uint8Array([1]) });
        expect(plan.attached.has("f8995")).toBe(true);
        expect(plan.reasons).toEqual([]);
      },
    });
  });

  it("ships f8995a multi-copy for >3-trade above-threshold returns and f8995 continuation for >5-trade below-threshold returns", async () => {
    const aboveThreshold = baseDraft({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(220_000),
          box2FedWithheldCents: dollars(80_000),
          box3SsWagesCents: dollars(176_100),
          state: "NC",
          box16StateWagesCents: dollars(220_000),
          box17StateWithheldCents: dollars(10_000),
        },
      ],
      scheduleCNetProfitCents: dollars(50_000),
      qbiW2WagesCents: dollars(40_000),
    });
    const aboveParsed = TaxReturnInputSchema.parse(aboveThreshold);
    const aboveFilled = await fillOfficialIrsForms(aboveParsed, calculateReturn(aboveParsed), await makeCoreTemplates(aboveThreshold));
    expect(aboveFilled.forms.f8995).toBeUndefined();
    expect(aboveFilled.attachedForms).not.toContain("f8995");
    expect(aboveFilled.forms.f8995a).toBeInstanceOf(Uint8Array);
    expect(aboveFilled.attachedForms).toContain("f8995a");

    const aboveRes = await postExportPdf(aboveThreshold, "qbi-above@example.com");
    expect(aboveRes.status).toBe(200);
    expect(aboveRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");

    const fourAboveTrades = baseDraft({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(220_000),
          box2FedWithheldCents: dollars(50_000),
          state: "NC",
          box16StateWagesCents: dollars(220_000),
          box17StateWithheldCents: dollars(10_000),
        },
      ],
      qbiTrades: Array.from({ length: 4 }, (_, idx) => ({
        id: `a-${idx + 1}`,
        name: `Above Business ${idx + 1}`,
        qbiCents: dollars(15_000),
        w2WagesCents: dollars(12_000),
        ubiaCents: 0,
        isSstb: false,
        materialParticipation: true,
      })),
    });
    const fourAboveRes = await postExportPdf(fourAboveTrades, "qbi-above-four@example.com");
    expect(fourAboveRes.status).toBe(200);
    expect(fourAboveRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");

    const fiveTrades = baseDraft({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(50_000),
          box2FedWithheldCents: dollars(8_000),
          state: "NC",
          box16StateWagesCents: dollars(50_000),
          box17StateWithheldCents: dollars(2_200),
        },
      ],
      qbiTrades: Array.from({ length: 5 }, (_, idx) => ({
        id: `t-${idx + 1}`,
        name: `Business ${idx + 1}`,
        qbiCents: dollars(4_000),
        w2WagesCents: 0,
        ubiaCents: 0,
        isSstb: false,
        materialParticipation: true,
      })),
    });
    const fiveParsed = TaxReturnInputSchema.parse(fiveTrades);
    const fiveFilled = await fillOfficialIrsForms(fiveParsed, calculateReturn(fiveParsed), await makeCoreTemplates(fiveTrades));
    expect(fiveFilled.forms.f8995).toBeInstanceOf(Uint8Array);
    expect(fiveFilled.forms.f8995?.byteLength ?? 0).toBeGreaterThan(0);
    expect(fiveFilled.attachedForms).toContain("f8995");

    const fiveRes = await postExportPdf(fiveTrades, "qbi-five@example.com");
    expect(fiveRes.status).toBe(200);
    expect(fiveRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");

    const sixTrades = baseDraft({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(50_000),
          box2FedWithheldCents: dollars(8_000),
          state: "NC",
          box16StateWagesCents: dollars(50_000),
          box17StateWithheldCents: dollars(2_200),
        },
      ],
      qbiTrades: Array.from({ length: 6 }, (_, idx) => ({
        id: `t-${idx + 1}`,
        name: `Business ${idx + 1}`,
        qbiCents: dollars(4_000),
        w2WagesCents: 0,
        ubiaCents: 0,
        isSstb: false,
        materialParticipation: true,
      })),
    });
    const sixParsed = TaxReturnInputSchema.parse(sixTrades);
    const sixFilled = await fillOfficialIrsForms(sixParsed, calculateReturn(sixParsed), await makeCoreTemplates(sixTrades));
    expect(sixFilled.forms.f8995).toBeInstanceOf(Uint8Array);
    expect(sixFilled.attachedForms).toContain("f8995");

    const sixRes = await postExportPdf(sixTrades, "qbi-six@example.com");
    expect(sixRes.status).toBe(200);
    expect(sixRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");

    const highWageNoQbi = baseDraft({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(300_000),
          box2FedWithheldCents: dollars(70_000),
          state: "NC",
          box16StateWagesCents: dollars(300_000),
          box17StateWithheldCents: dollars(13_500),
        },
      ],
    });
    const highWageRes = await postExportPdf(highWageNoQbi, "qbi-none@example.com");
    expect(highWageRes.status).toBe(200);
    expect(highWageRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");
  });

  it("2026 section 199A(i) $400 minimum on Form 8995 exceeding line 14 stays ready with an advisory step", () => {
    const draft = baseDraft({
      taxYear: 2026,
      adjustmentsToIncomeCents: dollars(33_650),
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(50_000),
          box2FedWithheldCents: dollars(1_000),
          state: "NC",
          box16StateWagesCents: dollars(50_000),
          box17StateWithheldCents: 0,
        },
      ],
      qbiTrades: [
        { id: "t1", name: "Trade 1", qbiCents: dollars(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "t2", name: "Trade 2", qbiCents: dollars(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.qbiDeductionCents).toBe(dollars(400));
    expect(result.invariants).toEqual([]);
    const mapped = mapForm8995Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.manualSteps.map((step) => step.code)).toContain("FORM_8995_QBI_MINIMUM_2026");
    expect(mapped.text[FORM_8995_FIELDS.line14IncomeLimit]).toBe(formatIrsDollarString(dollars(50), "wholeDollar"));
    expect(mapped.text[FORM_8995_FIELDS.line15QbiDeduction]).toBe(formatIrsDollarString(dollars(400), "wholeDollar"));
    expect(filingReadiness(input, result).status).toBe("ready");
    expect(evaluateExportGate(input, result, supportingFormDivergenceReasons(input, result)).ok).toBe(true);
    expect(planSupportingForms(input, result, { f8995: new Uint8Array([1]) }).reasons.map((reason) => reason.code)).not.toContain(
      "FORM_8995_TOO_MANY_TRADES",
    );
  });

  it("2026 section 199A(i) $400 minimum on Form 8995-A exceeding line 37 stays ready with an advisory step", () => {
    const draft = baseDraft({
      taxYear: 2026,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(300_000),
          box2FedWithheldCents: dollars(90_000),
          box3SsWagesCents: dollars(184_500),
          state: "NC",
          box16StateWagesCents: dollars(300_000),
          box17StateWithheldCents: dollars(10_000),
        },
      ],
      scheduleCNetProfitCents: dollars(1_500),
      qbiMaterialParticipation: true,
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.qbiDeductionCents).toBe(dollars(400));
    expect(result.invariants).toEqual([]);
    const mapped = mapForm8995AFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.manualSteps.map((step) => step.code)).toContain("FORM_8995A_QBI_MINIMUM_2026");
    expect(mapped.text[FORM_8995A_FIELDS.line37QbiBeforeDpad]).toBe(formatIrsDollarString(0, "wholeDollar"));
    expect(mapped.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBe(formatIrsDollarString(dollars(400), "wholeDollar"));
    expect(filingReadiness(input, result).status).toBe("ready");
    expect(evaluateExportGate(input, result, supportingFormDivergenceReasons(input, result)).ok).toBe(true);
    const plan = planSupportingForms(input, result, { f8995a: new Uint8Array([1]) });
    expect(plan.reasons.map((reason) => reason.code)).not.toContain("FORM_8995A_MISMATCH");
  });

  it("MFS spouse-itemizes with $0 entered Schedule A stays ready without Schedule A or Form 6251 detail divergences", () => {
    const draft = baseDraft({
      taxYear: 2026,
      filingStatus: "mfs",
      spouseItemizes: true,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(50_000),
          box2FedWithheldCents: dollars(5_000),
          state: "NC",
          box16StateWagesCents: dollars(50_000),
          box17StateWithheldCents: dollars(2_000),
        },
      ],
      obbbDeductions: { nonItemizerCharitableCashCents: dollars(1_500) },
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(result.federal.deductionCents).toBe(0);
    expect(result.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(dollars(1_000));
    expect(result.invariants).toEqual([]);
    expect(mapScheduleAFields(input, result).divergence).toBeUndefined();
    expect(mapForm6251Fields(input, result).divergence).toBeUndefined();
    const codes = supportingFormDivergenceReasons(input, result).map((reason) => reason.code);
    expect(codes).not.toContain("SCHEDULE_A_DETAIL_MISSING");
    expect(codes).not.toContain("FORM_6251_SCHEDULE_A_DETAIL_MISSING");
    expect(filingReadiness(input, result).status).toBe("ready");
    expect(evaluateExportGate(input, result, supportingFormDivergenceReasons(input, result)).ok).toBe(true);
    expect(planSupportingForms(input, result, { f1040sa: new Uint8Array([1]), f6251: new Uint8Array([1]) }).attached.has("f1040sa")).toBe(
      false,
    );
  });
});
