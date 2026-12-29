import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number) => dollars * 100;

function w2(owner: "primary" | "spouse", wagesCents: number, state: string) {
  return {
    id: `w-${owner}-${wagesCents}`,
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
    id: `r-${owner}-${cents}`,
    payer: "Synthetic Pension Trust",
    box1GrossDistributionCents: cents,
    box2aTaxableAmountCents: cents,
    box7DistributionCode: "7",
    iraSepSimple: false,
    owner,
  };
}

function lineAt(lines: readonly { line: string; amountCents: number }[], line: string) {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

const dep = (age: number) => ({ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, age });

const eicOneChild = {
  qualifyingChildrenCount: 1,
  meetsAgeAndResidencyRules: true,
  allRequiredSsnsValidForEmployment: true,
  mfsSeparatedSpouseException: false,
  electNontaxableCombatPay: false,
};

describe("Colorado 2025-2026 statutory audit", () => {
  it("2025 single $60,000 wages: (60000-15750) x 4.4% minus $25 TABOR tier", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "CO")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(44_250));
    expect(lineAt(r.state.lines, "32b")).toBe(d(25));
    expect(r.state.totalTaxCents).toBe((d(44_250) * 44) / 1000 - d(25));
  });

  it("2026 single $60,000 wages with child age 3: (60000-16100) x 4.4% minus $200 regular CTC band, no FATC, no TABOR", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "CO",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "CO")],
      federalDependentCredits: { dependents: [dep(3)] },
    });
    expect(r.state.taxableIncomeCents).toBe(d(43_900));
    expect(lineAt(r.state.lines, "CN 4")).toBe(d(200));
    expect(lineAt(r.state.lines, "32")).toBe(0);
    expect(lineAt(r.state.lines, "32b")).toBe(0);
    expect(r.state.totalTaxCents).toBe(193_160 - d(200));
  });

  it("2026 MFJ $60,000 wages with child age 3: (60000-32200) x 4.4% minus $600 joint CTC band", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "CO",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "CO")],
      federalDependentCredits: { dependents: [dep(3)] },
    });
    expect(r.state.taxableIncomeCents).toBe(d(27_800));
    expect(lineAt(r.state.lines, "CN 4")).toBe(d(600));
    expect(r.state.totalTaxCents).toBe(122_320 - d(600));
  });

  it("2025 CO EITC is 50% of federal EITC and 2026 CO EITC is 25%", () => {
    const make = (taxYear: 2025 | 2026) =>
      calculateReturn({
        taxYear,
        state: "CO",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [w2("primary", d(20_000), "CO")],
        earnedIncomeCredit: eicOneChild,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(10)] },
      });
    const r2025 = make(2025);
    expect(lineAt(r2025.state.lines, "31")).toBe(216_400);
    expect(lineAt(r2025.state.lines, "32")).toBe(d(2_286));
    const r2026 = make(2026);
    expect(lineAt(r2026.state.lines, "31")).toBe(110_675);
    expect(lineAt(r2026.state.lines, "32")).toBe(0);
    expect(r2026.state.totalTaxCents).toBe(0);
    expect(r2026.state.refundableCreditsCents).toBe(110_675 - 17_160);
  });

  it("2026 age-66 pension $50,000: federal taxable 50000-16100-2050-6000=25850 minus $24,000 pension subtraction x 4.4%", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "CO",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Rs: [pension("primary", d(50_000))],
    });
    expect(r.state.taxableIncomeCents).toBe(d(1_850));
    expect(lineAt(r.state.lines, "DR 0104AD 4/6")).toBe(d(24_000));
    expect(r.state.totalTaxCents).toBe(8_140);
  });

  it("2026 age-60 pension $30,000 plus wages $20,000: pension subtraction capped at $20,000 ages 55-64", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "CO",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 60,
      w2s: [w2("primary", d(20_000), "CO")],
      form1099Rs: [pension("primary", d(30_000))],
    });
    expect(r.state.taxableIncomeCents).toBe(d(13_900));
    expect(r.state.totalTaxCents).toBe(61_160);
  });

  it("2026 age-62 Social Security with AGI $22,500 under $75,000: full $2,500 taxable SS subtracted", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "CO",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 62,
      w2s: [w2("primary", d(20_000), "CO")],
      ssa1099s: [{ box5NetBenefitsCents: d(20_000), box6FederalTaxWithheldCents: 0, recipient: "primary" }],
    });
    expect(lineAt(r.state.lines, "2a")).toBe(d(2_500));
    expect(r.state.taxableIncomeCents).toBe(d(3_900));
    expect(r.state.totalTaxCents).toBe(17_160);
  });

  it("2026 AGI $350,000 single: federal standard deduction addback is $16,100 minus $1,000 limit", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "CO",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(350_000), "CO")],
    });
    expect(lineAt(r.state.lines, "DR 0104AD-DED")).toBe(d(15_100));
    expect(r.state.taxableIncomeCents).toBe(d(349_000));
    expect(r.state.totalTaxCents).toBe(1_535_600);
  });

  const qbiK1 = (entityName: string, incomeCents: number, qbiW2WagesCents: number) => ({
    entityName,
    entityType: "P" as const,
    nonpassiveIncomeCents: incomeCents,
    qbi: { trade: true, qbiCents: incomeCents, ptpCents: 0, isSstb: false, materialParticipation: true },
    qbiW2WagesCents,
  });

  it("2025 CO MFJ $1,229,038.73 AGI with $145,807.75 QBI deduction adds back QBI under C.R.S. 39-22-104(3)(o)", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(500_000), "CO")],
      k1s: [qbiK1("Front Range Ops LLC", 72_903_873, d(400_000))],
    });
    expect(r.federal.agiCents).toBe(122_903_873);
    expect(r.federal.qbiDeductionCents).toBe(14_580_775);
    expect(lineAt(r.state.lines, "DR 0104AD 2")).toBe(14_580_775);
    expect(r.state.taxableIncomeCents).toBe(121_303_873);
    expect(r.state.totalTaxCents).toBe(5_325_570);
  });

  it("enforces strict $500,000 single/QSS and $1,000,000 MFJ AGI thresholds for CO QBI addback", () => {
    const run = (filingStatus: "single" | "mfj", wagesCents: number, qualifyingSurvivingSpouse?: boolean) =>
      calculateReturn({
        taxYear: 2025,
        state: "CO",
        filingStatus,
        ...(qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse } : {}),
        roundingMode: "cents",
        w2s: [w2("primary", wagesCents, "CO")],
        k1s: [qbiK1("Alpine Partners LLC", d(200_000), d(200_000))],
      });
    expect(lineAt(run("single", d(300_000)).state.lines, "DR 0104AD 2")).toBe(0);
    expect(lineAt(run("single", d(300_000) + 1).state.lines, "DR 0104AD 2")).toBe(d(40_000));
    expect(lineAt(run("mfj", d(400_000), true).state.lines, "DR 0104AD 2")).toBe(d(40_000));
    expect(lineAt(run("mfj", d(800_000)).state.lines, "DR 0104AD 2")).toBe(0);
    expect(lineAt(run("mfj", d(800_000) + 1).state.lines, "DR 0104AD 2")).toBe(d(40_000));
  });

  it("exempts active Schedule F filers from CO QBI addback regardless of the farm owner label", () => {
    const run = (filingStatus: "single" | "mfj", wagesCents: number, owner: "primary" | "spouse") =>
      calculateReturn({
        taxYear: 2025,
        state: "CO",
        filingStatus,
        roundingMode: "cents",
        w2s: [w2("primary", wagesCents, "CO")],
        k1s: [qbiK1("Summit Ventures LLC", d(200_000), d(200_000))],
        scheduleF: { owner, raisedProductsSalesCents: d(10_000) },
      });
    const singlePrimary = run("single", d(400_000), "primary");
    const singleSpouse = run("single", d(400_000), "spouse");
    const mfjSpouse = run("mfj", d(900_000), "spouse");
    expect(lineAt(singlePrimary.state.lines, "DR 0104AD 2")).toBe(0);
    expect(singleSpouse.federal.qbiDeductionCents).toBeGreaterThan(0);
    expect(lineAt(singleSpouse.state.lines, "DR 0104AD 2")).toBe(0);
    expect(lineAt(mfjSpouse.state.lines, "DR 0104AD 2")).toBe(0);
  });

  it("property: an active spouse-labeled Schedule F on a single return always exempts the CO QBI addback", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: d(600_000), max: d(2_000_000) }),
        fc.integer({ min: 1, max: d(100_000) }),
        (wagesCents, farmSalesCents) => {
          const base = {
            taxYear: 2025 as const,
            state: "CO" as const,
            filingStatus: "single" as const,
            roundingMode: "cents" as const,
            w2s: [w2("primary", wagesCents, "CO")],
            k1s: [qbiK1("Summit Ventures LLC", d(200_000), d(200_000))],
          };
          const withoutFarm = calculateReturn(base);
          const withFarm = calculateReturn({ ...base, scheduleF: { owner: "spouse", raisedProductsSalesCents: farmSalesCents } });
          expect(lineAt(withoutFarm.state.lines, "DR 0104AD 2")).toBeGreaterThan(0);
          expect(withFarm.federal.qbiDeductionCents).toBeGreaterThan(0);
          expect(lineAt(withFarm.state.lines, "DR 0104AD 2")).toBe(0);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("apportions CO QBI addback on Form DR 0104PN without altering modified federal AGI", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(900_000), "CO")],
      k1s: [qbiK1("Rockies Holdings LLC", d(200_000), d(200_000))],
      partYearStates: [{ state: "CO", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const co = r.stateReturns?.find((entry) => entry.code === "CO");
    expect(r.federal.qbiDeductionCents).toBe(d(40_000));
    expect(co?.formName).toBe("Form DR 0104PN");
    expect(lineAt(co?.lines ?? [], "PN 12")).toBe(d(1_084_000));
    expect(lineAt(co?.lines ?? [], "PN 32")).toBe(d(1_100_000));
    expect(co?.taxableIncomeCents).toBe(d(542_000));
    expect(co?.totalTaxCents).toBe(2_384_800);
  });
});

