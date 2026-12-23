import { existsSync, readFileSync } from "node:fs";
import { decodePDFRawStream, ParseSpeeds, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  Form8949SheetLimitError,
  fillOfficialIrsForms,
  MAX_FORM_8949_PDF_SHEETS,
  type OfficialIrsFormKey,
} from "../../src/export/acroform-filler.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import {
  countForm8949Sheets,
  FORM_1040_FIELDS,
  FORM_8949_ROWS_PER_PAGE,
  form8949RowFields,
  mapForm1040Fields,
  mapForm8949Sheets,
  mapScheduleBFields,
  mapScheduleDFields,
  SCHEDULE_8812_FIELDS,
  SCHEDULE_B_FIELDS,
  SCHEDULE_D_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { NC_D400_FIELDS } from "../../src/export/states/state-field-maps.js";
import { app, type Env } from "../../src/server/app.js";
import { MAX_CAPITAL_LOTS, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  state: "none",
  roundingMode: "wholeDollar",
  form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 },
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [1, 2].map((i) => ({
    id: `w${i}`,
    owner: "primary",
    employer: `Employer ${i}`,
    box1WagesCents: 100_000_00,
    box2FedWithheldCents: 0,
    socialSecurityTaxWithheldCents: 6_200_00,
  })),
  form1099Ints: [{ id: "interest", payer: "Bank", box1InterestCents: 2_000_00 }],
  capitalLots: [
    {
      id: "lot",
      broker: "Broker",
      description: "TEST LOT",
      source: "1099-b",
      term: "short",
      covered: false,
      proceedsCents: 2_000_00,
      costBasisCents: 1_500_00,
    },
  ],
};

const LINE_31 = "topmostSubform[0].Page2[0].f2_27[0]";
const INPUT_RESULT = calculateReturn(INPUT);
const F8949_FIRST = mapForm8949Sheets(INPUT, INPUT_RESULT).sheets[0];
const TEMPLATE_MAPS: Partial<Record<OfficialIrsFormKey, FormFieldValues>> = {
  f1040: mapForm1040Fields(INPUT, INPUT_RESULT),
  f1040s8: { text: { [SCHEDULE_8812_FIELDS[14]]: "" }, checkboxes: {}, warnings: [] },
  f1040sb: mapScheduleBFields(INPUT, INPUT_RESULT),
  f1040sd: mapScheduleDFields(INPUT, INPUT_RESULT),
  f8949: F8949_FIRST?.part1?.fields ?? { text: { [form8949RowFields(1, 0).description]: "" }, checkboxes: {}, warnings: [] },
  f1040s3: mapSchedule3Fields(TaxReturnInputSchema.parse(INPUT), INPUT_RESULT),
};
const FORM_KEYS = Object.keys(TEMPLATE_MAPS) as OfficialIrsFormKey[];
const formPath = (key: OfficialIrsFormKey) => `assets/forms/2025/${key}.pdf`;

async function syntheticTemplate(key: OfficialIrsFormKey): Promise<Uint8Array | undefined> {
  const fields = TEMPLATE_MAPS[key];
  if (!fields) return undefined;
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  if (key !== "f1040sb" && key !== "f1040s3") doc.addPage();
  const form = doc.getForm();
  for (const name of Object.keys(fields.text)) form.createTextField(name).addToPage(page);
  for (const name of Object.keys(fields.checkboxes)) form.createCheckBox(name).addToPage(page);
  return doc.save();
}

const syntheticEnv: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: syntheticTemplate };
const realAssetsEnv: Env = {
  LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (FORM_KEYS.some((form) => form === key) ? readFileSync(formPath(key)) : undefined),
};

