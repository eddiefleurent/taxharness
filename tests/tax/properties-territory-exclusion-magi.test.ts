import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { resolveTerritoryExclusionMagiContext } from "../../src/tax/core/index.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);
const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const NON_MFS_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh"];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

const roundLine = (cents: number, mode: RoundingMode): number =>
  mode === "wholeDollar" ? Math.round(cents / 100) * 100 : Math.round(cents);

const halfUpDiv = (num: bigint, den: bigint, mode: RoundingMode): number => {
  if (mode === "wholeDollar") {
    const scaledDen = den * 100n;
    return Number(((num + scaledDen / 2n) / scaledDen) * 100n);
  }
  return Number((num + den / 2n) / den);
};

function oracleSocialSecurityTaxable(status: FilingStatus, magiExSsCents: number, grossSsCents: number, mode: RoundingMode): number {
  const halfSs = halfUpDiv(BigInt(grossSsCents), 2n, mode);
  const provisional = magiExSsCents + halfSs;
  if (status === "mfs") {
    return Math.min(halfUpDiv(BigInt(grossSsCents) * 85n, 100n, mode), halfUpDiv(BigInt(provisional) * 85n, 100n, mode));
  }
  const base1 = status === "mfj" ? d(32_000) : d(25_000);
  const base2 = status === "mfj" ? d(44_000) : d(34_000);
  if (provisional <= base1) return 0;
  const tier1Max = status === "mfj" ? d(6_000) : d(4_500);
  const tier1 = Math.min(halfSs, halfUpDiv(BigInt(provisional - base1), 2n, mode), tier1Max);
  if (provisional <= base2) return tier1;
  const tier2 = tier1 + halfUpDiv(BigInt(provisional - base2) * 85n, 100n, mode);
  return Math.min(halfUpDiv(BigInt(grossSsCents) * 85n, 100n, mode), tier2);
}

function oracleForm8863Aotc(status: FilingStatus, magiCents: number, mode: RoundingMode): number {
  if (status === "mfs") return 0;
  const start = status === "mfj" ? d(160_000) : d(80_000);
  const end = status === "mfj" ? d(180_000) : d(90_000);
  const maxCredit = d(2_500);
  if (magiCents <= start) return maxCredit;
  if (magiCents >= end) return 0;
  return halfUpDiv(BigInt(maxCredit) * BigInt(end - magiCents), BigInt(end - start), mode);
}

function oracleSaltCap2025Plus(year: 2025 | 2026, status: FilingStatus, magiCents: number, mode: RoundingMode): number {
  const cap = year === 2025 ? d(40_000) : d(40_400);
  const floor = d(10_000);
  const threshold = year === 2025 ? (status === "mfs" ? d(250_000) : d(500_000)) : status === "mfs" ? d(252_500) : d(505_000);
  const excess = Math.max(0, magiCents - threshold);
  const reduction = halfUpDiv(BigInt(excess) * 3n, 10n, mode);
  const singleOrJoint = Math.max(floor, cap - reduction);
  return status === "mfs" ? halfUpDiv(BigInt(singleOrJoint), 2n, mode) : singleOrJoint;
}

function oracleObbbSenior(status: FilingStatus, magiCents: number, mode: RoundingMode): number {
  if (status === "mfs") return 0;
  const start = status === "mfj" ? d(150_000) : d(75_000);
  const maxDed = d(6_000);
  const excess = Math.max(0, magiCents - start);
  const reduction = halfUpDiv(BigInt(excess) * 6n, 100n, mode);
  return Math.max(0, maxDed - reduction);
}

const qualifyingChild = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };

function territoryBase(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    federalDependentCredits: { dependents: [] },
    ...overrides,
  };
}

