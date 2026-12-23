import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapForm8949Sheets } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { ExportReconciliationError, reconcileOfficialPdfFields, reconcileTransferSheet } from "../../src/export/index.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { d } from "../../src/tax/core/params-years.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2024, 2025, 2026];

function wagesOnly(taxYear: TaxYear, filingStatus: TaxReturnInputDraft["filingStatus"], wagesCents: number): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

describe("property: qualifying surviving spouse home sale exclusion cap", () => {
  it("caps a QSS filer at the single $250,000 limit outside the two-year window and the joint $500,000 limit inside it", () => {
    runProperty({
      name: "qss-home-sale-exclusion-cap",
      runs: 30,
      baseSeed: 0x1111_0001,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wagesCents: rng.cents(20_000, 90_000, false) }),
      check: ({ taxYear, wagesCents }) => {
        const base: TaxReturnInputDraft = {
          ...wagesOnly(taxYear, "mfj", wagesCents),
          qualifyingSurvivingSpouse: true,
          homeSale: {
            salePriceCents: d(500_000),
            adjustedBasisCents: d(100_000),
            ownershipMonths: 36,
            useMonths: 36,
            partialExclusionReason: "none",
            soldWithinTwoYearsOfSpouseDeath: false,
            survivingSpouseMetJointRequirementsBeforeDeath: false,
          },
        };
        const outside = calculateReturn(base);
        expect(outside.invariants).toEqual([]);
        const outsideSale = outside.federal.individualBreaks?.homeSale;
        expect(outsideSale === undefined).toBe(false);
        if (!outsideSale) return;
        expect(outsideSale.survivingSpouseCapApplied).toBe(false);
        expect(outsideSale.applicableCapCents).toBe(d(250_000));
        expect(outsideSale.excludedGainCents).toBe(d(250_000));
        expect(outsideSale.taxableLongTermGainCents).toBe(d(150_000));
        expect(outsideSale.taxableCapitalGainCents).toBe(d(150_000));
        expect(() => reconcileOfficialPdfFields(base, outside, { form8949Sheets: mapForm8949Sheets(base, outside).sheets })).not.toThrow();

        const insideInput: TaxReturnInputDraft = {
          ...base,
          homeSale: { ...base.homeSale!, soldWithinTwoYearsOfSpouseDeath: true, survivingSpouseMetJointRequirementsBeforeDeath: true },
        };
        const inside = calculateReturn(insideInput);
        expect(inside.invariants).toEqual([]);
        const insideSale = inside.federal.individualBreaks?.homeSale;
        expect(insideSale === undefined).toBe(false);
        if (!insideSale) return;
        expect(insideSale.survivingSpouseCapApplied).toBe(true);
        expect(insideSale.applicableCapCents).toBe(d(500_000));
        expect(insideSale.excludedGainCents).toBe(d(400_000));
        expect(insideSale.taxableLongTermGainCents).toBe(0);
        expect(insideSale.taxableCapitalGainCents).toBe(0);
        expect(() =>
          reconcileOfficialPdfFields(insideInput, inside, { form8949Sheets: mapForm8949Sheets(insideInput, inside).sheets }),
        ).not.toThrow();
      },
    });
  });
});

