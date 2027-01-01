import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillStatePlanSpecs, planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { STATE_IDENTITY_TAGS_OH_WI } from "../../src/mcp/filer/state-tags-oh-wi.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const templates = {
  oh_it1040: {
    file: "assets/forms/2026/states/oh_it1040.pdf",
    url: "https://forms.tax.ohio.gov/forms/ohio_individual/individual/2026/1040-bundle-fi.pdf",
    sha256: "65e0b6e0f633b266989beb618c14470284311e3f4ad6e386bf3c59e3dcdafd0e",
    fields: 590,
  },
  oh_itnrc: {
    file: "assets/forms/2026/states/oh_itnrc.pdf",
    url: "https://forms.tax.ohio.gov/forms/ohio_individual/individual/2026/itnrc-fi.pdf",
    sha256: "0e1e0ac26495d4faa2c3222575e7e4ff93c390166e23a3d3ca951080ea219beb",
    fields: 195,
  },
};

function ohio(nonresident: boolean, treasury = 0, muni = 0, extra: Partial<TaxReturnInputDraft> = {}) {
  const input: TaxReturnInputDraft = {
    taxYear: 2026,
    state: "OH",
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic",
        state: "OH",
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 0,
        box16StateWagesCents: nonresident ? 5_000_000 : 10_000_000,
        box17StateWithheldCents: 200_000,
      },
    ],
    form1099Ints: [
      {
        id: "i",
        payer: "Synthetic",
        box1InterestCents: 0,
        box3UsTreasuryInterestCents: treasury * 100,
        box8TaxExemptInterestCents: muni * 100,
        bondIssuerState: "NY",
      },
    ],
    partYearStates: nonresident ? [{ state: "OH", residency: "nonresident", apportionmentRatio: 0.5 }] : undefined,
    ...extra,
  };
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  const plan = planStatePdfExports(input, result).find((entry) => entry.code === "OH");
  const spec = plan?.specs[0];
  if (!plan || !spec) throw new Error("Missing Ohio plan");
  const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
  reconcileStateReadback(spec, values, input, plan.stateReturn, result, plan.residency);
  return { input, result, plan, spec, values };
}

describe("2026 Ohio IT 1040 and IT NRC", () => {
  it("reports out-of-state municipal interest and Treasury interest on the printed adjustment lines", () => {
    runProperty({
      name: "OH_2026_ADJUSTMENTS",
      runs: 25,
      baseSeed: 202604,
      generate: (rng) => ({ treasury: rng.int(1, 9000), muni: rng.int(1, 5000) }),
      check: ({ treasury, muni }) => {
        const { values } = ohio(false, treasury, muni);
        expect(values.text).toMatchObject({
          SchedA_L1: String(muni),
          SchedA_L13: String(muni),
          L2A: String(muni),
          SchedA_L29: String(treasury),
          SchedA_L50: String(treasury),
          L2B: String(treasury),
          L3: String(100000 + muni),
        });
      },
    });
  });

  it("transfers the 50% non-Ohio share to credit line 37 and rejects a corrupted credit", () => {
    const { input, result, plan, spec, values } = ohio(true);
    expect(values.text).toMatchObject({ SchedC_L36: "2313", SchedC_L37: "1157", SchedC_L39: "1157", L9: "1157" });
    expect(values.text.SchedC_L38).toBeUndefined();
    values.text.SchedC_L37 = "0";
    expect(() => reconcileStateReadback(spec, values, input, plan.stateReturn, result, plan.residency)).toThrow(/line_mismatch/);
  });

  it("separates joint filing, resident and total credits on the renumbered schedule", () => {
    const { values } = ohio(false, 0, 0, {
      filingStatus: "mfj",
      w2s: [
        { id: "p", owner: "primary", employer: "Synthetic A", state: "OH", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 },
        {
          id: "s",
          owner: "spouse",
          employer: "Synthetic B",
          state: "CA",
          box1WagesCents: 5_000_000,
          box16StateWagesCents: 5_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        {
          state: "CA",
          residency: "nonresident",
          stateSourceIncomeCents: 5_000_000,
          doubleTaxedIncomeCents: 5_000_000,
          actualOtherStateTaxPaidCents: 60_000,
        },
      ],
    });
    expect(values.text).toMatchObject({
      SchedC_L12_JFC: "5",
      SchedC_L10: "1986",
      SchedC_L11: "99",
      SchedC_L35: "99",
      SchedC_L38: "600",
      SchedC_L39: "699",
      L9: "699",
    });
    expect(values.text.SchedC_L37).toBeUndefined();
    expect(values.warnings.some((message) => message.includes("Lines 38-39"))).toBe(true);
  });

  for (const key of ["oh_it1040", "oh_itnrc"] as const) {
    const template = templates[key];
    it.skipIf(!existsSync(template.file))(`verifies the official fields and identity tags for ${key}`, async () => {
      const bytes = readFileSync(template.file);
      expect(createHash("sha256").update(bytes).digest("hex"), template.url).toBe(template.sha256);
      const form = (await PDFDocument.load(bytes)).getForm();
      expect(form.getFields()).toHaveLength(template.fields);
      for (const tag of Object.keys(STATE_IDENTITY_TAGS_OH_WI[key] ?? {})) expect(form.getTextField(tag).getName()).toBe(tag);
    });
  }

  it.skipIf(!Object.values(templates).every(({ file }) => existsSync(file)))(
    "round trips both returns through strict PDF export",
    async () => {
      const { input, result, plan } = ohio(true);
      const filled = await fillStatePlanSpecs(
        plan,
        input,
        result,
        { oh_it1040: readFileSync(templates.oh_it1040.file), oh_itnrc: readFileSync(templates.oh_itnrc.file) },
        { includeForms: true, flatten: false, strict: true },
      );
      expect(filled.unmappedFields).toEqual([]);
      expect(filled.entries.map((entry) => entry.key)).toEqual(["oh_it1040", "oh_itnrc"]);
      for (const entry of filled.entries) {
        expect(entry.diagnostics).toEqual([]);
        if (!entry.savedBytes) throw new Error("Missing Ohio PDF");
        const form = (await PDFDocument.load(entry.savedBytes)).getForm();
        if (entry.key === "oh_it1040") {
          expect(form.getTextField("SchedC_L37").getText()).toBe("1157");
          expect(form.getTextField("L26").getText()).toBe("844");
        } else {
          expect(form.getTextField("17b").getText()).toBe("50000");
          expect(form.getTextField("19").getText()).toBe(".5000");
          expect(form.getTextField("20").getText()).toBe("1157");
        }
      }
    },
  );
});
