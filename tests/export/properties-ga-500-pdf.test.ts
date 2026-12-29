import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildStateAmendmentPackets } from "../../src/export/amendments/state-amendment-packet.js";
import { GA_500X_FIELDS } from "../../src/export/amendments/state-amendment-resident-maps.js";
import { GA_500_FIELDS, mapGa500Fields } from "../../src/export/states/ga-500-field-map.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025/states");
const hasGa500 = existsSync(resolve(FORMS_DIR, "ga_500.pdf"));
const hasGa500x = existsSync(resolve(FORMS_DIR, "ga_500x.pdf"));

function num(text: Record<string, string>, field: string): number {
  return Number(text[field] ?? "0");
}

function makeGaDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    state: "GA",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Atlanta Tech LLC",
        state: "GA",
        box1WagesCents: d(120_000),
        box2FedWithheldCents: d(16_000),
        box16StateWagesCents: d(120_000),
        box17StateWithheldCents: d(4_000),
      },
      {
        id: "w2",
        owner: "spouse",
        employer: "Savannah Health Inc",
        state: "GA",
        box1WagesCents: d(60_000),
        box2FedWithheldCents: d(8_000),
        box16StateWagesCents: d(60_000),
        box17StateWithheldCents: d(2_000),
      },
    ],
    stateEstimatedPaymentsCents: { GA: d(1_000) },
    ...overrides,
  };
}