describe("property: Schedule 1 HSA distributions are not double-reported on line 8z", () => {
  it("reports $500 gambling on 8b and $1,000 taxable HSA distributions on 8f with no 8z in both PDF export and transfer sheet", () => {
    const input: TaxReturnInputDraft = {
      ...wagesOnly(2025, "mfj", d(60_000)),
      gamblingWinningsCents: d(500),
      hsa: { coverage: "family", eligibleMonths: 12, spouseCoverage: "family", spouseEligibleMonths: 12 },
      form1099SAs: [
        { owner: "primary", box1GrossDistributionCents: d(600), qualifiedMedicalExpensesCents: 0 },
        { owner: "spouse", box1GrossDistributionCents: d(400), qualifiedMedicalExpensesCents: 0 },
      ],
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    expect(result.invariants).toEqual([]);
    expect(result.federal.gamblingWinningsCents).toBe(d(500));
    expect(result.federal.hsa?.primary.taxableDistributionCents).toBe(d(600));
    expect(result.federal.hsa?.spouse?.taxableDistributionCents).toBe(d(400));
    expect(result.federal.hsa?.part3TotalIncomeCents ?? 0).toBe(0);
    expect(result.federal.otherIncomeCents).toBe(d(1_500));

    const sheet = buildFilingTransferSheet(result);
    const sheetAmount = (form: string, line: string) => sheet.find((row) => row.form === form && row.line === line)?.amountCents;
    expect(sheetAmount("Form 1040", "Sch 1 L8b")).toBe(d(500));
    expect(sheetAmount("Form 8889", "16 (Sch 1 L8f)")).toBe(d(1_000));
    expect(sheet.some((row) => row.form === "Form 1040" && row.line === "Sch 1 L8z")).toBe(false);
    expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();

    const s1 = mapSchedule1Fields(parsed, result);
    expect(s1.text[SCHEDULE_1_FIELDS.line8bGambling]).toBe(formatIrsDollarString(d(500), "cents"));
    expect(s1.text[SCHEDULE_1_FIELDS.line8fForm8889]).toBe(formatIrsDollarString(d(1_000), "cents"));
    expect(s1.text[SCHEDULE_1_FIELDS.line8zOtherIncome]).toBeUndefined();
    const clean: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040s1: s1 }, clean);
    expect(clean).toEqual([]);
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1040s1: s1 } })).not.toThrow();

    const mutated = { ...s1, text: { ...s1.text, [SCHEDULE_1_FIELDS.line8zOtherIncome]: formatIrsDollarString(d(1_000), "cents") } };
    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040s1: mutated }, issues);
    expect(issues.some((issue) => issue.field === SCHEDULE_1_FIELDS.line8zOtherIncome && issue.code === "line_mismatch")).toBe(true);
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1040s1: mutated } })).toThrow(ExportReconciliationError);
  });
});

describe("property: IL-1040 line 5 retirement subtraction includes taxable Social Security", () => {
  it("adds $10,000 taxable Social Security and $5,000 pension on line 5 and derives line 9 from line 4 less all subtractions", () => {
    runProperty({
      name: "il-line-5-social-security-retirement-subtraction",
      runs: 30,
      baseSeed: 0x1111_0003,
      generate: (rng) => ({ taxYear: rng.pick(YEARS) }),
      check: ({ taxYear }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "IL",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "IL", box1WagesCents: 2_547_059, box2FedWithheldCents: 0 }],
          form1099Rs: [
            { id: "r1", owner: "primary", payer: "Plan", box1GrossDistributionCents: d(5_000), box2aTaxableAmountCents: d(5_000) },
          ],
          ssa1099s: [{ box5NetBenefitsCents: d(20_000), box6FederalTaxWithheldCents: 0 }],
        };
        const result = calculateReturn(TaxReturnInputSchema.parse(input));
        expect(result.invariants).toEqual([]);
        expect(result.federal.socialSecurityTaxableCents).toBe(d(10_000));
        expect(result.federal.taxableIraAndPensionCents).toBe(d(5_000));
        const line = (id: string) => result.state.lines.find((row) => row.line === id)?.amountCents;
        expect(line("4")).toBe(result.federal.agiCents);
        expect(line("5")).toBe(d(15_000));
        expect(line("9")).toBe((line("4") ?? 0) - (line("5") ?? 0));
        expect(line("9")).toBe(2_547_059);
      },
    });
  });
});

