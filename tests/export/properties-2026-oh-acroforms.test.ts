import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { residentAmendment } from "../../src/export/amendments/state-amendment-resident-maps.js";
import { residencyFormSourcesForYear } from "../../src/export/states/acroform-packet-residency-sources.js";
import { fillStatePlanSpecs, planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { STATE_IDENTITY_TAGS_OH_WI } from "../../src/mcp/filer/state-tags-oh-wi.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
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

const mfjOtherStateExtra: Partial<TaxReturnInputDraft> = {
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
};

const lowWageEicExtra: Partial<TaxReturnInputDraft> = {
  w2s: [
    {
      id: "w",
      owner: "primary",
      employer: "Synthetic",
      state: "OH",
      box1WagesCents: 2_000_000,
      box2FedWithheldCents: 0,
      box17StateWithheldCents: 10_000,
    },
  ],
  earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
  federalDependentCredits: {
    primaryTin: "work_ssn",
    spouseTin: "work_ssn",
    specialSituations: false,
    dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, eicDetails: { birthYear: 2018 } }],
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
    const { values } = ohio(false, 0, 0, mfjOtherStateExtra);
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

  it("reports PTET addback and refundable credit on the 2026 schedule lines", () => {
    runProperty({
      name: "OH_2026_PTET",
      runs: 25,
      baseSeed: 202605,
      generate: (rng) => ({ ptet: rng.int(100, 4000), muni: rng.int(1, 2000) }),
      check: ({ ptet, muni }) => {
        const { values } = ohio(false, 0, muni, {
          k1s: [
            {
              entityName: "Synthetic LLC",
              entityType: "P",
              nonpassiveIncomeCents: 2_000_000,
              ptetElections: [{ state: "OH", entityPtetPaidCents: ptet * 100, ownerCreditCents: ptet * 100 }],
            },
          ],
        });
        expect(values.text).toMatchObject({
          SchedA_L2: String(ptet),
          SchedA_L13: String(ptet + muni),
          SchedC_L43: String(ptet),
          SchedC_L46: String(ptet),
          L16: String(ptet),
        });
        expect(values.text.SchedA_L12).toBeUndefined();
        expect(values.text.SchedC_L47).toBeUndefined();
      },
    });
  });

  it("maps 2026 Schedule of Adjustments deductions to the renumbered lines", () => {
    runProperty({
      name: "OH_2026_DEDUCTIONS",
      runs: 20,
      baseSeed: 202606,
      generate: (rng) => ({
        biz: rng.int(5000, 15000),
        refund: rng.int(500, 2000),
        ssa: rng.int(18000, 24000),
        treasury: rng.int(500, 2500),
        medical: rng.int(16000, 22000),
      }),
      check: ({ biz, refund, ssa, treasury, medical }) => {
        const { result, values } = ohio(false, treasury, 0, {
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "OH", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
          k1s: [{ entityName: "Synthetic S Corp", entityType: "S", nonpassiveIncomeCents: biz * 100 }],
          ohioScheduleEBusinessCents: biz * 100,
          form1099Gs: [{ id: "g", state: "OH", box2StateLocalRefundCents: refund * 100, box3RefundYear: 2025 }],
          priorYearItemizedDeductions: true,
          priorYearSaltPaidCents: 900_000,
          priorYearSaltCapCents: 4_000_000,
          priorYearItemizedExcessOverStandardCents: 1_000_000,
          ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: ssa * 100 }],
          scheduleA: { medicalExpensesCents: medical * 100 },
        });
        const expectedSs = Math.round((result.federal.socialSecurityTaxableCents ?? 0) / 100);
        const expectedRefund = Math.round((result.federal.taxableStateTaxRefundCents ?? 0) / 100);
        const expectedMedical = Math.max(0, Math.round((medical * 100 - Math.round(result.federal.agiCents * 0.075)) / 100));
        expect(expectedSs).toBeGreaterThan(0);
        expect(expectedRefund).toBeGreaterThan(0);
        expect(expectedMedical).toBeGreaterThan(0);
        const expectedTotal = biz + expectedRefund + expectedSs + treasury + expectedMedical;
        expect(values.text.SchedITBUS_L13).toBe(String(biz));
        expect(values.text.SchedA_L16).toBe(String(biz));
        expect(values.text.SchedA_L18).toBe(String(expectedRefund));
        expect(values.text.SchedA_L19).toBe(String(expectedSs));
        expect(values.text.SchedA_L29).toBe(String(treasury));
        expect(values.text.SchedA_L47).toBe(String(expectedMedical));
        expect(values.text.SchedA_L50).toBe(String(expectedTotal));
        expect(values.text.L2B).toBe(String(expectedTotal));
        expect(values.text.SchedA_L15).toBeUndefined();
        expect(values.text.SchedA_L26).toBeUndefined();
        expect(values.text.SchedA_L44).toBeUndefined();
      },
    });
  });

  it("maps 2026 exemption and earned income credits and rejects tampered resident and total credits", () => {
    const lowWage = ohio(false, 0, 0, lowWageEicExtra);
    const fedEic = lowWage.result.federal.earnedIncomeCreditCents ?? 0;
    expect(fedEic).toBeGreaterThan(0);
    const expectedOhEic = Math.round((fedEic * 0.3) / 100);
    expect(lowWage.values.text).toMatchObject({
      SchedC_L8: "40",
      SchedC_L9: "40",
      SchedC_L12: String(expectedOhEic),
      SchedC_L35: String(expectedOhEic),
    });
    expect(lowWage.values.text.SchedC_L13).toBeUndefined();

    const resident = ohio(false, 0, 0, mfjOtherStateExtra);
    const badResident = { ...resident.values, text: { ...resident.values.text, SchedC_L38: "0" } };
    expect(() =>
      reconcileStateReadback(
        resident.spec,
        badResident,
        resident.input,
        resident.plan.stateReturn,
        resident.result,
        resident.plan.residency,
      ),
    ).toThrow(/line_mismatch/);
    const badTotal = { ...resident.values, text: { ...resident.values.text, SchedC_L39: "0" } };
    expect(() =>
      reconcileStateReadback(resident.spec, badTotal, resident.input, resident.plan.stateReturn, resident.result, resident.plan.residency),
    ).toThrow(/line_mismatch/);
  });

  it("keeps legacy schedule field names and Lines 39-40 warning for 2025", () => {
    const legacy = ohio(false, 1000, 500, {
      ...mfjOtherStateExtra,
      taxYear: 2025,
      k1s: [
        {
          entityName: "Synthetic LLC",
          entityType: "P",
          nonpassiveIncomeCents: 1_000_000,
          ptetElections: [{ state: "OH", entityPtetPaidCents: 40_000, ownerCreditCents: 40_000 }],
        },
      ],
      ohioScheduleEBusinessCents: 1_000_000,
    });
    expect(legacy.values.text).toMatchObject({
      SchedA_L1: "500",
      SchedA_L2: "400",
      SchedA_L12: "900",
      SchedA_L13: "10000",
      SchedA_L26: "1000",
      SchedA_L47: "11000",
      SchedC_L12_JFC: "5",
      SchedC_L39: "600",
      SchedC_L43: "400",
      SchedC_L47: "400",
    });
    expect(legacy.values.text.SchedA_L50).toBeUndefined();
    expect(legacy.values.text.SchedC_L46).toBeUndefined();
    expect(legacy.values.warnings.some((message) => message.includes("Lines 39-40"))).toBe(true);
  });

  it("uses the 2026 OH IT 1040 SHA-256 and warning year for amended returns", () => {
    for (const taxYear of [2025, 2026] as const) {
      const beforeDraft: TaxReturnInputDraft = {
        taxYear,
        state: "OH",
        filingStatus: "single",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "OH", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
      };
      const afterDraft: TaxReturnInputDraft = {
        ...beforeDraft,
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "OH", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
      };
      const beforeParsed = TaxReturnInputSchema.parse(beforeDraft);
      const afterParsed = TaxReturnInputSchema.parse(afterDraft);
      const before = calculateReturn(beforeParsed);
      const after = calculateReturn(afterParsed);
      const report = calculateAmendment(
        afterParsed,
        {
          original: beforeParsed,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { OH: { paidCents: 0, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        calculateReturn,
      );
      const stateReport = report.states.find((item) => item.code === "OH");
      if (!stateReport) throw new Error("Missing OH amendment report");
      const entry = residentAmendment({
        code: "OH",
        input: afterParsed,
        beforeState: before.state,
        before,
        afterState: after.state,
        after,
        stateReport,
        report,
        amendInput: { isAmended: true, priorPaidCents: 0, priorOverpaymentCents: 0, explanation: "Added W-2 wages" },
      });
      if (!entry) throw new Error("Missing OH amendment entry");
      expect(entry.expectedTemplateSha256).toBe(
        taxYear === 2026 ? templates.oh_it1040.sha256 : "4e6432e23df3bf181a8e9d7ee5d5bb7e2e96a6a21dd65fa39c625fb8a7e2f57c",
      );
      expect(entry.values.warnings.some((message) => message.includes(`${taxYear} IT RE`))).toBe(true);
    }
  });

  it("imports standalone OH IT 1040 PDFs using year-specific schedule signatures", async () => {
    const range = (prefix: string, end: number) => Array.from({ length: end }, (_, index) => `${prefix}${index + 1}`);
    const mainFields = [
      ...["L1", "L2A", "L2B", "L3", "L4", "L5", "L6", "L7", "L8A", "L8B", "L8C", "L9", "L10"],
      ...["L13", "L14", "L15", "L16", "L17", "L19", "L20", "L22", "L23", "L26"],
      ...["SchedITBUS_L2", "SchedITBUS_L2_NEG", "SchedITBUS_L4", "SchedITBUS_L4_NEG", "SchedITBUS_L6", "SchedITBUS_L6_NEG"],
      ...range("SchedITBUS_L", 16).slice(9),
      "SchedC_L12_JFC",
    ];
    const fieldsForYear = (taxYear: 2025 | 2026) =>
      taxYear === 2026
        ? [...mainFields, ...range("SchedA_L", 50), ...range("SchedC_L", 46)]
        : [...mainFields, ...range("SchedA_L", 47), ...range("SchedC_L", 47)];
    const buildStandalone = async (taxYear: 2025 | 2026, fieldNames: readonly string[], values: Readonly<Record<string, string>>) => {
      const doc = await PDFDocument.create();
      doc.setTitle(`Ohio IT 1040 ${taxYear}`);
      const page = doc.addPage();
      const form = doc.getForm();
      for (const name of fieldNames) {
        const field = form.createTextField(name);
        field.addToPage(page, { x: 10, y: 10, width: 50, height: 12 });
        if (values[name] !== undefined) field.setText(values[name]);
      }
      return doc.save();
    };

    const res2026Sig = residencyFormSourcesForYear(2026).find((entry) => entry.key === "oh_it1040")?.signature ?? [];
    const res2025Sig = residencyFormSourcesForYear(2025).find((entry) => entry.key === "oh_it1040")?.signature ?? [];
    expect(res2026Sig).toContain("SchedC_L46");
    expect(res2026Sig).toContain("SchedA_L50");
    expect(res2026Sig).not.toContain("SchedC_L47");
    expect(res2025Sig).toContain("SchedC_L47");
    expect(res2025Sig).not.toContain("SchedC_L46");

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.integer({ min: 100, max: 4000 }),
        fc.integer({ min: 1, max: 2000 }),
        async (taxYear, ptet, muni) => {
          const { values } = ohio(false, 0, muni, {
            taxYear,
            k1s: [
              {
                entityName: "Synthetic LLC",
                entityType: "P",
                nonpassiveIncomeCents: 2_000_000,
                ptetElections: [{ state: "OH", entityPtetPaidCents: ptet * 100, ownerCreditCents: ptet * 100 }],
              },
            ],
          });
          const expectedFields = fieldsForYear(taxYear);
          const extracted = await acroformToFiledPacket(await buildStandalone(taxYear, expectedFields, values.text), { taxYear });
          expect(extracted.ok).toBe(true);
          if (!extracted.ok) return;
          const lineOf = (line: string) => extracted.packet.lines.find((row) => row.state === "OH" && row.line === line)?.amountCents;
          expect(lineOf("1")).toBe(Number(values.text.L1) * 100);
          expect(lineOf("5")).toBe(Number(values.text.L5) * 100);
          expect(lineOf("8c")).toBe(Number(values.text.L8C) * 100);

          const otherYear: 2025 | 2026 = taxYear === 2026 ? 2025 : 2026;
          const wrong = await acroformToFiledPacket(await buildStandalone(taxYear, fieldsForYear(otherYear), values.text), { taxYear });
          expect(wrong).toEqual({ ok: false, error: "no_recognized_fields" });
        },
      ),
      { numRuns: 8 },
    );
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
          const imported2026 = await acroformToFiledPacket(entry.savedBytes, { taxYear: 2026 });
          expect(imported2026.ok).toBe(true);
          expect(await acroformToFiledPacket(entry.savedBytes, { taxYear: 2025 })).toEqual({ ok: false, error: "no_recognized_fields" });
        } else {
          expect(form.getTextField("17b").getText()).toBe("50000");
          expect(form.getTextField("19").getText()).toBe(".5000");
          expect(form.getTextField("20").getText()).toBe("1157");
        }
      }

      const oh2026Bytes = readFileSync(templates.oh_it1040.file);
      const fillOh2026 = async (scenario: ReturnType<typeof ohio>) => {
        const res = await fillStatePlanSpecs(
          scenario.plan,
          scenario.input,
          scenario.result,
          { oh_it1040: oh2026Bytes },
          { includeForms: true, flatten: false, strict: true },
        );
        expect(res.unmappedFields).toEqual([]);
        expect(res.entries[0]?.diagnostics).toEqual([]);
        const bytes = res.entries[0]?.savedBytes;
        if (!bytes) throw new Error("Missing Ohio 2026 PDF");
        return (await PDFDocument.load(bytes)).getForm();
      };
      const rich = ohio(false, 1200, 500, {
        ...mfjOtherStateExtra,
        k1s: [
          {
            entityName: "Synthetic LLC",
            entityType: "P",
            nonpassiveIncomeCents: 1_000_000,
            ptetElections: [{ state: "OH", entityPtetPaidCents: 40_000, ownerCreditCents: 40_000 }],
          },
        ],
        ohioScheduleEBusinessCents: 1_000_000,
        form1099Gs: [{ id: "g", state: "OH", box2StateLocalRefundCents: 100_000, box3RefundYear: 2025 }],
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: 900_000,
        priorYearSaltCapCents: 4_000_000,
        priorYearItemizedExcessOverStandardCents: 1_000_000,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_000_000 }],
        scheduleA: { medicalExpensesCents: 2_000_000 },
      });
      const richForm = await fillOh2026(rich);
      const expectedSs = Math.round((rich.result.federal.socialSecurityTaxableCents ?? 0) / 100);
      const expectedRefund = Math.round((rich.result.federal.taxableStateTaxRefundCents ?? 0) / 100);
      const expectedMedical = Math.max(0, Math.round((2_000_000 - Math.round(rich.result.federal.agiCents * 0.075)) / 100));
      const expectedDed = 10_000 + expectedRefund + expectedSs + 1200 + expectedMedical;
      expect(richForm.getTextField("SchedA_L1").getText()).toBe("500");
      expect(richForm.getTextField("SchedA_L2").getText()).toBe("400");
      expect(richForm.getTextField("SchedA_L13").getText()).toBe("900");
      expect(richForm.getTextField("SchedA_L16").getText()).toBe("10000");
      expect(richForm.getTextField("SchedA_L18").getText()).toBe(String(expectedRefund));
      expect(richForm.getTextField("SchedA_L19").getText()).toBe(String(expectedSs));
      expect(richForm.getTextField("SchedA_L29").getText()).toBe("1200");
      expect(richForm.getTextField("SchedA_L47").getText()).toBe(String(expectedMedical));
      expect(richForm.getTextField("SchedA_L50").getText()).toBe(String(expectedDed));
      expect(richForm.getTextField("SchedC_L10").getText()).toBe("1707");
      expect(richForm.getTextField("SchedC_L11").getText()).toBe("85");
      expect(richForm.getTextField("SchedC_L35").getText()).toBe("85");
      expect(richForm.getTextField("SchedC_L36").getText()).toBe("1622");
      expect(richForm.getTextField("SchedC_L38").getText()).toBe("600");
      expect(richForm.getTextField("SchedC_L39").getText()).toBe("685");
      expect(richForm.getTextField("SchedC_L43").getText()).toBe("400");
      expect(richForm.getTextField("SchedC_L46").getText()).toBe("400");

      const eic = ohio(false, 0, 0, lowWageEicExtra);
      const eicForm = await fillOh2026(eic);
      const expectedOhEic = Math.round(((eic.result.federal.earnedIncomeCreditCents ?? 0) * 0.3) / 100);
      expect(eicForm.getTextField("SchedC_L8").getText()).toBe("40");
      expect(eicForm.getTextField("SchedC_L9").getText()).toBe("40");
      expect(eicForm.getTextField("SchedC_L12").getText()).toBe(String(expectedOhEic));
      expect(eicForm.getTextField("SchedC_L35").getText()).toBe(String(expectedOhEic));
    },
  );
});
