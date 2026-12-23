import { describe, expect, it } from "vitest";
import type { RoundingMode, TaxReturnInputDraft, TaxYear, W2 } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { scheduleTwoPartTwoTaxCents } from "../../src/tax/family-filing-readiness.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const WAGE_BASE_DOLLARS: Record<TaxYear, number> = { 2022: 147_000, 2023: 160_200, 2024: 168_600, 2025: 176_100, 2026: 184_500 };
const ADDITIONAL_MEDICARE_THRESHOLD_DOLLARS: Record<string, number> = { mfj: 250_000, single: 200_000, hoh: 200_000, mfs: 125_000 };
type Owner = "primary" | "spouse";
interface W2Case {
  owner: Owner;
  box3Cents: number;
  box7Cents?: number;
  box5Cents: number;
}
interface TipsCase {
  owner: Owner;
  cashCents: number;
  reportedCents: number;
  under20Cents: number;
  allocatedCents: number;
}
interface Wages8919Case {
  owner: Owner;
  amountCents: number;
  reasonCode: "A" | "C" | "G" | "H";
}
interface Case {
  taxYear: TaxYear;
  filingStatus: "single" | "mfj" | "hoh" | "mfs";
  roundingMode: RoundingMode;
  w2s: W2Case[];
  tips: TipsCase[];
  wages8919: Wages8919Case[];
  has4137: boolean;
  has8919: boolean;
  qualifiedTipsCents?: number;
}

function oracleLine(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const abs = cents < 0 ? -BigInt(cents) : BigInt(cents);
  const rounded = ((abs + 50n) / 100n) * 100n;
  return Number(cents < 0 && rounded > 0n ? -rounded : rounded);
}

function oracleRate(baseCents: number, num: bigint, den: bigint, wholeDollar: boolean): number {
  const prod = BigInt(baseCents) * num;
  const absProd = prod < 0n ? -prod : prod;
  if (wholeDollar) {
    const rounded = ((absProd + 50n * den) / (100n * den)) * 100n;
    return Number(prod < 0n && rounded > 0n ? -rounded : rounded);
  }
  return Number((2n * absProd + den) / (2n * den));
}

interface OwnerOracle {
  owner: Owner;
  tipsLine4Cents: number;
  tipsLine6MedicareCents: number;
  tipsLine8SsCents: number;
  tipsLine10SsCents: number;
  tipsLine11SsTaxCents: number;
  tipsLine12MedicareTaxCents: number;
  tipsLine13TotalTaxCents: number;
  wagesLine6Cents: number;
  wagesLine8SsCents: number;
  wagesLine10SsCents: number;
  wagesLine11SsTaxCents: number;
  wagesLine12MedicareTaxCents: number;
  wagesLine13TotalTaxCents: number;
}

function oracleOwners(c: Case): OwnerOracle[] {
  const whole = c.roundingMode === "wholeDollar";
  const wageBaseCents = WAGE_BASE_DOLLARS[c.taxYear] * 100;
  const owners: Owner[] =
    c.filingStatus === "mfj" && [...c.tips, ...c.wages8919].some((e) => e.owner === "spouse") ? ["primary", "spouse"] : ["primary"];
  return owners.map((owner) => {
    const line = (cents: number): number => oracleLine(cents, whole);
    const w2Ss = line(c.w2s.filter((w) => w.owner === owner).reduce((acc, w) => acc + w.box3Cents, 0));
    const w2Box7 = line(c.w2s.filter((w) => w.owner === owner).reduce((acc, w) => acc + (w.box7Cents ?? 0), 0));
    const tips = c.tips.filter((t) => t.owner === owner);
    const line1 = line(tips.reduce((acc, t) => acc + t.cashCents, 0));
    const line2 = line(tips.reduce((acc, t) => acc + t.reportedCents, 0));
    const line3 = Math.max(0, line1 - line2);
    const line4 = line(line3 + line(tips.reduce((acc, t) => acc + t.allocatedCents, 0)));
    const line5 = line(tips.reduce((acc, t) => acc + t.under20Cents, 0));
    const line6Tips = Math.max(0, line4 - line5);
    const wages6 = line(c.wages8919.filter((w) => w.owner === owner).reduce((acc, w) => acc + w.amountCents, 0));
    const line8of4137 = line(w2Ss + w2Box7);
    const line9of4137 = Math.max(0, wageBaseCents - line8of4137);
    const line10Tips = c.has4137 ? Math.min(line6Tips, line9of4137) : 0;
    const line8of8919 = line(line8of4137 + line10Tips);
    const line9of8919 = Math.max(0, wageBaseCents - line8of8919);
    const line10Wages = c.has8919 ? Math.min(wages6, line9of8919) : 0;
    const tipsSs = oracleRate(line10Tips, 62n, 1000n, whole);
    const tipsMed = oracleRate(line6Tips, 145n, 10000n, whole);
    const wagesSs = oracleRate(line10Wages, 62n, 1000n, whole);
    const wagesMed = oracleRate(wages6, 145n, 10000n, whole);
    return {
      owner,
      tipsLine4Cents: line4,
      tipsLine6MedicareCents: line6Tips,
      tipsLine8SsCents: line8of4137,
      tipsLine10SsCents: line10Tips,
      tipsLine11SsTaxCents: tipsSs,
      tipsLine12MedicareTaxCents: tipsMed,
      tipsLine13TotalTaxCents: tipsSs + tipsMed,
      wagesLine6Cents: wages6,
      wagesLine8SsCents: line8of8919,
      wagesLine10SsCents: line10Wages,
      wagesLine11SsTaxCents: wagesSs,
      wagesLine12MedicareTaxCents: wagesMed,
      wagesLine13TotalTaxCents: wagesSs + wagesMed,
    };
  });
}