describe("property: IL-1040 QSS deceased spouse age does not add a senior exemption", () => {
  it("property: 2025 IL QSS with spouseAge 66 has the same Line 10 and Line 12 tax as spouseAge undefined", () => {
    runProperty({
      name: "il-qss-spouse-age-ignored",
      runs: 30,
      baseSeed: 0x1111_0004,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(20_000, 90_000, false),
        dependentCount: rng.int(0, 2),
      }),
      check: ({ roundingMode, wagesCents, dependentCount }) => {
        const dependents = Array.from({ length: dependentCount }, () => ({
          qualifyingChildUnder17: true,
          meetsCitizenshipRequirement: true,
          tin: "work_ssn" as const,
          age: 8,
        }));
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfj",
          qualifyingSurvivingSpouse: true,
          primaryAge: 50,
          roundingMode,
          state: "IL",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "IL", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          ...(dependents.length > 0
            ? { federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents } }
            : {}),
        };
        const withSpouseAge = calculateReturn(TaxReturnInputSchema.parse({ ...base, spouseAge: 66 }));
        const withoutSpouseAge = calculateReturn(TaxReturnInputSchema.parse(base));
        expect(withSpouseAge.invariants).toEqual([]);
        expect(withoutSpouseAge.invariants).toEqual([]);
        const line10 = (r: ReturnType<typeof calculateReturn>) => r.state.lines.find((row) => row.line === "10")?.amountCents;
        const line12 = (r: ReturnType<typeof calculateReturn>) => r.state.lines.find((row) => row.line === "12")?.amountCents;
        expect(line10(withSpouseAge)).toBe(d(2_850) * (1 + dependentCount));
        expect(line10(withSpouseAge)).toBe(line10(withoutSpouseAge));
        expect(line12(withSpouseAge)).toBe(line12(withoutSpouseAge));
        expect(withSpouseAge.state.totalTaxCents).toBe(withoutSpouseAge.state.totalTaxCents);
      },
    });
  });
});

describe("property: QSS state personal exemptions, senior counts, and 1099 withholding exclude spouse", () => {
  it("gives 2025 NJ QSS $1,000 personal exemptions and $0 withholding from spouse 1099-R", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 40,
        spouseAge: 70,
        roundingMode: "cents",
        state: "NJ",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NJ", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
        form1099Rs: [
          {
            id: "r1",
            owner: "spouse",
            payer: "Pension Trust",
            box1GrossDistributionCents: d(10_000),
            box2aTaxableAmountCents: d(10_000),
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
            state: "NJ",
            stateWithheldCents: d(500),
          },
        ],
      }),
    );
    expect(result.invariants).toEqual([]);
    expect(result.state.lines.find((row) => row.line === "30")?.amountCents).toBe(d(1_000));
    expect(result.state.lines.find((row) => row.line === "55")?.amountCents).toBe(0);
    expect(result.state.withholdingCents).toBe(0);
  });

  it("ignores spouse senior age and spouse 1099-R withholding on QSS returns across states", () => {
    runProperty({
      name: "qss-state-ignores-spouse-exemptions-and-withholding",
      runs: 30,
      baseSeed: 0x1111_0005,
      generate: (rng) => ({
        state: rng.pick(["NJ", "DE", "KS", "ME", "OH", "WI"] as const),
        wagesCents: rng.cents(30_000, 80_000, false),
        spouseStateWithheldCents: rng.cents(100, 2_000, false),
      }),
      check: ({ state, wagesCents, spouseStateWithheldCents }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfj",
          qualifyingSurvivingSpouse: true,
          primaryAge: 42,
          roundingMode: "cents",
          state,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        };
        const clean = calculateReturn(TaxReturnInputSchema.parse(base));
        const withSpouseData = calculateReturn(
          TaxReturnInputSchema.parse({
            ...base,
            spouseAge: 72,
            form1099Rs: [
              {
                id: "r1",
                owner: "spouse",
                payer: "Fund",
                box1GrossDistributionCents: d(5_000),
                box2aTaxableAmountCents: d(5_000),
                box4FedWithheldCents: 0,
                box7DistributionCode: "7",
                iraSepSimple: false,
                state,
                stateWithheldCents: spouseStateWithheldCents,
              },
            ],
          }),
        );
        expect(clean.invariants).toEqual([]);
        expect(withSpouseData.invariants).toEqual([]);
        expect(withSpouseData.state.totalTaxCents).toBe(clean.state.totalTaxCents);
        expect(withSpouseData.state.withholdingCents).toBe(clean.state.withholdingCents);
      },
    });
  });
});

