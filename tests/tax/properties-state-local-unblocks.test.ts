import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { mapOr40Fields } from "../../src/export/states/or-field-map.js";
import { mapNyIt203Fields, NY_IT203_FIELDS, NY_IT203_LOCAL_FIELDS } from "../../src/export/states/state-field-maps.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, mulRateHalfUp } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/client.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;

const codes = (input: TaxReturnInputDraft): string[] => calculateReturn(input).warnings.map((w) => w.code);

const lineAmount = (input: TaxReturnInputDraft, line: string): number =>
  calculateReturn(input).state.lines.find((row) => row.line === line)?.amountCents ?? 0;

const NYC_TAX_80K_SINGLE_CENTS = 297_580;
const NYC_TAX_100K_MFJ_CENTS = 365_160;
const NYC_TAX_70K_HOH_CENTS = 256_360;

function nyW2(wagesCents: number, extra: { nyc?: number; yonkers?: number } = {}): TaxReturnInputDraft["w2s"] {
  return [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme",
      state: "NY",
      box1WagesCents: wagesCents,
      box2FedWithheldCents: 0,
      box16StateWagesCents: wagesCents,
      box17StateWithheldCents: 0,
      box19NycWithheldCents: extra.nyc ?? 0,
      box19YonkersWithheldCents: extra.yonkers ?? 0,
    },
  ];
}