function oracleAdditionalMedicareWageTax(c: Case, extraMedicareWagesCents: number): number {
  const whole = c.roundingMode === "wholeDollar";
  const combined =
    oracleLine(
      c.w2s.reduce((acc, w) => acc + w.box5Cents, 0),
      whole,
    ) + extraMedicareWagesCents;
  const threshold = ADDITIONAL_MEDICARE_THRESHOLD_DOLLARS[c.filingStatus]! * 100;
  return oracleRate(Math.max(0, combined - threshold), 9n, 1000n, whole);
}

function w2Draft(w: W2Case, idx: number, extraBox1Cents = 0, extraBox5Cents = 0): W2 {
  return {
    id: `w2-${idx}`,
    owner: w.owner,
    employer: `Employer ${idx}`,
    box1WagesCents: w.box3Cents + extraBox1Cents,
    box2FedWithheldCents: 0,
    box3SsWagesCents: w.box3Cents,
    box7SocialSecurityTipsCents: w.box7Cents ?? 0,
    socialSecurityTaxWithheldCents: 0,
    box5MedicareWagesCents: w.box5Cents + extraBox5Cents,
    box6MedicareWithheldCents: 0,
    state: "NC",
    box16StateWagesCents: w.box3Cents + extraBox1Cents,
    box17StateWithheldCents: 0,
  };
}

function draftOf(c: Case, compensated: boolean, oracle: OwnerOracle[]): TaxReturnInputDraft {
  const extraIncome = oracle.reduce((acc, o) => acc + (c.has4137 ? o.tipsLine4Cents : 0) + (c.has8919 ? o.wagesLine6Cents : 0), 0);
  const extraMedicare = oracle.reduce(
    (acc, o) => acc + (c.has4137 ? o.tipsLine6MedicareCents : 0) + (c.has8919 ? o.wagesLine6Cents : 0),
    0,
  );
  const w2s =
    c.w2s.length > 0
      ? c.w2s.map((w, i) => w2Draft(w, i, compensated && i === 0 ? extraIncome : 0, compensated && i === 0 ? extraMedicare : 0))
      : compensated && extraIncome > 0
        ? [w2Draft({ owner: "primary", box3Cents: 0, box5Cents: 0 }, 0, extraIncome, extraMedicare)]
        : [];
  return {
    taxYear: c.taxYear,
    filingStatus: c.filingStatus,
    roundingMode: c.roundingMode,
    state: "none",
    w2s,
    capitalLots: [],
    ...(c.qualifiedTipsCents !== undefined && { obbbDeductions: { qualifiedTipsCents: c.qualifiedTipsCents } }),
    ...(!compensated &&
      c.has4137 && {
        form4137: {
          employers: c.tips.map((t) => ({
            employerName: "Tip Employer",
            owner: t.owner,
            cashTipsReceivedCents: t.cashCents,
            tipsReportedToEmployerCents: t.reportedCents,
            tipsUnder20MonthlyCents: t.under20Cents,
            allocatedTipsCents: t.allocatedCents,
          })),
        },
      }),
    ...(!compensated &&
      c.has8919 && {
        form8919: {
          employers: c.wages8919.map((w) => ({
            employerName: "Misclassifying Employer",
            reasonCode: w.reasonCode,
            totalWagesCents: w.amountCents,
            owner: w.owner,
          })),
        },
      }),
  };
}

