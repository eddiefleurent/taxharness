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

const depChild = { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };

describe("Alabama 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: FICA itemized $3,825 beats $2,500 floor standard deduction, federal tax $3,871.50 deducted", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AL")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(40_803.5));
    expect(r.state.totalTaxCents).toBe(200_018);
  });

  it("2025 MFJ $60,000 wages: $5,000 minimum standard deduction, $3,000 personal exemption, federal tax $2,943 deducted", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AL",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "AL")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(49_057));
    expect(r.state.totalTaxCents).toBe(237_285);
  });

  it("2025 single $30,000 with one dependent: standard deduction phased to $2,775 and $1,000 dependent exemption at AGI $30,000", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "AL")],
      federalDependentCredits: { dependents: [depChild] },
    });
    expect(r.state.taxableIncomeCents).toBe(d(23_253.5));
    expect(r.state.totalTaxCents).toBe(112_268);
  });

  it("2025 single $60,000 with one dependent: $500 dependent exemption above $50,000 Alabama AGI", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "AL")],
      federalDependentCredits: { dependents: [depChild] },
    });
    expect(r.state.taxableIncomeCents).toBe(d(48_338.5));
    expect(r.state.totalTaxCents).toBe(237_693);
  });

  it("2025 overtime: no Alabama subtraction after June 30 sunset model, warning emitted", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "AL")],
      obbbDeductions: { qualifiedOvertimeCents: d(2_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(24_493.5));
    expect(r.state.totalTaxCents).toBe(118_468);
    expect(r.state.warnings?.map((w: { code: string }) => w.code)).toContain("AL_OVERTIME_EXEMPTION_NOT_COMPUTED");
  });

  it("2026 overtime: $1,000 per-taxpayer cap subtracted from Alabama AGI, standard deduction $2,825 at $29,000", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "AL",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "AL")],
      obbbDeductions: { qualifiedOvertimeCents: d(2_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(23_485));
    expect(r.state.totalTaxCents).toBe(113_425);
  });

  it("2025 defined-benefit pension $30,000 is fully subtracted on Schedule RS", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AL",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 50,
      form1099Rs: [pension("primary", d(30_000))],
    });
    expect(r.state.taxableIncomeCents).toBe(0);
    expect(r.state.totalTaxCents).toBe(0);
  });
});

describe("Kentucky 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: ($50,000-$3,270) x 4.0% = $1,869.20", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KY",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "KY")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(46_730));
    expect(r.state.totalTaxCents).toBe(186_920);
  });

  it("2026 single $50,000 wages: ($50,000-$3,360) x 3.5% = $1,632.40 under HB 1 of 2025", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "KY",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "KY")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(46_640));
    expect(r.state.totalTaxCents).toBe(163_240);
  });

  it("2025 single $15,000 wages: family size credit is 100% at modified gross income at or below $15,650 threshold", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KY",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(15_000), "KY")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(11_730));
    expect(r.state.totalTaxCents).toBe(0);
  });

  it("2025 blind single $20,000 wages: $40 blindness personal credit after 20% family size credit", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KY",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(20_000), "KY")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(16_730));
    expect(r.state.totalTaxCents).toBe(50_336);
  });

  it("2025 senior and blind single $20,000 wages: $40 age plus $40 blindness personal credits stack", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KY",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 70,
      primaryBlind: true,
      w2s: [w2("primary", d(20_000), "KY")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(16_730));
    expect(r.state.totalTaxCents).toBe(47_136);
  });

  it("2025 pension-only $40,000 at age 66: $31,110 pension exclusion, $3,270 standard deduction, $40 senior credit", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KY",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Rs: [pension("primary", d(40_000))],
    });
    expect(r.state.taxableIncomeCents).toBe(d(5_620));
    expect(r.state.totalTaxCents).toBe(18_480);
  });
});

describe("Mississippi 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: ($41,700-$10,000) x 4.4% = $1,394.80", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "MS",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(41_700));
    expect(r.state.totalTaxCents).toBe(139_480);
  });

  it("2026 single $50,000 wages: ($41,700-$10,000) x 4.0% = $1,268.00", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "MS",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "MS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(41_700));
    expect(r.state.totalTaxCents).toBe(126_800);
  });

  it("2025 single $50,000 with dependent, age 66 and blind: $6,000 plus three $1,500 additional exemptions", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "MS",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      primaryBlind: true,
      w2s: [w2("primary", d(50_000), "MS")],
      federalDependentCredits: { dependents: [depChild] },
    });
    expect(r.state.taxableIncomeCents).toBe(d(37_200));
    expect(r.state.totalTaxCents).toBe(119_680);
  });

  it("2025 pension-only $30,000 at age 65: retirement income fully subtracted", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "MS",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 65,
      form1099Rs: [pension("primary", d(30_000))],
    });
    expect(r.state.taxableIncomeCents).toBe(0);
    expect(r.state.totalTaxCents).toBe(0);
  });

  it("2025 MFJ $30,000 wages each: combined return taxes each spouse separately over separate $10,000 zero brackets", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "MS",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000), "MS"), w2("spouse", d(30_000), "MS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(43_400));
    expect(r.state.totalTaxCents).toBe(102_960);
  });
});

