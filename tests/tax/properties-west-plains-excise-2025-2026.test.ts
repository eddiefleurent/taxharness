import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { nmChildTaxCreditCents } from "../../src/tax/states/jurisdictions/nm.js";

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

function lot(proceedsCents: number, costBasisCents: number) {
  return {
    id: "lot",
    source: "1099-b" as const,
    broker: "Broker",
    description: "ETF",
    term: "long" as const,
    proceedsCents,
    costBasisCents,
  };
}

function lineOf(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((item) => item.line === line)?.amountCents;
}

describe("Nebraska 2025-2026 statutory audit", () => {
  it("2025 single $60,000 wages uses 5.20% top bracket and $171 exemption credit", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "NE",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "NE")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(51_400));
    expect(lineOf(r, "7")).toBe(219_484);
    expect(lineOf(r, "8")).toBe(d(171));
    expect(r.state.totalTaxCents).toBe(202_384);
  });

  it("2026 single $60,000 wages uses LB754 4.55% top rate and $176 exemption credit", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "NE",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "NE")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(51_150));
    expect(lineOf(r, "7")).toBe(202_646);
    expect(lineOf(r, "8")).toBe(d(176));
    expect(r.state.totalTaxCents).toBe(185_046);
  });

  it("2025 blind single gets the $2,000 additional standard deduction", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "NE",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(60_000), "NE")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(49_400));
    expect(r.state.totalTaxCents).toBe(191_984);
  });

  it("2025 joint filers who are 65+blind and 65+ get three $1,650 additional boxes", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "NE",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 66,
      primaryBlind: true,
      spouseAge: 66,
      w2s: [w2("primary", d(80_000), "NE")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(57_850));
    expect(lineOf(r, "8")).toBe(d(342));
    expect(r.state.totalTaxCents).toBe(174_811);
  });
});

describe("Montana 2025-2026 statutory audit", () => {
  it("2025 single $80,000 wages taxes federal taxable income at 4.7% to $21,100 then 5.9%", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "MT",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "MT")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(64_250));
    expect(r.state.totalTaxCents).toBe(353_755);
  });

  it("2026 single $80,000 wages uses HB337 5.65% top rate above widened $47,500 lower bracket", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "MT",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "MT")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(63_900));
    expect(r.state.totalTaxCents).toBe(315_910);
  });

  it("2025 and 2026 age-65 subtractions are $5,660 and $5,810 per senior", () => {
    const y2025 = calculateReturn({
      taxYear: 2025,
      state: "MT",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 70,
      w2s: [w2("primary", d(60_000), "MT")],
    });
    const y2026 = calculateReturn({
      taxYear: 2026,
      state: "MT",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 70,
      w2s: [w2("primary", d(60_000), "MT")],
    });
    expect(lineOf(y2025, "6")).toBe(d(5_660));
    expect(lineOf(y2026, "6")).toBe(d(5_810));
  });

  it("2025 and 2026 net long-term gains entirely in the lower room are taxed at 3%", () => {
    const input = (taxYear: 2025 | 2026) => ({
      taxYear,
      state: "MT" as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      w2s: [w2("primary", d(15_000), "MT")],
      capitalLots: [lot(d(40_000), d(20_000))],
    });
    expect(calculateReturn(input(2025)).state.totalTaxCents).toBe(d(577.5));
    expect(calculateReturn(input(2026)).state.totalTaxCents).toBe(d(567));
  });
});

describe("New Mexico 2025-2026 statutory audit", () => {
  it("2025 single $80,000 wages uses the HB252 six-bracket schedule", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "NM",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "NM")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(64_250));
    expect(r.state.totalTaxCents).toBe(261_075);
  });

  it("2025 joint $120,000 wages uses joint thresholds to $100,000 at 4.7%", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "NM",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(120_000), "NM")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(88_500));
    expect(r.state.totalTaxCents).toBe(354_850);
  });

  it("2025 capital gain deduction caps at $2,500 while 2024 used greater of $1,000 or 40%", () => {
    const withGain = (taxYear: 2024 | 2025) =>
      calculateReturn({
        taxYear,
        state: "NM",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [w2("primary", d(80_000), "NM")],
        capitalLots: [lot(d(120_000), d(70_000))],
      });
    expect(lineOf(withGain(2024), "CG")).toBe(d(20_000));
    expect(lineOf(withGain(2025), "CG")).toBe(d(2_500));
  });

  it("child tax credit tiers pay $637 per child at $20,000 AGI in 2025", () => {
    expect(nmChildTaxCreditCents(d(20_000), 2025, 2)).toBe(d(1_274));
    expect(nmChildTaxCreditCents(d(20_000), 2026, 2)).toBe(d(1_312));
    expect(nmChildTaxCreditCents(d(400_000), 2025, 1)).toBe(d(26));
  });
});

