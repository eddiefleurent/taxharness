import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { makeLineMath, resolveTerritoryExclusionMagiContext } from "../../src/tax/core/index.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { federalSaltCapCents } from "../../src/tax/states/brackets.js";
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

const SLI_RANGE: Record<TaxYear, Record<"single" | "mfj", readonly [number, number]>> = {
  2022: { single: [d(70_000), d(85_000)], mfj: [d(145_000), d(175_000)] },
  2023: { single: [d(75_000), d(90_000)], mfj: [d(155_000), d(185_000)] },
  2024: { single: [d(80_000), d(95_000)], mfj: [d(165_000), d(195_000)] },
  2025: { single: [d(85_000), d(100_000)], mfj: [d(170_000), d(200_000)] },
  2026: { single: [d(85_000), d(100_000)], mfj: [d(175_000), d(205_000)] },
};

const F8815_RANGE: Record<TaxYear, Record<"single" | "mfj", readonly [number, number]>> = {
  2022: { single: [d(85_800), d(100_800)], mfj: [d(128_650), d(158_650)] },
  2023: { single: [d(91_850), d(106_850)], mfj: [d(137_800), d(167_800)] },
  2024: { single: [d(96_800), d(111_800)], mfj: [d(145_200), d(175_200)] },
  2025: { single: [d(99_500), d(114_500)], mfj: [d(149_250), d(179_250)] },
  2026: { single: [d(101_800), d(116_800)], mfj: [d(152_650), d(182_650)] },
};

const SAVERS_LIMITS: Record<TaxYear, Record<FilingStatus, readonly [number, number, number]>> = {
  2022: {
    single: [d(20_500), d(22_000), d(34_000)],
    hoh: [d(30_750), d(33_000), d(51_000)],
    mfj: [d(41_000), d(44_000), d(68_000)],
    mfs: [d(20_500), d(22_000), d(34_000)],
  },
  2023: {
    single: [d(21_750), d(23_750), d(36_500)],
    hoh: [d(32_625), d(35_625), d(54_750)],
    mfj: [d(43_500), d(47_500), d(73_000)],
    mfs: [d(21_750), d(23_750), d(36_500)],
  },
  2024: {
    single: [d(23_000), d(25_000), d(38_250)],
    hoh: [d(34_500), d(37_500), d(57_375)],
    mfj: [d(46_000), d(50_000), d(76_500)],
    mfs: [d(23_000), d(25_000), d(38_250)],
  },
  2025: {
    single: [d(23_750), d(25_500), d(39_500)],
    hoh: [d(35_625), d(38_250), d(59_250)],
    mfj: [d(47_500), d(51_000), d(79_000)],
    mfs: [d(23_750), d(25_500), d(39_500)],
  },
  2026: {
    single: [d(24_250), d(26_250), d(40_250)],
    hoh: [d(36_375), d(39_375), d(60_375)],
    mfj: [d(48_500), d(52_500), d(80_500)],
    mfs: [d(24_250), d(26_250), d(40_250)],
  },
};