describe("Utah 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: 4.50% tax $2,250 minus taxpayer credit $945 minus 1.3% phaseout over $18,213", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "UT",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "UT")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(50_000));
    expect(lineAt(r.state.lines, "4")).toBe(53_177);
    expect(r.state.totalTaxCents).toBe(225_000 - 53_177);
  });

  it("2026 single $50,000 wages one dependent: 4.45% tax minus 6% of ($16,100 + $2,167) phased out 1.3% over $18,696", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "UT",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "UT")],
      federalDependentCredits: { dependents: [dep(10)] },
    });
    expect(lineAt(r.state.lines, "4")).toBe(68_907);
    expect(r.state.totalTaxCents).toBe(222_500 - 68_907);
  });

  it("2025 age-66 Social Security credit: $4,500 taxable SS x 4.50% = $202.50 under $54,000 single threshold", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "UT",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [w2("primary", d(20_000), "UT")],
      ssa1099s: [{ box5NetBenefitsCents: d(28_000), box6FederalTaxWithheldCents: 0, recipient: "primary" }],
    });
    expect(lineAt(r.state.lines, "4a")).toBe(20_250);
    expect(lineAt(r.state.lines, "4")).toBe(98_327);
    expect(r.state.totalTaxCents).toBe(0);
  });
});