describe("NY Form IT-360.1 part-year NYC and Yonkers", () => {
  it("computes part-year NYC tax on the NYC-period income and prorates school credits", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NY",
      w2s: nyW2(dollars(120_000), { nyc: dollars(1_000) }),
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6, nycPartYearTaxableIncomeCents: dollars(80_000), useTaxCents: 0 },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(codes(input)).not.toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
    expect(result.state.lines.find((row) => row.line === "47")?.amountCents).toBe(dollars(80_000));
    expect(result.state.lines.find((row) => row.line === "47a")?.amountCents).toBe(NYC_TAX_80K_SINGLE_CENTS);
    expect(result.state.localWithholdingCents).toBe(dollars(1_000));
    expect(result.state.lines.find((row) => row.line === "69")?.amountCents).toBe(3_100);
    expect(filingReadiness(input, result).reasons.map((r) => r.code)).not.toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
  });

  it("computes part-year Yonkers surcharge at 16.75% of the Yonkers-period net state tax", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NY",
      w2s: nyW2(dollars(120_000), { yonkers: dollars(500) }),
      nyLocalResidency: {
        yonkersPartYearResident: true,
        yonkersMonthsResident: 4,
        yonkersPartYearNetStateTaxCents: dollars(20_000),
        useTaxCents: 0,
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.state.lines.find((row) => row.line === "55")?.amountCents).toBe(335_000);
    expect(result.state.localWithholdingCents).toBe(dollars(500));
    expect(codes(input)).not.toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
  });

  it("keeps the draft blocker for part-year NY local withholding without part-year local residency", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NY",
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      w2s: nyW2(dollars(120_000), { nyc: dollars(800) }),
    };
    const result = calculateReturn(input);
    expect(codes(input)).toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
    expect(filingReadiness(input, result).reasons.map((r) => r.code)).toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
  });

  it("includes Form IT-360.1 local tax in an apportioned part-year NY return", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NY",
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      w2s: nyW2(dollars(120_000), { nyc: dollars(1_000), yonkers: dollars(200) }),
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 6,
        nycPartYearTaxableIncomeCents: dollars(80_000),
        yonkersPartYearResident: true,
        yonkersMonthsResident: 6,
        yonkersPartYearNetStateTaxCents: dollars(10_000),
        useTaxCents: 0,
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(codes(input)).not.toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
    const nyReturn = result.stateReturns?.find((row) => row.code === "NY");
    expect(nyReturn?.code).toBe("NY");
    const expectedLocal = NYC_TAX_80K_SINGLE_CENTS + 167_500;
    expect(nyReturn!.lines.find((row) => row.line === "360.1-total")?.amountCents).toBe(expectedLocal);
    expect(nyReturn!.totalTaxCents).toBeGreaterThan(expectedLocal);
    expect(nyReturn!.localWithholdingCents).toBeUndefined();
    expect(nyReturn!.paymentsAdjustmentCents).toBe(120_000);
    expect(summarizeMultiStateReturns(result.stateReturns ?? []).totalPaymentsCents).toBe(
      nyReturn!.withholdingCents + nyReturn!.estimatedPaymentsCents + (nyReturn!.refundableCreditsCents ?? 0) + 120_000,
    );
    expect(nyReturn!.refundableCreditsCents).toBe(20_704);
  });

  it("maps IT-203 Line 50 to state-only tax while Lines 58/59 keep state + local", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NY",
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      w2s: nyW2(dollars(120_000), { nyc: dollars(1_000), yonkers: dollars(200) }),
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 6,
        nycPartYearTaxableIncomeCents: dollars(80_000),
        yonkersPartYearResident: true,
        yonkersMonthsResident: 6,
        yonkersPartYearNetStateTaxCents: dollars(10_000),
        useTaxCents: 0,
      },
    };
    const result = calculateReturn(input);
    const foundRow = result.stateReturns?.find((r) => r.code === "NY");
    expect(foundRow?.code).toBe("NY");
    const row = foundRow!;
    const expectedLocalCents = NYC_TAX_80K_SINGLE_CENTS + 167_500;
    expect(row.localTaxCents).toBe(expectedLocalCents);
    const whole = (cents: number) => String(Math.round(cents / 100));
    const mapped = mapNyIt203Fields(input, row, result, { state: "NY", residency: "part_year", apportionmentRatio: 0.5 });
    expect(mapped.text[NY_IT203_FIELDS.totalNysTax]).toBe(whole(row.totalTaxCents - expectedLocalCents));
    expect(mapped.text[NY_IT203_FIELDS.totalTax]).toBe(whole(row.totalTaxCents));
    expect(mapped.text[NY_IT203_FIELDS.totalTaxPage4]).toBe(whole(row.totalTaxCents));
    expect(mapped.text[NY_IT203_FIELDS.totalNysTax]).not.toBe(mapped.text[NY_IT203_FIELDS.totalTax]);
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.nycPartYearTax]).toBe(whole(NYC_TAX_80K_SINGLE_CENTS));
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.yonkersPartYearSurcharge]).toBe(whole(167_500));
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.totalLocalTaxes]).toBe(whole(expectedLocalCents));
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.nycWithholding]).toBe("1000");
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.yonkersWithholding]).toBe("200");
    expect(mapped.warnings.some((w) => w.includes("NY_LOCAL_LINES_NOT_EXPORTED"))).toBe(false);
  });

  it("does not drop Box 19 withholding when part-year local tax is $0 (over-withheld)", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NY",
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      w2s: nyW2(dollars(120_000), { nyc: dollars(1_000) }),
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6, nycPartYearTaxableIncomeCents: 0, useTaxCents: 0 },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const foundRow = result.stateReturns?.find((r) => r.code === "NY");
    expect(foundRow?.code).toBe("NY");
    const row = foundRow!;
    expect(row.lines.find((l) => l.line === "360.1-total")).toBeUndefined();
    expect(row.localWithholdingCents).toBeUndefined();
    expect(row.paymentsAdjustmentCents).toBe(100_000);
    expect(row.totalTaxCents).toBe(314_606);
    expect(row.amountOwedCents).toBe(211_506);
    expect(summarizeMultiStateReturns(result.stateReturns ?? []).totalPaymentsCents).toBe(
      row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) + 100_000,
    );
  });

  it("hand-computed part-year NYC vectors across filing statuses and months", () => {
    const vectors: Array<{
      filingStatus: FilingStatus;
      months: number;
      partTaxableCents: number;
      expectedTaxCents: number;
      expectedFixedSchoolCents: number;
    }> = [
      {
        filingStatus: "single",
        months: 6,
        partTaxableCents: dollars(80_000),
        expectedTaxCents: NYC_TAX_80K_SINGLE_CENTS,
        expectedFixedSchoolCents: 3_100,
      },
      {
        filingStatus: "mfj",
        months: 3,
        partTaxableCents: dollars(100_000),
        expectedTaxCents: NYC_TAX_100K_MFJ_CENTS,
        expectedFixedSchoolCents: 3_100,
      },
      {
        filingStatus: "hoh",
        months: 12,
        partTaxableCents: dollars(70_000),
        expectedTaxCents: NYC_TAX_70K_HOH_CENTS,
        expectedFixedSchoolCents: 6_300,
      },
    ];
    for (const v of vectors) {
      const input: TaxReturnInputDraft = {
        taxYear: 2024,
        filingStatus: v.filingStatus,
        state: "NY",
        w2s: nyW2(dollars(200_000), { nyc: dollars(500) }),
        nyLocalResidency: {
          nycPartYearResident: true,
          nycMonthsResident: v.months,
          nycPartYearTaxableIncomeCents: v.partTaxableCents,
          useTaxCents: 0,
        },
      };
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.state.lines.find((row) => row.line === "47a")?.amountCents).toBe(v.expectedTaxCents);
      expect(result.state.lines.find((row) => row.line === "69")?.amountCents).toBe(v.expectedFixedSchoolCents);
      expect(codes(input)).not.toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
    }
  });
});

