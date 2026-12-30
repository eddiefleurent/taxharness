import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { type PreparedPdfTemplate, prepareTemplateDocument } from "../../src/export/pdf/pdf-merge.js";
import { mapKsK40FieldsPyNr } from "../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import {
  fillStatePlanSpecs,
  findMissingStateAcroFormWarnings,
  loadStateTemplatesForReturn,
  planStatePdfExports,
  reconcileStateReadback,
} from "../../src/export/states/state-acroform-registry.js";
import { KS_K40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FilingStateCode, statePdfExportTier, statePdfFormLabel } from "../../src/tax/states/client.js";
import { SeededRng } from "../helpers/property-harness.js";

const STATES_DIR = resolve(process.cwd(), "assets/forms/2025/states");
const PYNR_TEMPLATE_KEYS = ["mo_nri", "al_40nr", "la_it540b", "ok_511nr", "ia_126", "ks_s_partb"] as const;
const HAVE_PDFS = PYNR_TEMPLATE_KEYS.every((key) => existsSync(resolve(STATES_DIR, `${key}.pdf`)));

const templateCache = new Map<string, Uint8Array | undefined>();
const loadRealStatePdf = async (key: string): Promise<Uint8Array | undefined> => {
  if (!templateCache.has(key)) {
    const path = resolve(STATES_DIR, `${key}.pdf`);
    templateCache.set(key, existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined);
  }
  return templateCache.get(key);
};

const preparedCache = new Map<string, Promise<PreparedPdfTemplate>>();
const getPreparedTemplate = (key: string, bytes: Uint8Array): Promise<PreparedPdfTemplate> => {
  let cached = preparedCache.get(key);
  if (!cached) {
    cached = prepareTemplateDocument(bytes, undefined, 2025);
    preparedCache.set(key, cached);
  }
  return cached;
};

function makePyNrInput(
  state: FilingStateCode,
  residency: "part_year" | "nonresident",
  filingStatus: FilingStatus,
  wagesCents: number,
  sourceRatio: number,
  withholdingCents: number,
  estimatedCents: number,
): TaxReturnInputDraft {
  const stateSourceIncomeCents = Math.round(wagesCents * sourceRatio);
  return {
    taxYear: 2025,
    filingStatus,
    state,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.15),
        state,
        box16StateWagesCents: stateSourceIncomeCents,
        box17StateWithheldCents: withholdingCents,
      },
    ],
    ...(estimatedCents > 0 ? { stateEstimatedPaymentsCents: { [state]: estimatedCents } } : {}),
    partYearStates: [
      {
        state,
        residency,
        ...(residency === "part_year" ? { startDate: "2025-01-01", endDate: "2025-07-15" } : {}),
        stateSourceIncomeCents,
      },
    ],
  };
}

