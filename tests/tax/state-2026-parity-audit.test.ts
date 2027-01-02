import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { d } from "../../src/tax/core/index.js";
import type { FederalDependent, FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { calculateOrLocalTax } from "../../src/tax/states/jurisdictions/or-local.js";
import {
  PROVISIONAL_2026_PARAMS,
  type Provisional2026WarningCode,
  type ProvisionalParamEntry,
  provisional2026Warning,
  provisional2026WarningsIf,
} from "../../src/tax/states/provisional-params.js";

const ALL_PROVISIONAL_2026_CODES = Object.keys(PROVISIONAL_2026_PARAMS) as Provisional2026WarningCode[];

const CHILD_AGE_2: FederalDependent = { age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true };

function baseDraft(
  state: "AR" | "CA" | "DC" | "ID" | "MD" | "MI" | "NY" | "OR",
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus,
    roundingMode: "cents",
    w2s: [{ id: "w1", employer: "Example Co", owner: "primary", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.state.warnings.map((w) => w.code);
}

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("provisional 2026 parameter registry", () => {
  it("defines valid status metadata and warning builders for all provisional 2026 entries", () => {
    expect(ALL_PROVISIONAL_2026_CODES.length).toBeGreaterThan(0);
    expect(new Set(ALL_PROVISIONAL_2026_CODES).size).toBe(ALL_PROVISIONAL_2026_CODES.length);
    for (const code of ALL_PROVISIONAL_2026_CODES) {
      const entry = PROVISIONAL_2026_PARAMS[code];
      expect(entry.code).toBe(code);
      expect(entry.taxYear).toBe(2026);
      expect(["confirmed", "provisional", "carried_over"]).toContain(entry.status);
      expect(entry.message.length).toBeGreaterThan(20);
      expect(provisional2026Warning(code)).toEqual({ code, message: entry.message });
      if (entry.status === "confirmed") {
        expect((entry.sourceCitation ?? "").length).toBeGreaterThan(5);
        expect((entry.publicationTitle ?? "").length).toBeGreaterThan(5);
        expect(entry.verifiedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(provisional2026WarningsIf(2026, true, code)).toEqual([]);
      } else {
        expect(provisional2026WarningsIf(2026, true, code)).toEqual([{ code, message: entry.message }]);
      }
      expect(provisional2026WarningsIf(2026, false, code)).toEqual([]);
      expect(provisional2026WarningsIf(2025, true, code)).toEqual([]);
    }
  });
});

describe("2026 credit continuity for OR WFHDC, NY IT-214, and NY STAR", () => {
  it("computes confirmed 2026 Oregon WFHDC using 2026 HHS FPL units and suppresses OR_WFHDC_2026_ESTIMATE", () => {
    const extra: Partial<TaxReturnInputDraft> = {
      federalDependentCredits: { dependents: [CHILD_AGE_2] },
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 1,
    };
    const r2025 = calculateReturn(baseDraft("OR", 2025, "single", d(23_500), extra));
    const r2026 = calculateReturn(baseDraft("OR", 2026, "single", d(23_500), extra));
    expect(lineAmount(r2025, "36")).toBe(d(4_260));
    expect(lineAmount(r2026, "36")).toBe(d(4_500));
    expect(warningCodes(r2026)).not.toContain("OR_WFHDC_2026_ESTIMATE");
    expect(warningCodes(r2025)).not.toContain("OR_WFHDC_2026_ESTIMATE");
  });

  it("computes the confirmed 2026 NY IT-214 credit and leaves the discontinued 2026 STAR credit out with a warning", () => {
    const it214Input: Partial<TaxReturnInputDraft> = {
      nyRealPropertyTaxCredit: {
        tenure: "renter",
        rentPaidCents: d(4_800),
        monthsRentPaid: 12,
        occupiedSixMonthsOrMore: true,
        ownedRealPropertyOver85k: false,
        residenceExemptFromRealPropertyTax: false,
        householdMember65OrOlder: false,
      },
    };
    const it214_2025 = calculateReturn(baseDraft("NY", 2025, "single", d(9_000), it214Input));
    const it214_2026 = calculateReturn(baseDraft("NY", 2026, "single", d(9_000), it214Input));
    expect(lineAmount(it214_2025, "67")).toBe(d(70));
    expect(lineAmount(it214_2026, "67")).toBe(d(70));
    expect(warningCodes(it214_2026)).not.toContain("NY_IT214_2026_ESTIMATE");
    expect(warningCodes(it214_2025)).not.toContain("NY_IT214_2026_ESTIMATE");

    const star2025 = calculateReturn(baseDraft("NY", 2025, "single", d(50_000), { nyStarCreditCents: 45_600 }));
    const star2026 = calculateReturn(baseDraft("NY", 2026, "single", d(50_000), { nyStarCreditCents: 45_600 }));
    expect(lineAmount(star2025, "71")).toBe(45_600);
    expect(lineAmount(star2026, "71")).toBe(0);
    expect(warningCodes(star2026)).toContain("NY_STAR_CREDIT_NOT_ON_RETURN");
    expect(warningCodes(star2025)).not.toContain("NY_STAR_CREDIT_NOT_ON_RETURN");
  });
});

describe("2026 provisional parameter warnings across ID, OR, AR, MD, and DC", () => {
  it("emits ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE for 2026 Form 40 and Form 43 when taxableIncomeCents > 0", () => {
    const idResident2026 = calculateReturn(baseDraft("ID", 2026, "single", d(30_000)));
    expect(idResident2026.state.taxableIncomeCents).toBeGreaterThan(0);
    expect(warningCodes(idResident2026)).toContain("ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE");

    const idZeroTaxable2026 = calculateReturn(baseDraft("ID", 2026, "single", d(10_000)));
    expect(idZeroTaxable2026.state.taxableIncomeCents).toBe(0);
    expect(warningCodes(idZeroTaxable2026)).not.toContain("ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE");

    const idPartYear2026 = calculateReturn(
      baseDraft("ID", 2026, "single", d(30_000), {
        partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }],
      }),
    );
    const idRow = idPartYear2026.stateReturns!.find((r) => r.code === "ID")!;
    expect(idRow.formName).toBe("Form 43");
    expect(idRow.warnings.map((w) => w.code)).toContain("ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE");

    const idResident2025 = calculateReturn(baseDraft("ID", 2025, "single", d(30_000)));
    expect(warningCodes(idResident2025)).not.toContain("ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE");
  });

  it("suppresses confirmed OR_KIDS_CREDIT_2026_ESTIMATE on Form OR-40 and apportioned returns", () => {
    const withChild = { federalDependentCredits: { dependents: [CHILD_AGE_2] } };
    const belowCap = calculateReturn(baseDraft("OR", 2026, "single", d(25_000), withChild));
    expect(lineAmount(belowCap, "35")).toBe(d(1_050));
    expect(warningCodes(belowCap)).not.toContain("OR_KIDS_CREDIT_2026_ESTIMATE");

    const nearCap = calculateReturn(baseDraft("OR", 2026, "single", d(32_500), withChild));
    expect(warningCodes(nearCap)).not.toContain("OR_KIDS_CREDIT_2026_ESTIMATE");

    const farAboveCap = calculateReturn(baseDraft("OR", 2026, "single", d(60_000), withChild));
    expect(warningCodes(farAboveCap)).not.toContain("OR_KIDS_CREDIT_2026_ESTIMATE");

    const apportioned = calculateReturn(
      baseDraft("OR", 2026, "mfj", d(24_000), {
        ...withChild,
        partYearStates: [{ state: "OR", residency: "part_year", apportionmentRatio: 0.6 }],
      }),
    );
    const orRow = apportioned.stateReturns!.find((r) => r.code === "OR")!;
    expect(orRow.warnings.map((w) => w.code)).not.toContain("OR_KIDS_CREDIT_2026_ESTIMATE");

    const or2025 = calculateReturn(baseDraft("OR", 2025, "single", d(25_000), withChild));
    expect(warningCodes(or2025)).not.toContain("OR_KIDS_CREDIT_2026_ESTIMATE");
  });

  it("suppresses all three confirmed 2026 AR provisional warnings across low-income, regular, MFS, and additional-credit phaseout returns", () => {
    const arNearCeiling = calculateReturn(baseDraft("AR", 2026, "single", d(18_000)));
    expect(warningCodes(arNearCeiling)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
    expect(warningCodes(arNearCeiling)).not.toContain("AR_LOW_INCOME_TABLE_2026_ESTIMATE");

    const arWellAboveCeiling = calculateReturn(baseDraft("AR", 2026, "single", d(22_000)));
    expect(warningCodes(arWellAboveCeiling)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
    expect(warningCodes(arWellAboveCeiling)).not.toContain("AR_LOW_INCOME_TABLE_2026_ESTIMATE");

    const arMfs = calculateReturn(baseDraft("AR", 2026, "mfs", d(15_000)));
    expect(warningCodes(arMfs)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
    expect(warningCodes(arMfs)).not.toContain("AR_LOW_INCOME_TABLE_2026_ESTIMATE");

    const arPhaseout = calculateReturn(baseDraft("AR", 2026, "single", d(27_500 + 2_540)));
    expect(warningCodes(arPhaseout)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
    expect(warningCodes(arPhaseout)).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");

    const arAbovePhaseoutBuffer = calculateReturn(baseDraft("AR", 2026, "single", d(40_000 + 2_540)));
    expect(warningCodes(arAbovePhaseoutBuffer)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
    expect(warningCodes(arAbovePhaseoutBuffer)).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");

    const ar2025Phaseout = calculateReturn(baseDraft("AR", 2025, "single", d(27_000 + 2_470)));
    expect(warningCodes(ar2025Phaseout)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
    expect(warningCodes(ar2025Phaseout)).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
  });

  it("uses confirmed year-keyed Multnomah PFA rates and suppresses OR_MULTNOMAH_PFA_2026_RATE_REVIEW for 2026 residents", () => {
    const input2026 = baseDraft("OR", 2026, "single", d(300_000), {
      orLocalResidency: { metroShsResident: false, multnomahPfaResident: true },
    });
    const r2026 = calculateReturn(input2026);
    expect(warningCodes(r2026)).not.toContain("OR_MULTNOMAH_PFA_2026_RATE_REVIEW");

    const direct2026 = calculateOrLocalTax(
      {
        ...input2026,
        w2s: input2026.w2s!,
        form1099Ints: [],
        form1099Divs: [],
        form1099Gs: [],
        form1099Miscs: [],
        form1099Necs: [],
        form1099Ks: [],
        form1099Rs: [],
        form1099SAs: [],
        form1098Es: [],
        formW2Gs: [],
        ssa1099s: [],
        capitalLots: [],
        scheduleC: [],
        scheduleE: [],
        dependentCareExpensesCents: 0,
        nyStarCreditCents: 0,
        nyPretaxBenefitsAdditionCents: 0,
        nyAlimonyPaidSubtractionCents: 0,
        stateEstimatedPaymentsCents: {},
        federalEstimatedPaymentsCents: 0,
      } as never,
      d(300_000),
    );
    expect(direct2026.multnomahPfaCents).toBe(d(3_375));
    expect(direct2026.warnings.map((w) => w.code)).not.toContain("OR_MULTNOMAH_PFA_2026_RATE_REVIEW");

    const r2025 = calculateReturn(
      baseDraft("OR", 2025, "single", d(300_000), { orLocalResidency: { metroShsResident: false, multnomahPfaResident: true } }),
    );
    expect(warningCodes(r2025)).not.toContain("OR_MULTNOMAH_PFA_2026_RATE_REVIEW");

    const nonPfa2026 = calculateReturn(
      baseDraft("OR", 2026, "single", d(300_000), { orLocalResidency: { metroShsResident: true, multnomahPfaResident: false } }),
    );
    expect(warningCodes(nonPfa2026)).not.toContain("OR_MULTNOMAH_PFA_2026_RATE_REVIEW");
  });

  it("suppresses confirmed Maryland care credit and DC standard deduction warnings", () => {
    const care = {
      federalDependentCredits: { dependents: [CHILD_AGE_2] },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    };
    const mdNearCap = calculateReturn(baseDraft("MD", 2026, "single", d(115_000), care));
    expect(mdNearCap.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
    expect(warningCodes(mdNearCap)).not.toContain("MD_CDCC_AGI_CAP_2026_ESTIMATE");

    const mdWellBelowCap = calculateReturn(baseDraft("MD", 2026, "single", d(60_000), care));
    expect(warningCodes(mdWellBelowCap)).not.toContain("MD_CDCC_AGI_CAP_2026_ESTIMATE");

    const md2025NearCap = calculateReturn(baseDraft("MD", 2025, "single", d(115_000), care));
    expect(warningCodes(md2025NearCap)).not.toContain("MD_CDCC_AGI_CAP_2026_ESTIMATE");

    const dcStd2026 = calculateReturn(baseDraft("DC", 2026, "single", d(70_000)));
    expect(warningCodes(dcStd2026)).not.toContain("DC_STANDARD_DEDUCTION_2026_ESTIMATE");

    const dcItemized2026 = calculateReturn(
      baseDraft("DC", 2026, "single", d(70_000), {
        scheduleA: {
          medicalExpensesCents: 0,
          stateAndLocalTaxesCents: d(5_000),
          realEstateTaxesCents: d(5_000),
          mortgageInterestCents: d(20_000),
          charitableCashCents: d(5_000),
          charitableNonCashCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(warningCodes(dcItemized2026)).not.toContain("DC_STANDARD_DEDUCTION_2026_ESTIMATE");

    const dcStd2025 = calculateReturn(baseDraft("DC", 2025, "single", d(70_000)));
    expect(warningCodes(dcStd2025)).not.toContain("DC_STANDARD_DEDUCTION_2026_ESTIMATE");
  });

  it("suppresses MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE after confirming the 2026 Schedule 1 cap", () => {
    const mi2026Pre1946Single = calculateReturn(
      baseDraft("MI", 2026, "single", d(50_000), {
        primaryAge: 83,
        form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: d(20_000) }],
      }),
    );
    expect(warningCodes(mi2026Pre1946Single)).not.toContain("MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");
    expect(lineAmount(mi2026Pre1946Single, "2")).toBe(d(15_070 + 5_900));

    const mi2026Pre1946Joint = calculateReturn(
      baseDraft("MI", 2026, "mfj", d(50_000), {
        primaryAge: 83,
        spouseAge: 82,
        form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: d(40_000) }],
      }),
    );
    expect(warningCodes(mi2026Pre1946Joint)).not.toContain("MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");
    expect(lineAmount(mi2026Pre1946Joint, "2")).toBe(d(30_140 + 5_900 * 2));

    const mi2026Post1945 = calculateReturn(
      baseDraft("MI", 2026, "single", d(50_000), {
        primaryAge: 80,
        form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: d(10_000) }],
      }),
    );
    expect(warningCodes(mi2026Post1945)).not.toContain("MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");

    const mi2025Pre1946 = calculateReturn(
      baseDraft("MI", 2025, "single", d(50_000), {
        primaryAge: 82,
        form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: d(20_000) }],
      }),
    );
    expect(warningCodes(mi2025Pre1946)).not.toContain("MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");
    expect(lineAmount(mi2025Pre1946, "2")).toBe(d(14_688 + 5_800));
  });

  it("does not emit MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE when pension deduction exhausts the senior investment cap", () => {
    const draft = baseDraft("MI", 2026, "single", d(0), {
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      fedEstimatedPaymentsCents: d(15_000),
      primaryAge: 85,
      form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: d(10_000) }],
      form1099Rs: [
        {
          id: "r1",
          payer: "Example Pension",
          owner: "primary",
          box1GrossDistributionCents: d(80_000),
          box2aTaxableAmountCents: d(80_000),
          box7DistributionCode: "7",
        },
      ],
    });
    const result = calculateReturn(draft);
    expect(warningCodes(result)).not.toContain("MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");
    expect(lineAmount(result, "2")).toBe(d(73_510));
    expect(lineAmount(result, "3")).toBe(d(16_490));
    const readiness = filingReadiness(draft, result);
    expect(readiness.reasons.map((r) => r.code)).not.toContain("MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");
    expect(evaluateExportGate(draft, result).ok).toBe(true);
  });

  it("unblocks confirmed 2026 state parameters and blocks all unconfirmed 2026 provisional state parameters", () => {
    const readyExtra: Partial<TaxReturnInputDraft> = { roundingMode: "wholeDollar", federalDependentCredits: { dependents: [] } };
    const checkedUnconfirmed = new Set<Provisional2026WarningCode>();
    const expectProvisionalBlocked = (input: TaxReturnInputDraft, code: Provisional2026WarningCode) => {
      checkedUnconfirmed.add(code);
      const result = calculateReturn(input);
      expect(warningCodes(result)).toContain(code);
      const readiness = filingReadiness(input, result);
      expect(readiness.status).toBe("draft");
      expect(readiness.reasons.map((r) => r.code)).toContain(code);
      expect(evaluateExportGate(input, result).ok).toBe(false);
    };

    expectProvisionalBlocked(
      baseDraft("DC", 2026, "single", d(20_000), {
        ...readyExtra,
        primaryAge: 35,
        earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
      }),
      "DC_CHILDLESS_EITC_2026_ESTIMATE",
    );
    expectProvisionalBlocked(baseDraft("ID", 2026, "single", d(70_000), readyExtra), "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE");
    const orConfirmedDraft = baseDraft("OR", 2026, "single", d(70_000), {
      ...readyExtra,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "OR", box1WagesCents: d(70_000), box2FedWithheldCents: d(12_000) }],
    });
    const orConfirmedResult = calculateReturn(orConfirmedDraft);
    expect(warningCodes(orConfirmedResult)).not.toContain("OR_TAX_TABLES_2026_ESTIMATE");
    expect(filingReadiness(orConfirmedDraft, orConfirmedResult).status).toBe("ready");
    expect(evaluateExportGate(orConfirmedDraft, orConfirmedResult).ok).toBe(true);
    const mdDraft = baseDraft("MD", 2026, "single", d(115_000), {
      ...readyExtra,
      mdCounty: "Montgomery",
      form2210: { letIrsCalculatePenalty: true },
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [CHILD_AGE_2] },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    });
    const mdResult = calculateReturn(mdDraft);
    expect(filingReadiness(mdDraft, mdResult).status).toBe("ready");
    expect(evaluateExportGate(mdDraft, mdResult).ok).toBe(true);
    const miConfirmedDraft = baseDraft("MI", 2026, "single", d(50_000), {
      ...readyExtra,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "MI", box1WagesCents: d(50_000), box2FedWithheldCents: d(12_000) }],
      primaryAge: 83,
      form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: d(20_000) }],
    });
    const miConfirmedResult = calculateReturn(miConfirmedDraft);
    expect(warningCodes(miConfirmedResult)).not.toContain("MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE");
    expect(lineAmount(miConfirmedResult, "2")).toBe(d(15_070 + 5_900));
    expect(filingReadiness(miConfirmedDraft, miConfirmedResult).status).toBe("ready");
    expect(evaluateExportGate(miConfirmedDraft, miConfirmedResult).ok).toBe(true);
    const orFamilyConfirmedDraft = baseDraft("OR", 2026, "single", d(25_000), {
      ...readyExtra,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "OR", box1WagesCents: d(25_000), box2FedWithheldCents: d(3_000) }],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: false },
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [CHILD_AGE_2] },
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 1,
    });
    const orFamilyConfirmedResult = calculateReturn(orFamilyConfirmedDraft);
    expect(warningCodes(orFamilyConfirmedResult)).not.toContain("OR_KIDS_CREDIT_2026_ESTIMATE");
    expect(warningCodes(orFamilyConfirmedResult)).not.toContain("OR_WFHDC_2026_ESTIMATE");
    expect(filingReadiness(orFamilyConfirmedDraft, orFamilyConfirmedResult).status).toBe("ready");
    expect(evaluateExportGate(orFamilyConfirmedDraft, orFamilyConfirmedResult).ok).toBe(true);
    const expectedUnconfirmed = ALL_PROVISIONAL_2026_CODES.filter((code) => PROVISIONAL_2026_PARAMS[code].status !== "confirmed").sort();
    expect([...checkedUnconfirmed].sort()).toEqual(expectedUnconfirmed);

    const arConfirmedDraft = baseDraft("AR", 2026, "single", d(70_000), {
      ...readyExtra,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "AR", box1WagesCents: d(70_000), box2FedWithheldCents: d(12_000) }],
    });
    const arConfirmedResult = calculateReturn(arConfirmedDraft);
    expect(warningCodes(arConfirmedResult)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
    expect(filingReadiness(arConfirmedDraft, arConfirmedResult).status).toBe("ready");
    expect(evaluateExportGate(arConfirmedDraft, arConfirmedResult).ok).toBe(true);

    const caConfirmedDraft = baseDraft("CA", 2026, "single", d(15_000), {
      ...readyExtra,
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
    });
    const caConfirmedResult = calculateReturn(caConfirmedDraft);
    expect(warningCodes(caConfirmedResult)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
    expect(filingReadiness(caConfirmedDraft, caConfirmedResult).status).toBe("ready");
    expect(evaluateExportGate(caConfirmedDraft, caConfirmedResult).ok).toBe(true);

    const nyIt214Draft = baseDraft("NY", 2026, "single", d(9_000), {
      ...readyExtra,
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
      nyRealPropertyTaxCredit: {
        tenure: "renter",
        rentPaidCents: d(4_800),
        monthsRentPaid: 12,
        occupiedSixMonthsOrMore: true,
        ownedRealPropertyOver85k: false,
        residenceExemptFromRealPropertyTax: false,
        householdMember65OrOlder: false,
      },
    });
    const nyIt214Result = calculateReturn(nyIt214Draft);
    expect(lineAmount(nyIt214Result, "67")).toBe(d(70));
    expect(warningCodes(nyIt214Result)).not.toContain("NY_IT214_2026_ESTIMATE");
    expect(filingReadiness(nyIt214Draft, nyIt214Result).status).toBe("ready");
    expect(evaluateExportGate(nyIt214Draft, nyIt214Result).ok).toBe(true);

    const orPfaDraft = baseDraft("OR", 2026, "single", d(300_000), {
      ...readyExtra,
      orLocalResidency: { metroShsResident: false, multnomahPfaResident: true },
    });
    const orPfaResult = calculateReturn(orPfaDraft);
    expect(warningCodes(orPfaResult)).not.toContain("OR_MULTNOMAH_PFA_2026_RATE_REVIEW");
    expect(filingReadiness(orPfaDraft, orPfaResult).reasons.map((r) => r.code)).not.toContain("OR_MULTNOMAH_PFA_2026_RATE_REVIEW");

    const syntheticWarning = provisional2026Warning("NY_IT214_2026_ESTIMATE");
    const withInjectedWarning = {
      ...nyIt214Result,
      state: { ...nyIt214Result.state, warnings: [...nyIt214Result.state.warnings, syntheticWarning] },
    };
    const provisionalOverride: Record<string, ProvisionalParamEntry> = {
      NY_IT214_2026_ESTIMATE: { ...PROVISIONAL_2026_PARAMS.NY_IT214_2026_ESTIMATE, status: "provisional" },
    };
    const overriddenReadiness = filingReadiness(nyIt214Draft, withInjectedWarning, [], { provisionalParams: provisionalOverride });
    expect(overriddenReadiness.status).toBe("draft");
    expect(overriddenReadiness.reasons.map((r) => r.code)).toContain("NY_IT214_2026_ESTIMATE");
    expect(evaluateExportGate(nyIt214Draft, withInjectedWarning, [], { provisionalParams: provisionalOverride }).ok).toBe(false);
  });

  it("emits zero provisional 2026 warnings on 2022 through 2025 returns", () => {
    const priorYears: readonly TaxYear[] = [2022, 2023, 2024, 2025];
    const states = ["AR", "CA", "DC", "ID", "MD", "MI", "NY", "OR"] as const;
    for (const year of priorYears) {
      for (const state of states) {
        const result = calculateReturn(
          baseDraft(state, year, "single", d(25_000), {
            federalDependentCredits: { dependents: [CHILD_AGE_2] },
            dependentCareExpensesCents: d(3_000),
            dependentCareQualifyingPersons: 1,
            orLocalResidency: state === "OR" ? { metroShsResident: false, multnomahPfaResident: true } : undefined,
            nyStarCreditCents: state === "NY" ? d(200) : 0,
          }),
        );
        for (const code of ALL_PROVISIONAL_2026_CODES) {
          expect(warningCodes(result), `${state} ${year} should not emit ${code}`).not.toContain(code);
        }
      }
    }
  });
});