describe("WA capital gains excise tax (RCW 82.87)", () => {
  const waGain = (taxYear: TaxYear, gainCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
    taxYear,
    filingStatus: "single",
    state: "WA",
    w2s: [],
    form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: gainCents }],
    ...extra,
  });

  it("charges 7% above the yearly deduction when confirmed", () => {
    const input = waGain(2025, dollars(500_000), { waCapitalGainsConfirmed: true });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.state.totalTaxCents).toBe(mulRateHalfUp(dollars(500_000 - 278_000), 7, 100));
    expect(result.state.lines.find((row) => row.line === "wa-total")?.amountCents).toBe(result.state.totalTaxCents);
    expect(codes(input)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
    expect(filingReadiness(input, result).reasons.map((r) => r.code)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
  });

  it("is a calculated filing state in the filing plan and transfer sheet only when excise tax > 0", () => {
    const taxed = waGain(2025, dollars(500_000), { waCapitalGainsConfirmed: true });
    const taxedResult = calculateReturn(taxed);
    expect(taxedResult.state.status).toBe("calculated");
    expect(taxedResult.state.totalTaxCents).toBe(1_554_000);
    const plan = buildFilingPlan(taxed, taxedResult);
    expect(plan.options.find((o) => o.id === "freetaxusa")?.estimatedCostUsd).toContain("WA");
    expect(buildFilingTransferSheet(taxedResult).some((line) => line.form.includes("Washington Capital Gains"))).toBe(true);

    const untaxed = waGain(2025, dollars(100_000), { waCapitalGainsConfirmed: true });
    const untaxedResult = calculateReturn(untaxed);
    expect(untaxedResult.state.status).toBe("no_income_tax");
    expect(untaxedResult.state.totalTaxCents).toBe(0);
    const untaxedPlan = buildFilingPlan(untaxed, untaxedResult);
    expect(untaxedPlan.options.find((o) => o.id === "freetaxusa")?.estimatedCostUsd).toBe("$0 federal");
    expect(buildFilingTransferSheet(untaxedResult).some((line) => line.form.includes("Washington Capital Gains"))).toBe(false);
  });

  it("adds the 2.9% surtax above $1,000,000 only from 2025", () => {
    const gain = dollars(1_500_000);
    const t2025 = calculateReturn(waGain(2025, gain, { waCapitalGainsConfirmed: true }));
    const taxable2025 = dollars(1_500_000 - 278_000);
    expect(t2025.state.totalTaxCents).toBe(mulRateHalfUp(taxable2025, 7, 100) + mulRateHalfUp(taxable2025 - dollars(1_000_000), 29, 1_000));
    const t2024 = calculateReturn(waGain(2024, gain, { waCapitalGainsConfirmed: true }));
    expect(t2024.state.totalTaxCents).toBe(mulRateHalfUp(dollars(1_500_000 - 270_000), 7, 100));
  });

  it("subtracts exempt gains before the deduction", () => {
    const input = waGain(2025, dollars(500_000), { waCapitalGainsConfirmed: true, waExemptCapitalGainsCents: dollars(200_000) });
    expect(calculateReturn(input).state.totalTaxCents).toBe(mulRateHalfUp(dollars(22_000), 7, 100));
    const exemptAll = waGain(2025, dollars(500_000), { waCapitalGainsConfirmed: true, waExemptCapitalGainsCents: dollars(400_000) });
    const result = calculateReturn(exemptAll);
    expect(result.state.totalTaxCents).toBe(0);
    expect(codes(exemptAll)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
  });

  it("keeps the fence when unconfirmed above the deduction", () => {
    const input = waGain(2023, dollars(400_000));
    const result = calculateReturn(input);
    expect(result.state.totalTaxCents).toBe(0);
    expect(codes(input)).toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
    expect(filingReadiness(input, result).reasons.map((r) => r.code)).toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
  });

  it("property: confirmed WA excise follows deduction, exemption, and surtax thresholds", () => {
    const deductions: Record<TaxYear, number> = { 2022: 250_000, 2023: 262_000, 2024: 270_000, 2025: 278_000, 2026: 290_000 };
    runProperty({
      name: "WA excise oracle",
      runs: 60,
      baseSeed: 0x2c_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        gainDollars: rng.int(0, 1_800_000),
        exemptDollars: rng.int(0, 1_800_000),
        confirmed: rng.bool(),
      }),
      check: ({ taxYear, gainDollars, exemptDollars, confirmed }) => {
        const input = waGain(taxYear, dollars(gainDollars), {
          waCapitalGainsConfirmed: confirmed,
          waExemptCapitalGainsCents: dollars(exemptDollars),
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const net = Math.max(0, gainDollars - exemptDollars);
        const taxable = Math.max(0, net - deductions[taxYear]!);
        const expected =
          mulRateHalfUp(dollars(taxable), 7, 100) +
          (taxYear >= 2025 ? mulRateHalfUp(dollars(Math.max(0, taxable - 1_000_000)), 29, 1_000) : 0);
        if (confirmed) {
          expect(result.state.totalTaxCents).toBe(expected);
          expect(codes(input)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
        } else {
          expect(result.state.totalTaxCents).toBe(0);
          expect(codes(input).includes("WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(gainDollars > deductions[taxYear]!);
        }
      },
    });
  });
});

describe("NH DP-10 interest and dividends tax (2022-2024)", () => {
  const nhInput = (
    taxYear: TaxYear,
    incomeCents: number,
    status: FilingStatus = "single",
    extra: Partial<TaxReturnInputDraft> = {},
  ): TaxReturnInputDraft => ({
    taxYear,
    filingStatus: status,
    state: "NH",
    w2s: [],
    form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: incomeCents }],
    ...extra,
  });

  it("applies 5%, 4%, and 3% from 2022 to 2024 and $0 from 2025", () => {
    const cases: [TaxYear, number][] = [
      [2022, 5],
      [2023, 4],
      [2024, 3],
      [2025, 0],
      [2026, 0],
    ];
    for (const [year, rate] of cases) {
      const input = nhInput(year, dollars(50_000));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.state.totalTaxCents).toBe(mulRateHalfUp(dollars(50_000 - 2_400), rate, 100));
      expect(codes(input)).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
    }
  });

  it("uses the $4,800 MFJ exemption and the $1,200 senior/blind exemption", () => {
    expect(calculateReturn(nhInput(2024, dollars(50_000), "mfj")).state.totalTaxCents).toBe(mulRateHalfUp(dollars(50_000 - 4_800), 3, 100));
    expect(calculateReturn(nhInput(2024, dollars(50_000), "single", { primaryAge: 66 })).state.totalTaxCents).toBe(
      mulRateHalfUp(dollars(50_000 - 3_600), 3, 100),
    );
    expect(calculateReturn(nhInput(2024, dollars(50_000), "mfj", { primaryBlind: true, spouseAge: 70 })).state.totalTaxCents).toBe(
      mulRateHalfUp(dollars(50_000 - 7_200), 3, 100),
    );
  });

  it("gives QSS the $2,400 exemption (no joint or spouse senior exemption) and excludes spouse-owned forms", () => {
    const qss: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      state: "NH",
      w2s: [],
      primaryAge: 66,
      spouseAge: 70,
      form1099Ints: [
        { id: "p", payer: "Bank", owner: "primary", box1InterestCents: dollars(50_000) },
        { id: "s", payer: "Bank", owner: "spouse", box1InterestCents: dollars(50_000) },
      ],
    };
    expect(calculateReturn(qss).state.totalTaxCents).toBe(139_200);
    expect(calculateReturn(qss).state.lines.find((l) => l.line === "dp10-income")?.amountCents).toBe(dollars(50_000));
  });

  it("excludes spouse-owned 1099-INT/DIV forms on MFS returns", () => {
    const mfs: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "mfs",
      state: "NH",
      w2s: [],
      form1099Ints: [
        { id: "p", payer: "Bank", owner: "primary", box1InterestCents: dollars(10_000) },
        { id: "s", payer: "Bank", owner: "spouse", box1InterestCents: dollars(40_000) },
      ],
      form1099Divs: [{ id: "sd", payer: "Fund", owner: "spouse", box1aOrdinaryDividendsCents: dollars(40_000) }],
    };
    expect(calculateReturn(mfs).state.totalTaxCents).toBe(22_800);
  });

  it("includes exempt-interest dividends (Form 1099-DIV Box 12) in the DP-10 base", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NH",
      w2s: [],
      form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: dollars(50_000) }],
    };
    expect(calculateReturn(input).state.totalTaxCents).toBe(142_800);
    expect(calculateReturn(input).state.lines.find((l) => l.line === "dp10-income")?.amountCents).toBe(dollars(50_000));
  });

  it("is a calculated filing state only when DP-10 tax > 0", () => {
    const taxed = nhInput(2024, dollars(50_000));
    const taxedResult = calculateReturn(taxed);
    expect(taxedResult.state.status).toBe("calculated");
    expect(buildFilingPlan(taxed, taxedResult).options.find((o) => o.id === "freetaxusa")?.estimatedCostUsd).toContain("NH");
    expect(buildFilingTransferSheet(taxedResult).some((line) => line.form === "Form DP-10")).toBe(true);

    const untaxed = nhInput(2024, dollars(1_000));
    const untaxedResult = calculateReturn(untaxed);
    expect(untaxedResult.state.status).toBe("no_income_tax");
    expect(buildFilingPlan(untaxed, untaxedResult).options.find((o) => o.id === "freetaxusa")?.estimatedCostUsd).toBe("$0 federal");
  });

  it("excludes Treasury interest and retirement distributions and includes Box 8 interest", () => {
    const treasuryOnly: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NH",
      w2s: [],
      form1099Ints: [{ id: "t", payer: "Broker", box1InterestCents: 0, box3UsTreasuryInterestCents: dollars(100_000) }],
    };
    expect(calculateReturn(treasuryOnly).state.totalTaxCents).toBe(0);
    const municipal: TaxReturnInputDraft = {
      ...treasuryOnly,
      form1099Ints: [{ id: "m", payer: "Broker", box1InterestCents: 0, box8TaxExemptInterestCents: dollars(50_000) }],
    };
    expect(calculateReturn(municipal).state.totalTaxCents).toBe(mulRateHalfUp(dollars(47_600), 3, 100));
    const retirement: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NH",
      w2s: [],
      form1099Rs: [{ id: "r1", payer: "Plan", box1GrossDistributionCents: dollars(100_000), box2aTaxableAmountCents: dollars(100_000) }],
    };
    expect(calculateReturn(retirement).state.totalTaxCents).toBe(0);
  });

  it("property: DP-10 tax tracks year, status, and income above the exemption", () => {
    const rates: Record<number, number> = { 2022: 5, 2023: 4, 2024: 3, 2025: 0, 2026: 0 };
    runProperty({
      name: "NH DP-10 oracle",
      runs: 50,
      baseSeed: 0x2c_0003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        incomeDollars: rng.int(0, 80_000),
        senior: rng.bool(0.3),
      }),
      check: ({ taxYear, filingStatus, incomeDollars, senior }) => {
        const input = nhInput(taxYear, dollars(incomeDollars), filingStatus, senior ? { primaryAge: 65 } : {});
        const exemption = (filingStatus === "mfj" ? 4_800 : 2_400) + (senior ? 1_200 : 0);
        const taxable = Math.max(0, incomeDollars - exemption);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.state.totalTaxCents).toBe(mulRateHalfUp(dollars(taxable), rates[taxYear]!, 100));
        expect(codes(input)).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
      },
    });
  });
});

