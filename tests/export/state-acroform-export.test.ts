import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import {
  FORM_1040_FIELDS,
  FORM_8949_TOTAL_FIELDS,
  mapForm1040Fields,
  mapScheduleBFields,
  mapScheduleDFields,
  SCHEDULE_B_FIELDS,
  SCHEDULE_D_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { stateFilingPortalsFor } from "../../src/export/state-filing-portals.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { pdfTextPages } from "../../src/parsers/pdf-text-pages.js";
import { app, type Env } from "../../src/server/app.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { stateFieldValues } from "../helpers/state-only-fill.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");

async function makeSyntheticTemplate(label: string, fields: string[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText(label, { x: 40, y: 740, size: 12, font });
  const form = doc.getForm();
  fields.forEach((name, idx) => {
    form.createTextField(name).addToPage(page, { x: 40, y: 690 - idx * 24, width: 180, height: 18 });
  });
  return doc.save();
}

async function makeFederalSyntheticTemplates(): Promise<OfficialIrsTemplates> {
  return {
    f1040: await makeSyntheticTemplate("F1040", Object.values(FORM_1040_FIELDS)),
    f1040sb: await makeSyntheticTemplate("SCHB", [SCHEDULE_B_FIELDS.part1Line4TaxableInterest]),
    f1040sd: await makeSyntheticTemplate("SCHD", Object.values(SCHEDULE_D_FIELDS)),
    f8949: await makeSyntheticTemplate("F8949", [FORM_8949_TOTAL_FIELDS.part1Proceeds, FORM_8949_TOTAL_FIELDS.part2Proceeds]),
  };
}

function makeStateInput(
  state: NonNullable<TaxReturnInputDraft["state"]>,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state: state === "none" ? undefined : state,
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: 450_000,
      },
    ],
    stateEstimatedPaymentsCents: state === "none" ? {} : { [state]: 50_000 },
    ...overrides,
  };
}

async function makeStrictTemplate(
  label: string,
  values: { text: Record<string, string>; checkboxes: Record<string, unknown> },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText(label, { x: 40, y: 740, size: 12, font });
  const form = doc.getForm();
  let y = 700;
  for (const name of Object.keys(values.text)) {
    form.createTextField(name).addToPage(page, { x: 40, y, width: 180, height: 18 });
    y = Math.max(20, y - 20);
  }
  for (const name of Object.keys(values.checkboxes)) {
    form.createCheckBox(name).addToPage(page, { x: 40, y, width: 12, height: 12 });
    y = Math.max(20, y - 20);
  }
  return doc.save();
}

async function makeStrictFederalTemplates(
  input: TaxReturnInputDraft,
  result: ReturnType<typeof calculateReturn>,
): Promise<OfficialIrsTemplates> {
  return {
    f1040: await makeStrictTemplate("F1040", mapForm1040Fields(input, result)),
    f1040sb: await makeStrictTemplate("SCHB", mapScheduleBFields(input, result)),
    f1040sd: await makeStrictTemplate("SCHD", mapScheduleDFields(input, result)),
    f8949: await makeSyntheticTemplate("F8949", [FORM_8949_TOTAL_FIELDS.part1Proceeds, FORM_8949_TOTAL_FIELDS.part2Proceeds]),
  };
}

async function extractPdfPageTexts(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url)),
  });
  const pdf = await task.promise;
  try {
    const pages = await pdfTextPages(pdf);
    if (!pages) throw new Error("Unexpected rotated page");
    return pages.map((items) => items.map((item) => item.str).join(" "));
  } finally {
    await task.destroy();
  }
}