function exportPdf(query = "", env?: Env, input = INPUT): Promise<Response> {
  return Promise.resolve(
    app.request(
      `/api/export/pdf${query}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      env,
    ),
  );
}

function verifyExports(env: Env) {
  it("returns the transfer sheet and filled official forms", async () => {
    const response = await exportPdf("", env);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-filing-packet.pdf"');
    const doc = await PDFDocument.load(await response.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(doc.getPageCount()).toBe(8);
    const form = doc.getForm();
    expect(form.getTextField(`f1040.${LINE_31}`).getText()).toBe("1,482");
    expect(form.getTextField(`f1040.${FORM_1040_FIELDS.line32OtherPayments}`).getText()).toBe("1,482");
    expect(form.getTextField(`f1040.${FORM_1040_FIELDS.line33TotalPayments}`).getText()).toBe("1,482");
    expect(form.getTextField(`f1040sb.${SCHEDULE_B_FIELDS.part1Line4TaxableInterest}`).getText()).toBe("2,000");
    expect(form.getTextField(`f1040sd.${SCHEDULE_D_FIELDS.line16CombinedGainLoss}`).getText()).toBe("500");
    expect(form.getTextField(`f8949.${form8949RowFields(1, 0).description}`).getText()).toBe("TEST LOT");
  });

  it("returns only the filled Form 8949 attachment", async () => {
    const response = await exportPdf("?form=8949", env);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-form-8949.pdf"');
    const doc = await PDFDocument.load(await response.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getForm().getTextField(form8949RowFields(1, 0).description).getText()).toBe("TEST LOT");
  });
}

describe("PDF export with an injected template loader", () => {
  verifyExports(syntheticEnv);

  it("loads only Form 8949 in attachment mode", async () => {
    const requested: OfficialIrsFormKey[] = [];
    const response = await exportPdf("?form=8949", {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
        requested.push(key);
        return key === "f8949" ? syntheticTemplate(key) : undefined;
      },
    });
    expect(response.status).toBe(200);
    expect(requested).toEqual(["f8949"]);
  });

  it("builds the packet from the checked template bytes without re-fetching (no TOCTOU omission)", async () => {
    const calls = new Map<OfficialIrsFormKey, number>();
    const response = await exportPdf("", {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
        const count = (calls.get(key) ?? 0) + 1;
        calls.set(key, count);
        return count === 1 ? syntheticTemplate(key) : undefined;
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-filing-packet.pdf"');
    for (const [key, count] of calls) expect(count, `loader calls for ${key}`).toBe(1);
    expect(calls.get("f1040s3")).toBe(1);
    const doc = await PDFDocument.load(await response.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(doc.getPageCount()).toBe(8);
    expect(doc.getForm().getTextField(`f1040s3.${SCHEDULE_3_FIELDS.line15OtherPayments}`).getText()).toBe("1,482");
  });

  it("builds state forms from checked state template bytes without re-fetching (state TOCTOU)", async () => {
    const input: TaxReturnInputDraft = {
      ...INPUT,
      state: "NC",
      w2s: INPUT.w2s!.map((w2) => ({
        ...w2,
        state: "NC" as const,
        box16StateWagesCents: w2.box1WagesCents,
        box17StateWithheldCents: 400_000,
      })),
    };
    const expectedKeys = ["nc_d400"] as const;
    const stateTemplate = await (async () => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([612, 792]);
      const form = doc.getForm();
      for (const fieldName of Object.values(NC_D400_FIELDS)) {
        form.createTextField(fieldName).addToPage(page);
      }
      return doc.save();
    })();
    const federalCalls = new Map<OfficialIrsFormKey, number>();
    const stateCalls = new Map<string, number>();
    const response = await exportPdf(
      "",
      {
        LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
          const count = (federalCalls.get(key) ?? 0) + 1;
          federalCalls.set(key, count);
          return count === 1 ? syntheticTemplate(key) : undefined;
        },
        LOAD_OFFICIAL_STATE_TEMPLATE: async (key) => {
          const count = (stateCalls.get(key) ?? 0) + 1;
          stateCalls.set(key, count);
          return count === 1 ? stateTemplate : undefined;
        },
      },
      input,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-filing-packet.pdf"');
    for (const [key, count] of federalCalls) expect(count, `federal loader calls for ${key}`).toBe(1);
    expect([...stateCalls.keys()].sort()).toEqual([...expectedKeys].sort());
    for (const key of expectedKeys) expect(stateCalls.get(key), `state loader calls for ${key}`).toBe(1);
    const doc = await PDFDocument.load(await response.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(9);
    const expectedTax = String(Math.round(calculateReturn(input).state.totalTaxCents / 100));
    expect(doc.getForm().getTextField(`nc_d400.${NC_D400_FIELDS.totalTax}`).getText()).toBe(expectedTax);
  });
});

describe.skipIf(!FORM_KEYS.every((key) => existsSync(formPath(key))))("PDF export with official IRS assets", () => {
  verifyExports(realAssetsEnv);
});

describe("PDF export fallback", () => {
  it.each([
    ["no configuration", undefined, ["f1040", "f1040sb", "f1040sd", "f8949"]],
    [
      "an incomplete packet",
      { LOAD_OFFICIAL_IRS_TEMPLATE: async (key: OfficialIrsFormKey) => (key === "f8949" ? undefined : syntheticTemplate(key)) },
      ["f8949"],
    ],
    [
      "SPA fallback from static assets",
      { LOAD_OFFICIAL_IRS_TEMPLATE: async () => new TextEncoder().encode("<html>TaxHarness</html>") },
      ["f1040", "f1040sb", "f1040sd", "f8949"],
    ],
  ] satisfies [string, Env | undefined, string[]][])("fails closed with 503 on %s", async (_label, env, missingTemplates) => {
    const response = await exportPdf("", env, INPUT);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "irs_template_unavailable", missingTemplates });
  });

  it("returns the transfer sheet for an unsupported tax year or explicit transfer-sheet mode", async () => {
    for (const [query, env, input] of [
      ["", syntheticEnv, { ...INPUT, taxYear: 2024 }],
      ["?mode=transfer-sheet", undefined, INPUT],
    ] as [string, Env | undefined, TaxReturnInputDraft][]) {
      const response = await exportPdf(query, env, input);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Disposition")).toBe(`attachment; filename="taxharness-${input.taxYear}-transfer-sheet.pdf"`);
      const doc = await PDFDocument.load(await response.arrayBuffer());
      expect(doc.getPageCount()).toBe(1);
      expect(doc.getForm().getFields()).toHaveLength(0);
    }
  });

  it("fails closed when Schedule 8812 template is missing on the packet path and returns a ready explicit transfer-sheet export", async () => {
    const input: TaxReturnInputDraft = {
      ...INPUT,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
    };
    const env: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040s8" ? undefined : syntheticTemplate(key)) };
    const blocked = await exportPdf("", env, input);
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toEqual({ error: "schedule_8812_template_missing" });

    const response = await exportPdf("?mode=transfer-sheet", env, input);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-transfer-sheet.pdf"');
    expect(response.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").not.toContain("SCHEDULE_8812_TEMPLATE_MISSING");
    const pdf = await PDFDocument.load(await response.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    const contents = pdf.getPage(0).node.lookup(PDFName.of("Contents"), PDFArray);
    const text = contents
      .asArray()
      .flatMap((ref) => {
        const stream = pdf.context.lookup(ref);
        if (!(stream instanceof PDFRawStream)) return [];
        return [
          ...Buffer.from(decodePDFRawStream(stream).decode())
            .toString("ascii")
            .matchAll(/<([\dA-F]+)> Tj/g),
        ].map((match) => Buffer.from(match[1]!, "hex").toString("latin1"));
      })
      .join(" ");
    expect(text).not.toContain("DRAFT - NOT READY TO FILE");
    expect(text).not.toContain("Schedule 8812 template unavailable");
  });

  it("blocks a packet PDF with 422 when packet generation adds SCHEDULE_A_DETAIL_MISSING", async () => {
    const response = await exportPdf("", syntheticEnv, { ...INPUT, filingStatus: "single", itemizedDeductionsCents: 2_500_000 });
    expect(response.status).toBe(422);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Disposition")).toBeNull();
    expect(response.headers.get("X-TaxHarness-Readiness")).toBe("draft");
    expect(response.headers.get("X-TaxHarness-Readiness-Reasons")).toContain("SCHEDULE_A_DETAIL_MISSING");
    const body = (await response.json()) as { error: string; reasons: Array<{ code: string }> };
    expect(body.error).toBe("export_blocked_not_ready");
    expect(body.reasons.map((reason: { code: string }) => reason.code)).toContain("SCHEDULE_A_DETAIL_MISSING");
    expect(JSON.stringify(body)).not.toContain("%PDF");
  });

  it("returns 422 rather than 503 for a draft return when only the Schedule 8812 template is missing", async () => {
    const input: TaxReturnInputDraft = {
      ...INPUT,
      unreadPages: [{ document: 0, page: 1, reason: "empty_read" }],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
    };
    const env: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040s8" ? undefined : syntheticTemplate(key)) };
    const response = await exportPdf("", env, input);
    expect(response.status).toBe(422);
    expect(response.headers.get("Content-Disposition")).toBeNull();
    expect(await response.json()).toMatchObject({ error: "export_blocked_not_ready", status: "draft" });
  });

  it.each([["f1040"], ["f1040sd"], ["f8949"]] satisfies [OfficialIrsFormKey][])(
    "fails closed with 503 when the required core %s template is missing",
    async (missingKey) => {
      const response = await exportPdf(
        "",
        { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === missingKey ? undefined : syntheticTemplate(key)) },
        INPUT,
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "irs_template_unavailable", missingTemplates: [missingKey] });
    },
  );

  it("blocks PDF export with 422 when a required supporting template is missing", async () => {
    const response = await exportPdf(
      "",
      { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040sa" ? undefined : syntheticTemplate(key)) },
      { ...INPUT, scheduleA: { mortgageInterestCents: 6_000_000 } },
    );
    expect(response.status).toBe(422);
    expect(response.headers.get("X-TaxHarness-Readiness")).toBe("draft");
    expect(response.headers.get("X-TaxHarness-Readiness-Reasons")).toContain("SUPPORTING_TEMPLATE_MISSING_F1040SA");
    expect(response.headers.get("Content-Disposition")).toBeNull();
    expect(await response.json()).toMatchObject({ error: "export_blocked_not_ready", status: "draft" });
  });

  it("fails closed with 503 when a configured template source serves no official PDFs", async () => {
    for (const env of [{ LOAD_OFFICIAL_IRS_TEMPLATE: async () => new TextEncoder().encode("<html>TaxHarness</html>") }] satisfies Env[]) {
      const response = await exportPdf("", env, INPUT);
      expect(response.status).toBe(503);
      expect(response.headers.get("Content-Disposition")).toBeNull();
      expect(await response.json()).toMatchObject({ error: "irs_template_unavailable" });
    }
  });

  it("returns a specific error when the requested attachment is unavailable", async () => {
    const response = await exportPdf("?form=8949");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "form_8949_template_unavailable" });
  });

  it("rejects unknown form selections", async () => {
    const response = await exportPdf("?form=1040", syntheticEnv);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "unsupported_pdf_form" });
  });
});

describe("Export readiness headers", () => {
  it("blocks a PDF export with 422 when the posted return carries unread pages", async () => {
    const clean = await exportPdf("?mode=transfer-sheet", undefined, INPUT);
    expect(clean.status).toBe(200);
    expect(clean.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(clean.headers.get("X-TaxHarness-Readiness-Reasons")).not.toContain("EXTRACTION_FAILED");
    const flagged = await exportPdf("?mode=transfer-sheet", undefined, {
      ...INPUT,
      unreadPages: [{ document: 0, page: 1, reason: "empty_read" }],
    });
    expect(flagged.status).toBe(422);
    expect(flagged.headers.get("X-TaxHarness-Readiness")).toBe("draft");
    expect(flagged.headers.get("X-TaxHarness-Readiness-Reasons")).toContain("EXTRACTION_FAILED");
    expect(await flagged.json()).toMatchObject({ error: "export_blocked_not_ready", status: "draft" });
  });
});

function makeLots(count: number, term: "short" | "long" = "short"): NonNullable<TaxReturnInputDraft["capitalLots"]> {
  return Array.from({ length: count }, (_, i) => ({
    id: `L${term[0]}${i}`,
    source: "1099-b" as const,
    broker: "B",
    description: `LOT ${i}`,
    term,
    proceedsCents: 10_000,
    costBasisCents: 9_000,
  }));
}

describe("PDF export capital lot and Form 8949 sheet bounds", () => {
  it("rejects oversized capitalLots arrays immediately with 400", async () => {
    const oversized: TaxReturnInputDraft = { taxYear: 2025, capitalLots: makeLots(MAX_CAPITAL_LOTS + 200) };
    const startedAt = Date.now();
    const formRes = await exportPdf("?form=8949", syntheticEnv, oversized);
    const packRes = await exportPdf("", syntheticEnv, oversized);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(formRes.status).toBe(400);
    expect(await formRes.json()).toMatchObject({ error: "invalid_input" });
    expect(packRes.status).toBe(400);
    expect(await packRes.json()).toMatchObject({ error: "invalid_input" });
  });

  it("rejects returns exceeding MAX_FORM_8949_PDF_SHEETS with 413 while preserving TXF and transfer sheet", async () => {
    const overSheetLots = MAX_FORM_8949_PDF_SHEETS * FORM_8949_ROWS_PER_PAGE + 1;
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      roundingMode: "wholeDollar",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      capitalLots: makeLots(overSheetLots, "short"),
    };
    const requestedTemplates: OfficialIrsFormKey[] = [];
    const trackingEnv: Env = {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
        requestedTemplates.push(key);
        return syntheticTemplate(key);
      },
    };

    const formRes = await exportPdf("?form=8949", trackingEnv, input);
    expect(formRes.status).toBe(413);
    expect(await formRes.json()).toMatchObject({
      error: "too_many_form_8949_sheets",
      sheetCount: MAX_FORM_8949_PDF_SHEETS + 1,
      maxSheets: MAX_FORM_8949_PDF_SHEETS,
    });
    expect(requestedTemplates).toEqual([]);

    const packRes = await exportPdf("", syntheticEnv, input);
    expect(packRes.status).toBe(413);
    expect(await packRes.json()).toMatchObject({
      error: "too_many_form_8949_sheets",
      sheetCount: MAX_FORM_8949_PDF_SHEETS + 1,
      maxSheets: MAX_FORM_8949_PDF_SHEETS,
    });

    const summaryRes = await exportPdf("?mode=transfer-sheet", undefined, input);
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-transfer-sheet.pdf"');

    const draftInput: TaxReturnInputDraft = { ...input, unreadPages: [{ document: 0, page: 1, reason: "empty_read" }] };
    const draftFormRes = await exportPdf("?form=8949", syntheticEnv, draftInput);
    expect(draftFormRes.status).toBe(413);
    const draftPackRes = await exportPdf("", syntheticEnv, draftInput);
    expect(draftPackRes.status).toBe(413);
    expect(await draftPackRes.json()).toMatchObject({ error: "too_many_form_8949_sheets" });
    const draftSummaryRes = await exportPdf("?mode=transfer-sheet", undefined, draftInput);
    expect(draftSummaryRes.status).toBe(422);
    expect(await draftSummaryRes.json()).toMatchObject({ error: "export_blocked_not_ready", status: "draft" });
    const noSourcePackRes = await exportPdf("", undefined, input);
    expect(noSourcePackRes.status).toBe(503);
    expect(await noSourcePackRes.json()).toMatchObject({ error: "irs_template_unavailable" });

    const txfRes = await app.request("/api/export/txf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    expect(txfRes.status).toBe(200);
  });

  it("enforces MAX_FORM_8949_PDF_SHEETS inside fillOfficialIrsForms and pairs mixed Part I/II sheets", async () => {
    const atLimitMixed: TaxReturnInputDraft = {
      taxYear: 2025,
      capitalLots: [
        ...makeLots(MAX_FORM_8949_PDF_SHEETS * FORM_8949_ROWS_PER_PAGE, "short"),
        ...makeLots(MAX_FORM_8949_PDF_SHEETS * FORM_8949_ROWS_PER_PAGE, "long"),
      ],
    };
    expect(countForm8949Sheets(atLimitMixed)).toBe(MAX_FORM_8949_PDF_SHEETS);

    const overLimit: TaxReturnInputDraft = {
      taxYear: 2025,
      capitalLots: makeLots(MAX_FORM_8949_PDF_SHEETS * FORM_8949_ROWS_PER_PAGE + 1, "short"),
    };
    const f8949 = await syntheticTemplate("f8949");
    await expect(fillOfficialIrsForms(overLimit, calculateReturn(overLimit), { f8949 })).rejects.toThrow(Form8949SheetLimitError);
  });
});