describe("Missouri 2025-2026 statutory audit", () => {
  it("2025 single $30,000 wages: standard deduction $15,750, federal tax deduction 25% of $1,471.50, 4.7% over $9,191", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "MO")],
    });
    expect(lineAt(r.state.lines, "13")).toBe(36_788);
    expect(r.state.taxableIncomeCents).toBe(1_388_212);
    expect(r.state.totalTaxCents).toBe(47_648);
  });

  it("2025 HB 594 subtraction removes 100% of $10,000 long-term gain; 2024 has no subtraction", () => {
    const lot = (sold: string) => [
      {
        id: "lot-1",
        source: "1099-b" as const,
        broker: "Synthetic Broker",
        description: "Synthetic shares",
        term: "long" as const,
        covered: true,
        dateAcquired: "01/01/2020",
        dateSold: sold,
        proceedsCents: d(25_000),
        costBasisCents: d(15_000),
      },
    ];
    const r2025 = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "MO")],
      capitalLots: lot("06/01/2025"),
    });
    expect(lineAt(r2025.state.lines, "2b")).toBe(d(10_000));
    expect(r2025.state.taxableIncomeCents).toBe(1_388_212);
    expect(r2025.state.totalTaxCents).toBe(47_648);
    const r2024 = calculateReturn({
      taxYear: 2024,
      state: "MO",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "MO")],
      capitalLots: lot("06/01/2024"),
    });
    expect(lineAt(r2024.state.lines, "2b")).toBe(0);
    expect(r2024.state.taxableIncomeCents).toBeGreaterThan(r2025.state.taxableIncomeCents);
  });

  it("2026 single $30,000 wages: standard deduction $16,100, $263 plus 4.7% over $9,436", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "MO",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "MO")],
    });
    expect(lineAt(r.state.lines, "3")).toBe(d(16_100));
    expect(lineAt(r.state.lines, "13")).toBe(35_500);
    expect(r.state.taxableIncomeCents).toBe(1_354_500);
    expect(r.state.totalTaxCents).toBe(45_612);
  });

  it("2025 qualifying surviving spouse gets the $1,400 additional exemption like head of household", () => {
    const qss = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MO")],
    });
    expect(lineAt(qss.state.lines, "3")).toBe(d(32_900));
    expect(qss.state.taxableIncomeCents).toBe(1_663_750);
    expect(qss.state.totalTaxCents).toBe(60_599);
    const joint = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MO")],
    });
    expect(lineAt(joint.state.lines, "3")).toBe(d(31_500));
    expect(joint.state.totalTaxCents - qss.state.totalTaxCents).toBe(6_580);
  });
});