const ADOPTION_PARAMS: Record<TaxYear, { max: number; start: number; end: number }> = {
  2022: { max: d(14_890), start: d(223_410), end: d(263_410) },
  2023: { max: d(15_950), start: d(239_230), end: d(279_230) },
  2024: { max: d(16_810), start: d(252_150), end: d(292_150) },
  2025: { max: d(17_280), start: d(259_190), end: d(299_190) },
  2026: { max: d(17_670), start: d(265_080), end: d(305_080) },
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

function oracleReductionPhaseout(maxCents: number, magiCents: number, startCents: number, endCents: number, mode: RoundingMode): number {
  if (maxCents <= 0 || magiCents >= endCents) return 0;
  if (magiCents <= startCents) return maxCents;
  const red = halfUpDiv(BigInt(maxCents) * BigInt(magiCents - startCents), BigInt(endCents - startCents), mode);
  return Math.max(0, maxCents - red);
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

function oracleObbbFloorStep(claimedCents: number, capCents: number, magiCents: number, startCents: number): number {
  const capped = Math.min(claimedCents, capCents);
  if (magiCents <= startCents) return capped;
  const steps = Math.floor((magiCents - startCents) / d(1_000));
  return Math.max(0, capped - steps * d(100));
}

function oracleObbbAutoCeilStep(claimedCents: number, magiCents: number, startCents: number): number {
  const capped = Math.min(claimedCents, d(10_000));
  if (magiCents <= startCents) return capped;
  const steps = Math.ceil((magiCents - startCents) / d(1_000));
  return Math.max(0, capped - steps * d(200));
}

function oracleObbbSenior(status: FilingStatus, magiCents: number, mode: RoundingMode): number {
  if (status === "mfs") return 0;
  const start = status === "mfj" ? d(150_000) : d(75_000);
  const excess = Math.max(0, magiCents - start);
  return Math.max(0, d(6_000) - halfUpDiv(BigInt(excess) * 6n, 100n, mode));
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
        wagesCents: rng.int(d(5_000), d(30_000)),
        grossSsCents: rng.int(d(6_000), d(32_000)),
        prCents: rng.int(d(5_000), d(45_000)),
        f4563Cents: rng.pick([0, rng.int(d(1_000), d(15_000))]),
        source: rng.pick(["schedule8812", "scheduleA", "form8582", "alignedAll"] as const),
      }),
      check: ({ taxYear, filingStatus, mode, wagesCents, grossSsCents, prCents, f4563Cents, source }) => {
        const prLine = roundLine(prCents, mode);
        const f4563Line = roundLine(f4563Cents, mode);
        const territoryTotal = prLine + f4563Line;
        const sourceFields: Partial<TaxReturnInputDraft> =
          source === "schedule8812"
            ? { federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents } }
            : source === "scheduleA"
              ? { scheduleA: { possessionIncomeExclusionCents: territoryTotal } }
              : source === "form8582"
                ? { form8582MagiAdjustments: { possessionIncomeExclusionCents: territoryTotal } }
                : {
                    federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents },
                    scheduleA: { possessionIncomeExclusionCents: territoryTotal },
                    form8582MagiAdjustments: { possessionIncomeExclusionCents: territoryTotal },
                  };
        const res = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            ssa1099s: [{ box5NetBenefitsCents: grossSsCents }],
            ...sourceFields,
          }),
        );
        const expectedTaxable = oracleSocialSecurityTaxable(
          filingStatus,
          roundLine(wagesCents, mode) + territoryTotal,
          roundLine(grossSsCents, mode),
          mode,
        );
        expect(res.federal.socialSecurityTaxableCents).toBe(expectedTaxable);
        expect(res.warnings.some((w) => w.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(false);
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("adds reconciled territory exclusions to student loan interest, Form 8815, Form 8863, Form 8880, and Form 8839 across 2022-2026", () => {
    runProperty({
      name: "Student loan, Form 8815, Form 8863, Saver's, and Adoption territory MAGI oracle",
      runs: 100,
      baseSeed: 0x9310_0003,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(NON_MFS_STATUSES),
        mode: rng.pick(MODES),
        source: rng.pick(["schedule8812", "scheduleA", "form8582"] as const),
        territoryCents: rng.int(d(6_000), d(22_000)),
      }),
      check: ({ taxYear, filingStatus, mode, source, territoryCents }) => {
        const terrLine = roundLine(territoryCents, mode);
        const terrFields = (val: number): Partial<TaxReturnInputDraft> =>
          source === "schedule8812"
            ? { federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: val } }
            : source === "scheduleA"
              ? { scheduleA: { possessionIncomeExclusionCents: val } }
              : { form8582MagiAdjustments: { possessionIncomeExclusionCents: val } };
        const statusKey = filingStatus === "mfj" ? "mfj" : "single";

        const [sliStart, sliEnd] = SLI_RANGE[taxYear][statusKey];
        const sliWages = sliStart - d(3_000);
        const sliRes = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: sliWages, box2FedWithheldCents: 0 }],
            studentLoanInterest: { interestPaidCents: d(2_500), form1098EReceived: true, disqualified: false },
            ...terrFields(territoryCents),
          }),
        );
        const sliMagi = roundLine(sliWages, mode) + terrLine;
        expect(sliRes.federal.individualBreaks?.studentLoanInterest?.magiCents).toBe(sliMagi);
        expect(sliRes.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(
          oracleReductionPhaseout(d(2_500), sliMagi, sliStart, sliEnd, mode),
        );

        const [bStart, bEnd] = F8815_RANGE[taxYear][statusKey];
        const bondWages = bStart - d(4_000);
        const bondRes = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: bondWages, box2FedWithheldCents: 0 }],
            form1099Ints: [{ id: "i1", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(3_000) }],
            form8815: {
              totalProceedsCents: d(10_000),
              interestRedeemedCents: d(3_000),
              qualifiedHigherEducationExpensesCents: d(10_000),
              ownerAge24BeforeIssue: true,
            },
            ...terrFields(territoryCents),
          }),
        );
        const bondMagi = roundLine(bondWages, mode) + d(3_000) + terrLine;
        expect(bondRes.federal.form8815?.magiCents).toBe(bondMagi);
        expect(bondRes.federal.form8815?.excludableInterestCents).toBe(oracleReductionPhaseout(d(3_000), bondMagi, bStart, bEnd, mode));

        const edWages = filingStatus === "mfj" ? d(158_000) : d(78_000);
        const edRes = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: edWages, box2FedWithheldCents: 0 }],
            form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
            ...terrFields(territoryCents),
          }),
        );
        const edMagi = roundLine(edWages, mode) + terrLine;
        expect(edRes.federal.form8863?.magiCents).toBe(edMagi);
        expect(edRes.federal.form8863?.phasedOutAotcCents).toBe(oracleForm8863Aotc(filingStatus, edMagi, mode));

        const [s50, s20, s10] = SAVERS_LIMITS[taxYear][filingStatus];
        const saversWages = s50 - d(2_000);
        const saversRes = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: saversWages, box2FedWithheldCents: 0 }],
            saversCredit: { primary: { contributionsCents: d(2_000), distributionsCents: 0, ineligible: false } },
            ...terrFields(territoryCents),
          }),
        );
        const saversMagi = roundLine(saversWages, mode) + terrLine;
        const expectedRate = saversMagi <= s50 ? 50 : saversMagi <= s20 ? 20 : saversMagi <= s10 ? 10 : 0;
        expect(saversRes.federal.individualBreaks?.saversCredit?.agiCents).toBe(saversMagi);
        expect(saversRes.federal.individualBreaks?.saversCredit?.ratePercent).toBe(expectedRate);

        const adoptCfg = ADOPTION_PARAMS[taxYear];
        const adoptWages = adoptCfg.start - d(2_000);
        const adoptRes = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: adoptWages, box2FedWithheldCents: 0 }],
            adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: adoptCfg.max, specialNeedsFinalized: false }] },
            ...terrFields(territoryCents),
          }),
        );
        const adoptMagi = roundLine(adoptWages, mode) + terrLine;
        expect(adoptRes.federal.individualBreaks?.adoptionCredit?.magiCents).toBe(adoptMagi);
        expect(adoptRes.federal.individualBreaks?.adoptionCredit?.children[0]?.creditAfterPhaseoutCents).toBe(
          oracleReductionPhaseout(adoptCfg.max, adoptMagi, adoptCfg.start, adoptCfg.end, mode),
        );
      },
    });
  });

  it("adds reconciled territory exclusions to Schedule 1-A OBBB tips, overtime, senior, and auto-loan MAGI across 2025-2026", () => {
    runProperty({
      name: "OBBBA IRC 224/225/151(d)(5)(C)/163(h)(4) territory MAGI oracle",
      runs: 80,
      baseSeed: 0x9310_0004,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(NON_MFS_STATUSES),
        mode: rng.pick(MODES),
        wagesCents: rng.int(d(72_000), d(165_000)),
        prCents: rng.int(d(10_000), d(45_000)),
        f4563Cents: rng.pick([0, rng.int(d(2_000), d(15_000))]),
      }),
      check: ({ taxYear, filingStatus, mode, wagesCents, prCents, f4563Cents }) => {
        const res = calculateReturn(
          territoryBase({
            taxYear,
            filingStatus,
            roundingMode: mode,
            primaryAge: 67,
            w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents },
            obbbDeductions: {
              qualifiedTipsCents: d(10_000),
              qualifiedOvertimeCents: d(8_000),
              qualifiedAutoLoanInterestCents: d(5_000),
              nonItemizerCharitableCashCents: d(1_000),
            },
          }),
        );
        const terrTotal = roundLine(prCents, mode) + roundLine(f4563Cents, mode);
        const magi = roundLine(wagesCents, mode) + terrTotal;
        const tipOtStart = filingStatus === "mfj" ? d(300_000) : d(150_000);
        const autoStart = filingStatus === "mfj" ? d(200_000) : d(100_000);
        expect(res.federal.obbbDeductions?.magiCents).toBe(magi);
        expect(res.federal.obbbDeductions?.tipsDeductionCents).toBe(oracleObbbFloorStep(d(10_000), d(25_000), magi, tipOtStart));
        expect(res.federal.obbbDeductions?.overtimeDeductionCents).toBe(
          oracleObbbFloorStep(d(8_000), filingStatus === "mfj" ? d(25_000) : d(12_500), magi, tipOtStart),
        );
        expect(res.federal.obbbDeductions?.seniorDeductionCents).toBe(oracleObbbSenior(filingStatus, magi, mode));
        expect(res.federal.obbbDeductions?.autoLoanInterestDeductionCents).toBe(oracleObbbAutoCeilStep(d(5_000), magi, autoStart));
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("keeps Schedule A SALT MAGI, state federalSaltCapCents, and Schedule 8812 aligned without double-counting and blocks on conflicts", () => {
    runProperty({
      name: "Schedule A SALT, state federalSaltCapCents, and Schedule 8812 territory parity oracle",
      runs: 80,
      baseSeed: 0x9310_0005,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        prCents: rng.int(d(5_000), d(35_000)),
        f4563Cents: rng.pick([0, rng.int(d(2_000), d(15_000))]),
        source: rng.pick(["schedule8812Only", "scheduleAOnly", "alignedBoth"] as const),
      }),
      check: ({ taxYear, filingStatus, mode, prCents, f4563Cents, source }) => {
        const threshold =
          taxYear === 2025 ? (filingStatus === "mfs" ? d(250_000) : d(500_000)) : filingStatus === "mfs" ? d(252_500) : d(505_000);
        const terrTotal = roundLine(prCents, mode) + roundLine(f4563Cents, mode);
        const draft = territoryBase({
          taxYear,
          filingStatus,
          roundingMode: mode,
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: threshold, box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            dependents: [qualifyingChild],
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: source !== "scheduleAOnly",
            ...(source !== "scheduleAOnly" ? { puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents } : {}),
          },
          scheduleA: {
            stateAndLocalTaxesCents: d(45_000),
            mortgageInterestCents: d(30_000),
            ...(source !== "schedule8812Only" ? { possessionIncomeExclusionCents: terrTotal } : {}),
          },
        });
        const res = calculateReturn(draft);
        const expectedMagi = roundLine(threshold, mode) + terrTotal;
        const expectedCap = oracleSaltCap2025Plus(taxYear, filingStatus, expectedMagi, mode);
        expect(res.federal.scheduleA?.saltMagiCents).toBe(expectedMagi);
        expect(res.federal.scheduleA?.saltLimitCents).toBe(expectedCap);
        expect(federalSaltCapCents(TaxReturnInputSchema.parse(draft), res.federal.agiCents, makeLineMath(mode))).toBe(expectedCap);
        expect(res.federal.dependentCredits.schedule8812?.lines["2d"]).toBe(terrTotal);
        expect(res.federal.dependentCredits.schedule8812?.lines[3]).toBe(expectedMagi);
        expect(res.warnings.some((w) => w.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(false);
        expect(res.invariants).toEqual([]);
      },
    });

    const ctcPhaseout = calculateReturn(
      territoryBase({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(198_000), box2FedWithheldCents: 0 }],
        federalDependentCredits: { dependents: [qualifyingChild], primaryTin: "work_ssn", specialSituations: false },
        scheduleA: { stateAndLocalTaxesCents: d(20_000), possessionIncomeExclusionCents: d(10_000) },
      }),
    );
    expect(ctcPhaseout.federal.dependentCredits.schedule8812?.lines["2a"]).toBe(d(10_000));
    expect(ctcPhaseout.federal.dependentCredits.schedule8812?.lines[3]).toBe(d(208_000));
    expect(ctcPhaseout.federal.childTaxCreditAndOdcCents).toBe(d(1_800));

    const conflictDraft = territoryBase({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(120_000), box2FedWithheldCents: 0 }],
      federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: d(15_000) },
      scheduleA: { stateAndLocalTaxesCents: d(10_000), possessionIncomeExclusionCents: d(25_000) },
    });
    const conflictResult = calculateReturn(conflictDraft);
    expect(conflictResult.warnings.some((w) => w.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(true);
    const conflictPlan = buildFilingPlan(conflictDraft, conflictResult);
    expect(conflictPlan.readyToFile).toBe(false);
    expect(conflictPlan.blockingReasons.some((r) => r.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")).toBe(true);
  });

  it("excludes IRC sections 931/933 from Form 8962 PTC, NIIT, Traditional/Roth IRA, Form 8582, and EIC across 2022-2026", () => {
    runProperty({
      name: "Non-931/933 statutory MAGI invariance oracle",
      runs: 80,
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
        const terrOverrides: Partial<TaxReturnInputDraft> = {
          federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: f4563Cents },
          scheduleA: { possessionIncomeExclusionCents: territoryTotal },
          form8582MagiAdjustments: { possessionIncomeExclusionCents: territoryTotal },
        };

        const ptcBase: TaxReturnInputDraft = territoryBase({
          taxYear,
          filingStatus,
          roundingMode: mode,
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(35_000), box2FedWithheldCents: 0 }],
          form8962: {
            familySize: 1,
            region: "contiguous",
            annual: { enrollmentPremiumsCents: d(6_000), slcspCents: d(6_000), aptcCents: d(3_000) },
          },
        });
        const ptcWithout = calculateReturn(ptcBase);
        const ptcWith = calculateReturn({ ...ptcBase, ...terrOverrides });
        expect(ptcWith.federal.form8962?.householdIncomeCents).toBe(ptcWithout.federal.form8962?.householdIncomeCents);
        expect(ptcWith.federal.netPremiumTaxCreditCents).toBe(ptcWithout.federal.netPremiumTaxCreditCents);

        const iraBase: TaxReturnInputDraft = territoryBase({
          taxYear,
          filingStatus,
          roundingMode: mode,
          w2s: [
            {
              id: "w1",
              employer: "Co",
              owner: "primary",
              box1WagesCents: filingStatus === "mfj" ? d(120_000) : d(74_000),
              box2FedWithheldCents: 0,
            },
          ],
          iraDeduction: {
            primary: { traditionalContributionCents: d(3_000), rothContributionCents: d(3_000), coveredByWorkplacePlan: true },
          },
        });
        const iraWithout = calculateReturn(iraBase).federal.individualBreaks?.iraDeduction;
        const iraWith = calculateReturn({ ...iraBase, ...terrOverrides }).federal.individualBreaks?.iraDeduction;
        expect(iraWith?.magiCents).toBe(iraWithout?.magiCents);
        expect(iraWith?.rothMagiCents).toBe(iraWithout?.rothMagiCents);
        expect(iraWith?.deductionCents).toBe(iraWithout?.deductionCents);
        expect(iraWith?.primary.rothContributionLimitCents).toBe(iraWithout?.primary.rothContributionLimitCents);

        const niitWages = filingStatus === "mfj" ? d(230_000) : d(185_000);
        const niitBase: TaxReturnInputDraft = territoryBase({
          taxYear,
          filingStatus,
          roundingMode: mode,
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: niitWages, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(10_000) }],
        });
        const niitWithout = calculateReturn(niitBase);
        const niitWith = calculateReturn({ ...niitBase, ...terrOverrides });
        expect(niitWith.federal.niitMagiCents).toBe(niitWithout.federal.niitMagiCents);
        expect(niitWith.federal.niitCents).toBe(niitWithout.federal.niitCents);

        const rentalBase: TaxReturnInputDraft = territoryBase({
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
        });
        const rentalWithout = calculateReturn(rentalBase);
        const rentalWith = calculateReturn({ ...rentalBase, ...terrOverrides });
        expect(rentalWith.federal.form8582?.magiCents).toBe(rentalWithout.federal.form8582?.magiCents);
        expect(rentalWith.federal.passiveLossAllowedCents).toBe(rentalWithout.federal.passiveLossAllowedCents);

        const eicBase: TaxReturnInputDraft = territoryBase({
          taxYear,
          filingStatus,
          roundingMode: mode,
          primaryAge: 35,
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(20_000), box2FedWithheldCents: 0 }],
          earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        });
        const eicWithout = calculateReturn(eicBase);
        const eicWith = calculateReturn({ ...eicBase, ...terrOverrides });
        expect(eicWith.federal.earnedIncomeCreditCents).toBe(eicWithout.federal.earnedIncomeCreditCents);
        expect(eicWith.warnings.some((w) => w.code === "EIC_FORM_2555")).toBe(false);
      },
    });
  });
});
