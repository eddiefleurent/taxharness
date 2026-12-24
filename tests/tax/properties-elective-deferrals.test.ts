import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const PRETAX_CODES = ["D", "E", "F", "S"] as const;
const ROTH_CODES = ["AA", "BB"] as const;

const IRS_NOTICE_LIMITS: Record<TaxYear, { base: number; catchUp50: number; super60To63: number; rothFicaThreshold: number }> = {
  2022: { base: 20_500_00, catchUp50: 6_500_00, super60To63: 6_500_00, rothFicaThreshold: 0 },
  2023: { base: 22_500_00, catchUp50: 7_500_00, super60To63: 7_500_00, rothFicaThreshold: 0 },
  2024: { base: 23_000_00, catchUp50: 7_500_00, super60To63: 7_500_00, rothFicaThreshold: 0 },
  2025: { base: 23_500_00, catchUp50: 7_500_00, super60To63: 11_250_00, rothFicaThreshold: 0 },
  2026: { base: 24_500_00, catchUp50: 8_000_00, super60To63: 11_250_00, rothFicaThreshold: 150_000_00 },
};

const IRS_SIMPLE_NOTICE_LIMITS: Record<TaxYear, { base: number; catchUp50: number; super60To63: number }> = {
  2022: { base: 14_000_00, catchUp50: 3_000_00, super60To63: 3_000_00 },
  2023: { base: 15_500_00, catchUp50: 3_500_00, super60To63: 3_500_00 },
  2024: { base: 16_000_00, catchUp50: 3_500_00, super60To63: 3_500_00 },
  2025: { base: 16_500_00, catchUp50: 3_500_00, super60To63: 5_250_00 },
  2026: { base: 17_000_00, catchUp50: 4_000_00, super60To63: 5_250_00 },
};

type SimpleLimitTable = Record<TaxYear, { base: number; catchUp50: number; super60To63: number }>;
const IRS_SIMPLE_APPLICABLE_LIMITS: SimpleLimitTable = {
  2022: { base: 0, catchUp50: 0, super60To63: 0 },
  2023: { base: 0, catchUp50: 0, super60To63: 0 },
  2024: { base: 17_600_00, catchUp50: 3_850_00, super60To63: 0 },
  2025: { base: 17_600_00, catchUp50: 3_850_00, super60To63: 5_250_00 },
  2026: { base: 18_100_00, catchUp50: 3_850_00, super60To63: 5_250_00 },
};

function oracleCeiling(taxYear: TaxYear, age: number): number {
  const row = IRS_NOTICE_LIMITS[taxYear];
  if (age < 50) return row.base;
  if (age >= 60 && age <= 63) return row.base + row.super60To63;
  return row.base + row.catchUp50;
}

function oracleSimpleCeiling(taxYear: TaxYear, age: number, table: SimpleLimitTable = IRS_SIMPLE_NOTICE_LIMITS): number {
  const row = table[taxYear];
  if (row.base === 0) return 0;
  if (age < 50) return row.base;
  if (age >= 60 && age <= 63 && row.super60To63 > 0) return row.base + row.super60To63;
  return row.base + row.catchUp50;
}

function roundWholeDollar(cents: number): number {
  return Math.round(cents / 100) * 100;
}

