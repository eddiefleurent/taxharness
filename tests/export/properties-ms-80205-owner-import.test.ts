import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { MS_80205_CHECKBOXES, MS_80205_FIELDS } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function intField(text: Record<string, string>, field: string): number {
  const raw = text[field];
  if (raw === undefined) throw new Error(`Missing field ${field}`);
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) throw new Error(`Non-numeric field ${field}: ${raw}`);
  return parsed;
}

function planAndMapMs80205(draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === "MS");
  const spec = plan?.specs.find((s) => s.key === "ms_80205");
  if (!plan || !spec) throw new Error("Expected ms_80205 plan and spec");
  const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
  return { result, plan, spec, mapped };
}

describe("MS Form 80-205 owner-tagged interest attribution and filed-packet import", () => {
  it("property: attributes owner-tagged part-year MS taxable interest to the owning spouse column and refuses to guess joint interest", () => {
    runProperty({
      name: "MS Form 80-205 owner-tagged interest attribution",
      runs: 25,
      baseSeed: 0x8020_5b2c,
      generate: (rng) => ({
        taxYear: ([2025, 2026] as const)[rng.int(0, 1)] ?? 2025,
        primaryWagesDollars: rng.int(45_000, 80_000),
        spouseWagesDollars: rng.int(20_000, 40_000),
        spouseInterestDollars: rng.int(1_000, 10_000),
      }),
      check: ({ taxYear, primaryWagesDollars, spouseWagesDollars, spouseInterestDollars }) => {
        const primaryCents = primaryWagesDollars * 100;
        const spouseWagesCents = spouseWagesDollars * 100;
        const spouseIntCents = spouseInterestDollars * 100;
        const msTotalCents = primaryCents + spouseWagesCents + spouseIntCents;
        const draft: TaxReturnInputDraft = {
          state: "TN",
          taxYear,
          filingStatus: "mfj",
          roundingMode: "cents",
          w2s: [
            {
              id: "w-p",
              owner: "primary",
              employer: "MS Primary",
              state: "MS",
              box1WagesCents: primaryCents,
              box16StateWagesCents: primaryCents,
              box2FedWithheldCents: 0,
            },
            {
              id: "w-s",
              owner: "spouse",
              employer: "MS Spouse",
              state: "MS",
              box1WagesCents: spouseWagesCents,
              box16StateWagesCents: spouseWagesCents,
              box2FedWithheldCents: 0,
            },
          ],
          form1099Ints: [{ id: "int-s", payer: "MS Bank", owner: "spouse", box1InterestCents: spouseIntCents }],
          partYearStates: [
            { state: "TN", residency: "part_year", stateSourceIncomeCents: 0 },
            {
              state: "MS",
              residency: "part_year",
              startDate: `${taxYear}-01-01`,
              endDate: `${taxYear}-06-30`,
              stateSourceIncomeCents: msTotalCents,
            },
          ],
        };
        const { result, plan, spec, mapped } = planAndMapMs80205(draft);
        expect(intField(mapped.text, MS_80205_FIELDS.msAgiTaxpayer16A)).toBe(primaryWagesDollars);
        expect(intField(mapped.text, MS_80205_FIELDS.msAgiSpouse16B)).toBe(spouseWagesDollars + spouseInterestDollars);
        expect(intField(mapped.text, MS_80205_FIELDS.splitMsAgiTaxpayer68A)).toBe(primaryWagesDollars);
        expect(intField(mapped.text, MS_80205_FIELDS.splitMsAgiSpouse68B)).toBe(spouseWagesDollars + spouseInterestDollars);
        reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency);
      },
    });

    const jointIntDraft: TaxReturnInputDraft = {
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        {
          id: "w-p",
          owner: "primary",
          employer: "MS Primary",
          state: "MS",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
        {
          id: "w-s",
          owner: "spouse",
          employer: "MS Spouse",
          state: "MS",
          box1WagesCents: 4_000_000,
          box16StateWagesCents: 4_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      form1099Ints: [{ id: "int-j", payer: "Joint Bank", owner: "joint", box1InterestCents: 500_000 }],
      partYearStates: [
        { state: "TN", residency: "part_year", stateSourceIncomeCents: 0 },
        { state: "MS", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 10_500_000 },
      ],
    };
    const jointMapped = planAndMapMs80205(jointIntDraft);
    expect(intField(jointMapped.mapped.text, MS_80205_FIELDS.msAgiSpouse16B)).toBe(0);
    expect(jointMapped.mapped.warnings.some((warning) => warning.startsWith("MS_80205_MFJ_COLUMN_A_BUNDLED:"))).toBe(true);
    reconcileStateReadback(
      jointMapped.spec,
      jointMapped.mapped,
      jointIntDraft,
      jointMapped.plan.stateReturn,
      jointMapped.result,
      jointMapped.plan.residency,
    );
  });

  it("reads combined Line 19A + Line 19B taxable income when importing a filled joint MS Form 80-205", async () => {
    const draft: TaxReturnInputDraft = {
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        {
          id: "w-p",
          owner: "primary",
          employer: "MS Primary",
          state: "MS",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
        {
          id: "w-s",
          owner: "spouse",
          employer: "MS Spouse",
          state: "MS",
          box1WagesCents: 4_000_000,
          box16StateWagesCents: 4_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      partYearStates: [
        { state: "TN", residency: "full_year" },
        { state: "MS", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    };
    const { plan, mapped } = planAndMapMs80205(draft);
    expect(intField(mapped.text, MS_80205_FIELDS.taxableSpouse19B)).toBeGreaterThan(0);
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const form = doc.getForm();
    const checkboxSet = new Set(MS_80205_CHECKBOXES);
    for (const name of Object.values(MS_80205_FIELDS)) {
      if (checkboxSet.has(name)) {
        form.createCheckBox(name).addToPage(page, { x: 10, y: 10, width: 10, height: 10 });
      } else {
        const field = form.createTextField(name);
        if (mapped.text[name] !== undefined) field.setText(mapped.text[name]);
        field.addToPage(page, { x: 10, y: 10, width: 100, height: 12 });
      }
    }
    const extracted = await acroformToFiledPacket(await doc.save(), { taxYear: 2025 });
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    const taxableLine = extracted.packet.lines.find((row) => row.form === "State" && row.state === "MS" && row.line === "Taxable");
    expect(taxableLine?.amountCents).toBe(plan.stateReturn.taxableIncomeCents);
  });
});