describe("state AcroForm non-blocking worksheet fallback handling", () => {
  it("falls back to worksheet as a non-blocking manualStep when an official priority state template is missing", async () => {
    const input = TaxReturnInputSchema.parse(makeStateInput("NC"));
    const result = calculateReturn(input);
    const federalTemplates = await makeFederalSyntheticTemplates();

    const packet = await generateValidatedFilingPacket(result, {
      input,
      officialTemplates: federalTemplates,
      loadStateTemplate: async () => undefined,
    });

    expect(packet.stateExports).toEqual([
      { code: "NC", tier: "worksheet", formName: expect.stringContaining("NC D-400"), templateKeys: [], fallback: true },
    ]);
    expect(packet.readiness.status).toBe("ready");
    expect(packet.readiness.reasons).toEqual([]);
    expect(packet.readiness.manualSteps.some((step) => step.code === "STATE_ACROFORM_TEMPLATE_MISSING")).toBe(true);
    expect(packet.warnings.some((w) => w.includes("unavailable") && w.includes("filing worksheet"))).toBe(true);
  });

  it("catches strict state ExportValidationError, discards partial state pages, and falls back to worksheet as manualStep", async () => {
    const input = TaxReturnInputSchema.parse(makeStateInput("CA"));
    const result = calculateReturn(input);
    const federalTemplates = await makeStrictFederalTemplates(input, result);
    const brokenTemplate = await makeSyntheticTemplate("BROKEN-CA-540", ["unrelated_field"]);

    const filled = await fillOfficialIrsForms(
      input,
      result,
      { ...federalTemplates, stateTemplates: { ca_540: brokenTemplate } },
      { strict: true },
    );

    expect(filled.stateForms?.ca_540).toBeUndefined();
    expect(filled.stateExports ?? []).toHaveLength(1);
    expect(filled.stateExports?.[0]).toMatchObject({ code: "CA", tier: "worksheet", templateKeys: [], fallback: true });
    expect((filled.stateExports?.[0]?.unmappedFields ?? []).length).toBeGreaterThan(0);
    expect(filled.diagnostics.some((d) => d.code === "missing_field")).toBe(true);

    const packet = await generateValidatedFilingPacket(result, {
      input,
      strict: true,
      officialTemplates: { ...federalTemplates, stateTemplates: { ca_540: brokenTemplate } },
    });
    expect(packet.readiness.status).toBe("ready");
    expect(packet.readiness.reasons).toEqual([]);
    expect(packet.readiness.manualSteps.some((step) => step.code === "STATE_ACROFORM_FIELD_UNMAPPED")).toBe(true);
    expect(packet.diagnostics.some((d) => d.code === "missing_field")).toBe(true);
  });

  it("keeps worksheet-tier states non-fallback with transfer step and packet ready when federal return is ready", async () => {
    const input = TaxReturnInputSchema.parse(makeStateInput("WV"));
    const result = calculateReturn(input);
    const federalTemplates = await makeFederalSyntheticTemplates();

    const packet = await generateValidatedFilingPacket(result, { input, officialTemplates: federalTemplates });

    expect(packet.stateExports).toEqual([{ code: "WV", tier: "worksheet", formName: expect.stringContaining("IT-140"), templateKeys: [] }]);
    expect(packet.readiness.status).toBe("ready");
    expect(packet.readiness.reasons).toEqual([]);
    expect(packet.readiness.manualSteps.some((step) => step.code === "STATE_WORKSHEET_TRANSFER_REQUIRED")).toBe(true);
    expect(packet.readiness.manualSteps.some((step) => step.code.startsWith("STATE_ACROFORM_"))).toBe(false);
    expect(packet.warnings.some((w) => w.includes("NOT A FILEABLE TAX FORM"))).toBe(true);
  });

  it("renders transfer banner, checklist, and portal guidance across all 7 worksheet modes without misclassifying worksheet-tier states", async () => {
    const federalTemplates = await makeFederalSyntheticTemplates();
    const supportingTemplates = {
      f1040s2: await makeSyntheticTemplate("F1040S2"),
      f8959: await makeSyntheticTemplate("F8959"),
      f8960: await makeSyntheticTemplate("F8960"),
    };
    const worksheetCases: ReadonlyArray<{
      label: string;
      state: "CT" | "NM" | "SC" | "WV" | "VT" | "DE" | "NJ";
      expectedStepCode: string;
      expectFallbackHeader: boolean;
      overrides?: Partial<TaxReturnInputDraft>;
    }> = [
      { label: "CT worksheet-tier", state: "CT", expectedStepCode: "STATE_WORKSHEET_TRANSFER_REQUIRED", expectFallbackHeader: false },
      { label: "NM worksheet-tier", state: "NM", expectedStepCode: "STATE_WORKSHEET_TRANSFER_REQUIRED", expectFallbackHeader: false },
      { label: "SC worksheet-tier", state: "SC", expectedStepCode: "STATE_WORKSHEET_TRANSFER_REQUIRED", expectFallbackHeader: false },
      { label: "WV worksheet-tier", state: "WV", expectedStepCode: "STATE_WORKSHEET_TRANSFER_REQUIRED", expectFallbackHeader: false },
      {
        label: "NJ $1.2M shared field fallback",
        state: "NJ",
        expectedStepCode: "STATE_ACROFORM_SHARED_FIELD_UNSAFE",
        expectFallbackHeader: true,
        overrides: {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Employer",
              box1WagesCents: 120_000_000,
              box2FedWithheldCents: 45_000_000,
              state: "NJ",
              box16StateWagesCents: 120_000_000,
              box17StateWithheldCents: 8_000_000,
            },
          ],
          stateEstimatedPaymentsCents: { NJ: 500_000 },
        },
      },
    ];

    const brokenNjTemplate = await makeSyntheticTemplate("NJ-1040", ["undefined_114"]);
    for (const tc of worksheetCases) {
      const input = TaxReturnInputSchema.parse(makeStateInput(tc.state, tc.overrides));
      const result = calculateReturn(input);
      const packet = await generateValidatedFilingPacket(result, {
        input,
        officialTemplates: federalTemplates,
        supportingTemplates,
        loadStateTemplate: async (key) => (tc.state === "NJ" && key === "nj_1040" ? brokenNjTemplate : undefined),
      });

      expect(packet.readiness.status, tc.label).toBe("ready");
      expect(
        packet.readiness.manualSteps.some((s) => s.code === tc.expectedStepCode),
        tc.label,
      ).toBe(true);
      if (!tc.expectFallbackHeader) {
        expect(
          packet.readiness.manualSteps.some((s) => s.code.startsWith("STATE_ACROFORM_")),
          tc.label,
        ).toBe(false);
      }

      const pages = await extractPdfPageTexts(packet.pdf);
      const coverText = pages[0] ?? "";
      const worksheetText = pages.slice(1).join(" ");
      expect(coverText, tc.label).toContain("MANUAL COMPLETION REQUIRED");
      expect(worksheetText, tc.label).toContain("ATTACHMENT CHECKLIST");
      expect(worksheetText, tc.label).toContain("SUBMISSION AND PORTAL GUIDANCE");
      expect(worksheetText, tc.label).toContain("verify the current");

      const portal = stateFilingPortalsFor([tc.state])[0];
      expect(portal !== undefined, tc.label).toBe(true);
      if (portal) {
        expect(worksheetText, tc.label).toContain(portal.agencyName);
        expect(worksheetText, tc.label).toContain(portal.efileUrl);
        expect(worksheetText, tc.label).toContain(portal.paymentUrl);
      }
      if (!tc.expectFallbackHeader) {
        expect(worksheetText, tc.label).toContain("NOT A FILEABLE TAX FORM");
      }
    }
  });

  it("tailors attachment checklist items to W-2s, 1099 state withholding, and other-state tax credits", async () => {
    const federalTemplates = await makeFederalSyntheticTemplates();

    const noW2Input = TaxReturnInputSchema.parse(
      makeStateInput("NM", {
        w2s: [],
        form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: 6_000_000, box4FedWithheldCents: 600_000 }],
      }),
    );
    const noW2Packet = await generateValidatedFilingPacket(calculateReturn(noW2Input), {
      input: noW2Input,
      officialTemplates: federalTemplates,
    });
    const noW2Worksheet = (await extractPdfPageTexts(noW2Packet.pdf)).slice(1).join(" ");
    expect(noW2Worksheet).toContain("ATTACHMENT CHECKLIST");
    expect(noW2Worksheet).toContain("federal Form 1040");
    expect(noW2Worksheet).not.toContain("State copy of Form W-2");
    expect(noW2Worksheet).not.toContain("state income tax withheld");
    expect(noW2Worksheet).not.toContain("other-state income tax return");

    const fullInput = TaxReturnInputSchema.parse(
      makeStateInput("CT", {
        form1099Rs: [
          {
            id: "r1",
            payer: "Synthetic Pension",
            box1GrossDistributionCents: 2_000_000,
            box2aTaxableAmountCents: 2_000_000,
            box4FedWithheldCents: 200_000,
            box7DistributionCode: "7",
            state: "CT",
            stateWithheldCents: 100_000,
          },
        ],
        partYearStates: [
          { state: "CT", residency: "full_year", apportionmentRatio: 1 },
          { state: "NY", residency: "nonresident", apportionmentRatio: 0.3 },
        ],
      }),
    );
    const fullPacket = await generateValidatedFilingPacket(calculateReturn(fullInput), {
      input: fullInput,
      officialTemplates: federalTemplates,
      loadStateTemplate: async () => undefined,
    });
    const fullWorksheet = (await extractPdfPageTexts(fullPacket.pdf)).slice(1).join(" ");
    expect(fullWorksheet).toContain("federal Form 1040");
    expect(fullWorksheet).toContain("State copy of Form W-2");
    expect(fullWorksheet).toContain("1099-R");
    expect(fullWorksheet).toContain("other-state income tax return(s) (NY)");
  });

  it("omits X-TaxHarness-State-Fallbacks header for native worksheet-tier states over HTTP", async () => {
    const input = makeStateInput("CT");
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    const env: Env = {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
        const diskPath = resolve(FORMS_DIR, `${key}.pdf`);
        if (existsSync(diskPath)) return readFileSync(diskPath);
        const strictTemplates = await makeStrictFederalTemplates(parsed, result);
        return strictTemplates[key as keyof OfficialIrsTemplates] as Uint8Array | undefined;
      },
    };
    const res = await app.request(
      "/api/export/pdf",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(res.headers.get("X-TaxHarness-State-Fallbacks")).toBeNull();
    const pages = await extractPdfPageTexts(new Uint8Array(await res.arrayBuffer()));
    expect(pages[0]).toContain("MANUAL COMPLETION REQUIRED");
    expect(pages.slice(1).join(" ")).toContain("NOT A FILEABLE TAX FORM");
    expect(pages.slice(1).join(" ")).toContain("SUBMISSION AND PORTAL GUIDANCE");
  });

  test("delivers HTTP 200 with worksheet, transfer-sheet notice, and X-TaxHarness-State-Fallbacks for all four fallback triggers", async () => {
    const brokenCaTemplate = await makeSyntheticTemplate("BROKEN-CA-540", ["unrelated_field"]);
    const baseEnv = (input: TaxReturnInputDraft, stateLoader?: Env["LOAD_OFFICIAL_STATE_TEMPLATE"]): Env => {
      const parsed = TaxReturnInputSchema.parse(input);
      const result = calculateReturn(parsed);
      return {
        LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
          const diskPath = resolve(FORMS_DIR, `${key}.pdf`);
          if (existsSync(diskPath)) return readFileSync(diskPath);
          const strictTemplates = await makeStrictFederalTemplates(parsed, result);
          return strictTemplates[key as keyof OfficialIrsTemplates] as Uint8Array | undefined;
        },
        ...(stateLoader ? { LOAD_OFFICIAL_STATE_TEMPLATE: stateLoader } : {}),
      };
    };
    const post = (input: TaxReturnInputDraft, stateLoader?: Env["LOAD_OFFICIAL_STATE_TEMPLATE"]) =>
      app.request(
        "/api/export/pdf",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
        baseEnv(input, stateLoader),
      );

    const njHighInput = makeStateInput("NJ", {
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 120_000_000,
          box2FedWithheldCents: 45_000_000,
          state: "NJ",
          box16StateWagesCents: 120_000_000,
          box17StateWithheldCents: 8_000_000,
        },
      ],
      stateEstimatedPaymentsCents: { NJ: 500_000 },
    });
    const brokenNjTemplate = await makeSyntheticTemplate("NJ-1040", ["undefined_114"]);
    const njRes = await post(njHighInput, async (key) => (key === "nj_1040" ? brokenNjTemplate : undefined));
    expect(njRes.status).toBe(200);
    expect(njRes.headers.get("Content-Type")).toBe("application/pdf");
    expect(njRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(njRes.headers.get("X-TaxHarness-State-Fallbacks")).toBe("STATE_ACROFORM_SHARED_FIELD_UNSAFE");
    const njPages = await extractPdfPageTexts(new Uint8Array(await njRes.arrayBuffer()));
    expect(njPages[0]).toContain("MANUAL COMPLETION REQUIRED");
    expect(njPages[0]).toContain("undefined_114");
    expect(njPages.at(-1)).toContain("Filing Worksheet");
    expect(njPages.at(-1)).toContain("undefined_114");

    const arPartYearInput = makeStateInput("AR", {
      partYearStates: [
        {
          state: "AR",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-06-30",
          residentDays: 181,
          apportionmentRatio: 0.49589,
        },
      ],
    });
    const arRes = await post(arPartYearInput, async () => undefined);
    expect(arRes.status).toBe(200);
    expect(arRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(arRes.headers.get("X-TaxHarness-State-Fallbacks")).toBe("STATE_ACROFORM_TEMPLATE_MISSING");
    const arPages = await extractPdfPageTexts(new Uint8Array(await arRes.arrayBuffer()));
    expect(arPages[0]).toContain("MANUAL COMPLETION REQUIRED");
    expect(arPages.at(-1)).toContain("AR1000NR");

    const ncMissingRes = await post(makeStateInput("NC"), async () => undefined);
    expect(ncMissingRes.status).toBe(200);
    expect(ncMissingRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(ncMissingRes.headers.get("X-TaxHarness-State-Fallbacks")).toBe("STATE_ACROFORM_TEMPLATE_MISSING");
    const ncPages = await extractPdfPageTexts(new Uint8Array(await ncMissingRes.arrayBuffer()));
    expect(ncPages[0]).toContain("MANUAL COMPLETION REQUIRED");
    expect(ncPages.at(-1)).toContain("NC D-400");

    const caBrokenRes = await post(makeStateInput("CA"), async (key) => (key === "ca_540" ? brokenCaTemplate : undefined));
    expect(caBrokenRes.status).toBe(200);
    expect(caBrokenRes.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(caBrokenRes.headers.get("X-TaxHarness-State-Fallbacks")).toBe("STATE_ACROFORM_FIELD_UNMAPPED");
    const caPages = await extractPdfPageTexts(new Uint8Array(await caBrokenRes.arrayBuffer()));
    expect(caPages[0]).toContain("MANUAL COMPLETION REQUIRED");
    expect(caPages.at(-1)).toContain("Form 540");
    expect(caPages.at(-1)).toContain("failed AcroForm field binding");
    expect(caPages.some((text) => text.includes("BROKEN-CA-540"))).toBe(false);
  });
});