function checkCase(c: Case): void {
  const oracle = oracleOwners(c);
  const expected4137Tax = c.has4137 ? oracle.reduce((acc, o) => acc + o.tipsLine13TotalTaxCents, 0) : 0;
  const expected8919Tax = c.has8919 ? oracle.reduce((acc, o) => acc + o.wagesLine13TotalTaxCents, 0) : 0;
  const result = calculateReturnWithState(draftOf(c, false, oracle));
  const f = result.federal;
  expect(result.invariants).toEqual([]);
  if (c.has4137) {
    expect(f.form4137!.owners.map((o) => o.owner)).toEqual(oracle.map((o) => o.owner));
    for (const [i, ownerResult] of f.form4137!.owners.entries()) {
      const expected = oracle[i]!;
      expect(ownerResult.line4TotalTipsCents).toBe(expected.tipsLine4Cents);
      expect(ownerResult.line6MedicareTaxableTipsCents).toBe(expected.tipsLine6MedicareCents);
      expect(ownerResult.line8SsWagesAndTipsBeforeCents).toBe(expected.tipsLine8SsCents);
      expect(ownerResult.line10SsTaxableTipsCents).toBe(expected.tipsLine10SsCents);
      expect(ownerResult.line11SsTaxCents).toBe(expected.tipsLine11SsTaxCents);
      expect(ownerResult.line12MedicareTaxCents).toBe(expected.tipsLine12MedicareTaxCents);
      expect(ownerResult.line13TotalTaxCents).toBe(expected.tipsLine13TotalTaxCents);
      expect(ownerResult.line7SocialSecurityWageBaseCents).toBe(WAGE_BASE_DOLLARS[c.taxYear]! * 100);
    }
    expect(f.form4137!.schedule2Line5Cents).toBe(expected4137Tax);
    expect(f.form4137!.totalTaxCents).toBe(expected4137Tax);
  } else {
    expect(f.form4137).toBeUndefined();
  }
  if (c.has8919) {
    for (const [i, ownerResult] of f.form8919!.owners.entries()) {
      const expected = oracle[i]!;
      expect(ownerResult.line6TotalWagesCents).toBe(expected.wagesLine6Cents);
      expect(ownerResult.line8SsWagesAndTipsBeforeCents).toBe(expected.wagesLine8SsCents);
      expect(ownerResult.line10SsTaxableWagesCents).toBe(expected.wagesLine10SsCents);
      expect(ownerResult.line11SsTaxCents).toBe(expected.wagesLine11SsTaxCents);
      expect(ownerResult.line12MedicareTaxCents).toBe(expected.wagesLine12MedicareTaxCents);
      expect(ownerResult.line13TotalTaxCents).toBe(expected.wagesLine13TotalTaxCents);
    }
    expect(f.form8919!.schedule2Line6Cents).toBe(expected8919Tax);
    expect(f.form8919!.totalTaxCents).toBe(expected8919Tax);
    expect(f.form8919!.entries).toHaveLength(c.wages8919.filter((w) => c.filingStatus === "mfj" || w.owner === "primary").length);
  } else {
    expect(f.form8919).toBeUndefined();
  }
  expect(f.otherTaxesCents).toBe(expected4137Tax + expected8919Tax);
  const extraMedicare = oracle.reduce(
    (acc, o) => acc + (c.has4137 ? o.tipsLine6MedicareCents : 0) + (c.has8919 ? o.wagesLine6Cents : 0),
    0,
  );
  expect(f.additionalMedicareTaxCents).toBe(oracleAdditionalMedicareWageTax(c, extraMedicare));
  const compensated = calculateReturnWithState(draftOf(c, true, oracle)).federal;
  expect(f.wagesCents).toBe(compensated.wagesCents);
  expect(f.agiCents).toBe(compensated.agiCents);
  expect(f.additionalMedicareTaxCents).toBe(compensated.additionalMedicareTaxCents);
  expect(f.totalTaxCents).toBe(compensated.totalTaxCents + expected4137Tax + expected8919Tax);
  if (c.roundingMode === "wholeDollar") {
    for (const o of [...(f.form4137?.owners ?? []), ...(f.form8919?.owners ?? [])]) {
      for (const value of Object.values(o)) {
        if (typeof value === "number") expect(value % 100).toBe(0);
      }
    }
  }
  if (c.qualifiedTipsCents !== undefined) {
    expect(f.obbbDeductions?.tipsDeductionCents).toBe(compensated.obbbDeductions?.tipsDeductionCents);
  }
}

