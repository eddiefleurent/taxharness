import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number) => dollars * 100;

function w2(owner: "primary" | "spouse", wagesCents: number, state: string) {
  return {
    id: `w-${owner}`,
    owner,
    employer: "Synthetic Corp",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    state,
    box17StateWithheldCents: 0,
  };
}

function pension(owner: "primary" | "spouse", cents: number) {
  return {
    id: `r-${owner}`,
    payer: "Synthetic Pension Trust",
    box1GrossDistributionCents: cents,
    box2aTaxableAmountCents: cents,
    box7DistributionCode: "7",
    iraSepSimple: false,
    owner,
  };
}

const depUnder17 = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };

describe("Arizona 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: (50000-15750) x 2.5%", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AZ")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(34_250));
    expect(r.state.totalTaxCents).toBe(85_625);
  });

  it("2025 charitable add-on is 34% of would-be itemized gifts for standard-deduction filers", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AZ")],
      scheduleA: { charitableCashCents: d(10_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(50_000) - d(15_750) - d(3_400));
    expect(r.state.totalTaxCents).toBe(77_125);
  });

  it("2026 charitable add-on is full gifts capped at $1,000 single / $2,000 joint", () => {
    const single = calculateReturn({
      taxYear: 2026,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AZ")],
      scheduleA: { charitableCashCents: d(10_000) },
    });
    expect(single.state.taxableIncomeCents).toBe(d(50_000) - d(16_100) - d(1_000));
    expect(single.state.totalTaxCents).toBe(82_250);
    const joint = calculateReturn({
      taxYear: 2026,
      state: "AZ",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "AZ")],
      scheduleA: { charitableCashCents: d(10_000) },
    });
    expect(joint.state.taxableIncomeCents).toBe(d(80_000) - d(32_200) - d(2_000));
    expect(joint.state.totalTaxCents).toBe(114_500);
  });

  it("blind exemption is $1,500 and age-65 exemption is $2,100 (ARS 43-1023)", () => {
    const blind = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(50_000), "AZ")],
    });
    expect(blind.state.taxableIncomeCents).toBe(d(50_000) - d(15_750) - d(1_500));
    expect(blind.state.totalTaxCents).toBe(81_875);
  });

  it("OBBBA subtractions: senior $6,000 + tips + overtime from 2025; vehicle-loan interest in 2025 only (Laws 2026 ch. 140)", () => {
    const seniorTips = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [w2("primary", d(50_000), "AZ")],
      obbbDeductions: { qualifiedTipsCents: d(3_000), qualifiedOvertimeCents: d(2_000) },
    });
    expect(seniorTips.state.taxableIncomeCents).toBe(d(21_150));
    expect(seniorTips.state.totalTaxCents).toBe(52_875);
    const auto2025 = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AZ")],
      obbbDeductions: { qualifiedAutoLoanInterestCents: d(2_000) },
    });
    expect(auto2025.state.totalTaxCents).toBe(80_625);
    const auto2026 = calculateReturn({
      taxYear: 2026,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AZ")],
      obbbDeductions: { qualifiedAutoLoanInterestCents: d(2_000) },
    });
    expect(auto2026.state.totalTaxCents).toBe(84_750);
  });

  it("dependent tax credit is $125 under 17 in 2026 ($100 in 2025), phased out 5% per $1,000 over $200k/$400k", () => {
    const r2026 = calculateReturn({
      taxYear: 2026,
      state: "AZ",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "AZ")],
      federalDependentCredits: { dependents: [depUnder17] },
    });
    expect(r2026.state.lines.find((l) => l.line === "49")?.amountCents).toBe(d(125));
    expect(r2026.state.totalTaxCents).toBe(d(695) - d(125));
    const r2025 = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(410_000), "AZ")],
      federalDependentCredits: { dependents: [depUnder17] },
    });
    expect(r2025.state.lines.find((l) => l.line === "49")?.amountCents).toBe(d(50));
  });
});