describe("properties: IRC 402(g) elective deferrals and Form 1040 line 1h", () => {
  it("computes exact ceilings and pre-tax add-backs across 2022-2026, age tiers, and employer counts without altering payroll tax wages", () => {
    runProperty({
      name: "elective-deferral-limits-and-addback",
      runs: 180,
      baseSeed: 402001,
      generate: (rng) => ({
        taxYear: rng.pick(ALL_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        primaryAge: rng.pick([28, 49, 50, 55, 59, 60, 61, 63, 64, 70]),
        multiEmployer: rng.bool(0.65),
        code1: rng.pick(PRETAX_CODES),
        code2: rng.pick(PRETAX_CODES),
        def1Cents: rng.cents(5_000, 22_000, false),
        def2Cents: rng.cents(5_000, 22_000, false),
      }),
      check: ({ taxYear, roundingMode, primaryAge, multiEmployer, code1, code2, def1Cents, def2Cents }) => {
        const w2One = {
          id: "w2-1",
          owner: "primary" as const,
          employer: "Alpha Corp",
          box1WagesCents: 90_000_00,
          box2FedWithheldCents: 14_000_00,
          box3SsWagesCents: 90_000_00,
          box5MedicareWagesCents: 90_000_00,
          socialSecurityTaxWithheldCents: 5_580_00,
          box6MedicareWithheldCents: 1_305_00,
        };
        const w2Two = {
          id: "w2-2",
          owner: "primary" as const,
          employer: multiEmployer ? "Beta LLC" : "Alpha Corp",
          box1WagesCents: 80_000_00,
          box2FedWithheldCents: 12_000_00,
          box3SsWagesCents: 80_000_00,
          box5MedicareWagesCents: 80_000_00,
          socialSecurityTaxWithheldCents: 4_960_00,
          box6MedicareWithheldCents: 1_160_00,
        };
        const baseline = calculateReturn({ taxYear, filingStatus: "single", roundingMode, state: "none", primaryAge, w2s: [w2One, w2Two] });
        const inputDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          primaryAge,
          w2s: [
            {
              ...w2One,
              box12: [
                { code: code1, amountCents: def1Cents },
                { code: "G", amountCents: 800_000 },
                { code: "EE", amountCents: 500_000 },
              ],
            },
            { ...w2Two, box12: [{ code: code2, amountCents: def2Cents }] },
          ],
        };
        const res = calculateReturn(inputDraft);
        const ceiling = oracleCeiling(taxYear, primaryAge);
        const simpleCeiling = oracleSimpleCeiling(taxYear, primaryAge);
        const totalDeferrals = def1Cents + def2Cents;
        const simpleDeferrals = (code1 === "S" ? def1Cents : 0) + (code2 === "S" ? def2Cents : 0);
        const combinedExcess = Math.max(0, totalDeferrals - ceiling);
        const simpleExcess = multiEmployer
          ? Math.max(0, (code1 === "S" ? def1Cents : 0) - simpleCeiling, (code2 === "S" ? def2Cents : 0) - simpleCeiling)
          : Math.max(0, simpleDeferrals - simpleCeiling);
        const rawExcess = Math.max(combinedExcess, simpleExcess);
        const simpleBinding = simpleExcess > 0 && simpleExcess >= combinedExcess;
        const expectedAddBack = roundingMode === "wholeDollar" ? roundWholeDollar(rawExcess) : rawExcess;

        expect(res.invariants).toEqual([]);
        expect(res.federal.electiveDeferrals?.primary?.combinedLimitCents).toBe(ceiling);
        expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedAddBack);
        expect(res.federal.wagesCents).toBe(baseline.federal.wagesCents + expectedAddBack);
        expect(res.federal.agiCents).toBe(baseline.federal.agiCents + expectedAddBack);
        const obbbDelta = baseline.federal.obbbDeductionsCents - res.federal.obbbDeductionsCents;
        expect(res.federal.taxableIncomeCents).toBe(baseline.federal.taxableIncomeCents + expectedAddBack + obbbDelta);
        expect(res.federal.additionalMedicareTaxCents).toBe(baseline.federal.additionalMedicareTaxCents);
        expect(res.federal.excessSocialSecurityCreditCents).toBe(baseline.federal.excessSocialSecurityCreditCents);

        const codes = res.warnings.map((w) => w.code);
        if (rawExcess > 0) {
          const expectedCode = simpleBinding
            ? `EXCESS_SIMPLE_IRA_${multiEmployer ? "CROSS" : "SINGLE"}_EMPLOYER`
            : `EXCESS_402G_${multiEmployer ? "CROSS" : "SINGLE"}_EMPLOYER`;
          expect(codes).toContain(expectedCode);
          const warning = res.warnings.find((w) => w.code === expectedCode);
          if (taxYear >= 2023 && [code1, code2].some((code) => code === "F" || code === "S")) {
            expect(warning?.message).toContain("Roth SEP or SIMPLE");
          }
          expect(warning?.message).toContain(`April 15, ${taxYear + 1}`);
        } else {
          expect(codes.filter((code) => code.startsWith("EXCESS_") && code.endsWith("_EMPLOYER"))).toEqual([]);
        }
      },
    });
  });

  it("caps line 1h add-back at pre-tax deferrals for mixed pre-tax/Roth and adds $0 for Roth-only excess", () => {
    runProperty({
      name: "elective-deferral-roth-vs-pretax",
      runs: 140,
      baseSeed: 402002,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        primaryAge: rng.pick([35, 52, 62]),
        pretaxCents: rng.bool(0.35) ? 0 : rng.cents(1_000, 30_000, false),
        rothCents: rng.cents(10_000, 38_000, false),
        rothCode: rng.pick(ROTH_CODES),
      }),
      check: ({ taxYear, primaryAge, pretaxCents, rothCents, rothCode }) => {
        const res = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "none",
          primaryAge,
          w2s: [
            {
              id: "w-1",
              owner: "primary",
              employer: "Job One",
              box1WagesCents: 110_000_00,
              box2FedWithheldCents: 18_000_00,
              box12: pretaxCents > 0 ? [{ code: "D", amountCents: pretaxCents }] : [],
            },
            {
              id: "w-2",
              owner: "primary",
              employer: "Job Two",
              box1WagesCents: 90_000_00,
              box2FedWithheldCents: 14_000_00,
              box12: [{ code: rothCode, amountCents: rothCents }],
            },
          ],
        });
        const ceiling = oracleCeiling(taxYear, primaryAge);
        const rawExcess = Math.max(0, pretaxCents + rothCents - ceiling);
        const expectedPretaxAddBack = Math.min(rawExcess, pretaxCents);
        const expectedRothExcess = rawExcess - expectedPretaxAddBack;

        expect(res.invariants).toEqual([]);
        expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedPretaxAddBack);
        expect(res.federal.electiveDeferrals?.primary?.rothExcessCents).toBe(expectedRothExcess);
        expect(res.federal.wagesCents).toBe(200_000_00 + expectedPretaxAddBack);

        const codes = res.warnings.map((w) => w.code);
        if (rawExcess > 0 && pretaxCents > 0) {
          expect(res.warnings.some((w) => w.message.includes("Confirm the allocation"))).toBe(true);
        }
        if (rawExcess > 0 && pretaxCents === 0) {
          expect(codes).toContain("EXCESS_402G_ROTH_ONLY");
          expect(res.warnings.find((w) => w.code === "EXCESS_402G_ROTH_ONLY")?.message).not.toContain("double taxation");
          expect(codes).not.toContain("EXCESS_402G_CROSS_EMPLOYER");
        }
      },
    });
  });

  it("suppresses automatic line 1h add-back when age is omitted in the catch-up band or when W-2 ownership is uncertain", () => {
    for (const taxYear of ALL_YEARS) {
      const row = IRS_NOTICE_LIMITS[taxYear];
      const maxCombined = row.base + Math.max(row.catchUp50, row.super60To63);
      const midCatchUp = row.base + 2_000_00;

      const missingAgeInBand = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "none",
        w2s: [
          {
            id: "w-a",
            owner: "primary",
            employer: "Firm A",
            box1WagesCents: 80_000_00,
            box2FedWithheldCents: 10_000_00,
            box12: [{ code: "D", amountCents: 15_000_00 }],
          },
          {
            id: "w-b",
            owner: "primary",
            employer: "Firm B",
            box1WagesCents: 70_000_00,
            box2FedWithheldCents: 9_000_00,
            box12: [{ code: "D", amountCents: midCatchUp - 15_000_00 }],
          },
        ],
      });
      expect(missingAgeInBand.invariants).toEqual([]);
      expect(missingAgeInBand.federal.wagesCents).toBe(150_000_00);
      expect(missingAgeInBand.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
      expect(missingAgeInBand.federal.electiveDeferrals?.primary?.ageUnconfirmedSuppressed).toBe(true);
      expect(missingAgeInBand.warnings.map((w) => w.code)).toContain("ELECTIVE_DEFERRAL_AGE_UNCONFIRMED");

      const aboveMaxCeiling = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "none",
        w2s: [
          {
            id: "w-a",
            owner: "primary",
            employer: "Firm A",
            box1WagesCents: 80_000_00,
            box2FedWithheldCents: 10_000_00,
            box12: [{ code: "D", amountCents: 20_000_00 }],
          },
          {
            id: "w-b",
            owner: "primary",
            employer: "Firm B",
            box1WagesCents: 70_000_00,
            box2FedWithheldCents: 9_000_00,
            box12: [{ code: "D", amountCents: maxCombined + 1_500_00 - 20_000_00 }],
          },
        ],
      });
      expect(aboveMaxCeiling.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(1_500_00);
      expect(aboveMaxCeiling.warnings.map((w) => w.code)).toContain("ELECTIVE_DEFERRAL_AGE_UNCONFIRMED");
      expect(aboveMaxCeiling.warnings.map((w) => w.code)).toContain("EXCESS_402G_CROSS_EMPLOYER");
    }

    const uncertainOwner = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      primaryAge: 40,
      w2s: [
        {
          id: "w-1",
          owner: "primary",
          employer: "Firm A",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 15_000_00,
          box12: [{ code: "D", amountCents: 18_000_00 }],
        },
        {
          id: "w-2",
          owner: "primary",
          ownerUncertain: true,
          employer: "Firm B",
          box1WagesCents: 90_000_00,
          box2FedWithheldCents: 12_000_00,
          box12: [{ code: "D", amountCents: 12_000_00 }],
        },
      ],
    });
    expect(uncertainOwner.invariants).toEqual([]);
    expect(uncertainOwner.federal.wagesCents).toBe(190_000_00);
    expect(uncertainOwner.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
    expect(uncertainOwner.federal.electiveDeferrals?.primary?.ownerUncertainSuppressed).toBe(true);
    expect(uncertainOwner.warnings.map((w) => w.code)).toContain("EXCESS_402G_OWNER_UNCONFIRMED");
  });

  it("excludes spouse W-2 deferrals when includesSpouseWages is false and tracks primary/spouse limits independently on MFJ", () => {
    const nonJointStatuses: ReadonlyArray<{ filingStatus: FilingStatus; qss?: boolean }> = [
      { filingStatus: "single" },
      { filingStatus: "hoh" },
      { filingStatus: "mfs" },
      { filingStatus: "mfj", qss: true },
    ];
    for (const { filingStatus, qss } of nonJointStatuses) {
      const res = calculateReturn({
        taxYear: 2025,
        filingStatus,
        qualifyingSurvivingSpouse: qss,
        state: "none",
        primaryAge: 35,
        spouseAge: 35,
        w2s: [
          {
            id: "w-p",
            owner: "primary",
            employer: "Primary Co",
            box1WagesCents: 100_000_00,
            box2FedWithheldCents: 15_000_00,
            box12: [{ code: "D", amountCents: 20_000_00 }],
          },
          {
            id: "w-s1",
            owner: "spouse",
            employer: "Spouse Co 1",
            box1WagesCents: 70_000_00,
            box2FedWithheldCents: 10_000_00,
            box12: [{ code: "D", amountCents: 18_000_00 }],
          },
          {
            id: "w-s2",
            owner: "spouse",
            employer: "Spouse Co 2",
            box1WagesCents: 70_000_00,
            box2FedWithheldCents: 10_000_00,
            box12: [{ code: "D", amountCents: 18_000_00 }],
          },
        ],
      });
      expect(res.federal.electiveDeferrals?.spouse).toBeUndefined();
      expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
      expect(res.federal.wagesCents).toBe(100_000_00);
    }

    const mfj = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      primaryAge: 42,
      spouseAge: 61,
      w2s: [
        {
          id: "w-p1",
          owner: "primary",
          employer: "Alpha",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 15_000_00,
          box12: [{ code: "D", amountCents: 16_000_00 }],
        },
        {
          id: "w-p2",
          owner: "primary",
          employer: "Beta",
          box1WagesCents: 80_000_00,
          box2FedWithheldCents: 12_000_00,
          box12: [{ code: "D", amountCents: 12_000_00 }],
        },
        {
          id: "w-s1",
          owner: "spouse",
          employer: "Gamma",
          box1WagesCents: 120_000_00,
          box2FedWithheldCents: 18_000_00,
          box12: [{ code: "D", amountCents: 35_750_00 }],
        },
      ],
    });
    expect(mfj.federal.electiveDeferrals?.primary?.taxableExcessAddBackCents).toBe(3_500_00);
    expect(mfj.federal.electiveDeferrals?.spouse?.combinedLimitCents).toBe(35_750_00);
    expect(mfj.federal.electiveDeferrals?.spouse?.taxableExcessAddBackCents).toBe(0);
    expect(mfj.federal.wagesCents).toBe(303_500_00);
  });

  it("emits 2026 IRC 414(v)(7) mandatory Roth catch-up review without inferring prior wages from current pay", () => {
    const trigger = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      primaryAge: 54,
      w2s: [
        {
          id: "w-1",
          owner: "primary",
          employer: "BigTech Inc",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 45_000_00,
          box3SsWagesCents: 132_500_00,
          box5MedicareWagesCents: 132_500_00,
          box12: [{ code: "D", amountCents: 32_500_00 }],
        },
      ],
    });
    expect(trigger.invariants).toEqual([]);
    expect(trigger.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
    expect(trigger.warnings.map((w) => w.code)).toContain("MANDATORY_ROTH_CATCHUP_414V7_REVIEW");

    const rothCatchUpCompliant = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      primaryAge: 54,
      w2s: [
        {
          id: "w-1",
          owner: "primary",
          employer: "BigTech Inc",
          box1WagesCents: 220_000_00,
          box2FedWithheldCents: 45_000_00,
          box3SsWagesCents: 176_100_00,
          box12: [
            { code: "D", amountCents: 24_500_00 },
            { code: "AA", amountCents: 8_000_00 },
          ],
        },
      ],
    });
    expect(rothCatchUpCompliant.warnings.map((w) => w.code)).not.toContain("MANDATORY_ROTH_CATCHUP_414V7_REVIEW");

    const priorYear2025 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      primaryAge: 54,
      w2s: [
        {
          id: "w-1",
          owner: "primary",
          employer: "BigTech Inc",
          box1WagesCents: 220_000_00,
          box2FedWithheldCents: 45_000_00,
          box3SsWagesCents: 176_100_00,
          box12: [{ code: "D", amountCents: 31_000_00 }],
        },
      ],
    });
    expect(priorYear2025.warnings.map((w) => w.code)).not.toContain("MANDATORY_ROTH_CATCHUP_414V7_REVIEW");
  });

  it("reconciles Form 1040 line 1a, 1h, and 1z across PDF fields, transfer sheet, runtime reconciliation, and line provenance", () => {
    for (const roundingMode of ROUNDING_MODES) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        primaryAge: 38,
        w2s: [
          {
            id: "w-1",
            owner: "primary",
            employer: "Employer One",
            box1WagesCents: 100_000_40,
            box2FedWithheldCents: 15_000_00,
            box10DependentCareBenefitsCents: 3_000_00,
            box12: [{ code: "D", amountCents: 15_000_00 }],
          },
          {
            id: "w-2",
            owner: "primary",
            employer: "Employer Two",
            box1WagesCents: 80_000_00,
            box2FedWithheldCents: 12_000_00,
            box12: [{ code: "D", amountCents: 12_000_60 }],
          },
        ],
        dependentCareExpensesCents: 1_000_00,
        dependentCareQualifyingPersons: 1,
      };
      const parsed = TaxReturnInputSchema.parse(draft);
      const res = calculateReturn(draft);
      const expectedLine1a = roundingMode === "wholeDollar" ? 180_000_00 : 180_000_40;
      const expectedLine1e = 2_000_00;
      const expectedLine1h = roundingMode === "wholeDollar" ? 3_501_00 : 3_500_60;
      const expectedLine1z = expectedLine1a + expectedLine1e + expectedLine1h;

      expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedLine1h);
      expect(res.federal.wagesCents).toBe(expectedLine1z);

      const f1040 = mapForm1040Fields(draft, res);
      expect(f1040.text[FORM_1040_FIELDS.line1hOtherEarnedIncomeType]).toBe("Excess 402(g) deferrals");
      expect(f1040.text[FORM_1040_FIELDS.line1hOtherEarnedIncome]).toBe(roundingMode === "wholeDollar" ? "3,501" : "3,500.60");

      const sheet = buildFilingTransferSheet(res);
      const row1a = sheet.find((r) => r.form === "Form 1040" && r.line === "1a");
      const row1h = sheet.find((r) => r.form === "Form 1040" && r.line === "1h");
      const row1z = sheet.find((r) => r.form === "Form 1040" && r.line === "1z");
      expect(row1a?.amountCents).toBe(expectedLine1a);
      expect(row1h?.amountCents).toBe(expectedLine1h);
      expect(row1z?.amountCents).toBe(expectedLine1z);

      reconcileTransferSheet(res, sheet);
      reconcileOfficialPdfFields(draft, res, { transferSheet: sheet, form1040: f1040 });

      const prov = buildReturnProvenance(parsed, res);
      const line1zProv = prov.federal.find((l) => l.line === "1z");
      expect(line1zProv?.amountCents).toBe(expectedLine1z);
      const step1h = line1zProv?.steps.find((s) => s.ruleId === "1040.1h.excess-402g");
      expect(step1h?.amountCents).toBe(expectedLine1h);
      const totalStep = line1zProv?.steps.find((s) => s.ruleId === "1040.1z.total");
      expect(totalStep?.amountCents).toBe(expectedLine1z);
    }
  });

  it("enforces statutory 2022-2026 SIMPLE IRA caps on standalone Code S, age tiers, mixed Code D+S, suppression, and SECURE 2.0 advisory", () => {
    const mkW2 = (id: string, employer: string, code: string, amountCents: number, wages = 80_000_00, ownerUncertain?: boolean) => ({
      id,
      owner: "primary" as const,
      employer,
      box1WagesCents: wages,
      box2FedWithheldCents: 10_000_00,
      ...(ownerUncertain ? { ownerUncertain } : {}),
      box12: [{ code, amountCents }],
    });
    const run = (taxYear: TaxYear, w2s: ReturnType<typeof mkW2>[], primaryAge?: number, filingStatus: FilingStatus = "single") =>
      calculateReturn({ taxYear, filingStatus, state: "none", ...(primaryAge !== undefined ? { primaryAge } : {}), w2s });
    for (const [taxYear, simpleCents, expectedExcess] of [
      [2022, 20_000_00, 6_000_00],
      [2023, 22_000_00, 6_500_00],
      [2024, 22_500_00, 6_500_00],
      [2025, 23_000_00, 6_500_00],
      [2026, 24_000_00, 7_000_00],
    ] as const) {
      const r = run(taxYear, [mkW2("s1", "SmallCo", "S", simpleCents, 90_000_00)], 40);
      expect(r.invariants).toEqual([]);
      expect(r.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedExcess);
      expect(r.federal.wagesCents).toBe(90_000_00 + expectedExcess);
      expect(r.warnings.map((w) => w.code)).toContain("EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
    }

    const age61In2025 = run(2025, [mkW2("s61", "SmallCo", "S", 34_000_00, 120_000_00)], 61);
    expect(age61In2025.invariants).toEqual([]);
    expect(age61In2025.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(12_250_00);
    expect(age61In2025.federal.wagesCents).toBe(132_250_00);

    runProperty({
      name: "simple-ira-and-mixed-401k-caps",
      runs: 150,
      baseSeed: 408202,
      generate: (rng) => ({
        taxYear: rng.pick(ALL_YEARS),
        primaryAge: rng.pick([32, 49, 50, 58, 60, 61, 63, 65]),
        simpleCents: rng.cents(10_000, 26_000, false),
        k401Cents: rng.bool(0.45) ? 0 : rng.cents(2_000, 18_000, false),
      }),
      check: ({ taxYear, primaryAge, simpleCents, k401Cents }) => {
        const w2s = [mkW2("w-s", "Simple Co", "S", simpleCents), ...(k401Cents > 0 ? [mkW2("w-d", "Big401k Co", "D", k401Cents)] : [])];
        const res = run(taxYear, w2s, primaryAge);
        const simpleLimit = oracleSimpleCeiling(taxYear, primaryAge);
        const simpleExcess = Math.max(0, simpleCents - simpleLimit);
        const expectedExcess = Math.max(simpleExcess, Math.max(0, simpleCents + k401Cents - oracleCeiling(taxYear, primaryAge)));
        expect(res.invariants).toEqual([]);
        expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedExcess);
        expect(res.federal.wagesCents).toBe((k401Cents > 0 ? 160_000_00 : 80_000_00) + expectedExcess);
        const hasSecure2Note = res.warnings.some((w) => w.message.includes("SECURE 2.0 §117"));
        expect(hasSecure2Note).toBe(
          taxYear >= 2024 && simpleExcess > 0 && simpleCents <= oracleSimpleCeiling(taxYear, primaryAge, IRS_SIMPLE_APPLICABLE_LIMITS),
        );
      },
    });

    const inBand = run(2025, [mkW2("sm", "SmallCo", "S", 18_500_00)]);
    expect(inBand.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
    expect(inBand.federal.electiveDeferrals?.primary?.ageUnconfirmedSuppressed).toBe(true);
    expect(inBand.warnings.map((w) => w.code)).toContain("ELECTIVE_DEFERRAL_AGE_UNCONFIRMED");

    const aboveMax = run(2025, [mkW2("sm2", "SmallCo", "S", 23_000_00)]);
    expect(aboveMax.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(1_250_00);
    expect(aboveMax.warnings.map((w) => w.code)).toContain("ELECTIVE_DEFERRAL_AGE_UNCONFIRMED");

    const ownerUnc = run(2025, [mkW2("su", "SmallCo", "S", 20_000_00, 80_000_00, true)], 40, "mfj");
    expect(ownerUnc.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
    expect(ownerUnc.federal.electiveDeferrals?.primary?.ownerUncertainSuppressed).toBe(true);
    expect(ownerUnc.warnings.map((w) => w.code)).toContain("EXCESS_SIMPLE_IRA_OWNER_UNCONFIRMED");
  });
});