describe("Oklahoma 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: six-bracket tax on $42,650 is $1,837.39", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "OK",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "OK")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(42_650));
    expect(r.state.totalTaxCents).toBe(183_739);
  });

  it("2026 single $50,000 wages: HB 2764 brackets 0%/$3,750, 2.5%, 3.5%, 4.5% give $1,704.50", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "OK",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "OK")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(42_650));
    expect(r.state.totalTaxCents).toBe(170_450);
  });

  it("2026 MFJ $80,000 wages: joint HB 2764 brackets on $65,300 give $2,509.00", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "OK",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "OK")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(65_300));
    expect(r.state.totalTaxCents).toBe(250_900);
  });

  it("2025 blind single $20,000 wages: extra $1,000 blindness exemption and $40 sales tax relief credit", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "OK",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(20_000), "OK")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(11_650));
    expect(r.state.totalTaxCents).toBe(32_489);
  });

  it("2025 single age 66 with $12,000 AGI: $1,000 special senior exemption at the $15,000 single limit", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "OK",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [w2("primary", d(12_000), "OK")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(3_650));
    expect(r.state.totalTaxCents).toBe(0);
    expect(r.state.refundableCreditsCents).toBe(612);
  });

  it("2025 pension-only $25,000: $10,000 retirement exclusion subtracted before standard deduction", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "OK",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Rs: [pension("primary", d(25_000))],
    });
    expect(r.state.taxableIncomeCents).toBe(d(7_650));
    expect(r.state.totalTaxCents).toBe(13_489);
  });

  it("2025 Oklahoma uses $6,350 standard deduction when the federal standard deduction is used despite $10,000 mortgage interest", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "OK",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "OK")],
      scheduleA: { mortgageInterestCents: d(10_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(42_650));
    expect(r.state.totalTaxCents).toBe(183_739);
  });
});

describe("Indiana 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: ($50,000-$1,000) x 3.00% = $1,470.00", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "IN",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "IN")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(49_000));
    expect(r.state.totalTaxCents).toBe(147_000);
  });

  it("2026 single $50,000 wages: ($50,000-$1,000) x 2.95% = $1,445.50", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "IN",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "IN")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(49_000));
    expect(r.state.totalTaxCents).toBe(144_550);
  });

  it("2025 blind single $20,000 wages: $1,000 base plus $1,000 blindness exemption", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "IN",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(20_000), "IN")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(18_000));
    expect(r.state.totalTaxCents).toBe(54_000);
  });

  it("2025 senior and blind single $20,000 wages: stacks $1,000 age-65 and $1,000 blind exemptions plus $500 low-income senior exemption", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "IN",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 70,
      primaryBlind: true,
      w2s: [w2("primary", d(20_000), "IN")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(16_500));
    expect(r.state.totalTaxCents).toBe(49_500);
  });

  it("2025 MFJ $60,000 with dependent child age 10: $3,000 base exemptions plus $1,500 dependent child exemption", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "IN",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "IN")],
      federalDependentCredits: { dependents: [depChild] },
    });
    expect(r.state.taxableIncomeCents).toBe(d(55_500));
    expect(r.state.totalTaxCents).toBe(166_500);
  });
});

describe("Kansas 2025-2026 statutory audit", () => {
  it("2025 single $50,000 wages: $23,000 at 5.20% plus $14,235 at 5.58% on $37,235 is $1,990.31", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KS",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "KS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(37_235));
    expect(r.state.totalTaxCents).toBe(199_031);
  });

  it("2025 MFJ $80,000 wages: doubled $46,000 first bracket on $53,440 gives $2,807.15", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KS",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "KS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(53_440));
    expect(r.state.totalTaxCents).toBe(280_715);
  });

  it("2026 single $50,000 senior and blind: $850 age plus $850 blindness standard deduction add-ons stack", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "KS",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 70,
      primaryBlind: true,
      w2s: [w2("primary", d(50_000), "KS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(35_535));
    expect(r.state.totalTaxCents).toBe(189_545);
  });

  it("2025 head of household $50,000 with one dependent: $9,160 plus $2,320 head-of-household plus $2,320 dependent exemptions", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KS",
      filingStatus: "hoh",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "KS")],
      federalDependentCredits: { dependents: [depChild] },
    });
    expect(r.state.taxableIncomeCents).toBe(d(30_020));
    expect(r.state.totalTaxCents).toBe(158_772);
  });

  it("2024 blind single $20,000 wages: blindness standard deduction add-on and $125 food sales tax credit", () => {
    const r = calculateReturn({
      taxYear: 2024,
      state: "KS",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(20_000), "KS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(6_385));
    expect(r.state.totalTaxCents).toBe(20_702);
  });

  it("2025 blind single $20,000 wages: food sales tax credit no longer applies", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "KS",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(20_000), "KS")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(6_385));
    expect(r.state.totalTaxCents).toBe(33_202);
  });
});