function randomCase(rng: SeededRng): Case {
  const taxYear = rng.pick([2022, 2023, 2024, 2025, 2026] as TaxYear[]);
  const filingStatus = rng.pick(["single", "mfj", "hoh", "mfs"] as const);
  const wageBaseCents = WAGE_BASE_DOLLARS[taxYear]! * 100;
  const owners: Owner[] = filingStatus === "mfj" ? ["primary", "spouse"] : ["primary"];
  const nearBase = (): number => Math.max(0, wageBaseCents + rng.cents(-30_000, 30_000));
  return {
    taxYear,
    filingStatus,
    roundingMode: rng.pick(ROUNDING_MODES),
    w2s: owners.flatMap((owner) =>
      Array.from({ length: rng.int(0, 2) }, () => ({
        owner,
        box3Cents: rng.bool(0.5) ? rng.cents(0, 200_000) : nearBase(),
        box7Cents: rng.bool(0.5) ? rng.cents(0, 30_000) : 0,
        box5Cents: rng.cents(0, 320_000),
      })),
    ),
    tips: owners.flatMap((owner) =>
      Array.from({ length: rng.int(0, 2) }, () => ({
        owner,
        cashCents: rng.cents(0, 20_000),
        reportedCents: rng.cents(0, 20_000),
        under20Cents: rng.cents(0, 3_000),
        allocatedCents: rng.cents(0, 5_000),
      })),
    ),
    wages8919: owners.flatMap((owner) =>
      Array.from({ length: rng.int(0, 2) }, () => ({
        owner,
        amountCents: rng.cents(0, 60_000),
        reasonCode: rng.pick(["A", "C", "G", "H"] as const),
      })),
    ),
    has4137: rng.bool(0.75),
    has8919: rng.bool(0.6),
    ...(taxYear >= 2025 && rng.bool(0.3) ? { qualifiedTipsCents: rng.cents(0, 2_000) } : {}),
  };
}