describe("property: QSS statutory state fixtures for AR, KS, MN, MD, WV, CO, and PA", () => {
  const dependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, age: 8 };
  const depCredits = { primaryTin: "work_ssn" as const, specialSituations: false, dependents: [dependent] };
  const qssWages = (state: string, wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "mfj",
    qualifyingSurvivingSpouse: true,
    primaryAge: 40,
    roundingMode: "cents",
    state: state as TaxReturnInputDraft["state"],
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: state as TaxReturnInputDraft["state"],
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
      },
    ],
    ...extra,
  });

  it("gives 2025 AR QSS base personal credits for two filers plus one dependent on line 7", () => {
    const result = calculateReturn(TaxReturnInputSchema.parse(qssWages("AR", d(60_000), { federalDependentCredits: depCredits })));
    expect(result.invariants).toEqual([]);
    expect(result.state.lines.find((r) => r.line === "7")?.amountCents).toBe(8_700);
  });

  it("uses the HOH low-income tax table for 2025 AR QSS in both dependent-count tiers", () => {
    const arQss = (wagesCents: number, dependents: typeof depCredits.dependents): TaxReturnInputDraft => ({
      ...qssWages("AR", wagesCents),
      federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents },
    });
    const oneDependent = calculateReturn(TaxReturnInputSchema.parse(arQss(d(22_000), [dependent])));
    expect(oneDependent.invariants).toEqual([]);
    expect(oneDependent.state.totalTaxCents).toBe(2_400);
    const twoDependents = calculateReturn(TaxReturnInputSchema.parse(arQss(d(26_000), [dependent, dependent])));
    expect(twoDependents.invariants).toEqual([]);
    expect(twoDependents.state.totalTaxCents).toBe(5_500);
  });

  it("maps 2025 KS QSS consistently to HOH for deduction, exemption, and taxable income", () => {
    const result = calculateReturn(TaxReturnInputSchema.parse(qssWages("KS", d(60_000), { federalDependentCredits: depCredits })));
    expect(result.invariants).toEqual([]);
    const line = (id: string) => result.state.lines.find((r) => r.line === id)?.amountCents;
    expect(line("3")).toBe(618_000);
    expect(line("4")).toBe(1_380_000);
    expect(line("5")).toBe(4_002_000);
  });

  it("adds the HOH additional exemption to 2023 KS QSS personal exemptions", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({ ...qssWages("KS", d(60_000), { federalDependentCredits: depCredits }), taxYear: 2023 }),
    );
    expect(result.invariants).toEqual([]);
    const line = (id: string) => result.state.lines.find((r) => r.line === id)?.amountCents;
    expect(line("4")).toBe(675_000);
    expect(line("5")).toBe(4_725_000);
  });

  it("uses the non-MFJ MN Working Family Credit threshold for QSS", () => {
    const result = calculateReturn(TaxReturnInputSchema.parse(qssWages("MN", d(33_000), { federalDependentCredits: depCredits })));
    expect(result.invariants).toEqual([]);
    expect(result.state.refundableCreditsCents).toBe(200_320);
  });

  it("gives MD QSS no CDCC benefit at $120,000 AGI above the nonjoint cap", () => {
    const base = qssWages("MD", d(120_000), { federalDependentCredits: depCredits });
    const withoutCare = calculateReturn(TaxReturnInputSchema.parse(base));
    const withCare = calculateReturn(
      TaxReturnInputSchema.parse({ ...base, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 }),
    );
    expect(withoutCare.invariants).toEqual([]);
    expect(withCare.invariants).toEqual([]);
    expect(withCare.federal.childAndDependentCareCreditCents).toBe(60_000);
    expect(withCare.state.lines.find((r) => r.line === "21")?.amountCents).toBe(withCare.state.totalTaxCents);
    expect(withoutCare.state.totalTaxCents - withCare.state.totalTaxCents).toBe(14_250);
  });

  it("applies the $50,000 WV Social Security exclusion threshold to QSS", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse(
        qssWages("WV", d(63_000), {
          primaryAge: 60,
          ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(20_000), box6FederalTaxWithheldCents: 0 }],
        }),
      ),
    );
    expect(result.invariants).toEqual([]);
    expect(result.federal.agiCents).toBe(d(80_000));
    expect(result.state.lines.find((r) => r.line === "3s")?.amountCents).toBe(1_105_000);
  });

  it("caps the 2025 CO age-60 Social Security subtraction at $20,000 for QSS above the nonjoint limit", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse(
        qssWages("CO", d(60_000), {
          primaryAge: 60,
          ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(30_000), box6FederalTaxWithheldCents: 0 }],
        }),
      ),
    );
    expect(result.invariants).toEqual([]);
    expect(result.federal.agiCents).toBe(d(85_500));
    expect(result.state.lines.find((r) => r.line === "2a")?.amountCents).toBe(2_000_000);
  });

  it("excludes deceased-spouse 1099-NEC from PA compensation for QSS", () => {
    const base = qssWages("PA", d(50_000));
    const nec = {
      id: "n1",
      owner: "spouse" as const,
      payer: "Client",
      box1NonemployeeCompensationCents: d(10_000),
      box4FedWithheldCents: 0,
    };
    const withoutNec = calculateReturn(TaxReturnInputSchema.parse(base));
    const withNec = calculateReturn(TaxReturnInputSchema.parse({ ...base, form1099Necs: [nec] }));
    expect(withoutNec.invariants).toEqual([]);
    expect(withNec.invariants).toEqual([]);
    expect(withNec.state.taxableIncomeCents).toBe(5_000_000);
    expect(withNec.state.totalTaxCents).toBe(153_500);
    expect(withNec.state.taxableIncomeCents).toBe(withoutNec.state.taxableIncomeCents);
    expect(withNec.state.totalTaxCents).toBe(withoutNec.state.totalTaxCents);
  });

  it("gives WV QSS an additional personal exemption on line 6", () => {
    const result = calculateReturn(TaxReturnInputSchema.parse(qssWages("WV", d(60_000), { federalDependentCredits: depCredits })));
    expect(result.invariants).toEqual([]);
    const line = (id: string) => result.state.lines.find((r) => r.line === id)?.amountCents;
    expect(line("6")).toBe(600_000);
    expect(line("7")).toBe(5_400_000);
  });

  it("maps AL QSS to Head of Household for deduction, exemption, and tax in lines 3, 6, and 7", () => {
    const result = calculateReturn(TaxReturnInputSchema.parse(qssWages("AL", d(20_000), { federalDependentCredits: depCredits })));
    expect(result.invariants).toEqual([]);
    const line = (id: string) => result.state.lines.find((r) => r.line === id)?.amountCents;
    expect(line("3")).toBe(520_000);
    expect(line("6")).toBe(1_080_000);
    expect(line("7")).toBe(50_000);
  });

  it("excludes spouse SSA-1099 benefits on a CO QSS return", () => {
    const base = qssWages("CO", d(60_000), {
      primaryAge: 67,
      ssa1099s: [
        { recipient: "primary", box5NetBenefitsCents: d(10_000), box6FederalTaxWithheldCents: 0 },
        { recipient: "spouse", box5NetBenefitsCents: d(10_000), box6FederalTaxWithheldCents: 0 },
      ],
    });
    const withSpouseSsa = calculateReturn(TaxReturnInputSchema.parse(base));
    const withoutSpouseSsa = calculateReturn(
      TaxReturnInputSchema.parse({
        ...base,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(10_000), box6FederalTaxWithheldCents: 0 }],
      }),
    );
    expect(withSpouseSsa.invariants).toEqual([]);
    expect(withoutSpouseSsa.invariants).toEqual([]);
    expect(withSpouseSsa.federal.agiCents).toBe(6_850_000);
    expect(withSpouseSsa.state.lines.find((r) => r.line === "2a")?.amountCents).toBe(850_000);
    expect(withoutSpouseSsa.federal.agiCents).toBe(withSpouseSsa.federal.agiCents);
    expect(withoutSpouseSsa.state.lines.find((r) => r.line === "2a")?.amountCents).toBe(850_000);
    expect(withoutSpouseSsa.state.totalTaxCents).toBe(withSpouseSsa.state.totalTaxCents);
  });

  it("applies MD CDCC $2,000 nonjoint phaseout steps to QSS at $111,000", () => {
    const base = qssWages("MD", d(111_000), { federalDependentCredits: depCredits });
    const withoutCare = calculateReturn(TaxReturnInputSchema.parse(base));
    const withCare = calculateReturn(
      TaxReturnInputSchema.parse({ ...base, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 }),
    );
    expect(withoutCare.invariants).toEqual([]);
    expect(withCare.invariants).toEqual([]);
    expect(withCare.federal.childAndDependentCareCreditCents).toBe(60_000);
    expect((withCare.state.lines.find((r) => r.line === "21")?.amountCents ?? 0) - withCare.state.totalTaxCents).toBe(11_328);
  });

  it("applies MD CDCC $3,000 joint phaseout steps to MFJ at $111,000", () => {
    const base: TaxReturnInputDraft = {
      ...qssWages("MD", d(111_000), { federalDependentCredits: depCredits }),
      qualifyingSurvivingSpouse: false,
      w2s: [
        { id: "w1", owner: "primary", employer: "Acme", state: "MD", box1WagesCents: d(60_000), box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "Beta", state: "MD", box1WagesCents: d(51_000), box2FedWithheldCents: 0 },
      ],
    };
    const withoutCare = calculateReturn(TaxReturnInputSchema.parse(base));
    const withCare = calculateReturn(
      TaxReturnInputSchema.parse({ ...base, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 }),
    );
    expect(withoutCare.invariants).toEqual([]);
    expect(withCare.invariants).toEqual([]);
    expect(withCare.federal.childAndDependentCareCreditCents).toBe(60_000);
    expect((withCare.state.lines.find((r) => r.line === "21")?.amountCents ?? 0) - withCare.state.totalTaxCents).toBe(15_168);
  });

  it("holds the MD CDCC joint rate through $53,000.99 and drops it at $53,001.00", () => {
    const mfjAt = (wagesCents: number): TaxReturnInputDraft => {
      const base = qssWages("MD", d(30_000), { federalDependentCredits: depCredits });
      const spouseW2 = { ...base.w2s![0]!, id: "w2", owner: "spouse" as const, box1WagesCents: wagesCents - d(30_000) };
      return { ...base, qualifyingSurvivingSpouse: false, w2s: [...base.w2s!, spouseW2] };
    };
    const benefitAt = (wagesCents: number) => {
      const base = mfjAt(wagesCents);
      const withoutCare = calculateReturn(TaxReturnInputSchema.parse(base));
      const withCare = calculateReturn(
        TaxReturnInputSchema.parse({ ...base, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 }),
      );
      expect(withCare.federal.agiCents).toBe(wagesCents);
      return withoutCare.state.totalTaxCents - withCare.state.totalTaxCents;
    };
    expect(benefitAt(d(53_000) + 99)).toBe(benefitAt(d(53_000)));
    expect(benefitAt(d(53_001))).toBeLessThan(benefitAt(d(53_000) + 99));
  });
});

