import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { CA_540_LINE_FIELDS } from "../../src/export/states/ca540-line-map.js";
import {
  fillStatePlanSpecs,
  type OfficialStateTemplates,
  planStatePdfExports,
  reconcileStateReadback,
} from "../../src/export/states/state-acroform-registry.js";
import { CA_540_FIELDS } from "../../src/export/states/state-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ptetRuleFor } from "../../src/tax/states/ptet-rules.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const STATE_FORMS_DIR = resolve(process.cwd(), "assets/forms/2025/states");

const PTET_ACROFORM_STATES: readonly FilingStateCode[] = [
  "AL",
  "AR",
  "AZ",
  "CA",
  "CO",
  "GA",
  "HI",
  "IA",
  "ID",
  "IL",
  "IN",
  "KS",
  "KY",
  "LA",
  "MA",
  "MD",
  "MI",
  "MN",
  "MO",
  "MS",
  "MT",
  "NC",
  "NE",
  "NJ",
  "NY",
  "OH",
  "OK",
  "OR",
  "RI",
  "UT",
  "VA",
  "WI",
];

function ptetDraft(state: FilingStateCode, overrides: Partial<TaxReturnInputDraft> = {}, creditCents = 500_000): TaxReturnInputDraft {
  const rule = ptetRuleFor(state);
  const isExclusion = rule?.addbackTreatment === "exclusion";
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state,
        box1WagesCents: 15_000_000,
        box2FedWithheldCents: 2_500_000,
        box17StateWithheldCents: 400_000,
      },
    ],
    k1s: [
      {
        entityName: "Alpha Partners LLC",
        entityType: "P",
        nonpassiveIncomeCents: 10_000_000,
        ptetElections: [
          {
            state,
            entityPtetPaidCents: isExclusion ? 500_000 : creditCents,
            ownerCreditCents: isExclusion ? 0 : creditCents,
            ...(isExclusion ? { excludedPassThroughIncomeCents: 5_000_000 } : {}),
          },
        ],
      },
    ],
    ...overrides,
  });
}

function loadTemplates(keys: readonly (keyof OfficialStateTemplates)[]): OfficialStateTemplates {
  const templates: OfficialStateTemplates = {};
  for (const key of keys) {
    const filePath = resolve(STATE_FORMS_DIR, `${key}.pdf`);
    if (!existsSync(filePath)) throw new Error(`Missing 2025 PDF template: ${filePath}`);
    templates[key] = readFileSync(filePath);
  }
  return templates;
}

async function exportStateStrict(code: FilingStateCode, draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === code);
  if (!plan || plan.specs.length === 0) throw new Error(`Missing official plan for ${code}`);
  const templates = loadTemplates(plan.specs.map((s) => s.key));
  const filled = await fillStatePlanSpecs(plan, draft, result, templates, { includeForms: true, flatten: false, strict: true });
  return { result, plan, filled };
}

