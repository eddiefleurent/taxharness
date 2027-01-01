import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapSchedule1AFields } from "../../src/export/federal/f1040s1a-fields.js";
import { mapSchedule1A2026Fields } from "../../src/export/federal/f1040s1a-fields-2026.js";
import { redactReturnInput } from "../../src/export/workpaper/workpaper-redact.js";
import { dispatchToolCall } from "../../src/mcp/core/server.js";
import { collectCallerLabels, createDiagnosticSanitizer } from "../../src/pipeline/input/sanitize.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/index.js";
import { officialFormsTest } from "../helpers/official-forms.js";

const VIN_FIELD = {
  2025: "form1[0].Page2[0].Table_Line22[0].Line22a[0].VIN-1_Comb[0].f2_01[0]",
  2026: "form1[0].Page3[0].Table_Line28a[0].Line28a[0].VIN-1_Comb[0].f3_01[0]",
} as const;
const year = fc.constantFrom(2025 as const, 2026 as const);
const vin = fc.stringMatching(/^[A-Z0-9]{17}$/);

function draft(taxYear: 2025 | 2026, qualifyingVehicleVin?: string, interestCents = 250_000): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 500_000 }],
    obbbDeductions: {
      qualifiedAutoLoanInterestCents: interestCents,
      ...(qualifyingVehicleVin !== undefined ? { qualifyingVehicleVin } : {}),
    },
  };
}

function mapped(input: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(input);
  const result = calculateReturn(input);
  return parsed.taxYear === 2026 ? mapSchedule1A2026Fields(parsed, result) : mapSchedule1AFields(parsed, result);
}

const readinessCodes = (input: TaxReturnInputDraft) =>
  familyFilingReadiness(input, calculateReturn(input), new Set(["f1040", "f1040s1a"])).manualSteps.map((step) => step.code);

describe("Schedule 1-A vehicle identification number", () => {
  it("prints a normalized VIN and clears only the VIN step", () => {
    fc.assert(
      fc.property(year, fc.constantFrom("", " "), vin, fc.boolean(), (taxYear, pad, value, lower) => {
        const input = draft(taxYear, `${pad}${lower ? value.toLowerCase() : value}${pad}`);
        const form = mapped(input);
        expect(form.text[VIN_FIELD[taxYear]]).toBe(value);
        const expected = taxYear === 2026 ? ["SCHEDULE_1A_VEHICLE_QUESTIONS_2026"] : [];
        expect(form.manualSteps.map((step) => step.code)).toEqual(expected);
        expect(readinessCodes(input).filter((code) => code.startsWith("SCHEDULE_1A"))).toEqual(expected);
      }),
      { numRuns: 30 },
    );
  });

  it("keeps the manual VIN step and a blank field when no VIN is given", () => {
    for (const taxYear of [2025, 2026] as const) {
      const code = taxYear === 2026 ? "SCHEDULE_1A_VEHICLE_VIN_2026" : "SCHEDULE_1A_VEHICLE_VIN";
      const form = mapped(draft(taxYear));
      expect(form.text).not.toHaveProperty([VIN_FIELD[taxYear]]);
      expect(form.manualSteps.map((step) => step.code)).toEqual([code]);
      expect(readinessCodes(draft(taxYear))).toContain(code);
    }
  });

  it("does not change the tax result or print a VIN without car loan interest", () => {
    fc.assert(
      fc.property(year, vin, (taxYear, value) => {
        expect(calculateReturn(draft(taxYear, value)).federal).toEqual(calculateReturn(draft(taxYear)).federal);
        expect(mapped(draft(taxYear, value, 0)).text).not.toHaveProperty([VIN_FIELD[taxYear]]);
      }),
      { numRuns: 10 },
    );
  });

  it("rejects malformed VINs without echoing them", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.stringMatching(/^[A-Z0-9]{5,16}$/), fc.stringMatching(/^[A-Z0-9]{18,24}$/), fc.stringMatching(/^[A-Z0-9]{16}[-*!]$/)),
        (bad) => {
          const response = dispatchToolCall("taxharness_validate", { input: draft(2025, bad) });
          const text = JSON.stringify(response);
          expect(text).toContain("qualifyingVehicleVin");
          expect(text).not.toContain(bad);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("redacts a supplied VIN from diagnostics and redacted workpapers", () => {
    fc.assert(
      fc.property(vin, fc.boolean(), (value, lower) => {
        const labels = new Set<string>();
        collectCallerLabels(draft(2025, value), labels);
        const message = `Vehicle ${lower ? value.toLowerCase() : value} needs review`;
        expect(createDiagnosticSanitizer([...labels])(message)).toBe("Vehicle [redacted] needs review");
        expect(JSON.stringify(redactReturnInput(draft(2025, value)).value)).not.toContain(value);
      }),
    );
  });

  officialFormsTest(2025, 2026)("fits the 17-character comb field on each official form", async () => {
    for (const taxYear of [2025, 2026] as const) {
      const pdf = await PDFDocument.load(readFileSync(`assets/forms/${taxYear}/f1040s1a.pdf`), { ignoreEncryption: true });
      const field = pdf.getForm().getTextField(VIN_FIELD[taxYear]);
      field.setText("1TESTVIN0FAKE0001");
      expect(field.getMaxLength()).toBe(17);
      expect(field.getText()).toBe("1TESTVIN0FAKE0001");
    }
  });
});