describe("MO, AL, LA, OK, IA, and KS PY/NR official AcroForm onboarding", () => {
  const pyNrCases: ReadonlyArray<{
    state: FilingStateCode;
    partYearKeys: readonly string[];
    nonresidentKeys: readonly string[];
    partYearLabel: string;
    nonresidentLabel: string;
  }> = [
    {
      state: "MO",
      partYearKeys: ["mo_1040", "mo_nri"],
      nonresidentKeys: ["mo_1040", "mo_nri"],
      partYearLabel: "MO-1040 + MO-NRI",
      nonresidentLabel: "MO-1040 + MO-NRI",
    },
    {
      state: "AL",
      partYearKeys: ["al_40"],
      nonresidentKeys: ["al_40nr"],
      partYearLabel: "Form 40 (Part-Year)",
      nonresidentLabel: "Form 40NR",
    },
    { state: "LA", partYearKeys: ["la_it540b"], nonresidentKeys: ["la_it540b"], partYearLabel: "IT-540B", nonresidentLabel: "IT-540B" },
    {
      state: "OK",
      partYearKeys: ["ok_511nr"],
      nonresidentKeys: ["ok_511nr"],
      partYearLabel: "Form 511-NR",
      nonresidentLabel: "Form 511-NR",
    },
    {
      state: "IA",
      partYearKeys: ["ia_1040", "ia_126"],
      nonresidentKeys: ["ia_1040", "ia_126"],
      partYearLabel: "IA 1040 + IA 126",
      nonresidentLabel: "IA 1040 + IA 126",
    },
    {
      state: "KS",
      partYearKeys: ["ks_k40", "ks_s_partb"],
      nonresidentKeys: ["ks_k40", "ks_s_partb"],
      partYearLabel: "K-40 + Schedule S Part B",
      nonresidentLabel: "K-40 + Schedule S Part B",
    },
  ];

  it("classifies MO, AL, LA, OK, IA, and KS as official tier for both part-year and nonresident", () => {
    for (const entry of pyNrCases) {
      expect(statePdfExportTier(entry.state, "part_year")).toBe("official");
      expect(statePdfExportTier(entry.state, "nonresident")).toBe("official");
      expect(statePdfFormLabel(entry.state, "part_year")).toBe(entry.partYearLabel);
      expect(statePdfFormLabel(entry.state, "nonresident")).toBe(entry.nonresidentLabel);

      for (const residency of ["part_year", "nonresident"] as const) {
        const input = makePyNrInput(entry.state, residency, "single", 9_000_000, 0.55, 250_000, 50_000);
        const result = calculateReturn(input);
        const plans = planStatePdfExports(input, result);
        expect(plans).toHaveLength(1);
        expect(plans[0]?.tier).toBe("official");
        expect(plans[0]?.acroformUnavailableReason).toBeUndefined();
        expect(plans[0]?.specs.map((s) => s.key)).toEqual(residency === "part_year" ? entry.partYearKeys : entry.nonresidentKeys);
      }
    }
  });

  for (const [stateIdx, entry] of pyNrCases.entries()) {
    const rng = new SeededRng(20250901 + stateIdx * 101);
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    for (const residency of ["part_year", "nonresident"] as const) {
      const inputs = [0, 1, 2].map((trial) => {
        const status = statuses[(trial + (residency === "nonresident" ? 1 : 0)) % statuses.length] ?? "single";
        const wagesCents = Math.round((45_000 + rng.next() * 180_000) * 100);
        const ratio = 0.25 + rng.next() * 0.6;
        const withholdingCents = Math.round(wagesCents * ratio * (0.01 + rng.next() * 0.06));
        const estimatedCents = trial === 0 ? 120_000 : 0;
        return makePyNrInput(entry.state, residency, status, wagesCents, ratio, withholdingCents, estimatedCents);
      });
      it.skipIf(!HAVE_PDFS)(
        `fills and reconciles real 2025 ${entry.state} ${residency} PDFs across randomized filing statuses and incomes`,
        async () => {
          for (const [trial, input] of inputs.entries()) {
            const result = calculateReturn(input);
            const plans = planStatePdfExports(input, result);
            expect(plans).toHaveLength(1);
            const plan = plans[0];
            if (!plan) throw new Error(`Missing plan for ${entry.state}`);
            const templates = await loadStateTemplatesForReturn(input, result, loadRealStatePdf);
            if (trial === 0) {
              const filled = await fillStatePlanSpecs(plan, input, result, templates, { includeForms: true, flatten: false, strict: true });
              expect(filled.unmappedFields).toEqual([]);
              for (const specEntry of filled.entries) {
                expect(specEntry.savedBytes?.byteLength ?? 0).toBeGreaterThan(0);
                if (!specEntry.savedBytes) continue;
                const reloaded = await PDFDocument.load(specEntry.savedBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
                expect(reloaded.getPageCount()).toBeGreaterThan(0);
              }
              continue;
            }
            const activeSpecs = plan.specs.filter((spec) => !spec.optionalSchedule || Boolean(templates[spec.key]));
            for (const spec of activeSpecs) {
              const bytes = templates[spec.key];
              if (!bytes) throw new Error(`Missing state template for ${spec.key}`);
              const session = await getPreparedTemplate(spec.key, bytes);
              const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
              const filled = session.fillSheet(spec.label, values, { strict: true });
              expect(findMissingStateAcroFormWarnings(filled.warnings)).toEqual([]);
              reconcileStateReadback(spec, filled.readback, input, plan.stateReturn, result, plan.residency);
            }
          }
        },
        60_000,
      );
    }
  }

  it("zeroes resident-only CDCC, EITC, and refundable EITC on KS PY/NR K-40 maps across part-year and nonresident returns", () => {
    const rng = new SeededRng(20250999);
    const cases: ReadonlyArray<{ residency: "part_year" | "nonresident"; wagesCents: number; ratio: number }> = [
      { residency: "part_year", wagesCents: 3_000_000, ratio: 0.5 },
      { residency: "nonresident", wagesCents: 3_000_000, ratio: 0 },
      { residency: "nonresident", wagesCents: 3_000_000, ratio: 0.4 },
      ...Array.from({ length: 12 }, (_, idx) => ({
        residency: idx % 2 === 0 ? ("part_year" as const) : ("nonresident" as const),
        wagesCents: Math.round((25_000 + rng.next() * 18_000) * 100),
        ratio: idx === 1 ? 0 : 0.1 + rng.next() * 0.8,
      })),
    ];

    for (const { residency, wagesCents, ratio } of cases) {
      const input = TaxReturnInputSchema.parse(makeKsPyNrCreditInput(residency, wagesCents, ratio));
      const result = calculateReturn(input);
      const s = result.stateReturns?.[0] ?? result.state;
      if (!s) throw new Error("Missing KS state return result");
      expect(result.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
      expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      expect(s.refundableCreditsCents ?? 0).toBe(0);
      if (ratio === 0) expect(s.totalTaxCents).toBe(0);

      const mapped = mapKsK40FieldsPyNr(input, s, result, input.partYearStates?.[0]);
      const expectedTax = String(Math.round(s.totalTaxCents / 100));
      expect(mapped.text[KS_K40_FIELDS.cdccCredit]).toBe("0");
      expect(mapped.text[KS_K40_FIELDS.eitc]).toBe("0");
      expect(mapped.text[KS_K40_FIELDS.eitcRefundable]).toBe("0");
      expect(mapped.text[KS_K40_FIELDS.totalIncomeTax]).toBe(expectedTax);
      expect(mapped.text[KS_K40_FIELDS.subtotal]).toBe(expectedTax);
      expect(mapped.text[KS_K40_FIELDS.totalTaxBalance]).toBe(expectedTax);
      expect(
        Number(mapped.text[KS_K40_FIELDS.totalIncomeTax] ?? "0") -
          Number(mapped.text[KS_K40_FIELDS.otherStateCredit] ?? "0") -
          Number(mapped.text[KS_K40_FIELDS.cdccCredit] ?? "0"),
      ).toBe(Number(mapped.text[KS_K40_FIELDS.subtotal] ?? "0"));
      expect(Math.max(0, Number(mapped.text[KS_K40_FIELDS.subtotal] ?? "0") - Number(mapped.text[KS_K40_FIELDS.eitc] ?? "0"))).toBe(
        Number(mapped.text[KS_K40_FIELDS.totalTaxBalance] ?? "0"),
      );
    }
  });

  it.skipIf(!HAVE_PDFS)(
    "prints 0 for resident-only CDCC, EITC, and refundable EITC on filled 2025 KS PY/NR ks_k40.pdf",
    async () => {
      for (const [residency, ratio] of [
        ["part_year", 0.5],
        ["nonresident", 0],
      ] as const) {
        const input = TaxReturnInputSchema.parse(makeKsPyNrCreditInput(residency, 3_000_000, ratio));
        const result = calculateReturn(input);
        const s = result.stateReturns?.[0] ?? result.state;
        if (!s) throw new Error("Missing KS state return result");
        const plan = planStatePdfExports(input, result)[0];
        if (!plan) throw new Error("Missing KS export plan");
        const templates = await loadStateTemplatesForReturn(input, result, loadRealStatePdf);
        const filled = await fillStatePlanSpecs(plan, input, result, templates, { includeForms: true, flatten: false, strict: true });
        expect(filled.unmappedFields).toEqual([]);
        const k40Entry = filled.entries.find((e) => e.key === "ks_k40");
        if (!k40Entry?.savedBytes) throw new Error("Missing filled ks_k40 PDF bytes");
        const reloaded = await PDFDocument.load(k40Entry.savedBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
        const values: Record<string, string> = {};
        for (const field of reloaded.getForm().getFields()) {
          if (field instanceof PDFTextField) values[field.getName()] = field.getText() ?? "";
        }
        const expectedTax = String(Math.round(s.totalTaxCents / 100));
        expect(values[KS_K40_FIELDS.cdccCredit]).toBe("0");
        expect(values[KS_K40_FIELDS.eitc]).toBe("0");
        expect(values[KS_K40_FIELDS.eitcRefundable]).toBe("0");
        expect(values[KS_K40_FIELDS.subtotal]).toBe(expectedTax);
        expect(values[KS_K40_FIELDS.totalTaxBalance]).toBe(expectedTax);
      }
    },
    30_000,
  );
});

function makeKsPyNrCreditInput(
  residency: "part_year" | "nonresident",
  wagesCents: number,
  apportionmentRatio: number,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "hoh",
    state: "KS",
    roundingMode: "wholeDollar",
    primaryAge: 40,
    primaryClaimable: false,
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [{ qualifyingChildUnder17: true, age: 8 }] },
    dependentCareExpensesCents: 300_000,
    earnedIncomeCredit: { qualifyingChildrenCount: 1 },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 200_000,
        state: "KS",
        box16StateWagesCents: Math.round(wagesCents * apportionmentRatio),
        box17StateWithheldCents: 50_000,
      },
    ],
    partYearStates: [
      {
        state: "KS",
        residency,
        ...(residency === "part_year" ? { startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181 } : {}),
        apportionmentRatio,
      },
    ],
  };
}
