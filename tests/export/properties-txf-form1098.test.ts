import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;

interface ParsedTxfRecord {
  raw: string;
  code: number;
  amountTexts: string[];
  amounts: number[];
}

function parseTxfRecords(txf: string): ParsedTxfRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const records: ParsedTxfRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let code = 0;
    const amountTexts: string[] = [];
    const amounts: number[] = [];
    for (const line of trimmed.split("\r\n")) {
      if (line.startsWith("N")) code = Number(line.slice(1));
      else if (line.startsWith("$")) {
        const text = line.slice(1);
        amountTexts.push(text);
        const neg = text.startsWith("-");
        const clean = neg ? text.slice(1) : text;
        const [whole = "0", frac = "00"] = clean.split(".");
        const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
        amounts.push(neg ? -cents : cents);
      }
    }
    records.push({ raw: trimmed, code, amountTexts, amounts });
  }
  return records;
}

function sumCodeCents(records: readonly ParsedTxfRecord[], code: number): number {
  return records.filter((r) => r.code === code).reduce((sum, r) => sum + (r.amounts[0] ?? 0), 0);
}

function oracleFormatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function oracleDebtLimitCents(filingStatus: (typeof FILING_STATUSES)[number]): number {
  return filingStatus === "mfs" ? 37_500_000 : 75_000_000;
}

function dropRecord(txf: string, targetRaw: string): string {
  const withTrailing = `${targetRaw}\r\n^\r\n`;
  if (txf.includes(withTrailing)) {
    const next = txf.replace(withTrailing, "");
    expect(next).not.toBe(txf);
    return next;
  }
  const atEnd = `\r\n${targetRaw}\r\n^`;
  const next = txf.replace(atEnd, "");
  expect(next).not.toBe(txf);
  return next;
}

function understateNegativeRecord(txf: string, record: ParsedTxfRecord): string {
  const current = record.amounts[0] ?? 0;
  const currentText = record.amountTexts[0] ?? "0.00";
  const understated = current + 100;
  const mutated = record.raw.replace(`$${currentText}`, `$${oracleFormatCents(understated)}`);
  const next = txf.replace(record.raw, mutated);
  expect(next).not.toBe(txf);
  return next;
}

function expectReconcileErrorCode(fn: () => void, expectedCode: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ExportReconciliationError);
  if (caught instanceof ExportReconciliationError) {
    expect(caught.issues.some((issue) => issue.code === expectedCode)).toBe(true);
  }
}

interface Form1098Spec {
  id: string;
  lender: string;
  box1MortgageInterestCents: number;
  box2OutstandingPrincipalCents?: number;
  box5MortgageInsurancePremiumsCents?: number;
  box6PointsPaidCents: number;
  box10PropertyTaxesCents: number;
}

function makeForm1098List(rng: SeededRng, count: number): Form1098Spec[] {
  const list: Form1098Spec[] = [];
  for (let i = 0; i < count; i += 1) {
    const hasBox1 = rng.bool(0.8);
    const hasBox6 = rng.bool(0.5);
    const hasBox10 = rng.bool(0.75);
    const hasBox2 = rng.bool(0.6);
    const hasBox5 = rng.bool(0.4);
    list.push({
      id: `f1098-${i + 1}`,
      lender: `Lender ${i + 1}`,
      box1MortgageInterestCents: hasBox1 ? rng.cents(100, 25_000) : 0,
      ...(hasBox2 ? { box2OutstandingPrincipalCents: rng.cents(50_000, 500_000) } : {}),
      ...(hasBox5 ? { box5MortgageInsurancePremiumsCents: rng.cents(100, 3_000) } : {}),
      box6PointsPaidCents: hasBox6 ? rng.cents(100, 4_000) : 0,
      box10PropertyTaxesCents: hasBox10 ? rng.cents(100, 12_000) : 0,
    });
  }
  return list;
}

