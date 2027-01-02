import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { loadFormManifest, manifestPathForYear } from "../../scripts/dev/form-manifest.js";
import { discoverSchedules2026 } from "../../scripts/verify/audit-pdf-visuals-2026-schedules.js";
import { caSchXFieldsForYear, planCaSchXEntry } from "../../src/export/amendments/state-amendment-ca-il-maps.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { applyFieldValuesToDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { caScheduleSFieldsForYear } from "../../src/export/states/ca-schedule-s-field-map.js";
import { NY_IT112R_FIELDS } from "../../src/export/states/ny-it112r-field-map.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { applyCreditScheduleFiler } from "../../src/mcp/packet/states.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";

type ScheduleKey = "ca_540_s" | "ny_it112r" | "ca_schx";
const pdfPath = (key: ScheduleKey) => `assets/forms/2026/states/${key}.pdf`;

async function loadSchedule(key: ScheduleKey) {
  const bytes = readFileSync(pdfPath(key));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  return PDFDocument.load(bytes);
}

function wage(state: "CA" | "NY" | "NJ", dollars: number, withheld = 0) {
  return {
    id: state,
    owner: "primary",
    employer: "Example",
    state,
    box1WagesCents: dollars * 100,
    box2FedWithheldCents: 0,
    box16StateWagesCents: dollars * 100,
    box17StateWithheldCents: withheld * 100,
  } as const;
}

for (const [state, other, key] of [
  ["CA", "NY", "ca_540_s"],
  ["NY", "NJ", "ny_it112r"],
] as const) {
  it.skipIf(!existsSync(pdfPath(key)))(`fills, saves and reconciles TY2026 ${key} when a resident has interstate wages`, async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 65_000, max: 110_000 }), async (outsideWages) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          state,
          w2s: [wage(state, 100_000), wage(other, outsideWages)],
          partYearStates: [
            { state, residency: "full_year" },
            {
              state: other,
              residency: "nonresident",
              stateSourceIncomeCents: outsideWages * 100,
              doubleTaxedIncomeCents: outsideWages * 100,
            },
          ],
        });
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === state);
        const spec = plan?.specs.find((candidate) => candidate.key === key);
        if (!plan || !spec) throw new Error(`Missing ${key} schedule plan`);
        expect(plan.tier).toBe("worksheet");
        const doc = await loadSchedule(key);
        const readback = readFormFieldValues(doc);
        const reconcile = (values: typeof readback) =>
          reconcileStateReadback(spec, values, input, plan.stateReturn, result, plan.residency);
        expect(() => reconcile(readback)).toThrow(ExportReconciliationError);
        const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
        expect(applyFieldValuesToDocument(doc, key, values).diagnostics).toEqual([]);
        if (state === "CA") {
          expect(
            applyCreditScheduleFiler(
              doc,
              key,
              {
                primary: { first: "Jane", last: "Example", ssn: "123456789" },
                streetAddress: "123 Main St",
                city: "Sacramento",
                state: "CA",
                zip: "95814",
              },
              false,
              2026,
            ),
          ).toBe(2);
        }
        const filled = readFormFieldValues(await PDFDocument.load(await doc.save()));
        const ca = caScheduleSFieldsForYear(2026);
        const credit = state === "CA" ? ca.credit : NY_IT112R_FIELDS.allowableCredit;
        const overlap = state === "CA" ? ca.caDoubleTaxedIncome : NY_IT112R_FIELDS.line22B;
        expect(filled.text[overlap]).toBe(String(outsideWages));
        expect(Number(filled.text[credit])).toBeGreaterThan(0);
        const stateCredit = "otherStateTaxCreditCents" in plan.stateReturn ? plan.stateReturn.otherStateTaxCreditCents : undefined;
        expect(typeof stateCredit).toBe("number");
        expect(Number(filled.text[credit])).toBe(Math.round(Number(stateCredit) / 100));
        if (state === "CA") {
          expect(filled.text["540 Shedule S Form 1001"]).toBe("Jane Example");
          expect(filled.text["540 Shedule S Form 1002_SSN"]?.replaceAll("-", "")).toBe("123456789");
          expect(filled.text[ca.totalCaIncome]).toBe(filled.text[ca.row1CaIncome]);
          expect(filled.text[ca.totalOtherIncome]).toBe(filled.text[ca.row1OtherIncome]);
        } else {
          expect(filled.text[NY_IT112R_FIELDS.allowableCredit]).toBe(filled.text[NY_IT112R_FIELDS.creditThisForm]);
        }
        expect(() => reconcile(filled)).not.toThrow();
        filled.text[credit] = String(Number(filled.text[credit]) + 10);
        expect(() => reconcile(filled)).toThrow(ExportReconciliationError);
      }),
      { numRuns: 8 },
    );
  });
}