describe("GA Form 500 field mapping completeness and invariants", () => {
  it("maps L7_DEP1..4 with maxLen truncation, L12A/L12B/L12C, L17..L23, L45/L46, and S1L9/S1L14", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 140_000, max: 260_000 }),
        fc.integer({ min: 12_000, max: 32_000 }),
        fc.integer({ min: 1_000, max: 12_000 }),
        fc.integer({ min: 1_000, max: 14_000 }),
        fc.integer({ min: 0, max: 4 }),
        async (wagesDollars, saltDollars, contribDollars, withheldDollars, depCount) => {
          const dependents = Array.from({ length: depCount }, (_, idx) => ({
            age: 4 + idx * 2,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn" as const,
            eicDetails: {
              firstName: `LongFirstNameNumber${idx + 1}`,
              lastName: `VeryLongLastNameSuffix${idx + 1}`,
              ssn: `90012345${idx}`,
              relationship: "BiologicalChildLongLabel",
            },
          }));
          const primaryWages = wagesDollars - 40_000;
          const draft = makeGaDraft({
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Atlanta Tech LLC",
                state: "GA",
                box1WagesCents: d(primaryWages),
                box2FedWithheldCents: d(18_000),
                box16StateWagesCents: d(primaryWages),
                box17StateWithheldCents: d(withheldDollars),
              },
              {
                id: "w2",
                owner: "spouse",
                employer: "Savannah Health Inc",
                state: "GA",
                box1WagesCents: d(40_000),
                box2FedWithheldCents: d(6_000),
                box16StateWagesCents: d(40_000),
                box17StateWithheldCents: 0,
              },
            ],
            scheduleA: {
              stateAndLocalTaxesCents: d(saltDollars),
              realEstateTaxesCents: d(8_000),
              mortgageInterestCents: d(26_000),
              charitableCashCents: d(4_000),
            },
            ga529ContributionCents: d(contribDollars),
            federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents },
            dependentCareExpensesCents: depCount > 0 ? d(3_000) : 0,
            dependentCareQualifyingPersons: Math.min(2, depCount),
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const s = result.state;
          const mapped = mapGa500Fields(input, s, result);
          const t = mapped.text;
          const F = GA_500_FIELDS;

          expect(num(t, F.federalAgi)).toBe(wagesDollars);
          expect(num(t, F.sch1Path2College529)).toBe(Math.min(contribDollars, 8_000));
          expect(num(t, F.sch1NetAdjustments)).toBe(num(t, F.adjustments));
          expect(num(t, F.federalAgi) + num(t, F.adjustments)).toBe(num(t, F.gaAgi));

          expect(t[F.standardDeduction]).toBeUndefined();
          expect(num(t, F.federalItemizedDeduction) - num(t, F.itemizedAdjustments)).toBe(num(t, F.itemizedDeduction));
          expect(num(t, F.itemizedDeduction)).toBe(26_000 + 4_000 + 10_000);

          expect(num(t, F.tax) - num(t, F.totalCredits)).toBe(num(t, F.balanceAfterCredits));
          expect(num(t, F.itemizerCredit)).toBe(600);
          if (depCount > 0) expect(num(t, F.indCrCredits)).toBeGreaterThan(0);

          expect(num(t, F.owed)).toBe(num(t, F.balanceDue));
          expect(num(t, F.refund)).toBe(num(t, F.overpayment));
          expect(num(t, F.totalPrepayments) - num(t, F.balanceAfterCredits)).toBe(num(t, F.refund) - num(t, F.owed));

          for (let i = 1; i <= depCount; i++) {
            expect(t[`L7_DEP${i}_NAME_INIT`]).toHaveLength(15);
            expect(t[`L7_DEP${i}_LASTNAME`]).toHaveLength(17);
            expect(t[`L7_DEP${i}_SSN`]).toBe(`900-12-345${i - 1}`);
            expect(t[`L7_DEP${i}_REL`]).toHaveLength(17);
          }
        },
      ),
      { numRuns: 25, seed: 20250500 },
    );
  });

  it("maps L17 low-income credit and L18 other-state tax credit into L22/L23", () => {
    const lowIncomeInput = TaxReturnInputSchema.parse(
      makeGaDraft({
        filingStatus: "single",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Local Co",
            state: "GA",
            box1WagesCents: d(14_000),
            box2FedWithheldCents: 0,
            box16StateWagesCents: d(14_000),
            box17StateWithheldCents: d(100),
          },
        ],
        stateEstimatedPaymentsCents: { GA: 0 },
      }),
    );
    const lowRes = calculateReturn(lowIncomeInput);
    const lowMap = mapGa500Fields(lowIncomeInput, lowRes.state, lowRes);
    expect(num(lowMap.text, GA_500_FIELDS.lowIncomeCredit)).toBe(8);
    expect(num(lowMap.text, GA_500_FIELDS.totalCredits)).toBe(8);
    expect(num(lowMap.text, GA_500_FIELDS.tax) - 8).toBe(num(lowMap.text, GA_500_FIELDS.balanceAfterCredits));

    const ostcInput = TaxReturnInputSchema.parse(
      makeGaDraft({
        filingStatus: "single",
        w2s: [
          {
            id: "w-ga",
            owner: "primary",
            employer: "GA Co",
            state: "GA",
            box1WagesCents: d(80_000),
            box2FedWithheldCents: d(10_000),
            box16StateWagesCents: d(80_000),
            box17StateWithheldCents: d(3_500),
          },
          {
            id: "w-al",
            owner: "primary",
            employer: "AL Co",
            state: "AL",
            box1WagesCents: d(20_000),
            box2FedWithheldCents: d(3_000),
            box16StateWagesCents: d(20_000),
            box17StateWithheldCents: d(900),
          },
        ],
        partYearStates: [
          { state: "GA", residency: "full_year", apportionmentRatio: 1 },
          { state: "AL", residency: "nonresident", stateSourceIncomeCents: d(20_000), doubleTaxedIncomeCents: d(20_000) },
        ],
      }),
    );
    const ostcRes = calculateReturn(ostcInput);
    const gaRow = ostcRes.stateReturns?.find((r) => r.code === "GA");
    if (!gaRow) throw new Error("missing GA return");
    const ostcMap = mapGa500Fields(ostcInput, gaRow, ostcRes);
    expect(num(ostcMap.text, GA_500_FIELDS.otherStateCredit)).toBeGreaterThan(0);
    expect(num(ostcMap.text, GA_500_FIELDS.tax) - num(ostcMap.text, GA_500_FIELDS.totalCredits)).toBe(
      num(ostcMap.text, GA_500_FIELDS.balanceAfterCredits),
    );
  });

  it("keeps GA_500X_FIELDS compatible by overriding owed/refund to L38/L39 and omitting L45/L46/S1L9/S1L14", () => {
    const xValues = new Set<string>(Object.values(GA_500X_FIELDS));
    expect(GA_500X_FIELDS.owed).toBe("L38");
    expect(GA_500X_FIELDS.refund).toBe("L39");
    expect(xValues.has("L45")).toBe(false);
    expect(xValues.has("L46")).toBe(false);
    expect(xValues.has("S1L9")).toBe(false);
    expect(xValues.has("S1L14")).toBe(false);
  });
});

