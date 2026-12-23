import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { computeForm2441RatePercent } from "../../src/tax/core/form-2441.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type TaxReturnInputDraft, type W2 } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function makeWageW2(id: string, owner: "primary" | "spouse", wagesCents: number, box10Cents = 0): W2 {
  return {
    id,
    owner,
    employer: "Acme Corp",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box3SsWagesCents: wagesCents,
    box7SocialSecurityTipsCents: 0,
    socialSecurityTaxWithheldCents: 0,
    box5MedicareWagesCents: wagesCents,
    box6MedicareWithheldCents: 0,
    box10DependentCareBenefitsCents: box10Cents,
    state: "NC",
    box16StateWagesCents: wagesCents,
    box17StateWithheldCents: 0,
  };
}

describe("OBBB deductions (2025–2026) and Form 2441 property tests", () => {
  it("keeps all OBBB deductions strictly zero for taxYear <= 2024 across all filing statuses", () => {
    runProperty({
      name: "obbb-zero-pre-2025",
      runs: 80,
      baseSeed: 0x0bbb_2024,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.cents(10_000, 350_000),
        tipsCents: rng.cents(0, 40_000),
        overtimeCents: rng.cents(0, 40_000),
        primaryAge65OrOlder: rng.bool(),
        spouseAge65OrOlder: rng.bool(),
        autoLoanCents: rng.cents(0, 20_000),
        charitableCents: rng.cents(0, 5_000),
      }),
      check: (c) => {
        const base: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          state: "none",
          w2s: [makeWageW2("w1", "primary", c.wagesCents)],
          obbbDeductions: { primaryAge65OrOlder: c.primaryAge65OrOlder, spouseAge65OrOlder: c.spouseAge65OrOlder },
        };
        const withObbb: TaxReturnInputDraft = {
          ...base,
          obbbDeductions: {
            qualifiedTipsCents: c.tipsCents,
            qualifiedOvertimeCents: c.overtimeCents,
            primaryAge65OrOlder: c.primaryAge65OrOlder,
            spouseAge65OrOlder: c.spouseAge65OrOlder,
            qualifiedAutoLoanInterestCents: c.autoLoanCents,
            nonItemizerCharitableCashCents: c.charitableCents,
          },
        };
        const rBase = calculateReturn(base);
        const rObbb = calculateReturn(withObbb);
        expect(rObbb.federal.obbbDeductionsCents).toBe(0);
        expect(rObbb.federal.obbbDeductions?.totalDeductionCents).toBe(0);
        expect(rObbb.federal.agiCents).toBe(rBase.federal.agiCents);
        expect(rObbb.federal.taxableIncomeCents).toBe(rBase.federal.taxableIncomeCents);
        expect(rObbb.federal.totalTaxCents).toBe(rBase.federal.totalTaxCents);
        expect(rObbb.invariants).toEqual([]);
      },
    });
  });

  it("enforces OBBB monotonicity in AGI and claimed amounts without distorting AGI", () => {
    runProperty({
      name: "obbb-monotonicity-and-agi-invariance",
      runs: 100,
      baseSeed: 0x0bbb_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesLowCents: rng.cents(20_000, 250_000),
        wageBumpCents: rng.cents(0, 200_000),
        tipsCents: rng.cents(0, 35_000),
        overtimeCents: rng.cents(0, 35_000),
        primaryAge65OrOlder: rng.bool(),
        spouseAge65OrOlder: rng.bool(),
        autoLoanCents: rng.cents(0, 15_000),
        charitableCents: rng.cents(0, 4_000),
        itemizedCents: rng.bool(0.3) ? rng.cents(0, 60_000) : 0,
      }),
      check: (c) => {
        const obbb = {
          qualifiedTipsCents: c.tipsCents,
          qualifiedOvertimeCents: c.overtimeCents,
          primaryAge65OrOlder: c.primaryAge65OrOlder,
          spouseAge65OrOlder: c.spouseAge65OrOlder,
          qualifiedAutoLoanInterestCents: c.autoLoanCents,
          nonItemizerCharitableCashCents: c.charitableCents,
        };
        const noObbb = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          state: "none",
          w2s: [makeWageW2("w1", "primary", c.wagesLowCents)],
          itemizedDeductionsCents: c.itemizedCents,
        });
        const lowAgi = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          state: "none",
          w2s: [makeWageW2("w1", "primary", c.wagesLowCents)],
          itemizedDeductionsCents: c.itemizedCents,
          obbbDeductions: obbb,
        });
        const highAgi = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          state: "none",
          w2s: [makeWageW2("w1", "primary", c.wagesLowCents + c.wageBumpCents)],
          itemizedDeductionsCents: c.itemizedCents,
          obbbDeductions: obbb,
        });

        expect(lowAgi.federal.agiCents).toBe(noObbb.federal.agiCents);
        expect(lowAgi.federal.taxableIncomeCents).toBeLessThanOrEqual(noObbb.federal.taxableIncomeCents);
        expect(lowAgi.federal.totalTaxCents).toBeLessThanOrEqual(noObbb.federal.totalTaxCents);
        expect(highAgi.federal.obbbDeductionsCents).toBeLessThanOrEqual(lowAgi.federal.obbbDeductionsCents);
        expect(lowAgi.invariants).toEqual([]);
        expect(highAgi.invariants).toEqual([]);

        if (c.taxYear === 2025) {
          expect(lowAgi.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
        }
        const spouseForcedWithoutEntered =
          c.filingStatus === "mfs" &&
          c.itemizedCents === 0 &&
          lowAgi.federal.deductionCents === 0 &&
          lowAgi.federal.deductionUsed === "itemized";
        if (lowAgi.federal.deductionUsed === "itemized" && !spouseForcedWithoutEntered) {
          expect(lowAgi.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
        }
      },
    });
  });

  it("matches exact OBBB phase-out cliffs, MFS exclusions, and 2026 non-itemizer charitable rules", () => {
    const tipsAtThreshold = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(150_000))],
      obbbDeductions: { qualifiedTipsCents: d(30_000) },
    });
    expect(tipsAtThreshold.federal.obbbDeductions?.tipsDeductionCents).toBe(d(25_000));

    const tipsJustOver = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(150_000) + 1)],
      obbbDeductions: { qualifiedTipsCents: d(30_000) },
    });
    expect(tipsJustOver.federal.obbbDeductions?.tipsDeductionCents).toBe(d(25_000));

    const overtimeMfj = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(300_000) + 1)],
      obbbDeductions: { qualifiedOvertimeCents: d(25_000) },
    });
    expect(overtimeMfj.federal.obbbDeductions?.overtimeDeductionCents).toBe(d(25_000));

    const autoLoanCliff = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(100_000) + 1)],
      obbbDeductions: { qualifiedAutoLoanInterestCents: d(12_000) },
    });
    expect(autoLoanCliff.federal.obbbDeductions?.autoLoanInterestDeductionCents).toBe(d(9_800));

    const autoLoanZero = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(250_000))],
      obbbDeductions: { qualifiedAutoLoanInterestCents: d(10_000) },
    });
    expect(autoLoanZero.federal.obbbDeductions?.autoLoanInterestDeductionCents).toBe(0);

    const seniorMfjBoth = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(170_000))],
      obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true },
    });
    expect(seniorMfjBoth.federal.obbbDeductions?.seniorDeductionCents).toBe(d(9_600));

    const mfsObbb = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfs",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(80_000))],
      obbbDeductions: {
        qualifiedTipsCents: d(15_000),
        qualifiedOvertimeCents: d(10_000),
        primaryAge65OrOlder: true,
        qualifiedAutoLoanInterestCents: d(8_000),
        nonItemizerCharitableCashCents: d(2_500),
      },
    });
    expect(mfsObbb.federal.obbbDeductions?.tipsDeductionCents).toBe(0);
    expect(mfsObbb.federal.obbbDeductions?.overtimeDeductionCents).toBe(0);
    expect(mfsObbb.federal.obbbDeductions?.seniorDeductionCents).toBe(0);
    expect(mfsObbb.federal.obbbDeductions?.autoLoanInterestDeductionCents).toBe(d(8_000));
    expect(mfsObbb.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(1_000));
    expect(mfsObbb.warnings.some((w) => w.code === "OBBB_MFS_INELIGIBLE")).toBe(true);

    const charitable2026StandardMfj = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(100_000))],
      obbbDeductions: { nonItemizerCharitableCashCents: d(5_000) },
    });
    expect(charitable2026StandardMfj.federal.deductionUsed).toBe("standard");
    expect(charitable2026StandardMfj.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(2_000));

    const charitable2026Itemized = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w1", "primary", d(100_000))],
      itemizedDeductionsCents: d(45_000),
      obbbDeductions: { nonItemizerCharitableCashCents: d(5_000) },
    });
    expect(charitable2026Itemized.federal.deductionUsed).toBe("itemized");
    expect(charitable2026Itemized.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
  });

  it("enforces Form 2441 rate schedule monotonicity and exact 2022–2025 vs 2026 cliffs", () => {
    for (const year of [2022, 2023, 2024, 2025] as const) {
      for (const status of FILING_STATUSES) {
        const cfg = taxParamsFor(year, status).federal.form2441[status];
        expect(computeForm2441RatePercent(d(15_000), cfg)).toBe(35);
        expect(computeForm2441RatePercent(d(15_000) + 1, cfg)).toBe(34);
        expect(computeForm2441RatePercent(d(43_000), cfg)).toBe(21);
        expect(computeForm2441RatePercent(d(43_000) + 1, cfg)).toBe(20);
        expect(computeForm2441RatePercent(d(500_000), cfg)).toBe(20);
      }
    }

    const single2026 = taxParamsFor(2026, "single").federal.form2441.single;
    expect(computeForm2441RatePercent(d(15_000), single2026)).toBe(50);
    expect(computeForm2441RatePercent(d(15_000) + 1, single2026)).toBe(49);
    expect(computeForm2441RatePercent(d(45_000), single2026)).toBe(35);
    expect(computeForm2441RatePercent(d(75_000), single2026)).toBe(35);
    expect(computeForm2441RatePercent(d(75_000) + 1, single2026)).toBe(34);
    expect(computeForm2441RatePercent(d(103_000), single2026)).toBe(21);
    expect(computeForm2441RatePercent(d(103_000) + 1, single2026)).toBe(20);

    const mfj2026 = taxParamsFor(2026, "mfj").federal.form2441.mfj;
    expect(computeForm2441RatePercent(d(15_000), mfj2026)).toBe(50);
    expect(computeForm2441RatePercent(d(150_000), mfj2026)).toBe(35);
    expect(computeForm2441RatePercent(d(150_000) + 1, mfj2026)).toBe(34);
    expect(computeForm2441RatePercent(d(206_000), mfj2026)).toBe(21);
    expect(computeForm2441RatePercent(d(206_000) + 1, mfj2026)).toBe(20);

    runProperty({
      name: "form2441-rate-monotonic-in-agi",
      runs: 100,
      baseSeed: 0x2441_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        agi1: rng.cents(0, 300_000),
        agiDelta: rng.cents(0, 200_000),
      }),
      check: (c) => {
        const cfg = taxParamsFor(c.taxYear, c.filingStatus).federal.form2441[c.filingStatus];
        const r1 = computeForm2441RatePercent(c.agi1, cfg);
        const r2 = computeForm2441RatePercent(c.agi1 + c.agiDelta, cfg);
        expect(r2).toBeLessThanOrEqual(r1);
        expect(r2).toBeGreaterThanOrEqual(20);
        expect(r1).toBeLessThanOrEqual(c.taxYear === 2026 ? 50 : 35);
      },
    });
  });

  it("enforces Form 2441 earned-income caps, employer benefits offset, MFS rules, and nonrefundability", () => {
    runProperty({
      name: "form2441-invariants-and-bounds",
      runs: 100,
      baseSeed: 0x2441_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        primaryWagesCents: rng.cents(0, 180_000),
        spouseWagesCents: rng.cents(0, 180_000),
        careExpensesCents: rng.cents(0, 12_000),
        qualifyingPersons: rng.int(0, 4),
        employerBenefitsCents: rng.bool(0.5) ? rng.cents(0, 9_000) : 0,
        mfsException: rng.bool(0.3),
        spouseStudentMonths: rng.bool(0.3) ? rng.int(1, 12) : 0,
      }),
      check: (c) => {
        const w2s: W2[] = [makeWageW2("w-p", "primary", c.primaryWagesCents, c.employerBenefitsCents)];
        if (c.filingStatus === "mfj") {
          w2s.push(makeWageW2("w-s", "spouse", c.spouseWagesCents));
        }
        const res = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          state: "none",
          w2s,
          dependentCareExpensesCents: c.careExpensesCents,
          dependentCareQualifyingPersons: c.qualifyingPersons,
          dependentCareMfsException: c.mfsException,
          dependentCareSpouseStudentOrDisabledMonths: c.spouseStudentMonths,
        });
        expect(res.invariants).toEqual([]);
        const credit = res.federal.childAndDependentCareCreditCents;
        const taxAfterFtc = Math.max(0, res.federal.incomeTaxCents - res.federal.foreignTaxCreditCents);
        expect(credit).toBeGreaterThanOrEqual(0);
        expect(credit).toBeLessThanOrEqual(taxAfterFtc);

        if (c.careExpensesCents === 0 && c.employerBenefitsCents === 0) {
          expect(res.federal.form2441).toBeUndefined();
          expect(credit).toBe(0);
          return;
        }
        const f2441 = res.federal.form2441!;
        expect(f2441.eligibleExpensesCents).toBeLessThanOrEqual(f2441.earnedIncomeLimitCents);
        expect(f2441.eligibleExpensesCents).toBeLessThanOrEqual(f2441.reducedDollarLimitCents);
        expect(f2441.eligibleExpensesCents).toBeLessThanOrEqual(c.careExpensesCents);

        const maxExcl =
          c.taxYear === 2026 ? (c.filingStatus === "mfs" ? d(3_750) : d(7_500)) : c.filingStatus === "mfs" ? d(2_500) : d(5_000);
        expect(f2441.excludedEmployerBenefitsCents).toBeLessThanOrEqual(maxExcl);

        if (c.filingStatus === "mfs" && !c.mfsException) {
          expect(credit).toBe(0);
          expect(f2441.mfsIneligible).toBe(true);
        }
        if (c.qualifyingPersons === 0) {
          expect(credit).toBe(0);
          expect(f2441.dollarLimitCents).toBe(0);
        }
      },
    });
  });

  it("applies deemed earned income for a full-time student spouse on MFJ and respects Form 2441 credit ordering", () => {
    const noStudent = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w-p", "primary", d(100_000))],
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 2,
    });
    expect(noStudent.federal.childAndDependentCareCreditCents).toBe(0);

    const withStudent = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w-p", "primary", d(100_000))],
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 2,
      dependentCareSpouseStudentOrDisabledMonths: 10,
    });
    expect(withStudent.federal.form2441?.spouseEarnedIncomeCents).toBe(d(5_000));
    expect(withStudent.federal.form2441?.eligibleExpensesCents).toBe(d(5_000));
    expect(withStudent.federal.form2441?.applicableRatePercent).toBe(20);
    expect(withStudent.federal.childAndDependentCareCreditCents).toBe(d(1_000));
    expect(withStudent.federal.totalTaxCents).toBe(noStudent.federal.totalTaxCents - d(1_000));
  });

  it("emits Schedule 1-A and Form 2441 lines on the transfer sheet only when active", () => {
    const plain = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "none", w2s: [makeWageW2("w1", "primary", d(80_000))] });
    const plainSheet = buildFilingTransferSheet(plain);
    expect(plainSheet.some((l) => l.form === "Schedule 1-A" || l.form === "Form 2441")).toBe(false);

    const active = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      w2s: [makeWageW2("w-p", "primary", d(90_000), d(2_000)), makeWageW2("w-s", "spouse", d(50_000))],
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 2,
      obbbDeductions: {
        qualifiedTipsCents: d(10_000),
        qualifiedOvertimeCents: d(5_000),
        primaryAge65OrOlder: true,
        qualifiedAutoLoanInterestCents: d(3_000),
        nonItemizerCharitableCashCents: d(1_500),
      },
    });
    const activeSheet = buildFilingTransferSheet(active);
    expect(activeSheet.some((l) => l.form === "Form 1040" && l.line === "13a (Sch 1-A)")).toBe(true);
    expect(activeSheet.some((l) => l.form === "Form 1040" && l.line === "12f")).toBe(true);
    expect(activeSheet.some((l) => l.form === "Schedule 1-A" && l.line === "Part II")).toBe(true);
    expect(activeSheet.some((l) => l.form === "Schedule 1-A" && l.line === "Part III")).toBe(true);
    expect(activeSheet.some((l) => l.form === "Schedule 1-A" && l.line === "Part IV")).toBe(true);
    expect(activeSheet.some((l) => l.form === "Schedule 1-A" && l.line === "Part V")).toBe(true);
    expect(activeSheet.some((l) => l.form === "Schedule 1-A" && l.line === "Charitable")).toBe(false);
    expect(activeSheet.some((l) => l.form === "Form 2441" && l.line === "11 (Sch 3 L2)")).toBe(true);
    expect(activeSheet.some((l) => l.form === "Form 2441" && l.line === "25")).toBe(true);
    expect(active.federal.form2441?.excludedEmployerBenefitsCents).toBe(d(2_000));
    expect(active.federal.form2441?.reducedDollarLimitCents).toBe(d(4_000));
    expect(active.federal.form2441?.applicableRatePercent).toBe(35);
    expect(active.federal.childAndDependentCareCreditCents).toBe(d(1_400));
  });
});