it.skipIf(!existsSync(pdfPath("ca_schx")))("fills TY2026 CA Schedule X and rejects broken settlement arithmetic", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 60_000, max: 120_000 }), fc.integer({ min: 0, max: 10_000 }), async (wages, withholding) => {
      const draft = { taxYear: 2026, filingStatus: "single", state: "CA" };
      const original = TaxReturnInputSchema.parse({ ...draft, w2s: [wage("CA", wages, withholding)] });
      const input = TaxReturnInputSchema.parse({ ...draft, w2s: [wage("CA", wages + 2_000, withholding)] });
      const after = calculateReturn(input);
      const report = calculateAmendment(
        input,
        { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
        calculateReturn,
      );
      const stateReport = report.states.find((state) => state.code === "CA");
      if (!stateReport || !after.state) throw new Error("Missing California amendment report");
      const key = "ca_schx";
      const entry = planCaSchXEntry(input.taxYear, after.state, stateReport, report);
      const doc = await loadSchedule(key);
      expect(verifyReconciliation(entry, readFormFieldValues(doc))).toMatch(/readback mismatch/);
      expect(applyFieldValuesToDocument(doc, key, entry.values).diagnostics).toEqual([]);
      expect(
        applyFilerToStateDocument(
          doc,
          key,
          {
            primary: { first: "Jane", last: "Example", ssn: "123456789" },
            streetAddress: "123 Main St",
            city: "Sacramento",
            state: "CA",
            zip: "95814",
          },
          false,
          "single",
          2026,
        ).filledFields,
      ).toBe(2);
      const filled = readFormFieldValues(await PDFDocument.load(await doc.save()));
      const fields = caSchXFieldsForYear(2026);
      expect(filled.text["Sch X Form 1002_SSN"]?.replaceAll("-", "")).toBe("123456789");
      const dollars = (field: string) => Number(filled.text[field]);
      expect(
        Math.abs(dollars(fields.line3Total) - dollars(fields.amountOwedAmended) - dollars(fields.priorOverpayment)),
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(dollars(fields.line6Total) - dollars(fields.refundAmended) - dollars(fields.priorPaid))).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          dollars(fields.additionalOwed) - dollars(fields.additionalRefund) - dollars(fields.line3Total) + dollars(fields.line6Total),
        ),
      ).toBeLessThanOrEqual(1);
      expect(verifyReconciliation(entry, filled)).toBeUndefined();
      expect(
        verifyReconciliation(entry, {
          ...filled,
          text: {
            ...filled.text,
            [fields.refundAmended]: String(dollars(fields.refundAmended) + 10),
            [fields.line6Total]: String(dollars(fields.line6Total) + 10),
          },
        }),
      ).toMatch(/readback mismatch/);
      expect(
        verifyReconciliation(entry, {
          ...filled,
          text: { ...filled.text, [fields.refundSubtotal]: String(dollars(fields.refundSubtotal) + 10) },
        }),
      ).toMatch(/readback mismatch/);
      filled.text[fields.line3Total] = String(dollars(fields.line3Total) + 10);
      expect(verifyReconciliation(entry, filled)).toMatch(/Line 3 = Lines 1 \+ 2/);
    }),
    { numRuns: 8 },
  );
});

it("discovers only present 2026 schedule PDFs outside strict mode and requires all three in strict mode", () => {
  const root = mkdtempSync(join(tmpdir(), "taxharness-2026-schedules-"));
  const previousStrict = process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES;
  try {
    mkdirSync(join(root, "config"), { recursive: true });
    copyFileSync(manifestPathForYear(2026), manifestPathForYear(2026, root));
    const statesDir = join(root, "assets", "forms", "2026", "states");
    mkdirSync(statesDir, { recursive: true });
    delete process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES;
    expect(discoverSchedules2026(root)).toEqual([]);
    writeFileSync(join(statesDir, "ca_540_s.pdf"), "");
    writeFileSync(join(statesDir, "ca_schx.pdf"), "");
    expect(discoverSchedules2026(root).map((entry) => entry.key)).toEqual(["2026/ca_540_s", "2026/ca_schx"]);
    process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES = "1";
    expect(discoverSchedules2026(root).map((entry) => entry.key)).toEqual([
      "2026/ca_540_s",
      "2026/ny_it112r",
      "2026/ca_schx",
      "2026/mn_m1x",
    ]);
  } finally {
    if (previousStrict === undefined) delete process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES;
    else process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES = previousStrict;
    rmSync(root, { recursive: true, force: true });
  }
});