describe.skipIf(!hasGa500)("real 2025 ga_500.pdf AcroForm fill and readback", () => {
  it("fills and reads back dependents, L12A-L12C, L19-L23, L45/L46, and S1L9/S1L14 on official ga_500.pdf", async () => {
    const draft = makeGaDraft({
      scheduleA: {
        stateAndLocalTaxesCents: d(25_000),
        realEstateTaxesCents: d(10_000),
        mortgageInterestCents: d(24_000),
        charitableCashCents: d(5_000),
      },
      ga529Contributions: [
        { beneficiaryName: "Maya", amountCents: d(9_000) },
        { beneficiaryName: "Noah", amountCents: d(5_000) },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        dependents: [
          {
            age: 7,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
            eicDetails: { firstName: "Maya", lastName: "Peachtree", ssn: "900112222", relationship: "Daughter" },
          },
          {
            age: 4,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
            eicDetails: { firstName: "Noah", lastName: "Peachtree", ssn: "900334444", relationship: "Son" },
          },
        ],
      },
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 2,
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm") || w.includes("truncated"))).toEqual([]);
    const t = filled.text("ga_500");
    const F = GA_500_FIELDS;

    expect(t[F.dep1NameInit]).toBe("Maya");
    expect(t[F.dep1LastName]).toBe("Peachtree");
    expect(t[F.dep1Ssn]).toBe("900-11-2222");
    expect(t[F.dep1Rel]).toBe("Daughter");
    expect(t[F.dep2NameInit]).toBe("Noah");
    expect(t[F.dep2Ssn]).toBe("900-33-4444");

    expect(num(t, F.sch1Path2College529)).toBe(13_000);
    expect(num(t, F.sch1NetAdjustments)).toBe(-13_000);
    expect(num(t, F.adjustments)).toBe(-13_000);
    expect(num(t, F.gaAgi)).toBe(167_000);

    expect(num(t, F.federalItemizedDeduction)).toBe(64_000);
    expect(num(t, F.itemizedAdjustments)).toBe(25_000);
    expect(num(t, F.itemizedDeduction)).toBe(39_000);

    expect(num(t, F.itemizerCredit)).toBe(600);
    expect(num(t, F.indCrCredits)).toBeGreaterThan(0);
    expect(num(t, F.totalCredits)).toBe(num(t, F.itemizerCredit) + num(t, F.indCrCredits));
    expect(num(t, F.tax) - num(t, F.totalCredits)).toBe(num(t, F.balanceAfterCredits));
    expect(num(t, F.owed)).toBe(num(t, F.balanceDue));
    expect(num(t, F.refund)).toBe(num(t, F.overpayment));
    expect(num(t, F.totalPrepayments) - num(t, F.balanceAfterCredits)).toBe(num(t, F.refund) - num(t, F.owed));
  }, 30_000);
});

describe.skipIf(!hasGa500x)("real 2025 ga_500x.pdf amendment compatibility", () => {
  it("fills official ga_500x.pdf with 529 and itemized adjustments without missing L45/L46/S1L9/S1L14 errors", async () => {
    const original = TaxReturnInputSchema.parse(makeGaDraft());
    const corrected = TaxReturnInputSchema.parse(
      makeGaDraft({
        ga529ContributionCents: d(6_000),
        scheduleA: { stateAndLocalTaxesCents: d(20_000), realEstateTaxesCents: d(10_000), mortgageInterestCents: d(24_000) },
      }),
    );
    const before = calculateReturn(original);
    const after = calculateReturn(corrected);
    const report = calculateAmendment(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { GA: { paidCents: 0, overpaymentCents: before.state.refundCents } },
        reason: "deductions",
        confirmed: true,
      },
      calculateReturn,
    );
    const loader = async (key: string) => {
      const p = resolve(process.cwd(), `assets/forms/2025/${key}.pdf`);
      return existsSync(p) ? readFileSync(p) : undefined;
    };
    const packets = await buildStateAmendmentPackets({ input: corrected, before, after, report, loadTemplate: loader });
    const gaPacket = packets.find((p) => p.code === "GA");
    expect(gaPacket?.tier).toBe("official");
    if (!gaPacket) throw new Error("missing GA amendment packet");
    const doc = await PDFDocument.load(gaPacket.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const form = doc.getForm();
    const fieldNames = new Set(
      form
        .getFields()
        .filter((f) => f instanceof PDFTextField)
        .map((f) => f.getName()),
    );
    expect(fieldNames.has("ga_500x.L38")).toBe(true);
    expect(fieldNames.has("ga_500x.L39")).toBe(true);
    expect(fieldNames.has("ga_500x.L45")).toBe(false);
    expect(fieldNames.has("ga_500x.L46")).toBe(false);
  }, 30_000);
});