describe("TXF Form 1098 form-collection expansion properties", () => {
  it("emits N283 and N276, reconciles strictly, and reports Schedule A coverage for the $18k/$2k/$6k Form 1098 scenario", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 18_000_000, box2FedWithheldCents: 2_500_000 }],
      form1098s: [
        {
          id: "f1098-1",
          lender: "First Home Mortgage",
          box1MortgageInterestCents: 1_800_000,
          box2OutstandingPrincipalCents: 45_000_000,
          box6PointsPaidCents: 200_000,
          box10PropertyTaxesCents: 600_000,
        },
      ],
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const txf = exportTxf(parsed, result);
    const records = parseTxfRecords(txf);

    const n283 = records.find((r) => r.code === 283);
    const n276 = records.find((r) => r.code === 276);
    expect(n283?.amountTexts).toEqual(["-20000.00"]);
    expect(n276?.amountTexts).toEqual(["-6000.00"]);
    if (!n283 || !n276) throw new Error("Expected N283 and N276 records");

    expect(() => reconcileTxfExport(draft, result, txf)).not.toThrow();
    expectReconcileErrorCode(() => reconcileTxfExport(draft, result, dropRecord(txf, n283.raw)), "schedule_a_mortgage_mismatch");
    expectReconcileErrorCode(() => reconcileTxfExport(draft, result, understateNegativeRecord(txf, n283)), "schedule_a_mortgage_mismatch");
    expectReconcileErrorCode(() => reconcileTxfExport(draft, result, dropRecord(txf, n276.raw)), "schedule_a_real_estate_mismatch");
    expectReconcileErrorCode(
      () => reconcileTxfExport(draft, result, understateNegativeRecord(txf, n276)),
      "schedule_a_real_estate_mismatch",
    );

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.categories).toContain("schedule_a");
    expect(coverage.formLabels).toContain("Schedule A");
    expect(coverage.coveredFormStepKeys).toContain("schedule-a");
    expect(coverage.manualEntryNotices.filter((n) => n.includes("Form 1098"))).toEqual([]);

    const plan = buildFilingPlan(draft, result);
    const txfOption = plan.options.find((opt) => opt.id === "txf");
    expect(txfOption?.cons.filter((n) => n.includes("Form 1098"))).toEqual([]);
  });

  it("folds form1098s into N283/N276 with exact reconciliation and coverage parity across years and statuses", () => {
    runProperty({
      name: "txf-form1098-fold-parity",
      runs: 60,
      baseSeed: 20261098,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const form1098s = makeForm1098List(rng, rng.int(1, 3));
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: rng.cents(60_000, 250_000),
              box2FedWithheldCents: rng.cents(5_000, 30_000),
            },
          ],
          form1098s,
        };
        return { draft, form1098s };
      },
      check: ({ draft, form1098s }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        const records = parseTxfRecords(txf);

        const expectedInterestAndPoints = form1098s.reduce((sum, f) => sum + f.box1MortgageInterestCents + f.box6PointsPaidCents, 0);
        const expectedPropertyTax = form1098s.reduce((sum, f) => sum + f.box10PropertyTaxesCents, 0);

        expect(sumCodeCents(records, 283)).toBe(expectedInterestAndPoints > 0 ? -expectedInterestAndPoints : 0);
        expect(sumCodeCents(records, 276)).toBe(expectedPropertyTax > 0 ? -expectedPropertyTax : 0);
        expect(() => reconcileTxfExport(draft, result, txf)).not.toThrow();

        const n283 = records.find((r) => r.code === 283);
        if (n283) {
          expectReconcileErrorCode(() => reconcileTxfExport(draft, result, dropRecord(txf, n283.raw)), "schedule_a_mortgage_mismatch");
        }
        const n276 = records.find((r) => r.code === 276);
        if (n276) {
          expectReconcileErrorCode(() => reconcileTxfExport(draft, result, dropRecord(txf, n276.raw)), "schedule_a_real_estate_mismatch");
        }

        const coverage = describeTxfCoverage(draft, result);
        const expectScheduleA = expectedInterestAndPoints > 0 || expectedPropertyTax > 0;
        const expectedPmi = form1098s.reduce((sum, f) => sum + (f.box5MortgageInsurancePremiumsCents ?? 0), 0);
        const expectedPrincipal = form1098s.reduce((sum, f) => sum + (f.box2OutstandingPrincipalCents ?? 0), 0);
        const hasUncovered1098 =
          expectedPmi > 0 ||
          expectedPrincipal > oracleDebtLimitCents(draft.filingStatus ?? "mfj") ||
          (result.federal.scheduleA?.mortgageInterestDisallowedCents ?? 0) >
            (result.federal.scheduleA?.mortgageInterestCreditReductionCents ?? 0);
        expect(coverage.categories.includes("schedule_a")).toBe(expectScheduleA);
        expect(coverage.coveredFormStepKeys.includes("schedule-a")).toBe(expectScheduleA && !hasUncovered1098);
      },
    });
  });

  it("preserves foldForm1098s precedence without double-counting when explicit scheduleA or itemizedDeductionsCents exist", () => {
    runProperty({
      name: "txf-form1098-precedence",
      runs: 60,
      baseSeed: 20261099,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const form1098s = makeForm1098List(rng, rng.int(1, 2));
        const useLumpSum = rng.bool(0.4);
        const lumpSumCents = useLumpSum ? rng.cents(15_000, 40_000) : 0;
        const explicitMortgage = !useLumpSum && rng.bool(0.6) ? rng.cents(1_000, 30_000) : 0;
        const explicitPropertyTax = !useLumpSum && rng.bool(0.6) ? rng.cents(1_000, 15_000) : 0;
        const explicitCharity = !useLumpSum && rng.bool(0.5) ? rng.cents(500, 5_000) : 0;
        return { taxYear, filingStatus, form1098s, useLumpSum, lumpSumCents, explicitMortgage, explicitPropertyTax, explicitCharity };
      },
      check: ({ taxYear, filingStatus, form1098s, useLumpSum, lumpSumCents, explicitMortgage, explicitPropertyTax, explicitCharity }) => {
        const foldedInterest = form1098s.reduce((sum, f) => sum + f.box1MortgageInterestCents + f.box6PointsPaidCents, 0);
        const foldedPropertyTax = form1098s.reduce((sum, f) => sum + f.box10PropertyTaxesCents, 0);

        if (useLumpSum) {
          const draft: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_000_000 }],
            itemizedDeductionsCents: lumpSumCents,
            form1098s,
          };
          const parsed = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(draft);
          const txf = exportTxf(parsed, result);
          const records = parseTxfRecords(txf);

          expect(sumCodeCents(records, 283)).toBe(0);
          expect(sumCodeCents(records, 276)).toBe(0);
          expect(() => reconcileTxfExport(draft, result, txf)).not.toThrow();

          const coverage = describeTxfCoverage(draft, result);
          expect(coverage.categories.includes("schedule_a")).toBe(false);
          expect(coverage.coveredFormStepKeys.includes("schedule-a")).toBe(false);
          return;
        }

        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_000_000 }],
          scheduleA: {
            mortgageInterestCents: explicitMortgage,
            realEstateTaxesCents: explicitPropertyTax,
            charitableCashCents: explicitCharity,
          },
          form1098s,
        };
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        const records = parseTxfRecords(txf);

        const expectedMortgage = explicitMortgage > 0 ? explicitMortgage : foldedInterest;
        const expectedPropertyTax = explicitPropertyTax > 0 ? explicitPropertyTax : foldedPropertyTax;

        expect(sumCodeCents(records, 283)).toBe(expectedMortgage > 0 ? -expectedMortgage : 0);
        expect(sumCodeCents(records, 276)).toBe(expectedPropertyTax > 0 ? -expectedPropertyTax : 0);
        expect(sumCodeCents(records, 280)).toBe(explicitCharity > 0 ? -explicitCharity : 0);
        expect(() => reconcileTxfExport(draft, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        const expectScheduleA = expectedMortgage > 0 || expectedPropertyTax > 0 || explicitCharity > 0;
        const expectedPmi = form1098s.reduce((sum, f) => sum + (f.box5MortgageInsurancePremiumsCents ?? 0), 0);
        const expectedPrincipal = form1098s.reduce((sum, f) => sum + (f.box2OutstandingPrincipalCents ?? 0), 0);
        const hasUncovered1098 =
          expectedPmi > 0 ||
          expectedPrincipal > oracleDebtLimitCents(filingStatus) ||
          (result.federal.scheduleA?.mortgageInterestDisallowedCents ?? 0) >
            (result.federal.scheduleA?.mortgageInterestCreditReductionCents ?? 0);
        expect(coverage.categories.includes("schedule_a")).toBe(expectScheduleA);
        expect(coverage.coveredFormStepKeys.includes("schedule-a")).toBe(expectScheduleA && !hasUncovered1098);
      },
    });
  });

  it("emits a Form 1098 manualEntryNotices item iff Box 5 PMI is non-zero or Box 2 principal exceeds the debt limit", () => {
    runProperty({
      name: "txf-form1098-manual-entry-notice",
      runs: 60,
      baseSeed: 20261100,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const limit = oracleDebtLimitCents(filingStatus);
        const triggerPmi = rng.bool(0.5);
        const triggerPrincipal = rng.bool(0.5);
        const box5PmiCents = triggerPmi ? rng.cents(100, 4_000) : 0;
        const box2PrincipalCents = triggerPrincipal ? limit + rng.cents(1, 300_000) : rng.cents(0, Math.floor(limit / 100));
        return { taxYear, filingStatus, triggerPmi, triggerPrincipal, box5PmiCents, box2PrincipalCents };
      },
      check: ({ taxYear, filingStatus, triggerPmi, triggerPrincipal, box5PmiCents, box2PrincipalCents }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 20_000_000, box2FedWithheldCents: 3_000_000 }],
          form1098s: [
            {
              id: "f1098-1",
              lender: "Home Lender",
              box1MortgageInterestCents: 1_500_000,
              box2OutstandingPrincipalCents: box2PrincipalCents,
              box5MortgageInsurancePremiumsCents: box5PmiCents,
              box6PointsPaidCents: 0,
              box10PropertyTaxesCents: 400_000,
            },
          ],
        };

        const result = calculateReturn(draft);
        const coverage = describeTxfCoverage(draft, result);
        const notices = coverage.manualEntryNotices.filter((n) => n.includes("Form 1098"));
        const shouldNotice = triggerPmi || triggerPrincipal;

        expect(notices.length).toBe(shouldNotice ? 1 : 0);
        if (shouldNotice) {
          const notice = notices[0] ?? "";
          expect(notice).toContain("N283");
          expect(notice.includes("Box 5 mortgage insurance premiums")).toBe(triggerPmi);
          expect(notice.includes("Form 1098 Box 2 outstanding principal")).toBe(triggerPrincipal);
        }
      },
    });
  });

  it("handles incomplete draft Form 1098 missing Box 10 without throwing in describeTxfCoverage", () => {
    const makeIncompleteDraft = (overrides: Record<string, unknown>): TaxReturnInputDraft =>
      ({
        taxYear: 2025,
        filingStatus: "mfj",
        w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 18_000_000, box2FedWithheldCents: 2_500_000 }],
        form1098s: [
          { id: "f1098-draft", lender: "Draft Lender", box1MortgageInterestCents: 1_800_000, box6PointsPaidCents: 0, ...overrides },
        ],
      }) as unknown as TaxReturnInputDraft;

    const withInterest = makeIncompleteDraft({});
    expect(TaxReturnInputSchema.safeParse(withInterest).success).toBe(false);
    const coverage = describeTxfCoverage(withInterest);
    expect(coverage.hasRecords).toBe(true);
    expect(coverage.categories).toContain("schedule_a");
    expect(coverage.coveredFormStepKeys).toContain("schedule-a");
    expect(coverage.manualEntryNotices.filter((n) => n.includes("Form 1098"))).toEqual([]);

    const withoutAmounts = makeIncompleteDraft({ box1MortgageInterestCents: 0 });
    expect(describeTxfCoverage(withoutAmounts).categories.includes("schedule_a")).toBe(false);

    const withLumpSum = { ...withInterest, itemizedDeductionsCents: 3_000_000 } as TaxReturnInputDraft;
    expect(describeTxfCoverage(withLumpSum).categories.includes("schedule_a")).toBe(false);

    const withHighPrincipalAndPmi = makeIncompleteDraft({
      box2OutstandingPrincipalCents: 80_000_000,
      box5MortgageInsurancePremiumsCents: 150_000,
    });
    const notices = describeTxfCoverage(withHighPrincipalAndPmi).manualEntryNotices.filter((n) => n.includes("Form 1098"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Box 5 mortgage insurance premiums");
    expect(notices[0]).toContain("Form 1098 Box 2 outstanding principal");
  });

  it("emits a debt-limit notice for combined balances over the limit while honoring explicit refinance average balance", () => {
    const twoSeparateMortgagesDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 3_000_000 }],
      form1098s: [
        {
          id: "f1098-home1",
          lender: "Primary Lender",
          box1MortgageInterestCents: 2_500_000,
          box2OutstandingPrincipalCents: 50_000_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 400_000,
        },
        {
          id: "f1098-home2",
          lender: "Second Home Lender",
          box1MortgageInterestCents: 2_500_000,
          box2OutstandingPrincipalCents: 50_000_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 400_000,
        },
      ],
    };
    const combinedResult = calculateReturn(twoSeparateMortgagesDraft);
    expect(combinedResult.federal.scheduleA?.mortgageInterestDisallowedCents ?? 0).toBeGreaterThan(0);
    const combinedNotices = describeTxfCoverage(twoSeparateMortgagesDraft, combinedResult).manualEntryNotices.filter((n) =>
      n.includes("Form 1098"),
    );
    expect(combinedNotices).toHaveLength(1);
    expect(combinedNotices[0]).toContain("$1,000,000.00");
    expect(combinedNotices[0]).toContain("multiple Forms 1098");

    const refinanceDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 3_000_000 }],
      scheduleA: { mortgageAverageBalanceCents: 40_000_000 },
      form1098s: [
        {
          id: "f1098-old",
          lender: "Original Lender",
          box1MortgageInterestCents: 1_200_000,
          box2OutstandingPrincipalCents: 40_000_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 300_000,
        },
        {
          id: "f1098-new",
          lender: "Refinance Lender",
          box1MortgageInterestCents: 1_100_000,
          box2OutstandingPrincipalCents: 40_000_000,
          box6PointsPaidCents: 100_000,
          box10PropertyTaxesCents: 300_000,
        },
      ],
    };
    const refinanceResult = calculateReturn(refinanceDraft);
    expect(refinanceResult.federal.scheduleA?.mortgageInterestDisallowedCents ?? 0).toBe(0);
    const refinanceCoverage = describeTxfCoverage(refinanceDraft, refinanceResult);
    expect(refinanceCoverage.manualEntryNotices.filter((n) => n.includes("Form 1098"))).toEqual([]);
    const refinancePlan = buildFilingPlan(refinanceDraft, refinanceResult);
    expect(refinancePlan.options.find((opt) => opt.id === "txf")?.cons.filter((n) => n.includes("Form 1098"))).toEqual([]);

    runProperty({
      name: "txf-form1098-combined-vs-explicit-balance",
      runs: 60,
      baseSeed: 20261101,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const limit = oracleDebtLimitCents(filingStatus);
        const count = rng.int(2, 3);
        const halfLimit = Math.floor(limit / 2);
        const principals = Array.from({ length: count }, () => rng.cents(Math.floor(halfLimit / 100), Math.floor(limit / 100)));
        const sumPrincipal = principals.reduce((sum, p) => sum + p, 0);
        const hasExplicit = rng.bool(0.5);
        const explicitOver = hasExplicit && rng.bool(0.5);
        const explicitBalanceCents = explicitOver ? limit + rng.cents(1, 250_000) : rng.cents(100_000, Math.floor(limit / 100));
        return { taxYear, filingStatus, limit, principals, sumPrincipal, hasExplicit, explicitBalanceCents };
      },
      check: ({ taxYear, filingStatus, limit, principals, sumPrincipal, hasExplicit, explicitBalanceCents }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 20_000_000, box2FedWithheldCents: 3_000_000 }],
          ...(hasExplicit ? { scheduleA: { mortgageAverageBalanceCents: explicitBalanceCents } } : {}),
          form1098s: principals.map((box2OutstandingPrincipalCents, idx) => ({
            id: `f1098-${idx + 1}`,
            lender: `Lender ${idx + 1}`,
            box1MortgageInterestCents: 800_000,
            box2OutstandingPrincipalCents,
            box6PointsPaidCents: 0,
            box10PropertyTaxesCents: 200_000,
          })),
        };
        const result = calculateReturn(draft);
        const shouldNotice = (hasExplicit ? explicitBalanceCents : sumPrincipal) > limit;
        const notices = describeTxfCoverage(draft, result).manualEntryNotices.filter((n) => n.includes("Form 1098"));
        expect(notices.length).toBe(shouldNotice ? 1 : 0);
        if (shouldNotice) {
          expect(notices[0]).toContain(hasExplicit ? "Schedule A average mortgage balance" : "Form 1098 Box 2 outstanding principal");
          expect(notices[0]?.includes("multiple Forms 1098")).toBe(!hasExplicit);
        }
      },
    });
  });

  it("labels debt-limit notices with the Schedule A average balance or debt cap instead of misattributing Box 2", () => {
    const explicitScheduleADraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 3_000_000 }],
      scheduleA: { mortgageAverageBalanceCents: 100_000_000 },
      form1098s: [
        {
          id: "f1098-1",
          lender: "Home Lender",
          box1MortgageInterestCents: 2_500_000,
          box2OutstandingPrincipalCents: 50_000_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 400_000,
        },
      ],
    };
    const explicitResult = calculateReturn(explicitScheduleADraft);
    const explicitNotice = describeTxfCoverage(explicitScheduleADraft, explicitResult).manualEntryNotices.find((n) =>
      n.includes("Form 1098"),
    );
    expect(explicitNotice).toContain("Schedule A average mortgage balance");
    expect(explicitNotice).toContain("$1,000,000.00");
    expect(explicitNotice).not.toContain("Form 1098 Box 2 outstanding principal");
    expect(explicitNotice).not.toContain("$500,000.00");

    const blankBox2Draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 3_000_000 }],
      scheduleA: { mortgageAverageBalanceCents: 90_000_000 },
      form1098s: [
        {
          id: "f1098-blank-box2",
          lender: "Home Lender",
          box1MortgageInterestCents: 2_500_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 400_000,
        },
      ],
    };
    const blankBox2Result = calculateReturn(blankBox2Draft);
    const blankBox2Notice = describeTxfCoverage(blankBox2Draft, blankBox2Result).manualEntryNotices.find((n) => n.includes("Form 1098"));
    expect(blankBox2Notice).toContain("Schedule A average mortgage balance");
    expect(blankBox2Notice).toContain("$900,000.00");
    expect(blankBox2Notice).not.toContain("Box 2 outstanding principal");

    const secondHomeDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 3_000_000 }],
      scheduleA: {
        secondHomeBoatOrRv: {
          interestCents: 2_500_000,
          averageBalanceCents: 50_000_000,
          hasSleepingSpace: true,
          hasCookingFacilities: true,
          hasToiletFacilities: true,
          rentedDuringYear: false,
          personalUseDays: 0,
          rentalDays: 0,
        },
      },
      form1098s: [
        {
          id: "f1098-primary",
          lender: "Primary Lender",
          box1MortgageInterestCents: 2_000_000,
          box2OutstandingPrincipalCents: 50_000_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 400_000,
        },
      ],
    };
    const secondHomeResult = calculateReturn(secondHomeDraft);
    expect(secondHomeResult.federal.scheduleA?.mortgageInterestDisallowedCents ?? 0).toBeGreaterThan(0);
    const secondHomeNotice = describeTxfCoverage(secondHomeDraft, secondHomeResult).manualEntryNotices.find((n) => n.includes("Form 1098"));
    expect(secondHomeNotice).toContain("mortgage debt cap");
    expect(secondHomeNotice).not.toContain("above the $750,000.00 debt limit");
  });
});