describe("North Dakota 2025-2026 statutory audit", () => {
  it("2025 single $120,000 wages taxes only income above $48,475 at 1.95%", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "ND",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(120_000), "ND")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(104_250));
    expect(r.state.totalTaxCents).toBe(108_761);
  });

  it("2026 single $120,000 wages uses indexed $49,575 zero-rate threshold", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "ND",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(120_000), "ND")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(103_900));
    expect(r.state.totalTaxCents).toBe(105_934);
  });

  it("40% long-term gain exclusion applies before the zero bracket", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "ND",
      filingStatus: "single",
      roundingMode: "cents",
      capitalLots: [lot(d(60_000), d(10_000))],
    });
    expect(lineOf(r, "6")).toBe(d(20_000));
    expect(r.state.taxableIncomeCents).toBe(d(14_250));
    expect(r.state.totalTaxCents).toBe(0);
  });

  it("2025 marriage penalty credit offsets joint tax when both spouses clear $47,550 qualified income", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "ND",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "ND"), w2("spouse", d(60_000), "ND")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(88_500));
    expect(lineOf(r, "22")).toBe(14_674);
    expect(r.state.totalTaxCents).toBe(0);
  });
});

describe("Hawaii 2025-2026 statutory audit", () => {
  it("2025 single $60,000 wages uses widened brackets with $4,400 standard deduction", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "HI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "HI")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(54_456));
    expect(r.state.totalTaxCents).toBe(302_986);
  });

  it("2026 single $60,000 wages uses Act 46 $8,000 standard deduction with same brackets", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "HI",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "HI")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(50_856));
    expect(r.state.totalTaxCents).toBe(275_626);
  });

  it("2025 blind single claims $7,000 disability exemption in lieu of $1,144", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "HI",
      filingStatus: "single",
      roundingMode: "cents",
      primaryBlind: true,
      w2s: [w2("primary", d(60_000), "HI")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(48_600));
    expect(r.state.totalTaxCents).toBe(258_480);
  });

  it("2025 blind taxpayer with 65+ spouse caps exemptions at $9,288 and excludes dependents", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "HI",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryBlind: true,
      spouseAge: 70,
      w2s: [w2("primary", d(100_000), "HI")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(81_912));
    expect(r.state.totalTaxCents).toBe(406_406);
  });
});

describe("West Virginia 2025-2026 statutory audit", () => {
  it("2025 single $80,000 wages uses 4.82% top rate and $2,000 exemption", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "WV",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "WV")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(78_000));
    expect(r.state.totalTaxCents).toBe(292_110);
  });

  it("2026 single $80,000 wages uses SB392 4.58% top rate", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "WV",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "WV")],
    });
    expect(r.state.taxableIncomeCents).toBe(d(78_000));
    expect(r.state.totalTaxCents).toBe(277_490);
  });

  it("above-threshold Social Security exemption phases 65% in 2025 to 100% in 2026", () => {
    const input = (taxYear: 2025 | 2026) => ({
      taxYear,
      state: "WV" as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      w2s: [w2("primary", d(60_000), "WV")],
      ssa1099s: [{ box5NetBenefitsCents: d(20_000), recipient: "primary" as const }],
    });
    expect(lineOf(calculateReturn(input(2025)), "3s")).toBe(1_105_000);
    expect(lineOf(calculateReturn(input(2026)), "3s")).toBe(1_700_000);
  });
});

describe("Washington capital gains excise 2025-2026 statutory audit", () => {
  it("2024 $1.5M gain has no surtax below the 2025 tier", () => {
    const r = calculateReturn({
      taxYear: 2024,
      state: "WA",
      filingStatus: "single",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      capitalLots: [lot(d(1_600_000), d(100_000))],
    });
    expect(lineOf(r, "wa-deduction")).toBe(d(270_000));
    expect(lineOf(r, "wa-surtax")).toBeUndefined();
    expect(r.state.totalTaxCents).toBe(d(86_100));
  });

  it("2025 $1.5M gain applies 2.9% surtax on taxable gains over $1,000,000", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "WA",
      filingStatus: "single",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      capitalLots: [lot(d(1_600_000), d(100_000))],
    });
    expect(lineOf(r, "wa-deduction")).toBe(d(278_000));
    expect(lineOf(r, "wa-taxable")).toBe(d(1_222_000));
    expect(lineOf(r, "wa-surtax")).toBe(d(6_438));
    expect(r.state.totalTaxCents).toBe(d(91_978));
  });

  it("2026 $1.5M gain uses indexed $290,000 deduction and 9.9% marginal rate over $1M taxable", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "WA",
      filingStatus: "single",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      capitalLots: [lot(d(1_600_000), d(100_000))],
    });
    expect(lineOf(r, "wa-deduction")).toBe(d(290_000));
    expect(lineOf(r, "wa-taxable")).toBe(d(1_210_000));
    expect(lineOf(r, "wa-surtax")).toBe(d(6_090));
    expect(r.state.totalTaxCents).toBe(d(90_790));
  });
});

describe("New Hampshire interest and dividends repeal", () => {
  const int20k = [{ id: "i", payer: "Bank", box1InterestCents: d(20_000) }];

  it("2024 taxes interest over the $2,400 exemption at 3%", () => {
    const r = calculateReturn({ taxYear: 2024, state: "NH", filingStatus: "single", roundingMode: "cents", form1099Ints: int20k });
    expect(r.state.totalTaxCents).toBe(d(528));
  });

  it("2025 tax is repealed to $0", () => {
    const r = calculateReturn({ taxYear: 2025, state: "NH", filingStatus: "single", roundingMode: "cents", form1099Ints: int20k });
    expect(r.state.totalTaxCents).toBe(0);
  });

  it("2026 tax remains repealed", () => {
    const r = calculateReturn({ taxYear: 2026, state: "NH", filingStatus: "mfj", roundingMode: "cents", form1099Ints: int20k });
    expect(r.state.totalTaxCents).toBe(0);
  });
});