describe("Forms 4137 and 8919 independent-oracle properties", () => {
  it("matches the BigInt statutory oracle across wage-base positions, statuses, years, and rounding modes", () => {
    runProperty({ name: "forms4137-8919-oracle", runs: 48, baseSeed: 413_700, generate: randomCase, check: checkCase });
  });

  it("clamps SS tax at the remaining wage base and keeps Medicare tax on all subject tips above the base", () => {
    const c: Case = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ owner: "primary", box3Cents: 17_600_000, box5Cents: 17_600_000 }],
      tips: [{ owner: "primary", cashCents: 500_000, reportedCents: 0, under20Cents: 0, allocatedCents: 0 }],
      wages8919: [],
      has4137: true,
      has8919: false,
    };
    const f = calculateReturnWithState(draftOf(c, false, oracleOwners(c))).federal;
    expect(f.form4137!.owners[0]!.line9RemainingSocialSecurityWageBaseCents).toBe(10_000);
    expect(f.form4137!.owners[0]!.line10SsTaxableTipsCents).toBe(10_000);
    expect(f.form4137!.owners[0]!.line11SsTaxCents).toBe(620);
    expect(f.form4137!.owners[0]!.line12MedicareTaxCents).toBe(7_250);
    expect(f.otherTaxesCents).toBe(7_870);
  });

  it("exempts under-$20 monthly tips from SS and Medicare tax while keeping them in income", () => {
    const c: Case = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ owner: "primary", box3Cents: 1_000_000, box5Cents: 1_000_000 }],
      tips: [{ owner: "primary", cashCents: 200_000, reportedCents: 50_000, under20Cents: 240_000, allocatedCents: 10_000 }],
      wages8919: [],
      has4137: true,
      has8919: false,
    };
    const oracle = oracleOwners(c);
    const withForms = calculateReturnWithState(draftOf(c, false, oracle)).federal;
    const compensated = calculateReturnWithState(draftOf(c, true, oracle)).federal;
    expect(withForms.form4137!.owners[0]!.line6MedicareTaxableTipsCents).toBe(0);
    expect(withForms.form4137!.totalTaxCents).toBe(0);
    expect(withForms.wagesCents).toBe(compensated.wagesCents);
    expect(withForms.wagesCents).toBe(1_160_000);
  });

  it("tracks MFJ spouses against separate SS wage bases and ignores spouse entries on a single return", () => {
    const mfj: Case = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        { owner: "primary", box3Cents: 0, box5Cents: 0 },
        { owner: "spouse", box3Cents: 17_610_000, box5Cents: 17_610_000 },
      ],
      tips: [
        { owner: "primary", cashCents: 100_000, reportedCents: 0, under20Cents: 0, allocatedCents: 0 },
        { owner: "spouse", cashCents: 100_000, reportedCents: 0, under20Cents: 0, allocatedCents: 0 },
      ],
      wages8919: [{ owner: "spouse", amountCents: 100_000, reasonCode: "A" }],
      has4137: true,
      has8919: true,
    };
    const f = calculateReturnWithState(draftOf(mfj, false, oracleOwners(mfj))).federal;
    expect(f.form4137!.owners.find((o) => o.owner === "primary")!.line11SsTaxCents).toBe(6_200);
    expect(f.form4137!.owners.find((o) => o.owner === "spouse")!.line11SsTaxCents).toBe(0);
    expect(f.form4137!.owners.find((o) => o.owner === "spouse")!.line12MedicareTaxCents).toBe(1_450);
    expect(f.form8919!.owners.find((o) => o.owner === "spouse")!.line11SsTaxCents).toBe(0);
    const single: Case = { ...mfj, filingStatus: "single", w2s: mfj.w2s.filter((w) => w.owner === "primary") };
    const singleF = calculateReturnWithState(draftOf(single, false, oracleOwners(single))).federal;
    expect(singleF.form4137!.owners).toHaveLength(1);
    expect(singleF.form8919!.owners).toHaveLength(1);
    expect(singleF.form8919!.owners[0]!.line6TotalWagesCents).toBe(0);
  });

  it("adds Form 8919 and tip wages to Form 8959 additional Medicare tax above the threshold", () => {
    const c: Case = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ owner: "primary", box3Cents: 19_000_000, box5Cents: 19_900_000 }],
      tips: [{ owner: "primary", cashCents: 200_000, reportedCents: 0, under20Cents: 0, allocatedCents: 0 }],
      wages8919: [{ owner: "primary", amountCents: 500_000, reasonCode: "C" }],
      has4137: true,
      has8919: true,
    };
    const f = calculateReturnWithState(draftOf(c, false, oracleOwners(c))).federal;
    expect(f.additionalMedicareTaxCents).toBe(5_400);
  });

  it("computes Form 4137 first, then Form 8919 against the remaining wage base (2025 explicit case)", () => {
    const c: Case = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ owner: "primary", box3Cents: 0, box5Cents: 0 }],
      tips: [{ owner: "primary", cashCents: 10_000_000, reportedCents: 0, under20Cents: 0, allocatedCents: 0 }],
      wages8919: [{ owner: "primary", amountCents: 10_000_000, reasonCode: "A" }],
      has4137: true,
      has8919: true,
    };
    const f = calculateReturnWithState(draftOf(c, false, oracleOwners(c))).federal;
    const t = f.form4137!.owners[0]!;
    const w = f.form8919!.owners[0]!;
    expect(t.line8SsWagesAndTipsBeforeCents).toBe(0);
    expect(t.line9RemainingSocialSecurityWageBaseCents).toBe(17_610_000);
    expect(t.line10SsTaxableTipsCents).toBe(10_000_000);
    expect(w.line8SsWagesAndTipsBeforeCents).toBe(10_000_000);
    expect(w.line9RemainingSocialSecurityWageBaseCents).toBe(7_610_000);
    expect(w.line10SsTaxableWagesCents).toBe(7_610_000);
    expect(scheduleTwoPartTwoTaxCents(f)).toBe(f.form4137!.totalTaxCents + f.form8919!.totalTaxCents + f.additionalMedicareTaxCents);
    expect(scheduleTwoPartTwoTaxCents(f)).toBeGreaterThan(0);
  });

  it("reduces the remaining SS wage base for both forms by nonzero W-2 Box 7 tips", () => {
    const c: Case = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ owner: "primary", box3Cents: 17_000_000, box7Cents: 500_000, box5Cents: 17_500_000 }],
      tips: [{ owner: "primary", cashCents: 1_000_000, reportedCents: 0, under20Cents: 0, allocatedCents: 0 }],
      wages8919: [{ owner: "primary", amountCents: 1_000_000, reasonCode: "C" }],
      has4137: true,
      has8919: true,
    };
    const f = calculateReturnWithState(draftOf(c, false, oracleOwners(c))).federal;
    const t = f.form4137!.owners[0]!;
    const w = f.form8919!.owners[0]!;
    expect(t.line8SsWagesAndTipsBeforeCents).toBe(17_500_000);
    expect(t.line9RemainingSocialSecurityWageBaseCents).toBe(110_000);
    expect(t.line10SsTaxableTipsCents).toBe(110_000);
    expect(w.line8SsWagesAndTipsBeforeCents).toBe(17_610_000);
    expect(w.line9RemainingSocialSecurityWageBaseCents).toBe(0);
    expect(w.line10SsTaxableWagesCents).toBe(0);
    expect(w.line11SsTaxCents).toBe(0);
  });

  it("exempts only the under-$20 portion ($150 of $3,000) from SS/Medicare while keeping the full $3,000 in income", () => {
    const c: Case = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ owner: "primary", box3Cents: 1_000_000, box5Cents: 1_000_000 }],
      tips: [{ owner: "primary", cashCents: 300_000, reportedCents: 0, under20Cents: 15_000, allocatedCents: 0 }],
      wages8919: [],
      has4137: true,
      has8919: false,
    };
    const oracle = oracleOwners(c);
    const f = calculateReturnWithState(draftOf(c, false, oracle)).federal;
    const compensated = calculateReturnWithState(draftOf(c, true, oracle)).federal;
    const t = f.form4137!.owners[0]!;
    expect(t.line4TotalTipsCents).toBe(300_000);
    expect(t.line5TipsUnder20MonthlyCents).toBe(15_000);
    expect(t.line6MedicareTaxableTipsCents).toBe(285_000);
    expect(t.line10SsTaxableTipsCents).toBe(285_000);
    expect(t.line11SsTaxCents).toBe(17_670);
    expect(t.line12MedicareTaxCents).toBe(4_133);
    expect(f.form4137!.unreportedTipsIncomeCents).toBe(300_000);
    expect(f.wagesCents).toBe(1_300_000);
    expect(f.wagesCents).toBe(compensated.wagesCents);
    expect(f.agiCents).toBe(compensated.agiCents);
  });

  it("leaves omitted-input returns without either form or other taxes", () => {
    const draft = draftOf(
      {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ owner: "primary", box3Cents: 5_000_000, box5Cents: 5_000_000 }],
        tips: [],
        wages8919: [],
        has4137: false,
        has8919: false,
      },
      false,
      [],
    );
    const f = calculateReturnWithState(draft).federal;
    expect(f.form4137).toBeUndefined();
    expect(f.form8919).toBeUndefined();
    expect(f.otherTaxesCents).toBe(0);
    expect(f.wagesCents).toBe(5_000_000);
  });

  it("caps Schedule SE OASDI at the remaining wage base after W-2 Box 3, Box 7, Form 4137 Line 10, and Form 8919 Line 10 (per owner)", () => {
    interface SeOwnerCase {
      owner: Owner;
      box3Cents: number;
      box7Cents: number;
      tipsCents: number;
      wages8919Cents: number;
      seProfitCents: number;
    }
    interface SeCase {
      taxYear: TaxYear;
      filingStatus: "single" | "mfj";
      owners: SeOwnerCase[];
    }
    const generate = (rng: SeededRng): SeCase => {
      const taxYear = rng.pick([2022, 2023, 2024, 2025, 2026] as TaxYear[]);
      const filingStatus = rng.bool(0.5) ? "mfj" : "single";
      const wageBaseCents = WAGE_BASE_DOLLARS[taxYear]! * 100;
      const ownerList: Owner[] = filingStatus === "mfj" ? ["primary", "spouse"] : ["primary"];
      return {
        taxYear,
        filingStatus,
        owners: ownerList.map((owner) => ({
          owner,
          box3Cents: rng.bool(0.65) ? Math.max(0, wageBaseCents + rng.cents(-40_000, 10_000)) : rng.cents(0, WAGE_BASE_DOLLARS[taxYear]!),
          box7Cents: rng.bool(0.7) ? rng.cents(0, 30_000) : 0,
          tipsCents: rng.cents(0, 60_000),
          wages8919Cents: rng.cents(0, 60_000),
          seProfitCents: rng.cents(5_000, 90_000),
        })),
      };
    };
    const check = (c: SeCase): void => {
      const wageBaseCents = WAGE_BASE_DOLLARS[c.taxYear]! * 100;
      let expectedSeTaxCents = 0;
      let expectedSeNetCents = 0;
      for (const o of c.owners) {
        const w2SsCents = o.box3Cents + o.box7Cents;
        const line10TipsCents = Math.min(o.tipsCents, Math.max(0, wageBaseCents - w2SsCents));
        const line10WagesCents = Math.min(o.wages8919Cents, Math.max(0, wageBaseCents - w2SsCents - line10TipsCents));
        const priorSsCents = w2SsCents + line10TipsCents + line10WagesCents;
        const rawNetCents = oracleRate(o.seProfitCents, 9235n, 10000n, false);
        const seNetCents = rawNetCents >= 400_00 ? rawNetCents : 0;
        const remainingCents = Math.max(0, wageBaseCents - priorSsCents);
        if (priorSsCents + seNetCents > wageBaseCents) expect(Math.min(seNetCents, remainingCents)).toBeLessThan(seNetCents);
        expectedSeNetCents += seNetCents;
        expectedSeTaxCents +=
          seNetCents > 0
            ? oracleRate(Math.min(seNetCents, remainingCents), 124n, 1000n, false) + oracleRate(seNetCents, 29n, 1000n, false)
            : 0;
      }
      const primary = c.owners.find((o) => o.owner === "primary")!;
      const spouse = c.owners.find((o) => o.owner === "spouse");
      const draft: TaxReturnInputDraft = {
        taxYear: c.taxYear,
        filingStatus: c.filingStatus,
        roundingMode: "cents",
        state: "none",
        scheduleCNetProfitCents: primary.seProfitCents,
        scheduleCOwner: "primary",
        spouseScheduleCNetProfitCents: spouse?.seProfitCents ?? 0,
        w2s: c.owners.map((o, i) =>
          w2Draft({ owner: o.owner, box3Cents: o.box3Cents, box7Cents: o.box7Cents, box5Cents: o.box3Cents + o.box7Cents }, i),
        ),
        form4137: {
          employers: c.owners.map((o) => ({
            employerName: "Tip Employer",
            owner: o.owner,
            cashTipsReceivedCents: o.tipsCents,
            tipsReportedToEmployerCents: 0,
            tipsUnder20MonthlyCents: 0,
            allocatedTipsCents: 0,
          })),
        },
        form8919: {
          employers: c.owners.map((o) => ({
            employerName: "Misclassifying Employer",
            reasonCode: "A" as const,
            totalWagesCents: o.wages8919Cents,
            owner: o.owner,
          })),
        },
      };
      const f = calculateReturnWithState(draft).federal;
      expect(f.seNetEarningsCents).toBe(expectedSeNetCents);
      expect(f.seTaxCents).toBe(expectedSeTaxCents);
    };
    runProperty({ name: "schedule-se-oasdi-cap-4137-8919-box7", runs: 24, baseSeed: 891_900, generate, check });
  });

  it("accepts the taxpayer owner alias as primary", () => {
    const draft = draftOf(
      { taxYear: 2025, filingStatus: "single", roundingMode: "cents", w2s: [], tips: [], wages8919: [], has4137: true, has8919: false },
      false,
      [],
    );
    draft.form4137 = { employers: [{ employerName: "Cafe", owner: "taxpayer" as never, cashTipsReceivedCents: 100_000 }] };
    const f = calculateReturnWithState(draft).federal;
    expect(f.form4137!.owners[0]!.owner).toBe("primary");
    expect(f.form4137!.owners[0]!.line12MedicareTaxCents).toBe(1_450);
  });
});