describe("property: QSS with no dependents matches Single state tax in PA and MO", () => {
  const wagesDraft = (state: "PA" | "MO", taxYear: TaxYear, filingStatus: "mfj" | "single", wagesCents: number): TaxReturnInputDraft => ({
    taxYear,
    filingStatus,
    ...(filingStatus === "mfj" ? { qualifyingSurvivingSpouse: true } : {}),
    roundingMode: "cents",
    state,
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  });

  it("gives PA QSS filers the same taxable income, tax, and refundable credits as Single at $30,000 or more", () => {
    runProperty({
      name: "qss-pa-matches-single-state-tax",
      runs: 30,
      baseSeed: 0x1111_0006,
      generate: (rng) => ({ state: rng.pick(["PA"] as const), taxYear: rng.pick(YEARS), wagesCents: rng.cents(30_000, 90_000, false) }),
      check: ({ state, taxYear, wagesCents }) => {
        const qss = calculateReturn(TaxReturnInputSchema.parse(wagesDraft(state, taxYear, "mfj", wagesCents)));
        const single = calculateReturn(TaxReturnInputSchema.parse(wagesDraft(state, taxYear, "single", wagesCents)));
        expect(qss.invariants).toEqual([]);
        expect(single.invariants).toEqual([]);
        expect(qss.state.taxableIncomeCents).toBe(single.state.taxableIncomeCents);
        expect(qss.state.totalTaxCents).toBe(single.state.totalTaxCents);
        expect(qss.state.refundableCreditsCents ?? 0).toBe(single.state.refundableCreditsCents ?? 0);
      },
    });
  });

  it("gives MO QSS filers the same taxable income, tax, and refundable credits as Single below the federal standard deductions", () => {
    runProperty({
      name: "qss-mo-matches-single-state-tax",
      runs: 20,
      baseSeed: 0x1111_0007,
      generate: (rng) => ({ wagesCents: rng.cents(8_000, 14_000, false) }),
      check: ({ wagesCents }) => {
        const qss = calculateReturn(TaxReturnInputSchema.parse(wagesDraft("MO", 2025, "mfj", wagesCents)));
        const single = calculateReturn(TaxReturnInputSchema.parse(wagesDraft("MO", 2025, "single", wagesCents)));
        expect(qss.invariants).toEqual([]);
        expect(single.invariants).toEqual([]);
        expect(qss.state.taxableIncomeCents).toBe(single.state.taxableIncomeCents);
        expect(qss.state.totalTaxCents).toBe(single.state.totalTaxCents);
        expect(qss.state.refundableCreditsCents ?? 0).toBe(single.state.refundableCreditsCents ?? 0);
      },
    });
  });
});