describe("OR Portland Metro SHS and Multnomah County PFA", () => {
  const orInput = (wagesCents: number, status: FilingStatus, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: status,
    state: "OR",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: "OR",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 0,
      },
    ],
    ...extra,
  });

  it("charges Metro SHS 1% and PFA 1.5%/3% tiers for a single filer over $250,000, outside Form OR-40", () => {
    const input = orInput(dollars(400_000), "single", { orLocalResidency: { metroShsResident: true, multnomahPfaResident: true } });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.state.taxableIncomeCents).toBe(39_716_500);
    expect(result.state.localTaxCents).toBe(901_160);
    expect(result.state.lines.find((row) => row.line === "or-metro-shs")?.amountCents).toBe(272_165);
    expect(result.state.lines.find((row) => row.line === "or-multnomah-pfa")?.amountCents).toBe(628_995);
    expect(codes(input)).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    expect(codes(input)).toContain("OR_LOCAL_TAX_SEPARATE_RETURN");
    expect(result.state.totalTaxCents).toBe(3_757_100);
    const baseline = calculateReturn(orInput(dollars(400_000), "single"));
    expect(result.state.totalTaxCents).toBe(baseline.state.totalTaxCents);
    expect(result.state.amountOwedCents).toBe(baseline.state.amountOwedCents);
    expect(result.state.refundCents).toBe(baseline.state.refundCents);
  });

  it("reconciles on the official Form OR-40 PDF export when Metro/PFA tax > 0", () => {
    const input = orInput(dollars(400_000), "single", { orLocalResidency: { metroShsResident: true, multnomahPfaResident: true } });
    const result = calculateReturn(input);
    const mapped = mapOr40Fields(input, result.state, result);
    expect(mapped.text["or-40-p4-12"]).toBe("37571");
    expect(mapped.text["or-40-p4-14"]).toBe("37571");
    expect(mapped.text["or-40-p5-11"]).toBe("37571");
    expect(mapped.text["or-40-p6-1b"]).toBe("37571");
    expect(mapped.text["or-40-p6-2"]).toBe("0");
    expect(Object.values(mapped.text)).not.toContain("9012");
  });

  it("computes part-year OR local tax on apportioned taxable income, not prorated full-year local tax", () => {
    const input = orInput(dollars(400_000), "single", {
      orLocalResidency: { metroShsResident: true, multnomahPfaResident: true },
      partYearStates: [{ state: "OR", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const foundRow = result.stateReturns?.find((r) => r.code === "OR");
    expect(foundRow?.code).toBe("OR");
    const row = foundRow!;
    expect(row.taxableIncomeCents).toBe(19_858_250);
    expect(row.localTaxCents).toBe(183_957);
    expect(row.lines.find((l) => l.line === "or-metro-shs")?.amountCents).toBe(73_583);
    expect(row.lines.find((l) => l.line === "or-multnomah-pfa")?.amountCents).toBe(110_374);
    expect(row.totalTaxCents).toBe(1_878_550);
    expect(row.formName).toBe("Form OR-40-P");
  });

  it("uses $200,000/$400,000 MFJ thresholds and honors false residency flags", () => {
    const input = orInput(dollars(600_000), "mfj", { orLocalResidency: { metroShsResident: true, multnomahPfaResident: false } });
    const result = calculateReturn(input);
    expect(result.state.taxableIncomeCents).toBe(59_433_000);
    expect(result.state.localTaxCents).toBe(394_330);
    expect(result.state.lines.find((row) => row.line === "or-multnomah-pfa")).toBeUndefined();
    const none = orInput(dollars(600_000), "mfj", { orLocalResidency: { metroShsResident: false, multnomahPfaResident: false } });
    expect(calculateReturn(none).state.localTaxCents).toBe(0);
    expect(codes(none)).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
  });

  it("uses $200,000/$400,000 thresholds for HOH (not the single/MFS thresholds)", () => {
    const input = orInput(dollars(400_000), "hoh", { orLocalResidency: { metroShsResident: true, multnomahPfaResident: true } });
    const result = calculateReturn(input);
    expect(result.state.taxableIncomeCents).toBe(39_544_000);
    expect(result.state.lines.find((row) => row.line === "or-metro-shs")?.amountCents).toBe(195_440);
    expect(result.state.lines.find((row) => row.line === "or-multnomah-pfa")?.amountCents).toBe(293_160);
    expect(result.state.localTaxCents).toBe(488_600);
  });

  it("warns only when residency is omitted above the threshold", () => {
    expect(codes(orInput(dollars(100_000), "single"))).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    expect(codes(orInput(dollars(400_000), "single"))).toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    expect(calculateReturn(orInput(dollars(400_000), "single")).state.localTaxCents).toBeUndefined();
  });

  it("hand-computed OR local vectors across statuses and residency flags", () => {
    const vectors: Array<{ status: FilingStatus; wagesCents: number; metro: boolean; pfa: boolean; expectedLocalCents: number }> = [
      { status: "single", wagesCents: dollars(400_000), metro: true, pfa: true, expectedLocalCents: 901_160 },
      { status: "single", wagesCents: dollars(400_000), metro: false, pfa: true, expectedLocalCents: 628_995 },
      { status: "single", wagesCents: dollars(400_000), metro: true, pfa: false, expectedLocalCents: 272_165 },
      { status: "mfj", wagesCents: dollars(600_000), metro: true, pfa: false, expectedLocalCents: 394_330 },
      { status: "hoh", wagesCents: dollars(400_000), metro: true, pfa: true, expectedLocalCents: 488_600 },
      { status: "hoh", wagesCents: dollars(400_000), metro: false, pfa: false, expectedLocalCents: 0 },
    ];
    for (const v of vectors) {
      const input = orInput(v.wagesCents, v.status, { orLocalResidency: { metroShsResident: v.metro, multnomahPfaResident: v.pfa } });
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.state.localTaxCents).toBe(v.expectedLocalCents);
      expect(codes(input)).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
      expect(lineAmount(input, "or-local-total")).toBe(result.state.localTaxCents);
      const baseline = calculateReturn(orInput(v.wagesCents, v.status));
      expect(result.state.totalTaxCents).toBe(baseline.state.totalTaxCents);
    }
  });
});