describe("PTET AcroForm state mapping and strict reconciliation", () => {
  test.each(PTET_ACROFORM_STATES)(
    "exports %s with PTET election passing strict reconciliation",
    async (state) => {
      const draft = ptetDraft(state);
      const { result, filled } = await exportStateStrict(state, draft);
      expect(result.state.status).toBe("calculated");
      expect(filled.entries.length).toBeGreaterThan(0);
      expect(filled.unmappedFields).toEqual([]);
    },
    30_000,
  );

  test("maps California Form 540 nonrefundable PTET credit (code 242) and matches engine balance due", async () => {
    const draft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [],
      k1s: [
        {
          entityName: "Golden State Partners",
          entityType: "P",
          nonpassiveIncomeCents: 20_000_000,
          ptetElections: [{ state: "CA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 1_000_000 }],
        },
      ],
    });
    const { result, filled } = await exportStateStrict("CA", draft);
    const readback = filled.entries[0]?.readback;
    expect(readback?.text[CA_540_LINE_FIELDS.line43CreditCode]).toBe("242");
    expect(readback?.text[CA_540_LINE_FIELDS.line43CreditName]).toBe("Pass-Through Entity");
    expect(readback?.text[CA_540_LINE_FIELDS.line43CreditAmount]).toBe("10000");
    expect(readback?.text[CA_540_LINE_FIELDS.totalCredits]).toBe("10000");
    const expectedDueDollars = String(Math.round(result.state.amountOwedCents / 100));
    expect(readback?.text[CA_540_FIELDS.amountOwed]).toBe(expectedDueDollars);
    expect(result.state.ptetCreditAppliedCents).toBe(1_000_000);
  }, 30_000);

  test.each(["IA", "ID", "OR", "UT"] as const)(
    "exports %s with PTET without throwing ExportReconciliationError",
    async (state) => {
      const draft = ptetDraft(state);
      const { filled } = await exportStateStrict(state, draft);
      expect(filled.entries.length).toBeGreaterThan(0);
      expect(filled.unmappedFields).toEqual([]);
    },
    30_000,
  );

  test("handles out-of-state PTET add-back (PTET-OOS-ADD) strictly for NY with OSTC and CA all_out_of_state", async () => {
    const nyDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NY",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "NY",
          box1WagesCents: 20_000_000,
          box2FedWithheldCents: 3_000_000,
          box17StateWithheldCents: 800_000,
        },
      ],
      k1s: [
        {
          entityName: "Garden State LLC",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [{ state: "NJ", entityPtetPaidCents: 500_000, ownerCreditCents: 500_000 }],
        },
      ],
      partYearStates: [
        { state: "NY", residency: "full_year", otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }] },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const nyExport = await exportStateStrict("NY", nyDraft);
    expect(nyExport.plan.stateReturn.lines.find((l) => l.line === "PTET-OOS-ADD")?.amountCents).toBe(500_000);
    expect(nyExport.filled.unmappedFields).toEqual([]);

    const caDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "CA",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 2_000_000,
          box17StateWithheldCents: 500_000,
        },
      ],
      k1s: [
        {
          entityName: "Out of State LLC",
          entityType: "P",
          nonpassiveIncomeCents: 5_000_000,
          ptetElections: [{ state: "NJ", entityPtetPaidCents: 300_000, ownerCreditCents: 300_000 }],
        },
      ],
    });
    const caExport = await exportStateStrict("CA", caDraft);
    expect(caExport.result.state.lines.find((l) => l.line === "PTET-OOS-ADD")?.amountCents).toBe(300_000);
    expect(caExport.filled.unmappedFields).toEqual([]);
  }, 30_000);

  test.each(["CA", "AZ", "UT", "MO"] as const)(
    "handles nonrefundable PTET credit carryforward (PTET-CF) strictly for %s",
    async (state) => {
      const draft = ptetDraft(
        state,
        {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              state,
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
              box17StateWithheldCents: 100_000,
            },
          ],
        },
        3_000_000,
      );
      const { result, filled } = await exportStateStrict(state, draft);
      expect(result.state.ptetCreditCarryforwardCents ?? 0).toBeGreaterThan(0);
      expect(filled.entries[0]?.warnings.some((w) => w.includes("PTET_CARRYFORWARD"))).toBe(true);
      expect(filled.unmappedFields).toEqual([]);
    },
    30_000,
  );

  test("caps nonrefundable no-carryforward PTET credit strictly for HI", async () => {
    const draft = ptetDraft(
      "HI",
      {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme",
            state: "HI",
            box1WagesCents: 5_000_000,
            box2FedWithheldCents: 500_000,
            box17StateWithheldCents: 100_000,
          },
        ],
      },
      3_000_000,
    );
    const { result, filled } = await exportStateStrict("HI", draft);
    expect(result.state.ptetCreditAppliedCents ?? 0).toBeGreaterThan(0);
    expect(result.state.ptetCreditCarryforwardCents ?? 0).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
    expect(filled.unmappedFields).toEqual([]);
  }, 30_000);

  it("throws ExportReconciliationError with arithmetic_mismatch when a credit omission breaks return arithmetic", () => {
    const draft = ptetDraft("CA", { w2s: [] }, 1_000_000);
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "CA");
    const spec = plan?.specs[0];
    expect(spec?.key).toBe("ca_540");
    if (!plan || !spec) return;
    const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    const tamperedText = { ...mapped.text, [CA_540_FIELDS.totalTax]: "99999" };
    let caught: unknown;
    try {
      reconcileStateReadback(
        spec,
        { text: tamperedText, checkboxes: mapped.checkboxes, radios: mapped.radios ?? {}, warnings: mapped.warnings },
        draft,
        plan.stateReturn,
        result,
        plan.residency,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExportReconciliationError);
    if (caught instanceof ExportReconciliationError) {
      expect(caught.issues.some((i) => i.code === "arithmetic_mismatch")).toBe(true);
    }
  });
});