describe("Ohio 2025-2026 statutory audit", () => {
  it("2025 schedule: 0% to $26,050, $342.00 + 2.75% over, $2,394.32 + 3.125% over $100,000", () => {
    const mid = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "OH")],
    });
    expect(mid.state.taxableIncomeCents).toBe(d(47_850));
    expect(mid.state.totalTaxCents).toBe(34_200 + 59_950);
    const atBoundary = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(101_900), "OH")],
    });
    expect(atBoundary.state.taxableIncomeCents).toBe(d(100_000));
    expect(atBoundary.state.totalTaxCents).toBe(34_200 + 203_363);
    expect(atBoundary.state.totalTaxCents).toBe(237_563);
    const top = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(150_000), "OH")],
    });
    expect(top.state.totalTaxCents).toBe(239_432 + 150_313);
  });

  it("2026 HB 96 flat tax: $332.00 + 2.75% over $26,050 with no higher bracket", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "OH",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(150_000), "OH")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(148_100));
    expect(r.state.totalTaxCents).toBe(33_200 + 335_638);
  });

  it("personal exemption disallowed at MAGI $750,000 in 2025 and $500,000 in 2026; $20 credit below $30,000 MAGI-less-exemptions", () => {
    const y2025 = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(600_000), "OH")],
    });
    expect(y2025.state.lines.find((l) => l.line === "4")?.amountCents).toBe(d(1_900));
    expect(y2025.state.totalTaxCents).toBe(239_432 + 1_556_563);
    const y2026 = calculateReturn({
      taxYear: 2026,
      state: "OH",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(600_000), "OH")],
    });
    expect(y2026.state.lines.find((l) => l.line === "4")?.amountCents).toBe(0);
    expect(y2026.state.totalTaxCents).toBe(33_200 + 1_578_363);
    const low = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "OH")],
    });
    expect(low.state.taxableIncomeCents).toBe(d(30_000) - d(2_400));
    expect(low.state.totalTaxCents).toBe(34_200 + 4_263 - 2_000);
  });
});

describe("Illinois 2025-2026 statutory audit", () => {
  it("flat 4.95% with exemption $2,850 in 2025 and $2,925 in 2026", () => {
    const y2025 = calculateReturn({
      taxYear: 2025,
      state: "IL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "IL")],
    });
    expect(y2025.state.taxableIncomeCents).toBe(d(47_150));
    expect(y2025.state.totalTaxCents).toBe(233_393);
    const y2026 = calculateReturn({
      taxYear: 2026,
      state: "IL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "IL")],
    });
    expect(y2026.state.taxableIncomeCents).toBe(d(47_075));
    expect(y2026.state.totalTaxCents).toBe(233_021);
  });

  it("exemption allowance and property/education credits end above $250,000 single / $500,000 joint AGI", () => {
    const single = calculateReturn({
      taxYear: 2025,
      state: "IL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(300_000), "IL")],
    });
    expect(single.state.lines.find((l) => l.line === "10")?.amountCents).toBe(0);
    expect(single.state.totalTaxCents).toBe(d(14_850));
    const joint = calculateReturn({
      taxYear: 2025,
      state: "IL",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(600_000), "IL")],
    });
    expect(joint.state.lines.find((l) => l.line === "10")?.amountCents).toBe(0);
    expect(joint.state.totalTaxCents).toBe(d(29_700));
  });
});

describe("Pennsylvania 2025-2026 statutory audit", () => {
  it("flat 3.07% on enumerated classes with no deduction; retirement income is exempt", () => {
    const wages = calculateReturn({
      taxYear: 2025,
      state: "PA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "PA")],
    });
    expect(wages.state.totalTaxCents).toBe(d(1_535));
    const pensionOnly = calculateReturn({
      taxYear: 2025,
      state: "PA",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 70,
      form1099Rs: [pension("primary", d(80_000))],
    });
    expect(pensionOnly.state.taxableIncomeCents).toBe(0);
    expect(pensionOnly.state.totalTaxCents).toBe(0);
  });

  it("Schedule SP: 100% at $6,500 single / $13,000 joint, then 10% steps per $250, plus $9,500 per dependent", () => {
    const full = calculateReturn({
      taxYear: 2025,
      state: "PA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(6_000), "PA")],
    });
    expect(full.state.totalTaxCents).toBe(0);
    const stepped = calculateReturn({
      taxYear: 2025,
      state: "PA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(7_000), "PA")],
    });
    expect(stepped.state.totalTaxCents).toBe(21_490 - 17_192);
    const jointFull = calculateReturn({
      taxYear: 2026,
      state: "PA",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(13_000), "PA")],
    });
    expect(jointFull.state.totalTaxCents).toBe(0);
    const withDep = calculateReturn({
      taxYear: 2025,
      state: "PA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(16_000), "PA")],
      federalDependentCredits: { dependents: [depUnder17] },
    });
    expect(withDep.state.totalTaxCents).toBe(0);
  });
});

