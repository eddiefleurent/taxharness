import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { seniorCount } from "../../src/tax/states/brackets.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { applyRationalTestRate, SeededRng } from "../helpers/property-harness.js";

describe("schema, export, and Social Security parity properties", () => {
  it("IRC § 86 Social Security taxability obeys boundedness, monotonicity, withholding conservation, zero-SS identity, and export parity", () => {
    const rng = new SeededRng(20261207);
    const statuses: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
    const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];

    for (let i = 0; i < 80; i++) {
      const filingStatus = rng.pick(statuses);
      const roundingMode = rng.pick(modes);
      const allowSub = roundingMode === "cents";
      const mfsLivedApartAllYear = filingStatus === "mfs" ? rng.pick([undefined, true, false]) : undefined;
      const gross1 = rng.cents(0, 45_000, allowSub);
      const gross2 = rng.bool(0.35) ? rng.cents(0, 35_000, allowSub) : 0;
      const fed1 = gross1 > 0 ? rng.cents(0, 5_000, allowSub) : 0;
      const fed2 = gross2 > 0 ? rng.cents(0, 3_000, allowSub) : 0;
      const wages = rng.cents(0, 120_000, allowSub);
      const taxExempt = rng.bool(0.3) ? rng.cents(0, 10_000, allowSub) : 0;

      const ssa1099s = [
        ...(gross1 > 0 ? [{ box5NetBenefitsCents: gross1, box6FederalTaxWithheldCents: fed1, recipient: "primary" as const }] : []),
        ...(gross2 > 0 ? [{ box5NetBenefitsCents: gross2, box6FederalTaxWithheldCents: fed2, recipient: "spouse" as const }] : []),
      ];

      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus,
        roundingMode,
        mfsLivedApartAllYear,
        w2s: wages > 0 ? [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: 0 }] : [],
        form1099Ints: taxExempt > 0 ? [{ id: "i1", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: taxExempt }] : [],
        ssa1099s,
      };

      const res = calculateReturn(input);
      const includesSpouse = filingStatus === "mfj";
      const totalGross = gross1 + (includesSpouse ? gross2 : 0);
      const totalFedWithheld = fed1 + (includesSpouse ? fed2 : 0);
      const f1040 = mapForm1040Fields(input, res);
      const sheet = buildFilingTransferSheet(res);
      const expectedMfsLivedApartChecked = totalGross > 0 && filingStatus === "mfs" && mfsLivedApartAllYear === true;

      expect(f1040.checkboxes[FORM_1040_FIELDS.line6dMfsLivedApart]).toBe(expectedMfsLivedApartChecked);
      expect(sheet.some((l) => l.form === "Form 1040" && l.line === "6d")).toBe(expectedMfsLivedApartChecked);

      if (totalGross === 0) {
        expect(res.federal.socialSecurityGrossCents).toBe(undefined);
        expect(res.federal.socialSecurityTaxableCents).toBe(undefined);
        expect(f1040.text[FORM_1040_FIELDS.line6aSocialSecurityBenefits]).toBe(undefined);
        expect(f1040.text[FORM_1040_FIELDS.line6bSocialSecurityTaxable]).toBe(undefined);
      } else {
        const taxable = res.federal.socialSecurityTaxableCents ?? 0;
        const maxTaxable = applyRationalTestRate(totalGross, 85n, 100n, roundingMode === "wholeDollar");

        expect(res.federal.socialSecurityGrossCents).toBe(totalGross);
        expect(taxable).toBeGreaterThanOrEqual(0);
        expect(taxable).toBeLessThanOrEqual(maxTaxable);
        expect(res.federal.totalWithheldCents).toBe(totalFedWithheld);

        const hasMfsWarn = res.warnings.some((w) => w.code === "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK");
        expect(hasMfsWarn).toBe(filingStatus === "mfs" && mfsLivedApartAllYear === undefined);

        const higherIncomeRes = calculateReturn({
          ...input,
          w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wages + 1_000_000, box2FedWithheldCents: 0 }],
        });
        expect(higherIncomeRes.federal.socialSecurityTaxableCents ?? 0).toBeGreaterThanOrEqual(taxable);

        const higherSsRes = calculateReturn({
          ...input,
          ssa1099s: [
            { box5NetBenefitsCents: gross1 + 500_000, box6FederalTaxWithheldCents: fed1, recipient: "primary" },
            ...(gross2 > 0 ? [{ box5NetBenefitsCents: gross2, box6FederalTaxWithheldCents: fed2, recipient: "spouse" as const }] : []),
          ],
        });
        expect(higherSsRes.federal.socialSecurityTaxableCents ?? 0).toBeGreaterThanOrEqual(taxable);

        const extraWithholdingCents = 100_000;
        const extraWithholdingInput: TaxReturnInputDraft = {
          ...input,
          ssa1099s: [
            { box5NetBenefitsCents: gross1, box6FederalTaxWithheldCents: fed1 + extraWithholdingCents, recipient: "primary" },
            ...(gross2 > 0 ? [{ box5NetBenefitsCents: gross2, box6FederalTaxWithheldCents: fed2, recipient: "spouse" as const }] : []),
          ],
        };
        const extraWithholdingRes = calculateReturn(extraWithholdingInput);
        expect(extraWithholdingRes.federal.socialSecurityTaxableCents).toBe(res.federal.socialSecurityTaxableCents);
        expect(extraWithholdingRes.federal.totalTaxCents).toBe(res.federal.totalTaxCents);
        expect(extraWithholdingRes.federal.totalWithheldCents).toBe(res.federal.totalWithheldCents + extraWithholdingCents);
        expect(extraWithholdingRes.federal.refundOrOwedCents).toBe(res.federal.refundOrOwedCents + extraWithholdingCents);
        const extraF1040 = mapForm1040Fields(extraWithholdingInput, extraWithholdingRes);
        expect(extraF1040.text[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe(
          formatIrsDollarString(extraWithholdingRes.federal.totalWithheldCents, roundingMode),
        );
        expect(extraF1040.text[FORM_1040_FIELDS.line25cOtherWithholding]).toBe(formatIrsDollarString(0, roundingMode));

        expect(f1040.text[FORM_1040_FIELDS.line6aSocialSecurityBenefits] !== undefined).toBe(true);
        expect(f1040.text[FORM_1040_FIELDS.line6bSocialSecurityTaxable] !== undefined).toBe(true);
        expect(sheet.some((l) => l.form === "Form 1040" && l.line === "6a" && l.amountCents === totalGross)).toBe(true);
        if (taxable > 0) {
          expect(sheet.some((l) => l.form === "Form 1040" && l.line === "6b" && l.amountCents === taxable)).toBe(true);
        }
      }
      expect(res.invariants).toEqual([]);
    }
  });

  it("IRC § 86 matches exact IRS Pub 915 numeric boundary oracles and Form 1040 export", () => {
    const cases: readonly {
      filingStatus: FilingStatus;
      mfsLivedApartAllYear?: boolean;
      grossCents: number;
      wagesCents: number;
      expectedTaxableCents: number;
    }[] = [
      { filingStatus: "single", grossCents: 2_000_000, wagesCents: 1_400_000, expectedTaxableCents: 0 },
      { filingStatus: "single", grossCents: 2_000_000, wagesCents: 2_000_000, expectedTaxableCents: 250_000 },
      { filingStatus: "single", grossCents: 2_000_000, wagesCents: 3_000_000, expectedTaxableCents: 960_000 },
      { filingStatus: "single", grossCents: 2_000_000, wagesCents: 8_000_000, expectedTaxableCents: 1_700_000 },
      { filingStatus: "mfj", grossCents: 3_000_000, wagesCents: 1_600_000, expectedTaxableCents: 0 },
      { filingStatus: "mfj", grossCents: 3_000_000, wagesCents: 2_300_000, expectedTaxableCents: 300_000 },
      { filingStatus: "mfj", grossCents: 3_000_000, wagesCents: 3_500_000, expectedTaxableCents: 1_110_000 },
      { filingStatus: "mfs", mfsLivedApartAllYear: false, grossCents: 2_000_000, wagesCents: 500_000, expectedTaxableCents: 1_275_000 },
      { filingStatus: "mfs", mfsLivedApartAllYear: false, grossCents: 2_000_000, wagesCents: 1_500_000, expectedTaxableCents: 1_700_000 },
      { filingStatus: "mfs", mfsLivedApartAllYear: true, grossCents: 2_000_000, wagesCents: 1_400_000, expectedTaxableCents: 0 },
      { filingStatus: "mfs", mfsLivedApartAllYear: true, grossCents: 2_000_000, wagesCents: 2_000_000, expectedTaxableCents: 250_000 },
      { filingStatus: "mfs", mfsLivedApartAllYear: true, grossCents: 2_000_000, wagesCents: 3_000_000, expectedTaxableCents: 960_000 },
    ];
    for (const c of cases) {
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: c.filingStatus,
        mfsLivedApartAllYear: c.mfsLivedApartAllYear,
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
        ssa1099s: [{ box5NetBenefitsCents: c.grossCents, box6FederalTaxWithheldCents: 0 }],
      };
      const res = calculateReturn(input);
      expect(res.federal.socialSecurityTaxableCents).toBe(c.expectedTaxableCents);

      const f1040 = mapForm1040Fields(input, res);
      expect(f1040.text[FORM_1040_FIELDS.line6aSocialSecurityBenefits]).toBe(formatIrsDollarString(c.grossCents, res.federal.roundingMode));
      expect(f1040.text[FORM_1040_FIELDS.line6bSocialSecurityTaxable]).toBe(
        formatIrsDollarString(c.expectedTaxableCents, res.federal.roundingMode),
      );
      expect(f1040.checkboxes[FORM_1040_FIELDS.line6dMfsLivedApart]).toBe(c.filingStatus === "mfs" && c.mfsLivedApartAllYear === true);
    }
  });

  it("ScheduleA.realEstateTaxesCents adds to SALT under federal cap and preserves backwards compatibility", () => {
    const rng = new SeededRng(20261208);
    for (let i = 0; i < 40; i++) {
      const filingStatus = rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]);
      const salt = rng.cents(0, 25_000);
      const realEstate = rng.cents(0, 25_000);
      const mortgage = rng.cents(0, 30_000);

      const baseInput: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus,
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
        scheduleA: { stateAndLocalTaxesCents: salt, realEstateTaxesCents: realEstate, mortgageInterestCents: mortgage },
      };
      const combinedInput: TaxReturnInputDraft = {
        ...baseInput,
        scheduleA: { stateAndLocalTaxesCents: salt + realEstate, mortgageInterestCents: mortgage },
      };

      const resWithRealEstate = calculateReturn(baseInput);
      const resCombined = calculateReturn(combinedInput);
      expect(resWithRealEstate.federal.scheduleA?.saltCappedCents).toBe(resCombined.federal.scheduleA?.saltCappedCents);
      expect(resWithRealEstate.federal.deductionCents).toBe(resCombined.federal.deductionCents);

      if (resWithRealEstate.federal.deductionUsed === "itemized" && salt + realEstate > 0) {
        const sa = mapScheduleAFields(TaxReturnInputSchema.parse(baseInput), resWithRealEstate);
        expect(sa.text[SCHEDULE_A_FIELDS.line5dStateAndLocalTaxes] !== undefined).toBe(true);
        if (realEstate > 0) {
          expect(sa.text[SCHEDULE_A_FIELDS.line5bRealEstateTaxes] !== undefined).toBe(true);
        }
      }
    }

    const withoutField = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      scheduleA: { stateAndLocalTaxesCents: 800_000, mortgageInterestCents: 1_200_000 },
    });
    const withZero = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      scheduleA: { stateAndLocalTaxesCents: 800_000, realEstateTaxesCents: 0, mortgageInterestCents: 1_200_000 },
    });
    expect(withoutField.federal.deductionCents).toBe(withZero.federal.deductionCents);
  });

  it("primaryAge and spouseAge drive standard deduction, OBBB senior deduction, and state seniorCount", () => {
    const rng = new SeededRng(20261209);
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    const statuses: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];

    for (let i = 0; i < 40; i++) {
      const taxYear = rng.pick(years);
      const filingStatus = rng.pick(statuses);
      const primaryAge = rng.int(20, 95);
      const spouseAge = rng.int(20, 95);
      const p65 = primaryAge >= 65;
      const s65 = spouseAge >= 65;

      const byExactAge: TaxReturnInputDraft = {
        taxYear,
        filingStatus,
        primaryAge,
        spouseAge,
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      };
      const byBoolean: TaxReturnInputDraft = {
        taxYear,
        filingStatus,
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
        obbbDeductions: { primaryAge65OrOlder: p65, spouseAge65OrOlder: s65 },
      };

      const resAge = calculateReturn(byExactAge);
      const resBool = calculateReturn(byBoolean);
      expect(resAge.federal.deductionCents).toBe(resBool.federal.deductionCents);
      expect(resAge.federal.obbbDeductions?.seniorDeductionCents ?? 0).toBe(resBool.federal.obbbDeductions?.seniorDeductionCents ?? 0);
      expect(seniorCount(TaxReturnInputSchema.parse(byExactAge))).toBe((p65 ? 1 : 0) + (filingStatus === "mfj" && s65 ? 1 : 0));
    }
  });

  it("return-merge preserves primaryAge, spouseAge, realEstateTaxesCents, and dependent fields", () => {
    const merged = mergeIngestBatch(
      {
        taxInput: {
          taxYear: 2025,
          filingStatus: "mfj",
          primaryAge: 67,
          federalDependentCredits: { dependents: [{ age: 12, isDisabled: true }] },
        },
        audit: [],
        importWarnings: [],
        totalCostUsd: 0,
      },
      {
        taxInput: {
          taxYear: 2025,
          filingStatus: "mfj",
          spouseAge: 65,
          scheduleA: { stateAndLocalTaxesCents: 400_000, realEstateTaxesCents: 300_000 },
        },
      },
    );
    expect(merged.taxInput.primaryAge).toBe(67);
    expect(merged.taxInput.spouseAge).toBe(65);
    expect(merged.taxInput.scheduleA?.realEstateTaxesCents).toBe(300_000);
    expect(merged.taxInput.federalDependentCredits?.dependents?.[0]).toEqual({ age: 12, isDisabled: true });
  });

  it("Form 8962 householdIncomeCents includes nontaxable Social Security benefits per IRC § 36B(d)(2)(B)(iii)", () => {
    const form8962 = {
      familySize: 1,
      region: "contiguous" as const,
      annual: { enrollmentPremiumsCents: 1_200_000, slcspCents: 1_100_000, aptcCents: 800_000 },
    };
    const withSs = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 1_958_800, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 3_000_000, box6FederalTaxWithheldCents: 0 }],
      form8962,
    });
    expect(withSs.federal.socialSecurityGrossCents).toBe(3_000_000);
    expect(withSs.federal.socialSecurityTaxableCents).toBe(500_000);
    expect(withSs.federal.form8962?.householdIncomeCents).toBe(withSs.federal.agiCents + 2_500_000);

    const sameAgiNoSs = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: withSs.federal.agiCents, box2FedWithheldCents: 0 }],
      form8962,
    });
    expect(withSs.federal.form8962!.totalPtcCents).toBeLessThan(sameAgiNoSs.federal.form8962!.totalPtcCents);
    expect(withSs.federal.excessAptcRepaymentCents).toBeGreaterThanOrEqual(sameAgiNoSs.federal.excessAptcRepaymentCents);
  });

  it("Virginia Schedule A lines 5b and 5c are not capped at the federal SALT cap", () => {
    const vaBase = (realEstateTaxesCents: number, taxYear: TaxYear) =>
      calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "VA",
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
        scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents, mortgageInterestCents: 1_200_000 },
      }).state;

    expect(vaBase(1_000_000, 2024).taxableIncomeCents - vaBase(2_500_000, 2024).taxableIncomeCents).toBe(1_500_000);
    expect(vaBase(4_000_000, 2025).taxableIncomeCents - vaBase(5_000_000, 2025).taxableIncomeCents).toBe(1_000_000);
  });

  it("DE and DC separate-spouse calculations honor primaryAge: 70 without obbbDeductions checkbox", () => {
    const baseInput = (state: "DE" | "DC", overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "mfj",
      state,
      w2s: [
        { id: "w1", owner: "primary", employer: "E1", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "E2", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
      ],
      ...overrides,
    });

    for (const code of ["DE", "DC"] as const) {
      const ageTax = calculateReturn(baseInput(code, { primaryAge: 70 })).state.totalTaxCents;
      const boxTax = calculateReturn(baseInput(code, { obbbDeductions: { primaryAge65OrOlder: true } })).state.totalTaxCents;
      const youngTax = calculateReturn(baseInput(code, { primaryAge: 50 })).state.totalTaxCents;
      expect(ageTax).toBe(boxTax);
      expect(ageTax).toBeLessThan(youngTax);
    }
  });

  it("WV reduces the $8,000 senior deduction by the Social Security subtraction", () => {
    const wvFor = (wagesCents: number, grossSsCents: number) =>
      calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 68,
        state: "WV",
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        ssa1099s: grossSsCents > 0 ? [{ box5NetBenefitsCents: grossSsCents, box6FederalTaxWithheldCents: 0 }] : [],
      });

    const highSs = wvFor(3_000_000, 2_000_000);
    const highSsTaxable = highSs.federal.socialSecurityTaxableCents!;
    expect(highSsTaxable).toBeGreaterThan(800_000);
    const wvHigh = highSs.state;
    expect(wvHigh.taxableIncomeCents).toBe(highSs.federal.agiCents - highSsTaxable - 200_000);

    const partialSs = wvFor(2_000_000, 2_000_000);
    const partialSsTaxable = partialSs.federal.socialSecurityTaxableCents!;
    expect(partialSsTaxable).toBe(250_000);
    const wvPartial = partialSs.state;
    expect(wvPartial.taxableIncomeCents).toBe(partialSs.federal.agiCents - 800_000 - 200_000);
  });

  it("NM Social Security exemption applies at exactly $100,000 Single AGI and phases out above", () => {
    const nmAt = (wagesCents: number) => {
      const res = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "NM",
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
      });
      return { res, nm: res.state };
    };
    const atLimit = nmAt(8_300_000);
    expect(atLimit.res.federal.agiCents).toBe(10_000_000);
    const overLimit = nmAt(8_300_001);
    expect(overLimit.res.federal.agiCents).toBe(10_000_001);
    expect(overLimit.nm.taxableIncomeCents - atLimit.nm.taxableIncomeCents).toBe(atLimit.res.federal.socialSecurityTaxableCents! + 1);
  });

  it("Form 1040 Line 25a is $0 when $0.50 1099 and $0.50 SSA-1099 withholding combine in wholeDollar mode", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 10_000, box4FedWithheldCents: 50 }],
      ssa1099s: [{ box5NetBenefitsCents: 1_000_000, box6FederalTaxWithheldCents: 50 }],
    };
    const res = calculateReturn(input);
    expect(res.federal.totalWithheldCents).toBe(100);
    const f1040 = mapForm1040Fields(input, res);
    expect(f1040.text[FORM_1040_FIELDS.line25aW2Withholding]).toBe("0");
    expect(f1040.text[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe("1");
  });

  it("blocks MFS filing readiness until mfsLivedApartAllYear is set and applies IRC § 86(c)(1)(C) thresholds independently", () => {
    const rng = new SeededRng(20261210);
    const statuses: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
    const apartChoices: readonly (boolean | undefined)[] = [undefined, true, false];

    const expectedIrc86TaxableCents = (
      grossSsCents: number,
      otherIncomeCents: number,
      baseCents: number,
      adjustedBaseCents: number,
    ): number => {
      const provisionalCents = otherIncomeCents + Math.round(grossSsCents / 2);
      if (provisionalCents <= baseCents) return 0;
      const cap85Cents = Math.round((grossSsCents * 85) / 100);
      if (baseCents === 0 && adjustedBaseCents === 0) {
        return Math.min(cap85Cents, Math.round((provisionalCents * 85) / 100));
      }
      const tier1Cents = Math.min(Math.round(grossSsCents / 2), Math.round((provisionalCents - baseCents) / 2));
      if (provisionalCents <= adjustedBaseCents) return tier1Cents;
      const tier1CapCents = Math.round((adjustedBaseCents - baseCents) / 2);
      const tier2Cents = Math.round(((provisionalCents - adjustedBaseCents) * 85) / 100);
      return Math.min(cap85Cents, Math.min(tier1Cents, tier1CapCents) + tier2Cents);
    };

    for (let i = 0; i < 60; i++) {
      const filingStatus = rng.pick(statuses);
      const mfsLivedApartAllYear = filingStatus === "mfs" ? rng.pick(apartChoices) : undefined;
      const grossSsCents = rng.int(1, 200) * 20_000;
      const wagesCents = rng.int(0, 300) * 20_000;
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus,
        roundingMode: "wholeDollar",
        state: "none",
        federalDependentCredits: { dependents: [] },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 0,
          meetsAgeAndResidencyRules: false,
          allRequiredSsnsValidForEmployment: true,
          canBeClaimedAsDependent: false,
          isQualifyingChildOfAnother: false,
        },
        spouseItemizes: filingStatus === "mfs" ? false : undefined,
        mfsLivedApartAllYear,
        form2210: { letIrsCalculatePenalty: true },
        reviewedWarnings: filingStatus === "hoh" ? ["HOH_NO_QUALIFYING_PERSON"] : undefined,
        w2s: wagesCents > 0 ? [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }] : [],
        ssa1099s: [{ box5NetBenefitsCents: grossSsCents, box6FederalTaxWithheldCents: 0, recipient: "primary" }],
      };

      const res = calculateReturn(input);
      const readiness = filingReadiness(input, res);
      const shouldBlock = filingStatus === "mfs" && mfsLivedApartAllYear === undefined;
      expect(readiness.status).toBe(shouldBlock ? "draft" : "ready");
      expect(readiness.reasons.some((r) => r.code === "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK")).toBe(shouldBlock);
      expect(readiness.manualSteps.some((s) => s.code === "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK")).toBe(shouldBlock);
      expect(res.invariants).toEqual([]);

      if (filingStatus === "mfs") {
        const apartInput: TaxReturnInputDraft = { ...input, mfsLivedApartAllYear: true };
        const apartRes = calculateReturn(apartInput);
        const apartReadiness = filingReadiness(apartInput, apartRes);
        expect(apartReadiness.status).toBe("ready");
        expect(apartReadiness.reasons.some((r) => r.code === "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK")).toBe(false);
        expect(apartRes.federal.socialSecurityTaxableCents).toBe(expectedIrc86TaxableCents(grossSsCents, wagesCents, 2_500_000, 3_400_000));

        const togetherInput: TaxReturnInputDraft = { ...input, mfsLivedApartAllYear: false };
        const togetherRes = calculateReturn(togetherInput);
        const togetherReadiness = filingReadiness(togetherInput, togetherRes);
        expect(togetherReadiness.status).toBe("ready");
        expect(togetherReadiness.reasons.some((r) => r.code === "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK")).toBe(false);
        expect(togetherRes.federal.socialSecurityTaxableCents).toBe(expectedIrc86TaxableCents(grossSsCents, wagesCents, 0, 0));
      }
    }

    for (const nonPositiveGrossCents of [0, -100_000]) {
      const mfsNonPositive: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "mfs",
        roundingMode: "wholeDollar",
        state: "none",
        federalDependentCredits: { dependents: [] },
        spouseItemizes: false,
        form2210: { letIrsCalculatePenalty: true },
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
        ssa1099s: [{ box5NetBenefitsCents: nonPositiveGrossCents, box6FederalTaxWithheldCents: 0, recipient: "primary" }],
      };
      const nonPositiveRes = calculateReturn(mfsNonPositive);
      const nonPositiveReadiness = filingReadiness(mfsNonPositive, nonPositiveRes);
      if (nonPositiveGrossCents < 0) {
        expect(nonPositiveReadiness.status).toBe("draft");
        expect(nonPositiveReadiness.reasons.map((r) => r.code)).toEqual(["SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW"]);
      } else {
        expect(nonPositiveReadiness.status).toBe("ready");
      }
      expect(nonPositiveReadiness.reasons.some((r) => r.code === "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK")).toBe(false);
    }
  });
});