describe("property: QSS flag on non-MFJ statuses does not change KS, AL, AR, or WV state tax", () => {
  it("gives TY2025 KS Single with QSS flag the Single deduction and exemption at $60,000 wages", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        qualifyingSurvivingSpouse: true,
        primaryAge: 40,
        roundingMode: "cents",
        state: "KS",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "KS", box1WagesCents: d(60_000), box2FedWithheldCents: 0 }],
      }),
    );
    expect(result.invariants).toEqual([]);
    expect(result.state.taxableIncomeCents).toBe(4_723_500);
  });

  it("property: toggling QSS on Single, MFS, and HOH leaves KS, AL, AR, and WV calculations identical", () => {
    runProperty({
      name: "qss-flag-ignored-on-non-mfj-state-tax",
      runs: 30,
      baseSeed: 0x1111_0008,
      generate: (rng) => ({
        state: rng.pick(["KS", "AL", "AR", "WV"] as const),
        filingStatus: rng.pick(["single", "mfs", "hoh"] as const),
        wagesCents: rng.cents(20_000, 90_000, false),
      }),
      check: ({ state, filingStatus, wagesCents }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus,
          primaryAge: 40,
          roundingMode: "cents",
          state,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        };
        const withoutQss = calculateReturn(TaxReturnInputSchema.parse(base));
        const withQss = calculateReturn(TaxReturnInputSchema.parse({ ...base, qualifyingSurvivingSpouse: true }));
        expect(withoutQss.invariants).toEqual([]);
        expect(withQss.invariants).toEqual([]);
        expect(withQss.state.taxableIncomeCents).toBe(withoutQss.state.taxableIncomeCents);
        expect(withQss.state.totalTaxCents).toBe(withoutQss.state.totalTaxCents);
        expect(withQss.state.withholdingCents).toBe(withoutQss.state.withholdingCents);
        expect(withQss.state.refundableCreditsCents ?? 0).toBe(withoutQss.state.refundableCreditsCents ?? 0);
      },
    });
  });
});