describe("Michigan 2025-2026 statutory audit", () => {
  it("flat 4.25% with personal exemption $5,800 in 2025 and $5,900 in 2026", () => {
    const y2025 = calculateReturn({
      taxYear: 2025,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MI")],
    });
    expect(y2025.state.totalTaxCents).toBe(187_850);
    const y2026 = calculateReturn({
      taxYear: 2026,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MI")],
    });
    expect(y2026.state.totalTaxCents).toBe(187_425);
  });

  it("blind special exemption is $3,400 in 2025 and $3,500 in 2026", () => {
    const y2025 = calculateReturn({
      taxYear: 2025,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(50_000), "MI")],
    });
    expect(y2025.state.taxableIncomeCents).toBe(d(50_000) - d(5_800) - d(3_400));
    expect(y2025.state.totalTaxCents).toBe(173_400);
    const y2026 = calculateReturn({
      taxYear: 2026,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(50_000), "MI")],
    });
    expect(y2026.state.taxableIncomeCents).toBe(d(50_000) - d(5_900) - d(3_500));
    expect(y2026.state.totalTaxCents).toBe(172_550);
  });

  it("retirement subtraction cap is $65,897 in 2025 and $67,610 in 2026 for pre-1946 retirees", () => {
    const y2025 = calculateReturn({
      taxYear: 2025,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 80,
      form1099Rs: [pension("primary", d(100_000))],
    });
    expect(y2025.state.taxableIncomeCents).toBe(d(100_000) - d(65_897) - d(5_800));
    expect(y2025.state.totalTaxCents).toBe(120_288);
    const y2026 = calculateReturn({
      taxYear: 2026,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 85,
      form1099Rs: [pension("primary", d(100_000))],
    });
    expect(y2026.state.taxableIncomeCents).toBe(d(100_000) - d(67_610) - d(5_900));
    expect(y2026.state.totalTaxCents).toBe(112_583);
  });

  it("tips and overtime subtraction applies in 2026 but not 2025 (PA 24 of 2025); senior and auto-loan deductions are not adopted", () => {
    const y2026 = calculateReturn({
      taxYear: 2026,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MI")],
      obbbDeductions: { qualifiedTipsCents: d(2_000), qualifiedOvertimeCents: d(1_000) },
    });
    expect(y2026.state.taxableIncomeCents).toBe(d(50_000) - d(5_900) - d(3_000));
    expect(y2026.state.totalTaxCents).toBe(174_675);
    const y2025 = calculateReturn({
      taxYear: 2025,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MI")],
      obbbDeductions: { qualifiedTipsCents: d(2_000), qualifiedOvertimeCents: d(1_000) },
    });
    expect(y2025.state.totalTaxCents).toBe(187_850);
  });
});

