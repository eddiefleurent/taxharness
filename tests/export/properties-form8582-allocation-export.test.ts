import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { form8582FieldsForYear } from "../../src/export/federal/f8582-fields.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const KEYS = ["f1040", "f1040s1", "f1040se", "f8582"] as const;
const HAS_TEMPLATES = KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));
const loadTemplates = (): OfficialIrsTemplates =>
  Object.fromEntries(KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)))])) as OfficialIrsTemplates;

function draft(wagesCents: number, lossesCents: readonly number[], roundingMode: "cents" | "wholeDollar"): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    scheduleEProperties: lossesCents.map((loss) => ({
      rentsReceivedCents: 2_400_000,
      expensesCents: 2_400_000 + loss,
      activeRentalParticipation: true,
    })),
  };
}

const field = (form: PDFForm, path: string) => form.getTextField(`topmostSubform[0].Page2[0].${path}`).getText() ?? "";
const cents = (text: string) => Math.round(Number(text.replace(/,/g, "") || "0") * 100);

async function exportForm8582(input: TaxReturnInputDraft) {
  const filled = await fillOfficialIrsForms(input, calculateReturn(input), loadTemplates());
  return (await PDFDocument.load(filled.forms.f8582!, { parseSpeed: ParseSpeeds.Fastest })).getForm();
}

const partSeven = (form: PDFForm, row: number, column: number) =>
  field(form, `Table_Part7[0].Row${row + 1}[0].f2_${70 + row * 5 + column}[0]`);
const partEight = (form: PDFForm, row: number, column: number) =>
  field(form, `Table_PartVIII[0].Row${row + 1}[0].f2_${98 + row * 5 + column}[0]`);

it.each([
  [2025, "f1_03", "Table_Part4", "Table_Part5"],
  [2026, "f1_3", "Table_PartIV", "Table_PartV"],
] as const)("uses the printed Form 8582 field layout for %i", (year, income, active, other) => {
  const fields = form8582FieldsForYear(year);
  expect(fields.line1aActiveIncome).toBe(`topmostSubform[0].Page1[0].${income}[0]`);
  expect(fields.line11TotalLossesAllowed).toBe("topmostSubform[0].Page1[0].f1_19[0]");
  expect(fields.partFourTotalIncome).toBe(`topmostSubform[0].Page1[0].${active}[0].Row6[0].f1_50[0]`);
  expect(fields.partFiveTotalOverallLoss).toBe(`topmostSubform[0].Page2[0].${other}[0].Total[0].f2_35[0]`);
});