describe("Shared IRC sections 931 and 933 territory exclusion MAGI resolver", () => {
  it("reconciles territory exclusion sources with non-double-counting max and conflict detection", () => {
    runProperty({
      name: "Territory exclusion resolver reconciliation oracle",
      runs: 120,
      baseSeed: 0x9310_0001,
      generate: (rng) => ({
        mode: rng.pick(MODES),
        prCents: rng.pick([0, rng.int(1, d(80_000))]),
        f4563Cents: rng.pick([0, rng.int(1, d(40_000))]),
        schedACents: rng.pick([0, rng.int(1, d(90_000))]),
        f8582Cents: rng.pick([0, rng.int(1, d(90_000))]),
      }),
      check: ({ mode, prCents, f4563Cents, schedACents, f8582Cents }) => {
        const line = (v: number) => roundLine(v, mode);
        const ctx = resolveTerritoryExclusionMagiContext(
          {
            federalDependentCredits: { puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents },
            scheduleA: { possessionIncomeExclusionCents: schedACents },
            form8582MagiAdjustments: { possessionIncomeExclusionCents: f8582Cents },
          },
          { line },
        );
        const s8812 = line(prCents) + line(f4563Cents);
        const schedA = line(schedACents);
        const f8582 = line(f8582Cents);
        const expectedTotal = Math.max(0, s8812, schedA, f8582);
        const positiveDistinct = new Set([s8812, schedA, f8582].filter((v) => v > 0));
        expect(ctx.totalTerritoryAddBackCents).toBe(expectedTotal);
        expect(ctx.hasTerritoryExclusion).toBe(expectedTotal > 0);
        expect(ctx.hasConflict).toBe(positiveDistinct.size > 1);
      },
    });
  });

  it("adds reconciled territory exclusions to Social Security provisional income across 2022-2026", () => {
    runProperty({
      name: "Social Security IRC 86(b)(2)(A) territory exclusion oracle",
      runs: 100,
      baseSeed: 0x9310_0002,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        wagesCents: rng.int(d(5_000), d(35_000)),
        ssCents: rng.int(d(8_000), d(30_000)),
        prCents: rng.int(d(1_000), d(40_000)),
        f4563Cents: rng.pick([0, rng.int(d(1_000), d(15_000))]),
        source: rng.pick(["8812", "scheduleA", "both"] as const),
      }),
      check: ({ taxYear, filingStatus, mode, wagesCents, ssCents, prCents, f4563Cents, source }) => {
        const line = (v: number) => roundLine(v, mode);
        const territoryTotal = line(prCents) + line(f4563Cents);
        const draft = territoryBase({
          taxYear,
          filingStatus,
          roundingMode: mode,
          w2s: [{ id: "w1", employer: "PR Co", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          ssa1099s: [{ box5NetBenefitsCents: ssCents }],
          ...(source !== "scheduleA" && {
            federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents },
          }),
          ...(source !== "8812" && { scheduleA: { possessionIncomeExclusionCents: territoryTotal } }),
        });
        const res = calculateReturn(draft);
        const expectedTaxable = oracleSocialSecurityTaxable(filingStatus, line(wagesCents) + territoryTotal, line(ssCents), mode);
        expect(res.federal.socialSecurityTaxableCents).toBe(expectedTaxable);
        expect(res.warnings.some((w) => w.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(false);
      },
    });
  });

  it("adds reconciled territory exclusions to student loan interest, Form 8815, Form 8863, Form 8880, and Form 8839 across 2022-2026", () => {
    runProperty({
      name: "Five credit/adjustment MAGI sites territory exclusion oracle",
      runs: 100,
      baseSeed: 0x9310_0003,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(NON_MFS_STATUSES),
        mode: rng.pick(MODES),
        prCents: rng.int(d(5_000), d(35_000)),
        f4563Cents: rng.pick([0, rng.int(d(2_000), d(15_000))]),
        useScheduleAOnly: rng.bool(),
      }),
      check: ({ taxYear, filingStatus, mode, prCents, f4563Cents, useScheduleAOnly }) => {
        const line = (v: number) => roundLine(v, mode);
        const territoryTotal = line(prCents) + line(f4563Cents);
        const territoryFields: Partial<TaxReturnInputDraft> = useScheduleAOnly
          ? { scheduleA: { possessionIncomeExclusionCents: territoryTotal } }
          : { federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents } };

        const sliBaseWages = filingStatus === "mfj" ? d(145_000) : d(72_000);
        const sliWithTerritory = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: sliBaseWages, box2FedWithheldCents: 0 }],
            studentLoanInterest: { interestPaidCents: d(2_500), form1098EReceived: true, disqualified: false },
            ...territoryFields,
          }),
        );
        const sliEquivalent = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: sliBaseWages + territoryTotal, box2FedWithheldCents: 0 }],
            studentLoanInterest: { interestPaidCents: d(2_500), form1098EReceived: true, disqualified: false },
          }),
        );
        expect(sliWithTerritory.federal.individualBreaks?.studentLoanInterest?.magiCents).toBe(line(sliBaseWages) + territoryTotal);
        expect(sliWithTerritory.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(
          sliEquivalent.federal.individualBreaks?.studentLoanInterest?.deductionCents,
        );

        const bondBaseWages = filingStatus === "mfj" ? d(130_000) : d(85_000);
        const bondInput = {
          totalProceedsCents: d(10_000),
          interestRedeemedCents: d(4_000),
          qualifiedHigherEducationExpensesCents: d(10_000),
          nontaxableEducationalBenefitsCents: 0,
          ownerAge24BeforeIssue: true,
        };
        const f8815WithTerritory = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            primaryAge: 35,
            spouseAge: 35,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: bondBaseWages, box2FedWithheldCents: 0 }],
            form1099Ints: [{ id: "i1", payer: "Treasury", box1InterestCents: d(4_000) }],
            form8815: bondInput,
            ...territoryFields,
          }),
        );
        const f8815Equivalent = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            primaryAge: 35,
            spouseAge: 35,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: bondBaseWages + territoryTotal, box2FedWithheldCents: 0 }],
            form1099Ints: [{ id: "i1", payer: "Treasury", box1InterestCents: d(4_000) }],
            form8815: bondInput,
          }),
        );
        expect(f8815WithTerritory.federal.form8815?.magiCents).toBe(line(bondBaseWages) + d(4_000) + territoryTotal);
        expect(f8815WithTerritory.federal.form8815?.excludableInterestCents).toBe(
          f8815Equivalent.federal.form8815?.excludableInterestCents,
        );

        const edBaseWages = filingStatus === "mfj" ? d(150_000) : d(70_000);
        const f8863Res = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: edBaseWages, box2FedWithheldCents: 0 }],
            form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true }] },
            ...territoryFields,
          }),
        );
        const expectedEdMagi = line(edBaseWages) + territoryTotal;
        expect(f8863Res.federal.form8863?.magiCents).toBe(expectedEdMagi);
        expect(f8863Res.federal.form8863?.phasedOutAotcCents).toBe(oracleForm8863Aotc(filingStatus, expectedEdMagi, mode));

        const saversBaseWages = filingStatus === "mfj" ? d(50_000) : d(25_000);
        const saversWithTerritory = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: saversBaseWages, box2FedWithheldCents: 0 }],
            saversCredit: { primary: { contributionsCents: d(2_000), distributionsCents: 0, ineligible: false } },
            ...territoryFields,
          }),
        );
        const saversEquivalent = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [
              { id: "w1", employer: "Co", owner: "primary", box1WagesCents: saversBaseWages + territoryTotal, box2FedWithheldCents: 0 },
            ],
            saversCredit: { primary: { contributionsCents: d(2_000), distributionsCents: 0, ineligible: false } },
          }),
        );
        expect(saversWithTerritory.federal.individualBreaks?.saversCredit?.agiCents).toBe(line(saversBaseWages) + territoryTotal);
        expect(saversWithTerritory.federal.individualBreaks?.saversCredit?.ratePercent).toBe(
          saversEquivalent.federal.individualBreaks?.saversCredit?.ratePercent,
        );
        expect(saversWithTerritory.federal.individualBreaks?.saversCredit?.tentativeCreditCents).toBe(
          saversEquivalent.federal.individualBreaks?.saversCredit?.tentativeCreditCents,
        );

        const adoptBaseWages = d(230_000);
        const adoptWithTerritory = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: adoptBaseWages, box2FedWithheldCents: 0 }],
            adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: d(15_000), specialNeedsFinalized: false }] },
            ...territoryFields,
          }),
        );
        const adoptEquivalent = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: adoptBaseWages + territoryTotal, box2FedWithheldCents: 0 }],
            adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: d(15_000), specialNeedsFinalized: false }] },
          }),
        );
        expect(adoptWithTerritory.federal.individualBreaks?.adoptionCredit?.magiCents).toBe(line(adoptBaseWages) + territoryTotal);
        expect(adoptWithTerritory.federal.individualBreaks?.adoptionCredit?.nonrefundableCreditCents).toBe(
          adoptEquivalent.federal.individualBreaks?.adoptionCredit?.nonrefundableCreditCents,
        );
        expect(adoptWithTerritory.federal.individualBreaks?.adoptionCredit?.refundableCreditCents).toBe(
          adoptEquivalent.federal.individualBreaks?.adoptionCredit?.refundableCreditCents,
        );
      },
    });
  });

  it("adds reconciled territory exclusions to Schedule 1-A OBBB deductions MAGI across 2025-2026", () => {
    runProperty({
      name: "OBBB Schedule 1-A territory exclusion oracle",
      runs: 80,
      baseSeed: 0x9310_0004,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(NON_MFS_STATUSES),
        mode: rng.pick(MODES),
        wagesCents: rng.int(d(40_000), d(160_000)),
        prCents: rng.int(d(5_000), d(60_000)),
        f4563Cents: rng.pick([0, rng.int(d(2_000), d(20_000))]),
      }),
      check: ({ taxYear, filingStatus, mode, wagesCents, prCents, f4563Cents }) => {
        const line = (v: number) => roundLine(v, mode);
        const territoryTotal = line(prCents) + line(f4563Cents);
        const res = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            primaryAge: 67,
            spouseAge: 60,
            w2s: [{ id: "w1", employer: "PR Co", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents },
          }),
        );
        const expectedMagi = line(wagesCents) + territoryTotal;
        expect(res.federal.obbbDeductions?.magiCents).toBe(expectedMagi);
        expect(res.federal.obbbDeductions?.seniorDeductionCents).toBe(oracleObbbSenior(filingStatus, expectedMagi, mode));
      },
    });
  });

  it("keeps Schedule A SALT MAGI and Schedule 8812 consistent without double-counting and blocks on conflicts", () => {
    runProperty({
      name: "Schedule A and Schedule 8812 cross-form territory parity",
      runs: 80,
      baseSeed: 0x9310_0005,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        prCents: rng.int(d(10_000), d(70_000)),
        f4563Cents: rng.pick([0, rng.int(d(5_000), d(25_000))]),
      }),
      check: ({ taxYear, filingStatus, mode, prCents, f4563Cents }) => {
        const line = (v: number) => roundLine(v, mode);
        const territoryTotal = line(prCents) + line(f4563Cents);
        const wagesCents = filingStatus === "mfs" ? d(230_000) : d(480_000);
        const baseScheduleA = { stateAndLocalTaxesCents: d(45_000), mortgageInterestCents: d(25_000) };

        const only8812 = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            scheduleA: baseScheduleA,
            federalDependentCredits: {
              dependents: [qualifyingChild],
              primaryTin: "work_ssn",
              spouseTin: "work_ssn",
              specialSituations: true,
              puertoRicoExcludedIncomeCents: prCents,
              form4563ExclusionCents: f4563Cents,
            },
          }),
        );
        const onlyScheduleA = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            scheduleA: { ...baseScheduleA, possessionIncomeExclusionCents: territoryTotal },
            federalDependentCredits: {
              dependents: [qualifyingChild],
              primaryTin: "work_ssn",
              spouseTin: "work_ssn",
              specialSituations: true,
            },
          }),
        );
        const bothMatching = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            scheduleA: { ...baseScheduleA, possessionIncomeExclusionCents: territoryTotal },
            federalDependentCredits: {
              dependents: [qualifyingChild],
              primaryTin: "work_ssn",
              spouseTin: "work_ssn",
              specialSituations: true,
              puertoRicoExcludedIncomeCents: prCents,
              form4563ExclusionCents: f4563Cents,
            },
          }),
        );

        const expectedMagi = line(wagesCents) + territoryTotal;
        const expectedSaltCap = oracleSaltCap2025Plus(taxYear, filingStatus, expectedMagi, mode);

        for (const res of [only8812, onlyScheduleA, bothMatching]) {
          expect(res.federal.scheduleA?.saltMagiCents).toBe(expectedMagi);
          expect(res.federal.scheduleA?.saltLimitCents).toBe(expectedSaltCap);
          expect(res.federal.dependentCredits.finding).toBeUndefined();
          expect(res.federal.dependentCredits.schedule8812?.lines[3]).toBe(expectedMagi);
          expect(res.warnings.some((w) => w.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(false);
        }
      },
    });

    const conflictDraft = territoryBase({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(480_000), box2FedWithheldCents: 0 }],
      scheduleA: { stateAndLocalTaxesCents: d(45_000), mortgageInterestCents: d(25_000), possessionIncomeExclusionCents: d(60_000) },
      federalDependentCredits: {
        dependents: [qualifyingChild],
        primaryTin: "work_ssn",
        specialSituations: true,
        puertoRicoExcludedIncomeCents: d(40_000),
      },
    });
    const conflictResult = calculateReturn(conflictDraft);
    expect(conflictResult.federal.scheduleA?.saltMagiCents).toBe(d(540_000));
    expect(conflictResult.federal.dependentCredits.schedule8812?.lines[3]).toBe(d(540_000));
    expect(conflictResult.warnings.some((w) => w.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(true);
    const conflictPlan = buildFilingPlan(conflictDraft, conflictResult);
    expect(conflictPlan.readyToFile).toBe(false);
    expect(conflictPlan.blockingReasons.some((r) => r.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(true);
  });

  it("keeps IRA deduction, Form 8582 passive loss, and NIIT MAGI free of sections 931 and 933 add-backs across 2022-2026", () => {
    runProperty({
      name: "IRA, Form 8582, and NIIT MAGI invariance under territory exclusions",
      runs: 100,
      baseSeed: 0x9310_0006,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(NON_MFS_STATUSES),
        mode: rng.pick(MODES),
        prCents: rng.int(d(10_000), d(80_000)),
        f4563Cents: rng.int(d(5_000), d(30_000)),
      }),
      check: ({ taxYear, filingStatus, mode, prCents, f4563Cents }) => {
        const territoryTotal = roundLine(prCents, mode) + roundLine(f4563Cents, mode);
        const territoryOverrides: Partial<TaxReturnInputDraft> = {
          federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents },
          scheduleA: { possessionIncomeExclusionCents: territoryTotal },
          form8582MagiAdjustments: { possessionIncomeExclusionCents: territoryTotal },
        };

        const iraWages = filingStatus === "mfj" ? d(110_000) : d(72_000);
        const iraWithout = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: iraWages, box2FedWithheldCents: 0 }],
            iraDeduction: { primary: { traditionalContributionCents: d(6_000), coveredByWorkplacePlan: true } },
          }),
        );
        const iraWith = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: iraWages, box2FedWithheldCents: 0 }],
            iraDeduction: { primary: { traditionalContributionCents: d(6_000), coveredByWorkplacePlan: true } },
            ...territoryOverrides,
          }),
        );
        expect(iraWith.federal.individualBreaks?.iraDeduction?.magiCents).toBe(
          iraWithout.federal.individualBreaks?.iraDeduction?.magiCents,
        );
        expect(iraWith.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(
          iraWithout.federal.individualBreaks?.iraDeduction?.deductionCents,
        );

        const rentalWithout = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(115_000), box2FedWithheldCents: 0 }],
            scheduleEProperties: [
              {
                id: "p1",
                name: "Rental 1",
                activeRentalParticipation: true,
                rentsReceivedCents: d(12_000),
                mortgageInterestCents: d(30_000),
              },
            ],
          }),
        );
        const rentalWith = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(115_000), box2FedWithheldCents: 0 }],
            scheduleEProperties: [
              {
                id: "p1",
                name: "Rental 1",
                activeRentalParticipation: true,
                rentsReceivedCents: d(12_000),
                mortgageInterestCents: d(30_000),
              },
            ],
            ...territoryOverrides,
          }),
        );
        expect(rentalWith.federal.form8582?.magiCents).toBe(roundLine(d(115_000), mode));
        expect(rentalWith.federal.form8582?.magiCents).toBe(rentalWithout.federal.form8582?.magiCents);
        expect(rentalWith.federal.passiveLossAllowedCents).toBeGreaterThan(0);
        expect(rentalWith.federal.passiveLossAllowedCents).toBe(rentalWithout.federal.passiveLossAllowedCents);

        const niitWages = filingStatus === "mfj" ? d(230_000) : d(185_000);
        const niitWithout = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: niitWages, box2FedWithheldCents: 0 }],
            form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(10_000) }],
          }),
        );
        const niitWith = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: niitWages, box2FedWithheldCents: 0 }],
            form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(10_000) }],
            ...territoryOverrides,
          }),
        );
        expect(niitWith.federal.niitMagiCents).toBe(niitWithout.federal.niitMagiCents);
        expect(niitWith.federal.niitCents).toBe(niitWithout.federal.niitCents);
      },
    });
  });
});