const hasRealAssets =
  (["f1040", "f1040sb", "f1040sd", "f8949"] as const).every((k) => existsSync(resolve(FORMS_DIR, `${k}.pdf`))) &&
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS.every((k) => existsSync(resolve(FORMS_DIR, "states", `${k}.pdf`)));

describe.skipIf(!hasRealAssets)("official 2025 state AcroForm PDF integration", () => {
  const cases: ReadonlyArray<{
    label: string;
    state: "NC" | "CA" | "NY" | "NJ" | "VA" | "MA";
    expectedKeys: readonly OfficialStateTemplateKey[];
    overrides?: Partial<TaxReturnInputDraft>;
  }> = [
    { label: "NC full-year D-400", state: "NC", expectedKeys: ["nc_d400"] },
    {
      label: "NC part-year D-400 + Schedule PN",
      state: "NC",
      expectedKeys: ["nc_d400", "nc_d400_pn"],
      overrides: {
        partYearStates: [
          {
            state: "NC",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            apportionmentRatio: 0.49589,
          },
        ],
      },
    },
    { label: "CA full-year 540", state: "CA", expectedKeys: ["ca_540"] },
    {
      label: "CA part-year 540NR",
      state: "CA",
      expectedKeys: ["ca_540nr"],
      overrides: {
        partYearStates: [
          {
            state: "CA",
            residency: "part_year",
            startDate: "2025-07-01",
            endDate: "2025-12-31",
            residentDays: 184,
            apportionmentRatio: 0.50411,
          },
        ],
      },
    },
    { label: "NY full-year IT-201", state: "NY", expectedKeys: ["ny_it201"] },
    {
      label: "NY part-year IT-203",
      state: "NY",
      expectedKeys: ["ny_it203"],
      overrides: {
        partYearStates: [
          {
            state: "NY",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            apportionmentRatio: 0.49589,
          },
        ],
      },
    },
    { label: "NJ full-year NJ-1040", state: "NJ", expectedKeys: ["nj_1040"] },
    { label: "VA full-year Form 760", state: "VA", expectedKeys: ["va_760"] },
    { label: "MA full-year Form 1", state: "MA", expectedKeys: ["ma_form1"] },
  ];

  it.each(cases)("fills and reads back $label with zero unmapped fields", async ({ state, expectedKeys, overrides }) => {
    const input = TaxReturnInputSchema.parse(makeStateInput(state, overrides));
    const result = calculateReturn(input);
    const filled = await stateFieldValues(input, result, state, state === "NJ");

    expect(filled.warnings.filter((w) => w.includes("missing AcroForm") || w.includes("falling back"))).toEqual([]);
    const stateExport = (filled.stateExports ?? []).find((item) => item.code === state);
    expect(stateExport).toMatchObject({ code: state, tier: "official", templateKeys: [...expectedKeys] });
    expect(stateExport?.fallback).toBeUndefined();
    for (const key of expectedKeys) expect(filled.keys).toContain(key);
    const { textValues, checkValues } = filled;

    const plan = planStatePdfExports(input, result).find((p) => p.code === state);
    expect(plan?.code).toBe(state);
    if (!plan) throw new Error(`Missing state plan for ${state}`);
    for (const spec of plan.specs) {
      const mapped = spec.mapFields(input, plan.stateReturn, result, plan.residency);
      for (const [name, expected] of Object.entries(mapped.text)) {
        expect(textValues[`${spec.key}.${name}`]).toBe(expected);
      }
      for (const [name, expected] of Object.entries(mapped.checkboxes)) {
        expect(checkValues[`${spec.key}.${name}`]).toBe(expected);
      }
    }
  });
});