describe.skipIf(!HAS_TEMPLATES)("Form 8582 Parts VI-VIII on the official 2025 PDF", () => {
  it("fills the unallowed and allowed loss rows for a fully disallowed rental loss", async () => {
    const form = await exportForm8582(draft(15_220_000, [150_000], "cents"));
    expect([2, 3, 4].map((c) => partSeven(form, 0, c))).toEqual(["1,500.00", "1.000", "1,500.00"]);
    expect([field(form, "f2_95[0]"), field(form, "f2_97[0]")]).toEqual(["1,500.00", "1,500.00"]);
    expect([2, 3, 4].map((c) => partEight(form, 0, c))).toEqual(["1,500.00", "1,500.00", "0.00"]);
    expect([123, 124, 125].map((n) => field(form, `f2_${n}[0]`))).toEqual(["1,500.00", "1,500.00", "0.00"]);
    expect(field(form, "f2_66[0]")).toBe("");
  });

  it("allocates unallowed losses across activities and reconciles with the allowance", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          wages: fc.integer({ min: 101_000, max: 170_000 }),
          losses: fc.array(fc.integer({ min: 500, max: 12_000 }), { minLength: 1, maxLength: 7 }),
          roundingMode: fc.constantFrom("cents" as const, "wholeDollar" as const),
        }),
        async ({ wages, losses, roundingMode }) => {
          const total = losses.reduce((sum, loss) => sum + loss, 0) * 100;
          const limit = Math.max(0, Math.min(25_000, (150_000 - wages) / 2)) * 100;
          const allowed = Math.min(total, roundingMode === "wholeDollar" ? Math.round(limit / 100) * 100 : limit);
          const unallowed = total - allowed;
          const form = await exportForm8582(
            draft(
              wages * 100,
              losses.map((loss) => loss * 100),
              roundingMode,
            ),
          );

          expect(cents(field(form, "f2_68[0]"))).toBe(allowed);
          expect(cents(field(form, "f2_97[0]"))).toBe(unallowed);
          if (unallowed === 0) {
            expect(partSeven(form, 0, 0) + partEight(form, 0, 0)).toBe("");
            return;
          }
          const rows = Array.from({ length: Math.min(5, losses.length) }, (_, row) => row);
          expect(rows.reduce((sum, row) => sum + cents(partSeven(form, row, 4)), 0)).toBe(unallowed);
          for (const row of rows) {
            expect(cents(partEight(form, row, 2)) - cents(partEight(form, row, 3))).toBe(cents(partEight(form, row, 4)));
          }
          const unallowedByName = new Map(rows.map((row) => [partSeven(form, row, 0), cents(partSeven(form, row, 4))]));
          for (const row of rows.slice(0, losses.length > 5 ? 4 : 5)) {
            const share = (unallowed * losses[row]! * 100) / total;
            expect(Math.abs((unallowedByName.get(partEight(form, row, 0)) ?? 0) - share)).toBeLessThanOrEqual(100);
          }
          expect(cents(field(form, "f2_123[0]"))).toBe(total);
          expect(cents(field(form, "f2_125[0]"))).toBe(allowed);
          expect(partEight(form, 4, 0).includes("see attached statement")).toBe(losses.length > 5);
        },
      ),
      { numRuns: 25, examples: [[{ wages: 101_000, losses: [507, 11_997, 11_999], roundingMode: "wholeDollar" }]] },
    );
  }, 120_000);

  it("lists a deductible prior loss on Part VIII when current income leaves no net loss", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ prior: fc.integer({ min: 1, max: 5_000 }), surplus: fc.integer({ min: 1, max: 3_000 }) }),
        fc.integer({ min: 9_000, max: 12_000 }),
        async ({ prior, surplus }, otherLoss) => {
          const income = prior + surplus;
          const input = draft(20_000_000, [], "cents");
          input.scheduleEProperties = [
            { rentsReceivedCents: income * 100, expensesCents: 0, priorSuspendedLossCents: prior * 100, activeRentalParticipation: true },
            { rentsReceivedCents: 0, expensesCents: otherLoss * 100, activeRentalParticipation: true },
          ];
          const form = await exportForm8582(input);
          expect([2, 3, 4].map((c) => cents(partEight(form, 0, c)))).toEqual([prior * 100, 0, prior * 100]);
          expect(cents(field(form, "f2_125[0]"))).toBe(income * 100);
          expect(cents(form.getTextField("topmostSubform[0].Page1[0].f1_19[0]").getText() ?? "")).toBe(income * 100);
        },
      ),
      { numRuns: 8 },
    );
  }, 120_000);

  it("suspends the same activity as the calculation under whole-dollar rounding", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (activeFirst) => {
        const input = draft(20_000_000, [], "wholeDollar");
        const active = { rentsReceivedCents: 0, expensesCents: 100, activeRentalParticipation: true };
        const passive = { rentsReceivedCents: 0, expensesCents: 100, activeRentalParticipation: false };
        const gain = { rentsReceivedCents: 100, expensesCents: 0, activeRentalParticipation: false };
        input.scheduleEProperties = activeFirst ? [active, passive, gain] : [passive, active, gain];
        const expected = calculateReturn(input).federal.form8582!.activities;
        const suspended = expected.findIndex((activity) => activity.disallowedCarryforwardOutCents > 0);
        const form = await exportForm8582(input);
        const rows = [0, 1].map((row) => ({ name: partEight(form, row, 0), unallowed: cents(partEight(form, row, 3)) }));
        expect(rows.find((row) => row.unallowed > 0)?.name).toBe(expected[suspended]!.name);
      }),
      { numRuns: 4 },
    );
  }, 120_000);
});