describe("Wisconsin 2025-2026 statutory audit", () => {
  it("2025 single $60,000 wages: expanded second bracket ends at $50,480 taxed at 4.40%", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "WI")],
    });
    expect(lineAt(r.state.lines, "8")).toBe(d(8_676));
    expect(r.state.taxableIncomeCents).toBe(d(50_624));
    expect(r.state.totalTaxCents).toBe(d(2_098));
  });

  it("2026 single $60,000 wages: standard deduction $13,960 phased out 12% over $20,120, second bracket ends $51,950", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "WI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "WI")],
    });
    expect(lineAt(r.state.lines, "8")).toBe(d(9_144));
    expect(r.state.taxableIncomeCents).toBe(d(50_156));
    expect(r.state.totalTaxCents).toBe(d(2_071));
  });

  it("2025 both spouses 67+: joint retirement subtraction pools to $48,000 on one spouse pension income", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 67,
      spouseAge: 68,
      w2s: [w2("primary", d(20_000), "WI")],
      form1099Rs: [pension("primary", d(60_000))],
    });
    expect(lineAt(r.state.lines, "4d")).toBe(d(48_000));
    expect(lineAt(r.state.lines, "8")).toBe(d(24_311));
    expect(lineAt(r.state.lines, "10c")).toBe(d(1_900));
    expect(r.state.taxableIncomeCents).toBe(d(5_789));
    expect(r.state.totalTaxCents).toBe(d(201));
  });

  it("2025 one spouse 67+: retirement subtraction limited to that spouse $24,000", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 67,
      spouseAge: 60,
      w2s: [w2("primary", d(20_000), "WI")],
      form1099Rs: [pension("primary", d(60_000))],
    });
    expect(lineAt(r.state.lines, "4d")).toBe(d(24_000));
    expect(r.state.taxableIncomeCents).toBeGreaterThan(d(5_789));
  });

  it("2025 qualifying surviving spouse files as head of household: $17,520 deduction phased out 22.515% over $19,550 and single brackets", () => {
    const qss = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "WI")],
    });
    expect(lineAt(qss.state.lines, "8")).toBe(d(10_608));
    expect(qss.state.taxableIncomeCents).toBe(d(38_692));
    expect(qss.state.totalTaxCents).toBe(d(1_568));
    const hoh = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "hoh",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "WI")],
    });
    expect(qss.state.taxableIncomeCents).toBe(hoh.state.taxableIncomeCents);
    expect(qss.state.totalTaxCents).toBe(hoh.state.totalTaxCents);
  });
});

