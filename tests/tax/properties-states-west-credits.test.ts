import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { azDependentTaxCreditCents } from "../../src/tax/states/jurisdictions/az.js";
import { coFamilyAffordabilityCreditCents } from "../../src/tax/states/jurisdictions/co-child-credits.js";
import { nmChildTaxCreditCents } from "../../src/tax/states/jurisdictions/nm.js";
import { orKidsCreditCents } from "../../src/tax/states/jurisdictions/or.js";
import { runProperty } from "../helpers/property-harness.js";

function makeReturn(
  state: "OR" | "CA" | "NM" | "AZ" | "OK" | "UT" | "CO" | "MT",
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              state,
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ]
        : [],
    ...extra,
  };
}

function makeDeps(under17: number, over17 = 0) {
  return {
    primaryTin: "work_ssn" as const,
    spouseTin: "work_ssn" as const,
    specialSituations: false,
    dependents: [
      ...Array.from({ length: under17 }, () => ({
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
      ...Array.from({ length: over17 }, () => ({
        qualifyingChildUnder17: false,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    ],
  };
}

describe("West & Plains state credits and exemptions", () => {
  it("OR: dependent exemptions, senior standard deduction, EITC (9%), and Kids Credit phaseout", () => {
    runProperty({
      name: "OR credits and senior deduction",
      runs: 20,
      baseSeed: 0x71_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.cents(30_000, 90_000, false),
        deps: rng.int(1, 3),
      }),
      check: ({ taxYear, filingStatus, wagesCents, deps }) => {
        const base = calculateReturn(makeReturn("OR", taxYear, filingStatus, wagesCents));
        const withDeps = calculateReturn(makeReturn("OR", taxYear, filingStatus, wagesCents, { federalDependentCredits: makeDeps(deps) }));
        const withSenior = calculateReturn(
          makeReturn("OR", taxYear, filingStatus, wagesCents, { obbbDeductions: { primaryAge65OrOlder: true } }),
        );
        const expLine = withDeps.state.lines.find((l) => l.line === "25")?.amountCents ?? 0;
        expect(expLine).toBeGreaterThan(base.state.lines.find((l) => l.line === "25")?.amountCents ?? 0);
        const stdDedBase = base.state.lines.find((l) => l.line === "17")?.amountCents ?? 0;
        const stdDedSenior = withSenior.state.lines.find((l) => l.line === "17")?.amountCents ?? 0;
        expect(stdDedSenior).toBeGreaterThan(stdDedBase);
      },
    });

    const lowIncomeOr = calculateReturn(
      makeReturn("OR", 2024, "single", d(12_000), {
        federalDependentCredits: makeDeps(1),
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
          electNontaxableCombatPay: false,
        },
      }),
    );
    const lowOrEitc = lowIncomeOr.state.lines.find((l) => l.line === "34")?.amountCents ?? 0;
    expect(lowOrEitc).toBeGreaterThan(0);
    expect(lowIncomeOr.state.totalTaxCents).toBe(0);
    expect(lowIncomeOr.state.refundCents).toBeGreaterThan(0);

    const math = makeLineMath("cents");
    expect(orKidsCreditCents(d(25_750), 2024, "single", 2, math)).toBe(d(2_000));
    expect(orKidsCreditCents(d(30_750), 2024, "single", 2, math)).toBe(0);
    expect(orKidsCreditCents(d(20_000), 2025, "mfs", 2, math)).toBe(0);
    expect(orKidsCreditCents(d(26_550), 2025, "mfj", 2, math)).toBe(d(2_100));
  });

  it("CA: dependent/senior credits, HSA & educator add-backs, CDCC, and CalEITC", () => {
    runProperty({
      name: "CA credits and non-conformity add-backs",
      runs: 20,
      baseSeed: 0x71_0002,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.cents(45_000, 120_000, false),
        deps: rng.int(1, 3),
      }),
      check: ({ taxYear, filingStatus, wagesCents, deps }) => {
        const base = calculateReturn(makeReturn("CA", taxYear, filingStatus, wagesCents));
        const withDeps = calculateReturn(makeReturn("CA", taxYear, filingStatus, wagesCents, { federalDependentCredits: makeDeps(deps) }));
        const withSenior = calculateReturn(
          makeReturn("CA", taxYear, filingStatus, wagesCents, { obbbDeductions: { primaryAge65OrOlder: true } }),
        );
        const withHsa = calculateReturn(
          makeReturn("CA", taxYear, filingStatus, wagesCents, {
            hsa: {
              coverage: "self",
              directContributionsCents: d(2_000),
              age55OrOlder: false,
              eligibleMonths: 12,
              lastMonthRule: false,
              spouseAge55OrOlder: false,
              spouseDirectContributionsCents: 0,
              spouseEligibleMonths: 12,
              spouseLastMonthRule: false,
            },
          }),
        );
        const withEducator = calculateReturn(
          makeReturn("CA", taxYear, filingStatus, wagesCents, { educatorExpenses: { primaryExpensesCents: d(300) } }),
        );
        expect(withDeps.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
        expect(withSenior.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
        expect(withHsa.state.taxableIncomeCents).toBe(base.state.taxableIncomeCents);
        expect(withHsa.state.lines.find((l) => l.line === "16a")?.amountCents ?? 0).toBeGreaterThan(0);
        expect(withEducator.state.taxableIncomeCents).toBe(base.state.taxableIncomeCents);
        expect(withEducator.state.lines.find((l) => l.line === "16b")?.amountCents ?? 0).toBe(d(300));
      },
    });

    const lowCa = calculateReturn(makeReturn("CA", 2024, "single", d(15_000), { federalDependentCredits: makeDeps(1) }));
    const calEitc = lowCa.state.lines.find((l) => l.line === "75")?.amountCents ?? 0;
    expect(calEitc).toBeGreaterThan(0);
    expect(lowCa.state.totalTaxCents).toBe(0);
    expect(lowCa.state.refundCents).toBe(calEitc);

    const mfsCa = calculateReturn(makeReturn("CA", 2024, "mfs", d(15_000), { federalDependentCredits: makeDeps(1) }));
    expect(mfsCa.state.lines.find((l) => l.line === "75")).toBeUndefined();

    const highInvCa = calculateReturn(
      makeReturn("CA", 2024, "single", d(15_000), {
        federalDependentCredits: makeDeps(1),
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(5_000), box3UsTreasuryInterestCents: 0 }],
      }),
    );
    expect(highInvCa.state.lines.find((l) => l.line === "75")).toBeUndefined();

    const spouseSeNonMfj = calculateReturn(
      makeReturn("CA", 2024, "single", 0, {
        scheduleCNetProfitCents: d(15_000),
        scheduleCOwner: "spouse",
        federalDependentCredits: makeDeps(1),
      }),
    );
    expect(spouseSeNonMfj.state.lines.find((l) => l.line === "75")).toBeUndefined();

    const caResidentParity = calculateReturn(
      makeReturn("CA", 2024, "single", d(28_000), { federalDependentCredits: makeDeps(1), dependentCareExpensesCents: d(3_000) }),
    );
    const caNrParity = calculateReturn(
      makeReturn("CA", 2024, "single", d(28_000), {
        federalDependentCredits: makeDeps(1),
        dependentCareExpensesCents: d(3_000),
        partYearStates: [{ state: "CA", residency: "nonresident", apportionmentRatio: 1 }],
      }),
    ).stateReturns![0]!;
    expect(caNrParity.taxableIncomeCents).toBe(caResidentParity.state.taxableIncomeCents);
    expect(caNrParity.lines.find((l) => l.line === "41")?.amountCents).toBe(
      caResidentParity.state.lines.find((l) => l.line === "40")?.amountCents,
    );
    expect(caNrParity.lines.find((l) => l.line === "85")?.amountCents ?? 0).toBe(0);
    expect(caResidentParity.state.lines.find((l) => l.line === "75")?.amountCents).toBeGreaterThan(0);
    expect(caNrParity.totalTaxCents).toBe(caResidentParity.state.totalTaxCents);
  });

  it("NM: LMI exemption with dependents, WFTC (25%), and NM Child Tax Credit", () => {
    runProperty({
      name: "NM WFTC and CTC",
      runs: 15,
      baseSeed: 0x71_0003,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.cents(10_000, 60_000, false),
        deps: rng.int(1, 3),
      }),
      check: ({ taxYear, filingStatus, wagesCents, deps }) => {
        const base = calculateReturn(makeReturn("NM", taxYear, filingStatus, wagesCents));
        const withDeps = calculateReturn(makeReturn("NM", taxYear, filingStatus, wagesCents, { federalDependentCredits: makeDeps(deps) }));
        expect(withDeps.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
        expect(withDeps.state.lines.find((l) => l.line === "26")?.amountCents ?? 0).toBeGreaterThan(0);
      },
    });

    expect(nmChildTaxCreditCents(d(20_000), 2024, 2)).toBe(d(1_244));
    expect(nmChildTaxCreditCents(d(60_000), 2024, 1)).toBe(d(207));
    expect(nmChildTaxCreditCents(d(400_000), 2024, 1)).toBe(d(25));
    expect(nmChildTaxCreditCents(d(20_000), 2025, 2)).toBe(d(1_274));
    expect(nmChildTaxCreditCents(d(60_000), 2025, 1)).toBe(d(212));
    expect(nmChildTaxCreditCents(d(400_000), 2025, 1)).toBe(d(26));
    expect(nmChildTaxCreditCents(d(20_000), 2026, 1)).toBe(d(656));
    expect(nmChildTaxCreditCents(d(60_000), 2026, 1)).toBe(d(218));

    const eic = {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
    };
    const nm2022 = calculateReturn(
      makeReturn("NM", 2022, "single", d(12_000), { federalDependentCredits: makeDeps(1), earnedIncomeCredit: eic }),
    );
    const nm2023 = calculateReturn(
      makeReturn("NM", 2023, "single", d(12_000), { federalDependentCredits: makeDeps(1), earnedIncomeCredit: eic }),
    );
    const nm2022Wftc = nm2022.state.lines.find((l) => l.line === "25")?.amountCents ?? 0;
    const nm2023Wftc = nm2023.state.lines.find((l) => l.line === "25")?.amountCents ?? 0;
    expect(nm2022Wftc).toBe(Math.round((nm2022.federal.earnedIncomeCreditCents ?? 0) * 0.2));
    expect(nm2023Wftc).toBe(Math.round((nm2023.federal.earnedIncomeCreditCents ?? 0) * 0.25));
    expect(nm2023.state.totalTaxCents).toBe(0);
    expect(nm2023.state.refundCents).toBeGreaterThan(0);
  });

  it("AZ: dependent tax credit phaseout, 25% LTCG subtraction, and senior exemption", () => {
    const math = makeLineMath("cents");
    expect(azDependentTaxCreditCents(d(200_000), "single", 1, 2, math.applyRationalRate, 2025)).toBe(d(125));
    expect(azDependentTaxCreditCents(d(200_001), "single", 1, 1, math.applyRationalRate, 2025)).toBe(d(95));
    expect(azDependentTaxCreditCents(d(220_000), "single", 1, 1, math.applyRationalRate, 2025)).toBe(0);
    expect(azDependentTaxCreditCents(d(400_000), "mfj", 2, 2, math.applyRationalRate, 2025)).toBe(d(200));

    runProperty({
      name: "AZ senior exemption and LTCG subtraction",
      runs: 15,
      baseSeed: 0x71_0004,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.cents(40_000, 120_000, false),
      }),
      check: ({ taxYear, filingStatus, wagesCents }) => {
        const base = calculateReturn(makeReturn("AZ", taxYear, filingStatus, wagesCents));
        const withSenior = calculateReturn(
          makeReturn("AZ", taxYear, filingStatus, wagesCents, { obbbDeductions: { primaryAge65OrOlder: true } }),
        );
        const withDep = calculateReturn(makeReturn("AZ", taxYear, filingStatus, wagesCents, { federalDependentCredits: makeDeps(1) }));
        const obbbSenior = taxYear >= 2025 ? (withSenior.federal.obbbDeductionsCents ?? 0) : 0;
        expect(withSenior.state.taxableIncomeCents).toBe(Math.max(0, base.state.taxableIncomeCents - d(2_100) - obbbSenior));
        expect(withDep.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
      },
    });

    const azLtcgBase = makeReturn("AZ", 2025, "single", d(50_000), {
      capitalLots: [
        { id: "b1", source: "1099-b", broker: "Broker", description: "Stock", term: "long", proceedsCents: d(20_000), costBasisCents: 0 },
      ],
    });
    const azRes = calculateReturn(azLtcgBase);
    const azPy = calculateReturn({ ...azLtcgBase, partYearStates: [{ state: "AZ", residency: "part_year", apportionmentRatio: 1 }] })
      .stateReturns![0]!;
    const azNr = calculateReturn({ ...azLtcgBase, partYearStates: [{ state: "AZ", residency: "nonresident", apportionmentRatio: 1 }] })
      .stateReturns![0]!;
    expect(azPy.taxableIncomeCents).toBe(azRes.state.taxableIncomeCents);
    expect(azPy.totalTaxCents).toBe(azRes.state.totalTaxCents);
    expect(azNr.taxableIncomeCents).toBe(azRes.state.taxableIncomeCents);
    expect(azNr.totalTaxCents).toBe(azRes.state.totalTaxCents);
  });

  it("OK: $1,000 dependent exemption, 5% EITC, and max(5% CTC, 20% CDCC) under $100k", () => {
    const lowOk = calculateReturn(
      makeReturn("OK", 2024, "single", d(10_000), {
        federalDependentCredits: makeDeps(1),
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
          electNontaxableCombatPay: false,
        },
      }),
    );
    const lowOkEitc = lowOk.state.lines.find((l) => l.line === "13")?.amountCents ?? 0;
    expect(lowOkEitc).toBeGreaterThan(0);
    expect(lowOk.state.totalTaxCents).toBe(0);
    expect(lowOk.state.refundCents).toBe(lowOkEitc + d(80));

    const underCap = calculateReturn(makeReturn("OK", 2024, "hoh", d(80_000), { federalDependentCredits: makeDeps(1) }));
    const baseUnderCap = calculateReturn(makeReturn("OK", 2024, "hoh", d(80_000)));
    expect(baseUnderCap.state.totalTaxCents - underCap.state.totalTaxCents).toBeGreaterThan(d(47.5));
  });

  it("UT: 2022-2025 dep exemptions, no generic age-65+ $450 credit, and 15%/20% EITC", () => {
    runProperty({
      name: "UT dependent, senior warning, and EITC credits",
      runs: 15,
      baseSeed: 0x71_0005,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.cents(30_000, 80_000, false),
      }),
      check: ({ taxYear, filingStatus, wagesCents }) => {
        const base = calculateReturn(makeReturn("UT", taxYear, filingStatus, wagesCents));
        const withDep = calculateReturn(makeReturn("UT", taxYear, filingStatus, wagesCents, { federalDependentCredits: makeDeps(1) }));
        const withSenior = calculateReturn(
          makeReturn("UT", taxYear, filingStatus, wagesCents, { obbbDeductions: { primaryAge65OrOlder: true } }),
        );
        expect(withDep.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
        const stdDedDeltaCents = withSenior.federal.deductionCents - base.federal.deductionCents;
        expect(base.state.totalTaxCents - withSenior.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(stdDedDeltaCents * 0.06) + 1);
        expect(withSenior.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
        expect(withSenior.state.lines.find((l) => l.line === "4a")).toBeUndefined();
        expect(withSenior.state.warnings.some((w) => w.code === "UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW")).toBe(true);
      },
    });

    const eic = {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
    };
    const ut2022 = calculateReturn(
      makeReturn("UT", 2022, "single", d(18_000), { federalDependentCredits: makeDeps(1), earnedIncomeCredit: eic }),
    );
    const ut2023 = calculateReturn(
      makeReturn("UT", 2023, "single", d(18_000), { federalDependentCredits: makeDeps(1), earnedIncomeCredit: eic }),
    );
    expect(ut2022.federal.earnedIncomeCreditCents).toBe(373_300);
    expect(ut2022.state.lines.find((l) => l.line === "4b")?.amountCents).toBe(55_995);
    expect(ut2023.federal.earnedIncomeCreditCents).toBe(399_500);
    expect(ut2023.state.lines.find((l) => l.line === "4b")?.amountCents).toBe(79_900);
    runProperty({
      name: "UT EITC 2022-2026 statutory oracle without W-2 wage cap",
      runs: 25,
      baseSeed: 0x71_0015,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "hoh", "mfj"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wagesCents: rng.bool(0.5) ? 0 : rng.cents(50, 250, true),
        scheduleCNetProfitCents: rng.cents(18_000, 45_000, false),
        kids: rng.int(1, 2),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, scheduleCNetProfitCents, kids }) => {
        const res = calculateReturn(
          makeReturn("UT", taxYear, filingStatus, wagesCents, {
            roundingMode,
            scheduleCNetProfitCents,
            federalDependentCredits: makeDeps(kids),
            earnedIncomeCredit: { ...eic, qualifyingChildrenCount: kids },
          }),
        );
        const fedEitc = res.federal.earnedIncomeCreditCents ?? 0;
        const statutoryPercent = taxYear === 2022 ? 15 : 20;
        const exactHundredths = fedEitc * statutoryPercent;
        const toleranceHundredths = roundingMode === "wholeDollar" ? 5_000 : 50;
        const line4b = res.state.lines.find((l) => l.line === "4b")?.amountCents;
        if (exactHundredths === 0) {
          expect(line4b).toBeUndefined();
        } else {
          expect(line4b).toBeGreaterThan(0);
          expect(Math.abs((line4b ?? 0) * 100 - exactHundredths)).toBeLessThanOrEqual(toleranceHundredths);
          if (roundingMode === "wholeDollar") expect((line4b ?? 0) % 100).toBe(0);
        }
        expect(res.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(res.state.refundCents).toBe(0);
        expect(res.invariants).toEqual([]);
      },
    });
    const ut2025Base = calculateReturn(makeReturn("UT", 2025, "single", d(18_000)));
    const ut2025Dep = calculateReturn(makeReturn("UT", 2025, "single", d(18_000), { federalDependentCredits: makeDeps(1) }));
    expect(
      (ut2025Dep.state.lines.find((l) => l.line === "4")?.amountCents ?? 0) -
        (ut2025Base.state.lines.find((l) => l.line === "4")?.amountCents ?? 0),
    ).toBe(Math.round(211_100 * 0.06));
  });

  it("CO: refundable EITC (50% in 2023-2025, 25% in 2026) and discrete $5k FATC steps", () => {
    const eic = {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
    };
    const co2023 = calculateReturn(
      makeReturn("CO", 2023, "single", d(18_000), { federalDependentCredits: makeDeps(1), earnedIncomeCredit: eic }),
    );
    const co2024 = calculateReturn(
      makeReturn("CO", 2024, "single", d(18_000), { federalDependentCredits: makeDeps(1), earnedIncomeCredit: eic }),
    );
    const co2026 = calculateReturn(
      makeReturn("CO", 2026, "single", d(18_000), { federalDependentCredits: makeDeps(1), earnedIncomeCredit: eic }),
    );
    expect(co2023.state.lines.find((l) => l.line === "31")?.amountCents).toBe(
      Math.round((co2023.federal.earnedIncomeCreditCents ?? 0) * 0.5),
    );
    expect(co2024.state.lines.find((l) => l.line === "31")?.amountCents ?? 0).toBeGreaterThan(0);
    expect(co2024.state.lines.find((l) => l.line === "32")?.amountCents ?? 0).toBeGreaterThan(0);
    expect(co2024.state.totalTaxCents).toBe(0);
    expect(co2024.state.refundCents).toBeGreaterThan(0);
    expect(co2026.state.lines.find((l) => l.line === "31")?.amountCents ?? 0).toBeGreaterThan(0);
    expect(co2026.state.totalTaxCents).toBe(0);
    expect(co2026.state.refundCents).toBeGreaterThan(0);

    expect(coFamilyAffordabilityCreditCents(d(15_000), 2024, "single", { under6: 1, age6To16: 0 })).toBe(d(3_200));
    expect(coFamilyAffordabilityCreditCents(d(15_000), 2024, "single", { under6: 0, age6To16: 1 })).toBe(d(2_400));
    expect(coFamilyAffordabilityCreditCents(d(15_001), 2024, "single", { under6: 1, age6To16: 0 })).toBe(d(2_980));
    expect(coFamilyAffordabilityCreditCents(d(20_000), 2024, "single", { under6: 1, age6To16: 0 })).toBe(d(2_980));
    expect(coFamilyAffordabilityCreditCents(d(20_001), 2024, "single", { under6: 1, age6To16: 0 })).toBe(d(2_760));
    expect(coFamilyAffordabilityCreditCents(d(15_001), 2024, "single", { under6: 0, age6To16: 1 })).toBe(223_500);
    expect(coFamilyAffordabilityCreditCents(d(20_000), 2024, "single", { under6: 0, age6To16: 1 })).toBe(223_500);
    expect(coFamilyAffordabilityCreditCents(d(20_001), 2024, "single", { under6: 0, age6To16: 1 })).toBe(d(2_070));
    expect(coFamilyAffordabilityCreditCents(d(85_000), 2024, "single", { under6: 1, age6To16: 1 })).toBe(d(210));
    expect(coFamilyAffordabilityCreditCents(d(85_001), 2024, "single", { under6: 1, age6To16: 1 })).toBe(0);
    expect(coFamilyAffordabilityCreditCents(d(25_000), 2024, "mfj", { under6: 1, age6To16: 1 })).toBe(d(3_200) + d(2_400));
    expect(coFamilyAffordabilityCreditCents(d(30_000), 2024, "mfj", { under6: 1, age6To16: 1 })).toBe(d(2_980) + 223_500);
    expect(coFamilyAffordabilityCreditCents(d(95_000), 2024, "mfj", { under6: 1, age6To16: 1 })).toBe(d(210));
    expect(coFamilyAffordabilityCreditCents(d(95_001), 2024, "mfj", { under6: 1, age6To16: 1 })).toBe(0);
    expect(coFamilyAffordabilityCreditCents(d(15_000), 2023, "single", { under6: 1, age6To16: 0 })).toBe(0);
    expect(coFamilyAffordabilityCreditCents(d(15_000), 2026, "single", { under6: 1, age6To16: 0 })).toBe(0);
  });

  it("CO: 2022-2023 percentage CTC, 2024 flat CTC & age-split FATC, mixed-age apportionment, and DR 0104PN", () => {
    const childDep = (age?: number, qualifyingChildUnder17 = true) => ({
      ...(age === undefined ? {} : { age }),
      qualifyingChildUnder17,
      meetsCitizenshipRequirement: true,
      tin: "work_ssn" as const,
    });
    const deps = (...list: ReturnType<typeof childDep>[]) => ({
      primaryTin: "work_ssn" as const,
      spouseTin: "work_ssn" as const,
      specialSituations: false,
      dependents: list,
    });
    const lineCents = (r: ReturnType<typeof calculateReturn>, line: string) => r.state.lines.find((l) => l.line === line)?.amountCents ?? 0;

    for (const year of [2022, 2023] as const) {
      const s25 = calculateReturn(makeReturn("CO", year, "single", d(25_000), { federalDependentCredits: deps(childDep(4)) }));
      const s50 = calculateReturn(makeReturn("CO", year, "single", d(50_000), { federalDependentCredits: deps(childDep(4)) }));
      const s75 = calculateReturn(makeReturn("CO", year, "single", d(75_000), { federalDependentCredits: deps(childDep(4)) }));
      const s76 = calculateReturn(makeReturn("CO", year, "single", d(75_001), { federalDependentCredits: deps(childDep(4)) }));
      expect(lineCents(s25, "CN 4")).toBe(d(1200));
      expect(lineCents(s50, "CN 4")).toBe(d(600));
      expect(lineCents(s75, "CN 4")).toBe(d(200));
      expect(lineCents(s76, "CN 4")).toBe(0);

      const mfj35 = calculateReturn(makeReturn("CO", year, "mfj", d(35_000), { federalDependentCredits: deps(childDep(3)) }));
      const mfj60 = calculateReturn(makeReturn("CO", year, "mfj", d(60_000), { federalDependentCredits: deps(childDep(3)) }));
      const mfj85 = calculateReturn(makeReturn("CO", year, "mfj", d(85_000), { federalDependentCredits: deps(childDep(3)) }));
      const mfj86 = calculateReturn(makeReturn("CO", year, "mfj", d(85_001), { federalDependentCredits: deps(childDep(3)) }));
      expect(lineCents(mfj35, "CN 4")).toBe(d(1200));
      runProperty({
        name: `DR 0104CN under-six refundable cap ${year}`,
        runs: 10,
        baseSeed: year,
        generate: (rng) => ({ wages: rng.int(13500, 15000), older: rng.int(6, 16) }),
        check: ({ wages, older }) => {
          const roster = deps(childDep(3), childDep(older));
          const result = calculateReturn(
            makeReturn("CO", year, "mfj", d(wages), {
              federalDependentCredits: { ...roster, dependents: [{ ...childDep(3), tin: "other_timely_tin" }, childDep(older)] },
            }),
          );
          expect(lineCents(result, "CN 4")).toBe(d(year === 2022 ? 900 : 960));
        },
      });
      expect(lineCents(mfj60, "CN 4")).toBe(d(600));
      expect(lineCents(mfj85, "CN 4")).toBe(d(200));
      expect(lineCents(mfj86, "CN 4")).toBe(0);
    }

    const mixed2023 = calculateReturn(
      makeReturn("CO", 2023, "single", d(50_000), { federalDependentCredits: deps(childDep(3), childDep(10), childDep(19, false)) }),
    );
    expect(lineCents(mixed2023, "CN 4")).toBe(d(600));

    const noAge2024 = calculateReturn(makeReturn("CO", 2024, "single", d(15_000), { federalDependentCredits: deps(childDep()) }));
    expect(lineCents(noAge2024, "CN 4")).toBe(0);
    expect(lineCents(noAge2024, "32")).toBe(d(2_400));

    const qss2024 = calculateReturn(
      makeReturn("CO", 2024, "mfj", d(30_000), { qualifyingSurvivingSpouse: true, federalDependentCredits: deps(childDep(4)) }),
    );
    expect(lineCents(qss2024, "CN 4")).toBe(d(600));
    expect(lineCents(qss2024, "32")).toBe(d(2_540));

    const partYear2024 = calculateReturn(
      makeReturn("CO", 2024, "single", d(15_000), {
        federalDependentCredits: deps(childDep(3)),
        partYearStates: [{ state: "CO", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    expect(partYear2024.stateReturns?.find((s) => s.code === "CO")?.refundableCreditsCents).toBe(d(2_200));

    const nonresident2024 = calculateReturn(
      makeReturn("CO", 2024, "single", d(15_000), {
        federalDependentCredits: deps(childDep(3)),
        partYearStates: [{ state: "CO", residency: "nonresident", apportionmentRatio: 0.5 }],
      }),
    );
    expect(nonresident2024.stateReturns?.find((s) => s.code === "CO")?.refundableCreditsCents ?? 0).toBe(0);

    runProperty({
      name: "CO 2024 regular CTC and age-split FATC statutory oracle",
      runs: 25,
      baseSeed: 0x71_0024,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        wagesDollars: rng.int(10_000, 100_000),
        under6: rng.int(0, 2),
        age6To16: rng.int(0, 2),
      }),
      check: ({ filingStatus, wagesDollars, under6, age6To16 }) => {
        const list = [...Array.from({ length: under6 }, () => childDep(3)), ...Array.from({ length: age6To16 }, () => childDep(10))];
        const res = calculateReturn(makeReturn("CO", 2024, filingStatus, d(wagesDollars), { federalDependentCredits: deps(...list) }));
        const isMfj = filingStatus === "mfj";
        const expectedPerUnder6Ctc =
          wagesDollars <= (isMfj ? 35_000 : 25_000)
            ? 1_200
            : wagesDollars <= (isMfj ? 60_000 : 50_000)
              ? 600
              : wagesDollars <= (isMfj ? 85_000 : 75_000)
                ? 200
                : 0;
        expect(lineCents(res, "CN 4")).toBe(d(expectedPerUnder6Ctc * under6));

        const fatcStart = isMfj ? 25_000 : 15_000;
        const fatcEnd = isMfj ? 95_000 : 85_000;
        let expectedFatcCents = 0;
        if (wagesDollars <= fatcEnd && under6 + age6To16 > 0) {
          const steps = wagesDollars <= fatcStart ? 0 : Math.ceil((wagesDollars - fatcStart) / 5_000);
          expectedFatcCents = under6 * (320_000 - steps * 22_000) + age6To16 * (240_000 - steps * 16_500);
        }
        expect(lineCents(res, "32")).toBe(expectedFatcCents);
      },
    });
  });

  it("MT: senior age 65+ exemption ($5,500/$5,660) and refundable EITC (10%/20%)", () => {
    const senior2024 = calculateReturn(makeReturn("MT", 2024, "single", d(60_000), { obbbDeductions: { primaryAge65OrOlder: true } }));
    expect(senior2024.state.lines.find((l) => l.line === "6")?.amountCents).toBe(d(5_500));

    const senior2025 = calculateReturn(makeReturn("MT", 2025, "single", d(60_000), { obbbDeductions: { primaryAge65OrOlder: true } }));
    expect(senior2025.state.lines.find((l) => l.line === "6")?.amountCents).toBe(d(5_660));

    const lowMt = calculateReturn(
      makeReturn("MT", 2024, "single", d(12_000), {
        federalDependentCredits: makeDeps(1),
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
          electNontaxableCombatPay: false,
        },
      }),
    );
    const lowMtEitc = lowMt.state.lines.find((l) => l.line === "15")?.amountCents ?? 0;
    expect(lowMtEitc).toBeGreaterThan(0);
    expect(lowMt.state.totalTaxCents).toBe(0);
    expect(lowMt.state.refundCents).toBe(lowMtEitc);
  });
});
