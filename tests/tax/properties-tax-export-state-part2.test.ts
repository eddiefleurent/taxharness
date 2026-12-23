import { describe, expect, it } from "vitest";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { roundToWholeDollarsCents } from "../../src/tax/core/money.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scheduleThreeCreditsCents } from "../../src/tax/family-filing-readiness.js";
import { federalObligationCents, treasuryInterestCents } from "../../src/tax/states/brackets.js";
import { dollars, stateLine, wage } from "../helpers/properties-tax-export-state-helpers.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("export alignment properties", () => {
  it("prints transfer-sheet line 1a net of taxable care benefits and line 20 as all Schedule 3 credits", () => {
    runProperty({
      name: "transfer sheet lines 1a and 20",
      runs: 80,
      baseSeed: 0xf20b,
      generate: (rng) => ({
        wages: rng.int(1, 9_000_000),
        benefits: rng.int(0, 900_000),
        expenses: rng.int(0, 900_000),
        ftc: rng.int(0, 90_000),
      }),
      check: ({ wages, benefits, expenses, ftc }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [{ ...wage(wages), box10DependentCareBenefitsCents: benefits }],
          dependentCareQualifyingPersons: 1,
          dependentCareExpensesCents: expenses,
          form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 200_000, box7ForeignTaxPaidCents: ftc }],
        });
        const sheet = buildFilingTransferSheet(result);
        const f = result.federal;
        const row = (line: string) => sheet.find((entry) => entry.form === "Form 1040" && entry.line === line)?.amountCents;
        expect(row("1a")).toBe(f.wagesCents - (f.form2441?.taxableEmployerBenefitsCents ?? 0));
        expect(row("20")).toBe(scheduleThreeCreditsCents(f));
      },
    });
  });

  it("balances Schedule 2 Part II to line 21 when HSA additional taxes apply", () => {
    runProperty({
      name: "Schedule 2 HSA lines",
      runs: 80,
      baseSeed: 0xf20c,
      generate: (rng) => ({
        mode: rng.pick(ROUNDING_MODES),
        contribution: rng.int(0, 1_500_000),
        distribution: rng.int(0, 900_000),
        medical: rng.int(0, 900_000),
        early: rng.int(0, 900_000),
      }),
      check: ({ mode, contribution, distribution, medical, early }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          roundingMode: mode,
          filingStatus: "single",
          state: "none",
          w2s: [wage(9_000_000)],
          hsa: { coverage: "self", directContributionsCents: contribution },
          form1099SAs: [{ box1GrossDistributionCents: distribution, qualifiedMedicalExpensesCents: medical }],
          form1099Rs: [
            { id: "r", payer: "Plan", box1GrossDistributionCents: early, box2aTaxableAmountCents: early, box7DistributionCode: "1" },
          ],
        };
        const result = calculateReturn(draft);
        const fields = mapSchedule2Fields(TaxReturnInputSchema.parse(draft), result);
        const t = fields.text;
        const partTwo = [
          SCHEDULE_2_FIELDS.line4SelfEmploymentTax,
          SCHEDULE_2_FIELDS.line8AdditionalRetirementTax,
          SCHEDULE_2_FIELDS.line11AdditionalMedicareTax,
          SCHEDULE_2_FIELDS.line12NetInvestmentIncomeTax,
          SCHEDULE_2_FIELDS.line18TotalAdditionalTaxes,
        ].reduce((sum, key) => sum + dollars(t[key]), 0);
        expect(dollars(t[SCHEDULE_2_FIELDS.line21TotalOtherTaxes])).toBe(partTwo);
        expect(dollars(t[SCHEDULE_2_FIELDS.line18TotalAdditionalTaxes])).toBe(dollars(t[SCHEDULE_2_FIELDS.line17cHsaDistributionTax]));
        expect(fields.divergence).toBeUndefined();
      },
    });
  });

  it("writes the AMT foreign tax credit on Form 6251 line 8 when regular tax is too low to use it", () => {
    runProperty({
      name: "Form 6251 AMT FTC",
      runs: 40,
      baseSeed: 0xf20d,
      generate: (rng) => ({ wages: rng.int(800_000, 1_450_000), iso: rng.int(15_000_000, 30_000_000), ftc: rng.int(1, 30_000) }),
      check: ({ wages, iso, ftc }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [wage(wages)],
          isoBargainElementCents: iso,
          form1099Divs: [{ id: "f", payer: "Fund", box1aOrdinaryDividendsCents: 100_000, box7ForeignTaxPaidCents: ftc }],
        };
        const result = calculateReturn(draft);
        const engine = result.federal.form6251!;
        const fields = mapForm6251Fields(TaxReturnInputSchema.parse(draft), result);
        expect(dollars(fields.text[FORM_6251_FIELDS.line8AmtForeignTaxCredit])).toBe(
          engine.tentativeMinimumTaxBeforeFtcCents - engine.tentativeMinimumTaxCents,
        );
        expect(fields.divergence?.code).not.toBe("FORM_6251_LINE_7_MISMATCH");
      },
    });
  });
});
describe("state return properties", () => {
  it("includes NJ pensions and other income and nets K-1 gains inside the disposition category", () => {
    runProperty({
      name: "NJ gross income components",
      runs: 100,
      baseSeed: 0xf20e,
      generate: (rng) => ({
        wages: rng.int(0, 9_000_000),
        pension: rng.int(0, 5_000_000),
        other: rng.int(0, 900_000),
        lotGain: rng.int(-900_000, 900_000),
        k1: rng.int(-900_000, 900_000),
      }),
      check: ({ wages, pension, other, lotGain, k1 }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "NJ",
          w2s: [wage(wages)],
          form1099Rs: [{ id: "r", payer: "Plan", box1GrossDistributionCents: pension, box2aTaxableAmountCents: pension }],
          form1099Miscs: [{ id: "m", payer: "Payer", box3OtherIncomeCents: other }],
          k1ShortTermCapitalGainCents: k1,
          capitalLots: [
            {
              id: "l",
              source: "1099-b",
              broker: "B",
              description: "A",
              term: "long",
              proceedsCents: Math.max(0, lotGain),
              costBasisCents: Math.max(0, -lotGain),
            },
          ],
        });
        const gains = Math.max(0, lotGain + k1);
        expect(stateLine(result.state.lines, "19")).toBe(gains);
        expect(stateLine(result.state.lines, "29")).toBe(wages + result.federal.taxableIraAndPensionCents + other + gains);
      },
    });
  });

  it("adds matching-state 1099-R, 1099-NEC, and 1099-MISC withholding to W-2 Box 17", () => {
    runProperty({
      name: "1099 state withholding",
      runs: 100,
      baseSeed: 0xf20f,
      generate: (rng) => ({
        state: rng.pick(["NC", "PA", "CA", "NJ"] as const),
        status: rng.pick(FILING_STATUSES),
        mode: rng.pick(ROUNDING_MODES),
        w2: rng.int(0, 900_000),
        r: rng.int(0, 900_000),
        nec: rng.int(0, 900_000),
        misc: rng.int(0, 900_000),
        owner: rng.pick(["primary", "spouse"] as const),
        other: rng.int(0, 900_000),
      }),
      check: ({ state, status, mode, w2, r, nec, misc, owner, other }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: status,
          roundingMode: mode,
          state,
          w2s: [{ ...wage(5_000_000, "primary", state), box17StateWithheldCents: w2 }],
          form1099Rs: [{ id: "r", payer: "Plan", box1GrossDistributionCents: 100_000, state, stateWithheldCents: r, owner }],
          form1099Necs: [{ id: "n", payer: "Client", box1NonemployeeCompensationCents: 100_000, state, stateWithheldCents: nec, owner }],
          form1099Miscs: [
            { id: "m", payer: "Payer", box3OtherIncomeCents: 100_000, state: state.toLowerCase(), stateWithheldCents: misc, owner },
            { id: "x", payer: "Other", box3OtherIncomeCents: 100_000, state: "ZZ", stateWithheldCents: other },
          ],
        });
        const included = status === "mfj" || owner === "primary" ? r + nec + misc : 0;
        const line = makeLineMath(mode).line;
        const expected = state === "NC" && owner === "spouse" && status === "mfj" ? line(w2) + line(included) : line(w2 + included);
        expect(result.state.withholdingCents).toBe(expected);
      },
    });
  });

  it("scales other-state credit overlap from each state's apportioned tax, never full-year tax", () => {
    runProperty({
      name: "OSTC apportioned overlap",
      runs: 80,
      baseSeed: 0xf210,
      generate: (rng) => {
        const resident = rng.int(5_000, 9_900);
        return { wages: rng.int(5_000_000, 40_000_000), resident, nonresident: rng.int(10_001 - resident, 9_999) };
      },
      check: ({ wages, resident, nonresident }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          w2s: [wage(wages)],
          partYearStates: [
            { state: "CA", residency: "part_year", apportionmentRatio: resident / 10_000 },
            { state: "NC", residency: "nonresident", apportionmentRatio: nonresident / 10_000 },
          ],
        });
        const rows = result.stateReturns!;
        const ca = rows.find((row) => row.code === "CA")!;
        const nc = rows.find((row) => row.code === "NC")!;
        expect(ca.otherStateTaxCredits).toHaveLength(1);
        const item = ca.otherStateTaxCredits[0]!;
        expect(item.otherState).toBe("NC");
        expect(item.residentTaxOnOverlapCents).toBeGreaterThan(0);
        expect(item.residentTaxOnOverlapCents).toBeLessThanOrEqual(ca.apportionedTaxBeforeCreditsCents);
        expect(item.nonresidentTaxPaidOnOverlapCents).toBeGreaterThan(0);
        expect(item.nonresidentTaxPaidOnOverlapCents).toBeLessThanOrEqual(nc.apportionedTaxBeforeCreditsCents);
        expect(item.creditCents).toBe(Math.min(item.residentTaxOnOverlapCents, item.nonresidentTaxPaidOnOverlapCents));
        expect(ca.otherStateTaxCreditCents).toBe(item.creditCents);
        expect(ca.totalTaxCents).toBe(ca.apportionedTaxBeforeCreditsCents - ca.otherStateTaxCreditCents);
      },
    });
  });

  it("caps California 540NR taxable income at worldwide taxable income", () => {
    runProperty({
      name: "CA 540NR cap",
      runs: 80,
      baseSeed: 0xf211,
      generate: (rng) => ({ wages: rng.int(1_000_000, 90_000_000), extra: rng.int(1, 300_000_000) }),
      check: ({ wages, extra }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          w2s: [wage(wages)],
          partYearStates: [{ state: "CA", residency: "nonresident", stateSourceIncomeCents: wages + extra }],
        });
        const row = result.stateReturns![0]!;
        const worldwide = stateLine(row.lines, "19");
        expect(row.taxableIncomeCents).toBeLessThanOrEqual(worldwide);
        if (worldwide <= 100_000_000) expect(stateLine(row.lines, "72")).toBe(0);
      },
    });
  });

  it("taxes Massachusetts Part A short-term gain only after netting excess long-term loss", () => {
    runProperty({
      name: "MA Part A netting",
      runs: 100,
      baseSeed: 0xf212,
      generate: (rng) => ({ wages: rng.int(0, 9_000_000), short: rng.int(0, 2_000_000), long: rng.int(0, 2_000_000) }),
      check: ({ wages, short, long }) => {
        const lot = { source: "1099-b", broker: "B", description: "A" } as const;
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "MA",
          w2s: [wage(wages)],
          capitalLots: [
            { ...lot, id: "s", term: "short", proceedsCents: short, costBasisCents: 0 },
            { ...lot, id: "l", term: "long", proceedsCents: 0, costBasisCents: long },
          ],
        });
        const partA = Math.min(Math.max(0, short - long), stateLine(result.state.lines, "1"));
        expect(stateLine(result.state.lines, "3")).toBe(Math.round((partA * 85) / 1000));
      },
    });
  });

  it("taxes PA 1099-MISC other income and ignores federal capital loss carryforwards", () => {
    runProperty({
      name: "PA income classes",
      runs: 100,
      baseSeed: 0xf213,
      generate: (rng) => ({
        other: rng.int(0, 900_000),
        gain: rng.int(-900_000, 900_000),
        carry: rng.int(0, 2_000_000),
        treasury: rng.int(0, 99_999),
      }),
      check: ({ other, gain, carry, treasury }) => {
        const result = calculateReturn({
          taxYear: 2025,
          roundingMode: "wholeDollar",
          filingStatus: "single",
          state: "PA",
          w2s: [wage(4_000_000)],
          form1099Miscs: [{ id: "m", payer: "Payer", box3OtherIncomeCents: other }],
          form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 100_000, usTreasuryDividendCents: treasury }],
          priorLongTermLossCarryforwardCents: carry,
          capitalLots: [
            {
              id: "l",
              source: "1099-b",
              broker: "B",
              description: "A",
              term: "long",
              proceedsCents: Math.max(0, gain),
              costBasisCents: Math.max(0, -gain),
            },
          ],
        });
        expect(stateLine(result.state.lines, "8")).toBe(roundToWholeDollarsCents(other));
        expect(stateLine(result.state.lines, "5")).toBe(roundToWholeDollarsCents(Math.max(0, gain)));
        expect(stateLine(result.state.lines, "3")).toBe(Math.max(0, 100_000 - roundToWholeDollarsCents(treasury)));
      },
    });
  });

  it("phases down the Minnesota standard deduction per the M1 line 4 worksheets", () => {
    runProperty({
      name: "MN standard deduction limitation",
      runs: 120,
      baseSeed: 0xf214,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        agi: rng.int(0, 140_000_000),
        step: rng.int(1, 10_000_000),
      }),
      check: ({ taxYear, status, agi, step }) => {
        const line4 = (wages: number) =>
          stateLine(calculateReturn({ taxYear, filingStatus: status, state: "MN", w2s: [wage(wages)] }).state.lines, "4");
        const base = line4(1_000_000);
        const dedLow = line4(agi);
        const dedHigh = line4(agi + step);
        expect(dedLow).toBeLessThanOrEqual(base);
        expect(dedLow).toBeGreaterThanOrEqual(Math.round((base * 20) / 100));
        expect(dedHigh).toBeLessThanOrEqual(dedLow);
      },
    });
    const mnLine4 = (taxYear: TaxYear, filingStatus: "single" | "mfs", agiCents: number) =>
      stateLine(calculateReturn({ taxYear, filingStatus, state: "MN", w2s: [wage(agiCents)] }).state.lines, "4");
    expect(mnLine4(2025, "single", 23_895_000)).toBe(1_495_000);
    expect(mnLine4(2025, "single", 24_895_000)).toBe(1_465_000);
    expect(mnLine4(2025, "single", 33_030_000)).toBe(1_220_950);
    expect(mnLine4(2025, "single", 34_030_000)).toBe(1_120_950);
    expect(mnLine4(2025, "single", 120_000_000)).toBe(299_000);
    expect(mnLine4(2025, "mfs", 11_947_500)).toBe(1_495_000);
    expect(mnLine4(2025, "mfs", 12_947_500)).toBe(1_465_000);
    expect(mnLine4(2025, "mfs", 16_515_000)).toBe(1_357_975);
    expect(mnLine4(2025, "mfs", 17_515_000)).toBe(1_257_975);
    expect(mnLine4(2022, "single", 20_605_000)).toBe(1_295_000);
    expect(mnLine4(2022, "single", 30_605_000)).toBe(995_000);
    expect(mnLine4(2022, "single", 100_000_000)).toBe(259_000);
  });

  it("adds back Colorado 2026 overtime against unfloored federal taxable income", () => {
    runProperty({
      name: "CO unfloored overtime base",
      runs: 100,
      baseSeed: 0xf215,
      generate: (rng) => ({ wages: rng.int(0, 6_000_000), overtime: rng.int(0, 2_500_000) }),
      check: ({ wages, overtime }) => {
        const result = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          state: "CO",
          w2s: [wage(wages)],
          obbbDeductions: { qualifiedOvertimeCents: overtime },
        });
        const f = result.federal;
        const overtimeDeduction = f.obbbDeductions?.overtimeDeductionCents ?? 0;
        const unfloored = f.agiCents - f.deductionCents - f.qbiDeductionCents - f.obbbDeductionsCents;
        expect(result.state.taxableIncomeCents).toBe(Math.max(0, unfloored + overtimeDeduction));
      },
    });
  });

  it("rounds U.S. Treasury dividends on their own line in whole-dollar mode", () => {
    runProperty({
      name: "treasury dividend line rounding",
      runs: 100,
      baseSeed: 0xf216,
      generate: (rng) => ({ interest: rng.int(0, 99_999), treasuryInterest: rng.int(0, 99_999), dividends: rng.int(0, 99_999) }),
      check: ({ interest, treasuryInterest, dividends }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: interest, box3UsTreasuryInterestCents: treasuryInterest }],
        });
        const math = makeLineMath("wholeDollar");
        const total = federalObligationCents(input, dividends, math);
        expect(total % 100).toBe(0);
        expect(total).toBe(treasuryInterestCents(input, math) + roundToWholeDollarsCents(dividends));
      },
    });
  });
});
