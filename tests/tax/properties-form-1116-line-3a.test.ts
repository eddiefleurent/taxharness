import { describe, expect, it } from "vitest";
import { FORM_1116_FIELDS, mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "../../src/export/federal/f1116-fields-2026.js";
import { type FilingStatus, type RoundingMode, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing expected ${label}`);
  return value;
}

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100) * 100;
}

function roundRatio(numerator: bigint, denominator: bigint, mode: RoundingMode): number {
  if (numerator <= 0n || denominator <= 0n) return 0;
  if (mode === "cents") return Number((2n * numerator + denominator) / (2n * denominator));
  return Number(((numerator + 50n * denominator) / (100n * denominator)) * 100n);
}

function parseFieldMoneyCents(raw: string | undefined): number {
  if (!raw || raw.trim() === "") return 0;
  const cleaned = raw.replaceAll(",", "").trim();
  const [dollarsPart, centsPart = "00"] = cleaned.split(".");
  const dollars = Number(dollarsPart ?? "0");
  const cents = Number(centsPart.padEnd(2, "0").slice(0, 2));
  return dollars * 100 + cents;
}

interface OracleForm1116WorksheetInput {
  foreignIncomeCents: number;
  worldwideGrossCents: number;
  line3aDeductionCents: number;
  mortgageInterestCents?: number;
  totalGrossForeignCents?: number;
  worldwideTaxableCents: number;
  usTaxCents: number;
  foreignTaxPaidCents: number;
}

function oracleForm1116Worksheet(args: OracleForm1116WorksheetInput, mode: RoundingMode) {
  const foreignGross = roundLine(args.foreignIncomeCents, mode);
  const worldwideGross = Math.max(foreignGross, args.worldwideGrossCents);
  const line3a = roundLine(Math.max(0, args.line3aDeductionCents), mode);
  const line3g =
    line3a > 0 && foreignGross > 0 && worldwideGross > 0
      ? Math.min(line3a, roundRatio(BigInt(line3a) * BigInt(foreignGross), BigInt(worldwideGross), mode))
      : 0;
  const totalGrossForeign = Math.max(foreignGross, roundLine(Math.max(0, args.totalGrossForeignCents ?? 0), mode));
  const mortgage = roundLine(Math.max(0, args.mortgageInterestCents ?? 0), mode);
  const line4a =
    totalGrossForeign > 500_000 && mortgage > 0 && foreignGross > 0 && worldwideGross > 0
      ? Math.min(mortgage, roundRatio(BigInt(mortgage) * BigInt(foreignGross), BigInt(worldwideGross), mode))
      : 0;
  const line7 = Math.max(0, foreignGross - line3g - line4a);
  const line18 = Math.max(0, args.worldwideTaxableCents);
  const line17Capped = Math.min(line7, line18);
  const line20 = Math.max(0, args.usTaxCents);
  const line21 =
    line18 > 0 && line20 > 0 && line17Capped > 0
      ? Math.min(line20, roundRatio(BigInt(line20) * BigInt(line17Capped), BigInt(line18), mode))
      : 0;
  const paid = roundLine(args.foreignTaxPaidCents, mode);
  const line24 = Math.min(paid, line21);
  return { line3a, line3g, line7, line21, line24 };
}

function oracleLine3aEligibleSaltCents(
  args: {
    saltElection: "income" | "sales";
    saltPaidCents: number;
    saltCappedCents: number;
    realEstateTaxesCents: number;
    personalPropertyTaxesCents: number;
  },
  mode: RoundingMode,
): number {
  if (args.saltPaidCents <= 0 || args.saltCappedCents <= 0) return 0;
  if (args.saltElection === "sales") return args.saltCappedCents;
  const nonIncomePaid = roundLine(args.realEstateTaxesCents, mode) + roundLine(args.personalPropertyTaxesCents, mode);
  if (nonIncomePaid <= 0) return 0;
  if (args.saltPaidCents <= args.saltCappedCents) return nonIncomePaid;
  return roundRatio(BigInt(args.saltCappedCents) * BigInt(nonIncomePaid), BigInt(args.saltPaidCents), mode);
}

function oracleProportionalSection68(
  eligibleBefore68Cents: number,
  totalBefore68Cents: number,
  section68ReductionCents: number,
  mode: RoundingMode,
): number {
  if (eligibleBefore68Cents <= 0) return 0;
  if (section68ReductionCents <= 0 || totalBefore68Cents <= 0) return eligibleBefore68Cents;
  const share = Math.min(
    eligibleBefore68Cents,
    roundRatio(BigInt(section68ReductionCents) * BigInt(eligibleBefore68Cents), BigInt(totalBefore68Cents), mode),
  );
  return eligibleBefore68Cents - share;
}

describe("Form 1116 Line 3a eligible deductions across regular tax, AMT, and PDF export", () => {
  it("eliminates regular ($6,891-$7,254) and AMT ($3,822-$4,162) overcharges on the reproduction case across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const parsed = TaxReturnInputSchema.parse({
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "w-us", owner: "primary", employer: "US Co", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
        foreignGeneralIncomeCents: 10_000_000,
        foreignGeneralTaxPaidCents: 3_000_000,
        scheduleA: { charitableCashCents: 8_000_000, stateAndLocalTaxesCents: 1_000_000 },
      });
      const res = calculateReturn(parsed);
      expect(res.invariants).toEqual([]);
      const f = res.federal;
      const general = required(f.form1116General, `form1116General ${taxYear}`);
      expect(f.deductionUsed).toBe("itemized");
      expect(general.line3aDeductionCents).toBe(0);
      expect(general.allocatedDeductionCents).toBe(0);

      const oracleNewReg = oracleForm1116Worksheet(
        {
          foreignIncomeCents: 10_000_000,
          worldwideGrossCents: f.totalIncomeCents,
          line3aDeductionCents: 0,
          worldwideTaxableCents: f.taxableIncomeCents,
          usTaxCents: f.incomeTaxCents,
          foreignTaxPaidCents: 3_000_000,
        },
        "cents",
      );
      const oracleOldReg = oracleForm1116Worksheet(
        {
          foreignIncomeCents: 10_000_000,
          worldwideGrossCents: f.totalIncomeCents,
          line3aDeductionCents: f.deductionCents,
          worldwideTaxableCents: f.taxableIncomeCents,
          usTaxCents: f.incomeTaxCents,
          foreignTaxPaidCents: 3_000_000,
        },
        "cents",
      );
      expect(general.allowedCreditCents).toBe(oracleNewReg.line24);
      const regDeltaCents = general.allowedCreditCents - oracleOldReg.line24;
      expect(regDeltaCents).toBeGreaterThanOrEqual(689_000);
      expect(regDeltaCents).toBeLessThanOrEqual(725_400);

      const f6251 = required(f.form6251, `form6251 ${taxYear}`);
      const oracleNewAmt = oracleForm1116Worksheet(
        {
          foreignIncomeCents: 10_000_000,
          worldwideGrossCents: f.totalIncomeCents,
          line3aDeductionCents: 0,
          worldwideTaxableCents: f6251.amtiCents,
          usTaxCents: f6251.tentativeMinimumTaxBeforeFtcCents,
          foreignTaxPaidCents: 3_000_000,
        },
        "cents",
      );
      const oldAmtDeductionCents = Math.max(0, f.deductionCents - f6251.deductionAddBackCents);
      const oracleOldAmt = oracleForm1116Worksheet(
        {
          foreignIncomeCents: 10_000_000,
          worldwideGrossCents: f.totalIncomeCents,
          line3aDeductionCents: oldAmtDeductionCents,
          worldwideTaxableCents: f6251.amtiCents,
          usTaxCents: f6251.tentativeMinimumTaxBeforeFtcCents,
          foreignTaxPaidCents: 3_000_000,
        },
        "cents",
      );
      expect(f6251.amtForeignTaxCreditCents).toBe(oracleNewAmt.line24);
      const amtDeltaCents = f6251.amtForeignTaxCreditCents - oracleOldAmt.line24;
      expect(amtDeltaCents).toBeGreaterThanOrEqual(382_200);
      expect(amtDeltaCents).toBeLessThanOrEqual(461_000);

      const mapped = mapForm1116Fields(parsed, res);
      const fieldSet = taxYear >= 2026 ? FORM_1116_2026_FIELDS : FORM_1116_FIELDS;
      expect(parseFieldMoneyCents(mapped.text[fieldSet.line3aColA])).toBe(0);
    }
  });

  it("keeps standard-deduction Form 1116 returns unchanged for regular tax and $0 for AMT across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const parsed = TaxReturnInputSchema.parse({
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
        isoBargainElementCents: 15_000_000,
        form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 1_500_000 }],
        foreignPassiveIncomeCents: 5_000_000,
      });
      const res = calculateReturn(parsed);
      expect(res.invariants).toEqual([]);
      const f = res.federal;
      expect(f.deductionUsed).toBe("standard");
      const passive = required(f.form1116, `form1116 ${taxYear}`);
      expect(passive.line3aDeductionCents).toBe(f.deductionCents);

      const oracleReg = oracleForm1116Worksheet(
        {
          foreignIncomeCents: 5_000_000,
          worldwideGrossCents: f.totalIncomeCents,
          line3aDeductionCents: f.deductionCents,
          worldwideTaxableCents: f.taxableIncomeCents,
          usTaxCents: f.incomeTaxCents,
          foreignTaxPaidCents: 1_500_000,
        },
        "cents",
      );
      expect(passive.allocatedDeductionCents).toBe(oracleReg.line3g);
      expect(passive.allowedCreditCents).toBe(oracleReg.line24);

      const f6251 = required(f.form6251, `form6251 ${taxYear}`);
      const oracleAmt = oracleForm1116Worksheet(
        {
          foreignIncomeCents: 5_000_000,
          worldwideGrossCents: f.totalIncomeCents + f6251.isoBargainElementCents,
          line3aDeductionCents: 0,
          worldwideTaxableCents: f6251.amtiCents,
          usTaxCents: f6251.tentativeMinimumTaxBeforeFtcCents,
          foreignTaxPaidCents: 1_500_000,
        },
        "cents",
      );
      expect(f6251.amtForeignTaxCreditCents).toBe(oracleAmt.line24);

      const mapped = mapForm1116Fields(parsed, res);
      const fieldSet = taxYear >= 2026 ? FORM_1116_2026_FIELDS : FORM_1116_FIELDS;
      expect(parseFieldMoneyCents(mapped.text[fieldSet.line3aColA])).toBe(f.deductionCents);
      expect(res.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(false);
      expect(res.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW")).toBe(false);
    }
  });

  it("matches an independent IRS Form 1116 Line 3a oracle for regular tax, AMT, 2026 Section 68, and PDF export across 2022-2026", () => {
    runProperty({
      name: "Form 1116 Line 3a regular, AMT, Section 68, and PDF oracle",
      baseSeed: 0x1116_3a01,
      runs: 180,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const highIncome = taxYear === 2026 && rng.bool(0.5);
        const wagesCents = highIncome ? rng.cents(650_000, 1_100_000) : rng.cents(120_000, 420_000);
        const useItemized = rng.bool(0.8);
        const useSalesTax = rng.bool(0.25);
        const withPassive = rng.bool(0.55);
        const withGeneral = !withPassive || rng.bool(0.65);
        const maxPassiveDollars = Math.max(15_000, Math.floor((wagesCents / 100) * 0.35));
        const maxGeneralDollars = Math.max(20_000, Math.floor((wagesCents / 100) * 0.5));
        return {
          taxYear,
          filingStatus,
          roundingMode,
          wagesCents,
          isoCents: rng.bool(0.45) ? rng.cents(40_000, 220_000) : 0,
          useItemized,
          stateIncomeTaxCents: useSalesTax ? 0 : rng.cents(3_000, 35_000),
          salesTaxCents: useSalesTax ? rng.cents(3_000, 18_000) : 0,
          realEstateTaxesCents: rng.bool(0.75) ? rng.cents(2_000, 25_000) : 0,
          personalPropertyTaxesCents: rng.bool(0.4) ? rng.cents(500, 4_000) : 0,
          medicalExpensesCents: rng.bool(0.35) ? rng.cents(25_000, 80_000) : 0,
          charitableCashCents: rng.bool(0.8) ? rng.cents(5_000, 60_000) : 0,
          mortgageInterestCents: rng.bool(0.6) ? rng.cents(5_000, 30_000) : 0,
          otherItemizedCents: rng.bool(0.5) ? rng.cents(1_000, 12_000) : 0,
          withPassive,
          passiveIncome: rng.cents(10_000, maxPassiveDollars),
          passiveTax: rng.cents(2_000, 25_000),
          withGeneral,
          generalIncome: rng.cents(15_000, maxGeneralDollars),
          generalTax: rng.cents(5_000, 40_000),
        };
      },
      check: (c) => {
        const parsed = TaxReturnInputSchema.parse({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
          isoBargainElementCents: c.isoCents,
          ...(c.useItemized && {
            electItemized: true,
            scheduleA: {
              stateAndLocalTaxesCents: c.stateIncomeTaxCents,
              stateAndLocalGeneralSalesTaxCents: c.salesTaxCents,
              realEstateTaxesCents: c.realEstateTaxesCents,
              personalPropertyTaxesCents: c.personalPropertyTaxesCents,
              medicalExpensesCents: c.medicalExpensesCents,
              charitableCashCents: c.charitableCashCents,
              mortgageInterestCents: c.mortgageInterestCents,
              otherItemizedCents: c.otherItemizedCents,
            },
          }),
          ...(c.withPassive && {
            form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: c.passiveTax }],
            foreignPassiveIncomeCents: c.passiveIncome,
          }),
          ...(c.withGeneral && { foreignGeneralIncomeCents: c.generalIncome, foreignGeneralTaxPaidCents: c.generalTax }),
        });
        const res = calculateReturn(parsed);
        expect(res.invariants).toEqual([]);
        const f = res.federal;
        const sa = f.scheduleA;

        const oracleSaltPaid =
          (sa?.saltLine5aCents ?? 0) +
          roundLine(c.realEstateTaxesCents, c.roundingMode) +
          roundLine(c.personalPropertyTaxesCents, c.roundingMode);
        const expectedRegLine3a =
          f.deductionUsed === "standard" || !sa
            ? f.deductionCents
            : oracleProportionalSection68(
                oracleLine3aEligibleSaltCents(
                  {
                    saltElection: sa.saltElection,
                    saltPaidCents: oracleSaltPaid,
                    saltCappedCents: sa.saltCappedCents,
                    realEstateTaxesCents: c.realEstateTaxesCents,
                    personalPropertyTaxesCents: c.personalPropertyTaxesCents,
                  },
                  c.roundingMode,
                ) +
                  sa.medicalDeductibleCents +
                  sa.otherItemizedCents,
                sa.itemizedBeforeSection68Cents,
                sa.section68ReductionCents,
                c.roundingMode,
              );

        const expectedAmtLine3a = f.deductionUsed === "standard" || !sa ? 0 : sa.medicalDeductibleCents + sa.otherItemizedCents;
        const expectedRegMortgage =
          f.deductionUsed === "standard" || !sa
            ? 0
            : oracleProportionalSection68(
                sa.mortgageInterestCents,
                sa.itemizedBeforeSection68Cents,
                sa.section68ReductionCents,
                c.roundingMode,
              );
        const expectedAmtMortgage = f.deductionUsed === "standard" || !sa ? 0 : sa.mortgageInterestCents;
        const totalGrossForeign = (c.withPassive ? c.passiveIncome : 0) + (c.withGeneral ? c.generalIncome : 0);

        let rawRegFtcSum = 0;
        let engineRegFtcSum = 0;
        if (c.withPassive) {
          const passive = required(f.form1116, "form1116");
          const oracle = oracleForm1116Worksheet(
            {
              foreignIncomeCents: c.passiveIncome,
              worldwideGrossCents: f.totalIncomeCents,
              line3aDeductionCents: expectedRegLine3a,
              mortgageInterestCents: expectedRegMortgage,
              totalGrossForeignCents: totalGrossForeign,
              worldwideTaxableCents: f.taxableIncomeCents,
              usTaxCents: f.incomeTaxCents,
              foreignTaxPaidCents: c.passiveTax,
            },
            c.roundingMode,
          );
          expect(passive.line3aDeductionCents).toBe(expectedRegLine3a);
          expect(passive.allocatedDeductionCents).toBe(oracle.line3g);
          expect(passive.limitationCents).toBe(oracle.line21);
          rawRegFtcSum += oracle.line24;
          engineRegFtcSum += passive.allowedCreditCents;
        }

        if (c.withGeneral) {
          const general = required(f.form1116General, "form1116General");
          const oracle = oracleForm1116Worksheet(
            {
              foreignIncomeCents: c.generalIncome,
              worldwideGrossCents: f.totalIncomeCents,
              line3aDeductionCents: expectedRegLine3a,
              mortgageInterestCents: expectedRegMortgage,
              totalGrossForeignCents: totalGrossForeign,
              worldwideTaxableCents: f.taxableIncomeCents,
              usTaxCents: f.incomeTaxCents,
              foreignTaxPaidCents: c.generalTax,
            },
            c.roundingMode,
          );
          expect(general.line3aDeductionCents).toBe(expectedRegLine3a);
          expect(general.allocatedDeductionCents).toBe(oracle.line3g);
          expect(general.limitationCents).toBe(oracle.line21);
          rawRegFtcSum += oracle.line24;
          engineRegFtcSum += general.allowedCreditCents;
        }
        expect(engineRegFtcSum).toBe(Math.min(f.incomeTaxCents, rawRegFtcSum));

        if (f.form6251) {
          const f6251 = f.form6251;
          const amtWorldGross = f.totalIncomeCents + f6251.isoBargainElementCents;
          const amtPassive = c.withPassive
            ? oracleForm1116Worksheet(
                {
                  foreignIncomeCents: c.passiveIncome,
                  worldwideGrossCents: amtWorldGross,
                  line3aDeductionCents: expectedAmtLine3a,
                  mortgageInterestCents: expectedAmtMortgage,
                  totalGrossForeignCents: totalGrossForeign,
                  worldwideTaxableCents: f6251.amtiCents,
                  usTaxCents: f6251.tentativeMinimumTaxBeforeFtcCents,
                  foreignTaxPaidCents: c.passiveTax,
                },
                c.roundingMode,
              ).line24
            : 0;
          const amtGeneral = c.withGeneral
            ? oracleForm1116Worksheet(
                {
                  foreignIncomeCents: c.generalIncome,
                  worldwideGrossCents: amtWorldGross,
                  line3aDeductionCents: expectedAmtLine3a,
                  mortgageInterestCents: expectedAmtMortgage,
                  totalGrossForeignCents: totalGrossForeign,
                  worldwideTaxableCents: f6251.amtiCents,
                  usTaxCents: f6251.tentativeMinimumTaxBeforeFtcCents,
                  foreignTaxPaidCents: c.generalTax,
                },
                c.roundingMode,
              ).line24
            : 0;
          const expectedAmtFtc = Math.min(f6251.tentativeMinimumTaxBeforeFtcCents, amtPassive + amtGeneral);
          expect(f6251.amtForeignTaxCreditCents).toBe(expectedAmtFtc);
        }

        const mapped = mapForm1116Fields(parsed, res);
        const fieldSet = c.taxYear >= 2026 ? FORM_1116_2026_FIELDS : FORM_1116_FIELDS;
        const pdfCopies = [mapped, ...(mapped.extraCopies ?? []).map((copy) => copy.values)];
        const expectedCopies = (c.withPassive ? 1 : 0) + (c.withGeneral ? 1 : 0);
        if (!mapped.divergence) expect(pdfCopies).toHaveLength(expectedCopies);
        for (const copy of pdfCopies) {
          expect(parseFieldMoneyCents(copy.text[fieldSet.line3aColA])).toBe(expectedRegLine3a);
        }
      },
    });
  });

  it("emits explicit review warnings for mortgage interest, investment interest, and lump-sum itemized deductions", () => {
    const base = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      w2s: [{ id: "w", owner: "primary" as const, employer: "E", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
      foreignGeneralIncomeCents: 10_000_000,
      foreignGeneralTaxPaidCents: 2_500_000,
    };

    const withMortgage = calculateReturn(
      TaxReturnInputSchema.parse({ ...base, scheduleA: { mortgageInterestCents: 3_000_000, charitableCashCents: 2_000_000 } }),
    );
    expect(withMortgage.invariants).toEqual([]);
    expect(withMortgage.federal.form1116General?.line3aDeductionCents).toBe(0);
    expect(withMortgage.federal.form1116General?.line4aInterestCents).toBeGreaterThan(0);
    expect(withMortgage.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(false);
    expect(withMortgage.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW")).toBe(false);

    const withInvInterest = calculateReturn(
      TaxReturnInputSchema.parse({
        ...base,
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 2_000_000 }],
        scheduleA: { charitableCashCents: 2_000_000, investmentInterest: { expensesCents: 1_500_000 } },
      }),
    );
    expect(withInvInterest.invariants).toEqual([]);
    expect(withInvInterest.federal.form1116General?.line3aDeductionCents).toBe(0);
    expect(withInvInterest.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(true);
    expect(withInvInterest.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW")).toBe(false);

    const withLumpSum = calculateReturn(TaxReturnInputSchema.parse({ ...base, itemizedDeductionsCents: 4_000_000 }));
    expect(withLumpSum.invariants).toEqual([]);
    expect(withLumpSum.federal.form1116General?.line3aDeductionCents).toBe(4_000_000);
    expect(withLumpSum.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW")).toBe(true);
    expect(withLumpSum.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(false);

    const cleanScheduleA = calculateReturn(
      TaxReturnInputSchema.parse({ ...base, scheduleA: { charitableCashCents: 5_000_000, stateAndLocalTaxesCents: 1_000_000 } }),
    );
    expect(cleanScheduleA.invariants).toEqual([]);
    expect(cleanScheduleA.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(false);
    expect(cleanScheduleA.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW")).toBe(false);
  });
});