describe("Louisiana 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: ($50,000 - $12,500) x 3.0%", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "LA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "LA")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(37_500));
    expect(r.state.totalTaxCents).toBe(112_500);
  });

  it("2026 single $50,000 wages: ($50,000 - $12,838) x 3.0% indexed standard deduction", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "LA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "LA")],
    });
    expect(r.state.taxableIncomeCents).toBe(3_716_200);
    expect(r.state.totalTaxCents).toBe(111_486);
  });

  it("2026 age-66 pension $30,000: retirement exemption capped at indexed $12,324", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "LA",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Rs: [pension("primary", d(30_000))],
    });
    expect(r.state.taxableIncomeCents).toBe(483_800);
    expect(r.state.totalTaxCents).toBe(14_514);
  });

  it("2025 MFJ both 65+ with $30,000 pension each: $12,000 exemption per spouse against own income", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "LA",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 65,
      spouseAge: 66,
      form1099Rs: [pension("primary", d(30_000)), pension("spouse", d(30_000))],
    });
    expect(lineAt(r.state.lines, "3")).toBe(d(49_000));
    expect(r.state.taxableIncomeCents).toBe(d(11_000));
    expect(r.state.totalTaxCents).toBe(33_000);
  });
});

describe("Iowa 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: federal taxable $34,250 x 3.8% minus $40 personal exemption credit", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "IA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "IA")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(34_250));
    expect(lineAt(r.state.lines, "4a")).toBe(d(40));
    expect(r.state.totalTaxCents).toBe(126_150);
  });

  it("2025 blind single $50,000 wages: additional $20 blind credit on top of $40 personal credit", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "IA",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(50_000), "IA")],
    });
    expect(lineAt(r.state.lines, "4a")).toBe(d(60));
    expect(r.state.taxableIncomeCents).toBe(d(32_250));
    expect(r.state.totalTaxCents).toBe(116_550);
  });

  it("2026 age-60 retirement income fully excluded: wages $30,000 plus pension $40,000 taxed on $13,900", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "IA",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 60,
      w2s: [w2("primary", d(30_000), "IA")],
      form1099Rs: [pension("primary", d(40_000))],
    });
    expect(lineAt(r.state.lines, "2r")).toBe(d(40_000));
    expect(r.state.taxableIncomeCents).toBe(d(13_900));
    expect(r.state.totalTaxCents).toBe(48_820);
  });

  it("2025 qualifying surviving spouse personal exemption credit is one $40 credit not two", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "IA",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "IA")],
    });
    expect(lineAt(r.state.lines, "4a")).toBe(d(40));
    expect(r.state.totalTaxCents).toBe(66_300);
  });
});
