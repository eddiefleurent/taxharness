import { readdirSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import manifest2025 from "../../config/forms-2025.manifest.json";
import manifest2026 from "../../config/forms-2026.manifest.json";
import {
  appendStateWorksheetPages,
  build2026ReadinessMatrix,
  buildFilingPlan,
  buildStateFallbackNotice,
  type FallbackMode2026,
  type FormReadinessEntry2026,
  generateValidatedFilingPacket,
  hasOfficialAcroFormTemplates,
  type MappingStatus2026,
  planStatePdfExports,
  READINESS_MATRIX_2026,
  type ReadinessSummary2026,
  SUPPORTED_ACROFORM_YEARS,
  summarize2026Readiness,
  type TemplateStatus2026,
} from "../../src/export/index.js";
import type { EngineWarningCode } from "../../src/tax/core/engine-warning.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { PROVISIONAL_2026_PARAMS, type ProvisionalParamEntry } from "../../src/tax/states/provisional-params.js";

const VALID_TEMPLATE_STATUSES: ReadonlySet<TemplateStatus2026> = new Set([
  "awaiting_irs_release",
  "awaiting_state_release",
  "worksheet_only",
  "verified",
]);
const VALID_MAPPING_STATUSES: ReadonlySet<MappingStatus2026> = new Set(["pending", "mapped", "verified"]);
const VALID_FALLBACK_MODES: ReadonlySet<FallbackMode2026> = new Set(["transfer_sheet", "state_worksheet"]);

function expectedManifestEntries(): Array<{ formKey: string; jurisdiction: string; fallbackMode: FallbackMode2026 }> {
  const entries: Array<{ formKey: string; jurisdiction: string; fallbackMode: FallbackMode2026 }> = [];
  for (const key of [
    ...Object.keys(manifest2025.federal.core),
    ...Object.keys(manifest2025.federal.supporting),
    ...Object.keys(manifest2025.federal.paymentVoucher),
    ...Object.keys(manifest2025.federal.amendment),
  ]) {
    entries.push({ formKey: key, jurisdiction: "federal", fallbackMode: "transfer_sheet" });
  }
  for (const [key, state] of Object.entries(manifest2025.stateTemplates.official)) {
    entries.push({ formKey: key, jurisdiction: state, fallbackMode: "state_worksheet" });
  }
  for (const [key, state] of Object.entries(manifest2025.stateTemplates.creditSchedules)) {
    entries.push({ formKey: key, jurisdiction: state, fallbackMode: "state_worksheet" });
  }
  for (const [key, state] of Object.entries(manifest2025.stateTemplates.amendment)) {
    entries.push({ formKey: key, jurisdiction: state, fallbackMode: "state_worksheet" });
  }
  return entries;
}

const ANCHOR_VERIFIED_2026_FORM_KEYS = [
  "f1040",
  "f1040sb",
  "f1040sd",
  "f1040s8",
  "f1040sei",
  "f1040s1",
  "f1040s1a",
  "f1040s2",
  "f1040s3",
  "f1040sc",
  "f1040se",
  "f1040sf",
  "f1040sh",
  "f1040sj",
  "f1040sr",
  "f1040sse",
  "f1116",
  "f2106",
  "f2441",
  "f3903",
  "f4137",
  "f461",
  "f4684",
  "f4952",
  "f5329",
  "f5695",
  "f6251",
  "f6252",
  "f6781",
  "f7206",
  "f8283",
  "f8396",
  "f8582",
  "f8606",
  "f8801",
  "f8815",
  "f8824",
  "f8829",
  "f8839",
  "f8853",
  "f8863",
  "f8880",
  "f8889",
  "f8915f",
  "f8919",
  "f8958",
  "f8959",
  "f8960",
  "f8962",
  "f982",
  "f1040v",
  "f1040x",
  "nj_1040",
  "nj_1040nr",
  "va_760",
  "va_760py",
  "va_763",
] as const;

function stagedTemplateKeys2026(): ReadonlySet<string> {
  const { federal, stateTemplates } = manifest2026;
  return new Set(
    [
      federal.core,
      federal.supporting,
      federal.paymentVoucher,
      federal.amendment,
      stateTemplates.official,
      stateTemplates.creditSchedules,
      stateTemplates.amendment,
    ].flatMap((group) => Object.keys(group)),
  );
}

function dedicated2026FieldModuleKeys(): string[] {
  return ["federal", "states"].flatMap((dir) =>
    readdirSync(new URL(`../../src/export/${dir}/`, import.meta.url))
      .filter((file) => file.endsWith("-fields-2026.ts"))
      .map((file) => file.replace("-fields-2026.ts", "").replaceAll("-", "_")),
  );
}

function makeReturn(draft: TaxReturnInputDraft) {
  return TaxReturnInputSchema.parse(draft);
}

describe("2026 export gate and readiness matrix", () => {
  it("keeps the 2026 AcroForm export gate strictly closed", () => {
    expect(SUPPORTED_ACROFORM_YEARS).toEqual([2025]);
    expect(hasOfficialAcroFormTemplates(2025)).toBe(true);
    expect(hasOfficialAcroFormTemplates(2026)).toBe(false);
  });

  it("accounts for every form key in config/forms-2025.manifest.json with zero drift", () => {
    const expected = expectedManifestEntries();
    const matrix = build2026ReadinessMatrix();

    expect(READINESS_MATRIX_2026).toEqual(matrix);
    expect(matrix).toHaveLength(expected.length);

    const seenKeys = new Set<string>();
    const expectedByKey = new Map(expected.map((item) => [item.formKey, item]));

    for (const entry of matrix) {
      expect(seenKeys.has(entry.formKey)).toBe(false);
      seenKeys.add(entry.formKey);

      const match = expectedByKey.get(entry.formKey);
      if (!match) throw new Error(`Unexpected form key in 2026 readiness matrix: ${entry.formKey}`);
      expect(entry.jurisdiction).toBe(match.jurisdiction);
      expect(entry.fallbackMode).toBe(match.fallbackMode);
      expect(VALID_TEMPLATE_STATUSES.has(entry.templateStatus)).toBe(true);
      expect(VALID_MAPPING_STATUSES.has(entry.mappingStatus)).toBe(true);
      expect(VALID_FALLBACK_MODES.has(entry.fallbackMode)).toBe(true);
      expect(entry.officialReadbackVerified).toBe(false);
      expect(entry.draftReadbackCovered).toBe(entry.templateStatus === "worksheet_only" && entry.mappingStatus === "mapped");
      expect(entry.supportedScenarios.length).toBeGreaterThan(0);

      if (entry.jurisdiction === "federal") {
        expect(entry.templateStatus).not.toBe("awaiting_state_release");
        expect(entry.fallbackMode).toBe("transfer_sheet");
      } else {
        expect(entry.templateStatus).not.toBe("awaiting_irs_release");
        expect(entry.fallbackMode).toBe("state_worksheet");
      }
    }
  });

  it("marks exactly the forms with anchor-verified 2026 layouts as mapped", () => {
    const mapped = READINESS_MATRIX_2026.filter((entry) => entry.mappingStatus === "mapped").map((entry) => entry.formKey);
    expect(mapped.sort()).toEqual([...ANCHOR_VERIFIED_2026_FORM_KEYS].sort());

    const moduleKeys = dedicated2026FieldModuleKeys();
    expect(moduleKeys.length).toBeGreaterThan(0);
    expect(mapped).toEqual(expect.arrayContaining(moduleKeys));
  });

  it("reports worksheet_only exactly for templates staged in config/forms-2026.manifest.json", () => {
    const staged = stagedTemplateKeys2026();
    for (const entry of READINESS_MATRIX_2026) {
      const unreleased = entry.jurisdiction === "federal" ? "awaiting_irs_release" : "awaiting_state_release";
      expect(entry.templateStatus, entry.formKey).toBe(staged.has(entry.formKey) ? "worksheet_only" : unreleased);
    }
    expect(READINESS_MATRIX_2026.filter((entry) => entry.templateStatus === "worksheet_only")).toHaveLength(staged.size);
  });

  it("surfaces every provisional 2026 state parameter with accurate confirmed vs blocking classification", () => {
    const summary: ReadinessSummary2026 = summarize2026Readiness();
    const all2026Params = Object.values(PROVISIONAL_2026_PARAMS).filter((p) => p.taxYear === 2026);

    expect(summary.taxYear).toBe(2026);
    expect(summary.acroFormReady).toBe(false);
    expect(summary.totalForms).toBe(READINESS_MATRIX_2026.length);
    expect(summary.officialReadbackVerifiedCount).toBe(0);
    expect(summary.draftReadbackCoveredCount).toBe(ANCHOR_VERIFIED_2026_FORM_KEYS.length);
    expect(summary.blockingFormCount).toBe(READINESS_MATRIX_2026.length);

    const templateTotal = Object.values(summary.formsByTemplateStatus).reduce((sum, count) => sum + count, 0);
    const mappingTotal = Object.values(summary.formsByMappingStatus).reduce((sum, count) => sum + count, 0);
    expect(templateTotal).toBe(summary.totalForms);
    expect(mappingTotal).toBe(summary.totalForms);
    expect(summary.formsByTemplateStatus.verified).toBe(0);
    expect(summary.formsByMappingStatus.verified).toBe(0);

    expect(summary.stateParameters.total).toBe(all2026Params.length);
    expect(summary.stateParameters.confirmedCount).toBe(3);
    expect(summary.stateParameters.blockingCount).toBe(9);
    expect(summary.stateParameters.confirmed.map((p) => p.code).sort()).toEqual([
      "DC_STANDARD_DEDUCTION_2026_ESTIMATE",
      "NY_IT214_2026_ESTIMATE",
      "OR_MULTNOMAH_PFA_2026_RATE_REVIEW",
    ]);
    expect(summary.stateParameters.blocking.map((p) => p.code).sort()).toEqual([
      "AR_ADDITIONAL_CREDIT_2026_ESTIMATE",
      "AR_LOW_INCOME_TABLE_2026_ESTIMATE",
      "AR_TAX_TABLES_2026_ESTIMATE",
      "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE",
      "MD_CDCC_AGI_CAP_2026_ESTIMATE",
      "NY_STAR_CREDIT_2026_ESTIMATE",
      "OR_KIDS_CREDIT_2026_ESTIMATE",
      "OR_TAX_TABLES_2026_ESTIMATE",
      "OR_WFHDC_2026_ESTIMATE",
    ]);
    expect(summary.blockingItemsCount).toBe(summary.blockingFormCount + summary.stateParameters.blockingCount);
  });

  it("computes blocking counts consistently across synthetic matrix and parameter states", () => {
    const sampleMatrix: readonly FormReadinessEntry2026[] = [
      {
        formKey: "f1040",
        jurisdiction: "federal",
        templateStatus: "verified",
        mappingStatus: "verified",
        draftReadbackCovered: true,
        officialReadbackVerified: true,
        fallbackMode: "transfer_sheet",
        supportedScenarios: ["federal_core"],
      },
      {
        formKey: "ca_540",
        jurisdiction: "CA",
        templateStatus: "awaiting_state_release",
        mappingStatus: "pending",
        draftReadbackCovered: false,
        officialReadbackVerified: false,
        fallbackMode: "state_worksheet",
        supportedScenarios: ["state_full_year_worksheet"],
      },
      {
        formKey: "va_760",
        jurisdiction: "VA",
        templateStatus: "verified",
        mappingStatus: "mapped",
        draftReadbackCovered: false,
        officialReadbackVerified: false,
        fallbackMode: "state_worksheet",
        supportedScenarios: ["state_full_year_worksheet"],
      },
    ];
    const sampleCode = (code: string): EngineWarningCode => code as EngineWarningCode;
    const sampleParams: Readonly<Record<string, ProvisionalParamEntry>> = {
      CONFIRMED_SAMPLE: {
        code: sampleCode("CONFIRMED_SAMPLE"),
        state: "DC",
        taxYear: 2026,
        parameter: "DC_STANDARD",
        status: "confirmed",
        message: "Confirmed sample.",
      },
      PROVISIONAL_SAMPLE: {
        code: sampleCode("PROVISIONAL_SAMPLE"),
        state: "OR",
        taxYear: 2026,
        parameter: "OR_PARAMS[2026]",
        status: "provisional",
        message: "Provisional sample.",
      },
      CARRIED_OVER_SAMPLE: {
        code: sampleCode("CARRIED_OVER_SAMPLE"),
        state: "AR",
        taxYear: 2026,
        parameter: "AR_LOW_INCOME_TABLES",
        status: "carried_over",
        message: "Carried over sample.",
      },
    };

    const summary = summarize2026Readiness(sampleMatrix, sampleParams);
    expect(summary.totalForms).toBe(3);
    expect(summary.draftReadbackCoveredCount).toBe(1);
    expect(summary.officialReadbackVerifiedCount).toBe(1);
    expect(summary.blockingFormCount).toBe(2);
    expect(summary.stateParameters.confirmedCount).toBe(1);
    expect(summary.stateParameters.blockingCount).toBe(2);
    expect(summary.blockingItemsCount).toBe(4);
  });

  it("generates 2026 transfer sheets and state worksheets without claiming official AcroForm status", async () => {
    const scenarios: Array<{
      name: string;
      input: TaxReturnInputDraft;
      expectedStates: readonly string[];
      expectedWarningCodes: readonly string[];
    }> = [
      {
        name: "Single W-2 federal",
        input: {
          taxYear: 2026,
          filingStatus: "single",
          state: "TX",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 9_500_000, box2FedWithheldCents: 1_200_000 }],
        },
        expectedStates: [],
        expectedWarningCodes: [],
      },
      {
        name: "MFJ + CA",
        input: {
          taxYear: 2026,
          filingStatus: "mfj",
          state: "CA",
          w2s: [
            {
              id: "w2-ca",
              owner: "primary",
              employer: "BayTech",
              box1WagesCents: 18_000_000,
              box2FedWithheldCents: 2_400_000,
              state: "CA",
              box16StateWagesCents: 18_000_000,
              box17StateWithheldCents: 1_100_000,
            },
          ],
        },
        expectedStates: ["CA"],
        expectedWarningCodes: [],
      },
      {
        name: "MFJ + OR/AR/ID multi-state with provisional 2026 warnings",
        input: {
          taxYear: 2026,
          filingStatus: "mfj",
          state: "OR",
          partYearStates: [
            { state: "OR", residency: "part_year", residentDays: 180, stateSourceIncomeCents: 8_000_000 },
            { state: "AR", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
            { state: "ID", residency: "nonresident", stateSourceIncomeCents: 3_000_000 },
          ],
          w2s: [
            {
              id: "w2-or",
              owner: "primary",
              employer: "NW Co",
              box1WagesCents: 8_000_000,
              box2FedWithheldCents: 900_000,
              state: "OR",
              box16StateWagesCents: 8_000_000,
              box17StateWithheldCents: 450_000,
            },
            {
              id: "w2-ar",
              owner: "spouse",
              employer: "Ozark Co",
              box1WagesCents: 4_000_000,
              box2FedWithheldCents: 450_000,
              state: "AR",
              box16StateWagesCents: 4_000_000,
              box17StateWithheldCents: 160_000,
            },
            {
              id: "w2-id",
              owner: "primary",
              employer: "Gem Co",
              box1WagesCents: 3_000_000,
              box2FedWithheldCents: 300_000,
              state: "ID",
              box16StateWagesCents: 3_000_000,
              box17StateWithheldCents: 120_000,
            },
          ],
        },
        expectedStates: ["OR", "AR", "ID"],
        expectedWarningCodes: ["OR_TAX_TABLES_2026_ESTIMATE", "AR_TAX_TABLES_2026_ESTIMATE", "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"],
      },
    ];

    for (const scenario of scenarios) {
      const input = makeReturn(scenario.input);
      const result = calculateReturn(input);
      expect(result.invariants, scenario.name).toEqual([]);

      const warningCodes = new Set<string>(result.warnings.map((w) => w.code));
      for (const expectedCode of scenario.expectedWarningCodes) {
        expect(warningCodes.has(expectedCode), `${scenario.name}: missing ${expectedCode}`).toBe(true);
      }

      const plan = buildFilingPlan(input, result);
      expect(plan.paperPacket.supported, scenario.name).toBe(false);

      const packet = await generateValidatedFilingPacket(result, { input, strict: true });
      expect(packet.pdf.byteLength, scenario.name).toBeGreaterThan(0);
      expect(packet.attachedForms, scenario.name).toEqual([]);
      expect(
        packet.stateExports.map((entry) => entry.code),
        scenario.name,
      ).toEqual(scenario.expectedStates);
      for (const entry of packet.stateExports) {
        expect(entry.tier, `${scenario.name} ${entry.code}`).toBe("worksheet");
        expect(entry.fallback, `${scenario.name} ${entry.code}`).toBe(true);
        expect(entry.templateKeys, `${scenario.name} ${entry.code}`).toEqual([]);
      }

      const statePlans = planStatePdfExports(input, result);
      expect(
        statePlans.map((p) => p.code),
        scenario.name,
      ).toEqual(scenario.expectedStates);

      for (const statePlan of statePlans) {
        const doc = await PDFDocument.create();
        const notice = buildStateFallbackNotice(statePlan, statePlan.tier === "official", []);
        await appendStateWorksheetPages(doc, result, statePlan, notice, input);
        const bytes = await doc.save();
        expect(bytes.byteLength, `${scenario.name} ${statePlan.code}`).toBeGreaterThan(0);
        expect(doc.getPageCount(), `${scenario.name} ${statePlan.code}`).toBeGreaterThanOrEqual(1);
      }
    }
  });
});
