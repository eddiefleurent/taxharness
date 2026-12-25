import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule12026Fields, SCHEDULE_1_2026_FIELDS } from "../../src/export/federal/f1040s1-fields-2026.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS, scheduleTwoTriggered } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule22026Fields, SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { FORM_8889_FIELDS, mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
import { type Form1099Sa, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const ALL_TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function sa(overrides: Partial<Form1099Sa>): Form1099Sa {
  return {
    id: "sa-1",
    payerName: "HSA Bank",
    owner: "primary",
    box1GrossDistributionCents: 100_000,
    box2EarningsOnExcessCents: 0,
    qualifiedMedicalExpensesCents: 0,
    rolloverCents: 0,
    timelyExcessContributionWithdrawalCents: 0,
    additionalTaxException: false,
    distributionCode: "1",
    accountType: "hsa",
    ...overrides,
  };
}

function fieldCents(text: string | undefined): number {
  if (text === undefined || text === "") return 0;
  return Math.round(Number(text.replace(/,/g, "")) * 100);
}

function twentyPercentCents(taxableCents: number, wholeDollar: boolean): number {
  if (wholeDollar) return Math.floor((taxableCents * 2 + 500) / 1000) * 100;
  return Math.floor((taxableCents + 2) / 5);
}

describe("Form 8889 age 65+ 20% additional tax exemption (IRC 223(f)(4)(C))", () => {
  it("isolates primary and spouse age 65+ exemptions on MFJ across 2022-2026, rounding modes, and PDF schedules", () => {
    runProperty({
      name: "MFJ mixed-age isolation for Form 8889 Line 17a/17b, Schedule 1 Line 8f, Schedule 2, and Form 1040",
      runs: 160,
      baseSeed: 0x8889_6501,
      generate: (rng) => {
        const pGross = rng.int(200, 5_000);
        const sGross = rng.int(200, 5_000);
        const p65 = rng.bool();
        const s65 = rng.bool();
        return {
          year: rng.pick(ALL_TAX_YEARS),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          pGross,
          pMed: rng.int(0, pGross - 100),
          sGross,
          sMed: rng.int(0, sGross - 100),
          p65,
          s65,
          pAge: p65 ? rng.int(65, 85) : rng.int(25, 64),
          sAge: s65 ? rng.int(65, 85) : rng.int(25, 64),
          useObbbFlag: rng.bool(),
        };
      },
      check: (s) => {
        const wholeDollar = s.roundingMode === "wholeDollar";
        const pTax = (s.pGross - s.pMed) * 100;
        const sTax = (s.sGross - s.sMed) * 100;
        const pPen = s.p65 ? 0 : twentyPercentCents(pTax, wholeDollar);
        const sPen = s.s65 ? 0 : twentyPercentCents(sTax, wholeDollar);
        const totalPen = pPen + sPen;
        const ages = s.useObbbFlag
          ? { obbbDeductions: { primaryAge65OrOlder: s.p65, spouseAge65OrOlder: s.s65 } }
          : { primaryAge: s.pAge, spouseAge: s.sAge };
        const input = TaxReturnInputSchema.parse({
          taxYear: s.year,
          filingStatus: "mfj",
          roundingMode: s.roundingMode,
          state: "none",
          ...ages,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          form1099SAs: [
            sa({ id: "sa-p", owner: "primary", box1GrossDistributionCents: s.pGross * 100, qualifiedMedicalExpensesCents: s.pMed * 100 }),
            sa({ id: "sa-s", owner: "spouse", box1GrossDistributionCents: s.sGross * 100, qualifiedMedicalExpensesCents: s.sMed * 100 }),
          ],
        });
        const result = calculateReturn(input);
        const hsa = result.federal.hsa;
        expect(result.invariants).toEqual([]);
        expect(hsa?.primary.taxableDistributionCents).toBe(pTax);
        expect(hsa?.primary.taxableIncomeCents).toBe(pTax);
        expect(hsa?.primary.distributionAdditionalTaxCents).toBe(pPen);
        expect(hsa?.spouse?.taxableDistributionCents).toBe(sTax);
        expect(hsa?.spouse?.taxableIncomeCents).toBe(sTax);
        expect(hsa?.spouse?.distributionAdditionalTaxCents).toBe(sPen);
        expect(hsa?.additionalTaxesCents).toBe(totalPen);
        expect(result.federal.totalTaxCents - result.federal.incomeTaxCents).toBe(totalPen);

        const mapped8889 = mapForm8889Fields(input, result);
        expect(mapped8889.divergence).toBeUndefined();
        expect(fieldCents(mapped8889.text[FORM_8889_FIELDS.line16TaxableDistributions])).toBe(pTax);
        expect(mapped8889.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(s.p65);
        expect(fieldCents(mapped8889.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(pPen);
        const spouseCopy = mapped8889.extraCopies?.[0]?.values;
        expect(fieldCents(spouseCopy?.text[FORM_8889_FIELDS.line16TaxableDistributions])).toBe(sTax);
        expect(spouseCopy?.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(s.s65);
        expect(fieldCents(spouseCopy?.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(sPen);

        const mappedS1 = s.year >= 2026 ? mapSchedule12026Fields(input, result) : mapSchedule1Fields(input, result);
        const s1Line8f = s.year >= 2026 ? SCHEDULE_1_2026_FIELDS.line8fForm8889 : SCHEDULE_1_FIELDS.line8fForm8889;
        expect(fieldCents(mappedS1.text[s1Line8f])).toBe(pTax + sTax);

        expect(scheduleTwoTriggered(input, result)).toBe(totalPen > 0);
        if (s.year >= 2026) {
          const mappedS2 = mapSchedule22026Fields(input, result);
          expect(mappedS2.divergence).toBeUndefined();
          expect(fieldCents(mappedS2.text[SCHEDULE_2_2026_FIELDS.line13cHsaDistributionTax])).toBe(totalPen);
          expect(fieldCents(mappedS2.text[SCHEDULE_2_2026_FIELDS.line21TotalOtherTaxes])).toBe(totalPen);
        } else {
          const mappedS2 = mapSchedule2Fields(input, result);
          expect(mappedS2.divergence).toBeUndefined();
          expect(fieldCents(mappedS2.text[SCHEDULE_2_FIELDS.line17cHsaDistributionTax])).toBe(totalPen);
          expect(fieldCents(mappedS2.text[SCHEDULE_2_FIELDS.line21TotalOtherTaxes])).toBe(totalPen);
        }
      },
    });
  });

  it("enforces age 64 boundary, numeric-age precedence over OBBB flags, and blocks spouse-age leakage on non-joint returns", () => {
    runProperty({
      name: "non-joint age 64 primary never inherits spouse age 70 or conflicting OBBB age 65+ flag",
      runs: 100,
      baseSeed: 0x8889_6502,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        status: rng.pick(["single", "hoh", "mfs", "qss"] as const),
        grossDollars: rng.int(100, 4_000),
      }),
      check: ({ year, status, grossDollars }) => {
        const grossCents = grossDollars * 100;
        const expectedPenalty = grossDollars * 20;
        const input = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: status === "qss" ? "mfj" : status,
          ...(status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
          roundingMode: "cents",
          state: "none",
          primaryAge: 64,
          spouseAge: 70,
          obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true },
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          form1099SAs: [sa({ id: "sa-p", owner: "primary", box1GrossDistributionCents: grossCents })],
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(expectedPenalty);
        expect(result.federal.hsa?.spouse).toBeUndefined();
        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(false);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(expectedPenalty);
      },
    });
  });

  it("maps spouse-only MFJ Form 8889 using spouse age rather than primary age", () => {
    runProperty({
      name: "spouse-only MFJ HSA distribution uses spouseAge independently of primaryAge",
      runs: 80,
      baseSeed: 0x8889_6503,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        primaryAge: rng.bool() ? 70 : 64,
        spouse65: rng.bool(),
        grossDollars: rng.int(200, 3_000),
      }),
      check: ({ year, primaryAge, spouse65, grossDollars }) => {
        const grossCents = grossDollars * 100;
        const expectedPen = spouse65 ? 0 : grossDollars * 20;
        const input = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "mfj",
          roundingMode: "cents",
          state: "none",
          primaryAge,
          spouseAge: spouse65 ? 65 : 64,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          form1099SAs: [sa({ id: "sa-s", owner: "spouse", box1GrossDistributionCents: grossCents })],
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.spouse?.distributionAdditionalTaxCents).toBe(expectedPen);
        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.extraCopies).toBeUndefined();
        expect(mapped.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(spouse65);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(expectedPen);
      },
    });
  });

  it("exempts age 65+ owners from 20% Code 5 tax, leaves Line 17a unchecked when Line 16 is zero, and preserves Part III 10% and Form 5329 6% taxes", () => {
    runProperty({
      name: "Code 5 age 65+ exemption, zero-taxable Line 17a guard, and non-waived Part III 10% and 6% excess taxes",
      runs: 100,
      baseSeed: 0x8889_6504,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        grossDollars: rng.int(200, 4_000),
        failDollars: rng.int(100, 2_000),
        excessDirectDollars: rng.int(6_000, 9_000),
      }),
      check: ({ year, grossDollars, failDollars, excessDirectDollars }) => {
        const grossCents = grossDollars * 100;
        const failCents = failDollars * 100;

        const code5Senior = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          primaryAge: 65,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
          form1099SAs: [
            sa({ id: "sa-c5", box1GrossDistributionCents: grossCents, qualifiedMedicalExpensesCents: grossCents, distributionCode: "5" }),
          ],
        });
        const code5SeniorRes = calculateReturn(code5Senior);
        expect(code5SeniorRes.invariants).toEqual([]);
        expect(code5SeniorRes.federal.hsa?.primary.taxableDistributionCents).toBe(grossCents);
        expect(code5SeniorRes.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
        const code5Mapped = mapForm8889Fields(code5Senior, code5SeniorRes);
        expect(code5Mapped.divergence).toBeUndefined();
        expect(code5Mapped.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(true);
        expect(fieldCents(code5Mapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(0);

        const qualifiedSenior = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          primaryAge: 68,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
          form1099SAs: [sa({ id: "sa-med", box1GrossDistributionCents: grossCents, qualifiedMedicalExpensesCents: grossCents })],
        });
        const qualifiedRes = calculateReturn(qualifiedSenior);
        expect(qualifiedRes.invariants).toEqual([]);
        expect(qualifiedRes.federal.hsa?.primary.taxableDistributionCents).toBe(0);
        expect(qualifiedRes.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
        const qualifiedMapped = mapForm8889Fields(qualifiedSenior, qualifiedRes);
        expect(qualifiedMapped.divergence).toBeUndefined();
        expect(qualifiedMapped.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(false);
        expect(fieldCents(qualifiedMapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(0);

        const nonWaivedInput = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          primaryAge: 67,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
          hsa: {
            coverage: "self",
            eligibleMonths: 0,
            directContributionsCents: excessDirectDollars * 100,
            lastMonthRuleFailureCents: failCents,
          },
          form1099SAs: [sa({ id: "sa-nonqual", box1GrossDistributionCents: grossCents })],
        });
        const nonWaivedRes = calculateReturn(nonWaivedInput);
        const expectedPart3Tax = failDollars * 10;
        const expectedExcise = excessDirectDollars * 6;
        expect(nonWaivedRes.invariants).toEqual([]);
        expect(nonWaivedRes.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
        expect(nonWaivedRes.federal.hsa?.primary.part3AdditionalTaxCents).toBe(expectedPart3Tax);
        expect(nonWaivedRes.federal.hsa?.primary.excessContributionExciseCents).toBe(expectedExcise);
        expect(nonWaivedRes.federal.hsa?.additionalTaxesCents).toBe(expectedPart3Tax + expectedExcise);
      },
    });
  });
});