describe("Minnesota 2025-2026 statutory audit", () => {
  it("2025 indexed brackets and $14,950 single standard deduction", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "MN",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MN")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(35_050));
    expect(r.state.totalTaxCents).toBe(191_100);
  });

  it("2026 indexed brackets and $15,300 single standard deduction", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "MN",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MN")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(34_700));
    expect(r.state.totalTaxCents).toBe(188_000);
  });

  it("age-65-or-blind additional amount is $2,000 single and $1,550 married in 2025 ($1,600 married in 2026)", () => {
    const blind = calculateReturn({
      taxYear: 2025,
      state: "MN",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(50_000), "MN")],
    });
    expect(blind.state.taxableIncomeCents).toBe(d(33_050));
    expect(blind.state.totalTaxCents).toBe(177_500);
    const seniorJoint = calculateReturn({
      taxYear: 2025,
      state: "MN",
      filingStatus: "mfj",
      roundingMode: "cents",
      spouseAge: 66,
      w2s: [w2("primary", d(60_000), "MN")],
    });
    expect(seniorJoint.state.taxableIncomeCents).toBe(d(60_000) - d(29_900) - d(1_550));
    expect(seniorJoint.state.totalTaxCents).toBe(152_700);
  });

  it("2025 dependent exemption $5,200 phases out 2% per $2,500 over $358,550 joint / $239,050 single", () => {
    const joint = calculateReturn({
      taxYear: 2025,
      state: "MN",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(360_000), "MN")],
      federalDependentCredits: { dependents: [depUnder17] },
    });
    expect(joint.state.taxableIncomeCents).toBe(33_071_450);
    expect(joint.state.totalTaxCents).toBe(254_767 + 962_608 + 1_108_656 + 2_999);
    const single = calculateReturn({
      taxYear: 2025,
      state: "MN",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(240_000), "MN")],
      federalDependentCredits: { dependents: [depUnder17] },
    });
    expect(single.state.taxableIncomeCents).toBe(21_998_550);
    expect(single.state.totalTaxCents).toBe(174_250 + 506_056 + 719_374 + 210_352);
  });

  it("2026 dependent exemption $5,300 with indexed brackets and standard-deduction reduction", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "MN",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(400_000), "MN")],
      federalDependentCredits: { dependents: [depUnder17] },
    });
    expect(r.state.taxableIncomeCents).toBe(37_460_600);
    expect(r.state.totalTaxCents).toBe(260_545 + 984_504 + 1_133_933 + 361_259);
  });

  it("2024 MFJ with two dependents at $340,000 AGI preserves full $10,100 dependent exemption below $348,850 threshold", () => {
    const r = calculateReturn({
      taxYear: 2024,
      state: "MN",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(340_000), "MN")],
      federalDependentCredits: { dependents: [depUnder17, depUnder17] },
    });
    expect(r.state.taxableIncomeCents).toBe(30_528_050);
    expect(r.state.totalTaxCents).toBe(247_866 + 936_428 + 951_738);
  });

  it("2022-2024 dependent exemptions phase out from statutory filing-status thresholds across all statuses", () => {
    const cases = [
      { taxYear: 2022 as const, filingStatus: "single" as const, base: 4_450, start: 206_050, step: 2_500 },
      { taxYear: 2022 as const, filingStatus: "mfj" as const, base: 4_450, start: 309_050, step: 2_500 },
      { taxYear: 2022 as const, filingStatus: "hoh" as const, base: 4_450, start: 257_550, step: 2_500 },
      { taxYear: 2022 as const, filingStatus: "mfs" as const, base: 4_450, start: 154_525, step: 1_250 },
      { taxYear: 2023 as const, filingStatus: "single" as const, base: 4_800, start: 220_650, step: 2_500 },
      { taxYear: 2023 as const, filingStatus: "mfj" as const, base: 4_800, start: 330_950, step: 2_500 },
      { taxYear: 2023 as const, filingStatus: "hoh" as const, base: 4_800, start: 275_800, step: 2_500 },
      { taxYear: 2023 as const, filingStatus: "mfs" as const, base: 4_800, start: 165_475, step: 1_250 },
      { taxYear: 2024 as const, filingStatus: "single" as const, base: 5_050, start: 232_550, step: 2_500 },
      { taxYear: 2024 as const, filingStatus: "mfj" as const, base: 5_050, start: 348_850, step: 2_500 },
      { taxYear: 2024 as const, filingStatus: "hoh" as const, base: 5_050, start: 290_700, step: 2_500 },
      { taxYear: 2024 as const, filingStatus: "mfs" as const, base: 5_050, start: 174_425, step: 1_250 },
    ];
    for (const c of cases) {
      const exemptionAt = (agiDollars: number) => {
        const baseInput = {
          taxYear: c.taxYear,
          state: "MN" as const,
          filingStatus: c.filingStatus,
          roundingMode: "cents" as const,
          w2s: [w2("primary", d(agiDollars), "MN")],
        };
        const noDep = calculateReturn(baseInput);
        const withDep = calculateReturn({ ...baseInput, federalDependentCredits: { dependents: [depUnder17] } });
        return noDep.state.taxableIncomeCents - withDep.state.taxableIncomeCents;
      };
      expect(exemptionAt(c.start), `${c.taxYear} ${c.filingStatus} at threshold`).toBe(d(c.base));
      expect(exemptionAt(c.start + c.step), `${c.taxYear} ${c.filingStatus} 1 step`).toBe(d(c.base) * 0.98);
      expect(exemptionAt(c.start + c.step * 50), `${c.taxYear} ${c.filingStatus} 50 steps`).toBe(0);
    }
  });
});
