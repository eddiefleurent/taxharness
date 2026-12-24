import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { anonymizeDisputeKeys, diffNativePages } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { assembleEducationHealth } from "../../src/pipeline/native-pdf/native-education-health.js";
import { reconcileNativePdfDocuments } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeForm8863 } from "../../src/tax/form-8863-merge.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runProperty } from "../helpers/property-harness.js";

type Row = Record<string, unknown>;

function pageFor(wire: Row) {
  const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...wire });
  return normalizePageToCents(parsed).page;
}

function reconcile(pages: Row[], filingStatus: FilingStatus = "single") {
  const results = pages.map(
    (wire) =>
      ({
        nativePage: pageFor(wire),
        importWarnings: [],
        unsupportedForms: [],
        pagesNeedingReview: 0,
        audit: { needsHumanReview: false, outcome: "unresolved" },
      }) as unknown as PageStageResult,
  );
  const work = pages.map((_, index) => ({ filename: "x.pdf", documentIndex: index, pageIndex: 0, page: "", isPdf: true }));
  reconcileNativePdfDocuments(work, results, undefined, filingStatus);
  const assembly = assembleEducationHealth(
    results.flatMap((result) => (result.educationHealth ? [result.educationHealth] : [])),
    filingStatus,
  );
  return { results, assembly };
}

const dollars = (cents: number) => (cents / 100).toFixed(2);

const tuition = (extra: Row = {}): Row => ({
  form1098Ts: [
    {
      payerOrEmployerName: "State University",
      recipientName: "Alex Student",
      box1PaymentsReceived: "6000.00",
      box5ScholarshipsGrants: "2000.00",
      box8AtLeastHalfTime: true,
      box9GraduateStudent: false,
      ...extra,
    },
  ],
});

function withWages(wagesCents: number, patch: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...patch,
  };
}

const aotcOracle = (expensesCents: number): number =>
  Math.min(expensesCents, 200_000) + Math.round(Math.min(Math.max(expensesCents - 200_000, 0), 200_000) / 4);

const educationCreditCents = (input: TaxReturnInputDraft): number => {
  const federal = calculateReturn(input).federal;
  return federal.educationNonrefundableCreditCents + federal.educationRefundableCreditCents;
};

describe("Form 1098-T native extraction into Form 8863", () => {
  it("maps a native 1098-T to a Form 8863 student instead of an unsupported form", () => {
    const { results, assembly } = reconcile([tuition()]);
    expect(results[0]!.unsupportedForms).not.toContain("1098-T");
    expect(results[0]!.audit.recordsExtracted).toBe(1);
    expect(assembly.form8863?.students).toEqual([
      {
        id: "1098t-0",
        creditType: "aotc",
        qualifiedExpensesCents: 400_000,
        meetsAotcEligibility: true,
        details: { name: "Alex Student", institution: "State University", received1098T: true, halfTime: true },
      },
    ]);
    expect(assembly.warnings.some((w) => w.message.includes("out-of-pocket") && w.message.includes("Lifetime Learning"))).toBe(true);
  });

  it("selects the Lifetime Learning credit for graduate or less-than-half-time students", () => {
    for (const extra of [{ box9GraduateStudent: true }, { box8AtLeastHalfTime: false }]) {
      const [student] = reconcile([tuition(extra)]).assembly.form8863!.students;
      expect(student).toMatchObject({ creditType: "llc", meetsAotcEligibility: false });
    }
  });

  it("flags prior-year adjustments and leaves prior-year Box 7 unpopulated from current-year Box 7", () => {
    const { assembly } = reconcile([tuition({ box4PriorYearAdjustments: "100.00", box7NextYearAcademicPeriod: true })]);
    expect(assembly.form8863!.students[0]!.details?.prior1098TBox7).toBeUndefined();
    expect(assembly.warnings.some((w) => w.message.includes("prior-year adjustments"))).toBe(true);
  });

  it("collapses a re-uploaded 1098-T and keeps distinct students", () => {
    const twice = reconcile([tuition(), tuition()]);
    expect(twice.assembly.form8863!.students).toHaveLength(1);
    expect(twice.assembly.duplicatesDropped).toBe(1);
    const other = reconcile([tuition(), tuition({ recipientName: "Sam Student" })]);
    expect(other.assembly.form8863!.students.map((s) => s.id)).toEqual(["1098t-0", "1098t-1"]);
    expect(other.assembly.duplicatesDropped).toBe(0);
  });

  it("feeds net integer-cent expenses to calculateReturn matching the AOTC schedule", () => {
    runProperty({
      name: "1098-T box1 minus box5 drives the AOTC credit",
      runs: 60,
      baseSeed: 98_001,
      generate: (rng) => ({ box1: rng.int(0, 900_000), box5: rng.int(0, 900_000) }),
      check: ({ box1, box5 }) => {
        const wire = tuition({ box1PaymentsReceived: dollars(box1), box5ScholarshipsGrants: dollars(box5) });
        const { assembly } = reconcile([wire]);
        const input = withWages(5_000_000, { form8863: assembly.form8863 ?? { students: [] } });
        const expected = assembly.form8863 ? aotcOracle(Math.max(0, box1 - box5)) : 0;
        expect(educationCreditCents(input)).toBe(expected);
        expect(assembly.form8863?.students[0]?.qualifiedExpensesCents ?? 0).toBe(Math.max(0, box1 - box5));
      },
    });
  });

  it("does not double the credit when the same 1098-T is uploaded twice", () => {
    const once = reconcile([tuition()]).assembly.form8863!;
    const twice = reconcile([tuition(), tuition()]).assembly.form8863!;
    expect(educationCreditCents(withWages(5_000_000, { form8863: twice }))).toBe(
      educationCreditCents(withWages(5_000_000, { form8863: once })),
    );
    expect(educationCreditCents(withWages(5_000_000, { form8863: once }))).toBe(aotcOracle(400_000));
  });
});

const month = (n: number, premium: number, slcsp: number, aptc: number): Row => ({
  month: n,
  enrollmentPremium: dollars(premium),
  slcsp: dollars(slcsp),
  aptc: dollars(aptc),
});

const marketplace = (extra: Row = {}): Row => ({
  form1095As: [
    {
      payerOrEmployerName: "Health Insurance Marketplace",
      marketplaceIdentifier: "MKT-1",
      policyNumber: "POL-1",
      months: [month(1, 50_000, 60_000, 40_000), month(2, 50_000, 60_000, 40_000), month(3, 55_000, 61_000, 41_000)],
      ...extra,
    },
  ],
});

describe("Form 1095-A native extraction into Form 8962", () => {
  it("parses a Part III page and normalizes every column to integer cents", () => {
    const page = pageFor(marketplace({ annualEnrollmentPremium: "1,550.00", annualSlcsp: "1,810.00", annualAptc: "1,210.00" }));
    expect(page.form1095As?.[0]?.months?.[2]).toEqual({ month: 3, enrollmentPremiumCents: 55_000, slcspCents: 61_000, aptcCents: 41_000 });
    expect(page.form1095As?.[0]).toMatchObject({
      annualEnrollmentPremiumCents: 155_000,
      annualSlcspCents: 181_000,
      annualAptcCents: 121_000,
    });
  });

  it("maps monthly rows onto 12 calendar slots, sums overlapping policies with SLCSP warning, and preserves partial-year months", () => {
    const second = marketplace({ marketplaceIdentifier: "MKT-2", policyNumber: "POL-2", months: [month(1, 10_000, 12_000, 5_000)] });
    const { results, assembly } = reconcile([marketplace(), second], "mfj");
    expect(results.map((r) => r.audit.recordsExtracted)).toEqual([1, 1]);
    expect(assembly.form8962).toMatchObject({ familySize: 2, region: "contiguous" });
    expect(assembly.form8962!.months).toHaveLength(12);
    expect(assembly.form8962!.months!.slice(0, 4)).toEqual([
      { enrollmentPremiumsCents: 60_000, slcspCents: 60_000, aptcCents: 45_000 },
      { enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 40_000 },
      { enrollmentPremiumsCents: 55_000, slcspCents: 61_000, aptcCents: 41_000 },
      { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
    ]);
    expect(assembly.warnings.some((w) => w.message.includes("Family size was set to 2"))).toBe(true);
    expect(assembly.warnings.some((w) => w.message.includes("Column B (SLCSP)"))).toBe(true);

    const secondHalf = reconcile([marketplace({ months: [month(7, 45_000, 52_000, 30_000), month(12, 48_000, 55_000, 32_000)] })]).assembly;
    expect(secondHalf.form8962!.months).toHaveLength(12);
    expect(secondHalf.form8962!.months!.slice(0, 6)).toEqual(
      Array.from({ length: 6 }, () => ({ enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 })),
    );
    expect(secondHalf.form8962!.months![6]).toEqual({ enrollmentPremiumsCents: 45_000, slcspCents: 52_000, aptcCents: 30_000 });
    expect(secondHalf.form8962!.months![11]).toEqual({ enrollmentPremiumsCents: 48_000, slcspCents: 55_000, aptcCents: 32_000 });
  });

  it("uses annual totals when no monthly rows are printed and warns when mixed with monthly rows", () => {
    const annual = marketplace({ months: undefined, annualEnrollmentPremium: "6000.00", annualSlcsp: "7000.00", annualAptc: "5000.00" });
    expect(reconcile([annual]).assembly.form8962!.annual).toEqual({
      enrollmentPremiumsCents: 600_000,
      slcspCents: 700_000,
      aptcCents: 500_000,
    });
    const annualOther = marketplace({
      policyNumber: "POL-9",
      months: undefined,
      annualEnrollmentPremium: "1.00",
      annualSlcsp: "1.00",
      annualAptc: "1.00",
    });
    const mixed = reconcile([marketplace(), annualOther]).assembly;
    expect(mixed.form8962!.months).toHaveLength(12);
    expect(mixed.warnings.some((w) => w.message.includes("only annual totals"))).toBe(true);
  });

  it("warns when printed annual totals disagree with the monthly rows", () => {
    const { assembly } = reconcile([marketplace({ annualEnrollmentPremium: "1.00", annualSlcsp: "1.00", annualAptc: "1.00" })]);
    expect(assembly.warnings.some((w) => w.message.includes("do not add up"))).toBe(true);
  });

  it("collapses a re-uploaded 1095-A so repayment is not doubled", () => {
    const wages = 90_000_000;
    const aptcTotal = 40_000 + 40_000 + 41_000;
    const once = reconcile([marketplace()]).assembly;
    const twice = reconcile([marketplace(), marketplace()]).assembly;
    expect(twice.duplicatesDropped).toBe(1);
    const repay = (form8962: NonNullable<TaxReturnInputDraft["form8962"]>) =>
      calculateReturn(withWages(wages, { form8962 })).federal.excessAptcRepaymentCents;
    expect(repay(once.form8962!)).toBe(aptcTotal);
    expect(repay(twice.form8962!)).toBe(aptcTotal);
  });

  it("repays exactly the sum of printed APTC above the repayment cap threshold, however it is split", () => {
    runProperty({
      name: "1095-A advance credit repayment equals printed APTC at high income",
      runs: 40,
      baseSeed: 98_501,
      generate: (rng) => Array.from({ length: rng.int(1, 12) }, (_, i) => ({ n: i + 1, aptc: rng.int(0, 200_000) })),
      check: (rows) => {
        const wire = marketplace({ months: rows.map((r) => month(r.n, r.aptc + 1_000, r.aptc + 1_000, r.aptc)) });
        const { assembly } = reconcile([wire]);
        const expected = rows.reduce((total, r) => total + r.aptc, 0);
        const result = calculateReturn(withWages(90_000_000, { form8962: assembly.form8962 })).federal;
        expect(result.excessAptcRepaymentCents).toBe(expected);
      },
    });
  });
});

describe("Form 1095-A dispute detection", () => {
  const disputes = (a: Row, b: Row) => anonymizeDisputeKeys(diffNativePages(pageFor(a), pageFor(b)));

  it("agrees on identical reads and tolerates row order", () => {
    expect(diffNativePages(pageFor(marketplace()), pageFor(marketplace()))).toEqual([]);
    const reversed = marketplace({
      months: [month(3, 55_000, 61_000, 41_000), month(2, 50_000, 60_000, 40_000), month(1, 50_000, 60_000, 40_000)],
    });
    expect(diffNativePages(pageFor(marketplace()), pageFor(reversed))).toEqual([]);
  });

  it("disputes a changed APTC amount", () => {
    const changed = marketplace({
      months: [month(1, 50_000, 60_000, 40_000), month(2, 50_000, 60_000, 40_100), month(3, 55_000, 61_000, 41_000)],
    });
    expect(disputes(marketplace(), changed)).toEqual(["form1095As.amounts"]);
  });

  it("disputes identical amounts assigned to different months", () => {
    const shifted = marketplace({
      months: [month(1, 50_000, 60_000, 40_000), month(2, 50_000, 60_000, 40_000), month(4, 55_000, 61_000, 41_000)],
    });
    expect(disputes(marketplace(), shifted)).toEqual(["form1095As.amounts"]);
  });

  it("disputes a different policy number or a missing row", () => {
    expect(disputes(marketplace(), marketplace({ policyNumber: "POL-2" }))).toEqual(["form1095As.fields"]);
    expect(disputes(marketplace(), { form1095As: [] })).toEqual(["form1095As.count"]);
  });
});

describe("appending a second upload to an existing return", () => {
  it("adds only new 1098-T students with unique ids and never replaces an existing Form 8962", () => {
    const first8863 = reconcile([tuition()]).assembly.form8863!;
    const second8863 = reconcile([tuition({ recipientName: "Sam Student" })]).assembly.form8863!;
    const first8962 = reconcile([marketplace()]).assembly.form8962!;
    const second8962 = reconcile([marketplace({ policyNumber: "POL-9", months: [month(1, 90_000, 95_000, 80_000)] })]).assembly.form8962!;

    const mergedBatch = mergeIngestBatch(
      { taxInput: withWages(5_000_000, { form8863: first8863, form8962: first8962 }), audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: withWages(5_000_000, { form8863: second8863, form8962: second8962 }), audit: [] },
    );

    expect(mergedBatch.taxInput.form8863!.students.map((student) => student.details?.name)).toEqual(["Alex Student", "Sam Student"]);
    expect(new Set(mergedBatch.taxInput.form8863!.students.map((student) => student.id)).size).toBe(2);
    expect(mergedBatch.taxInput.form8962).toEqual(first8962);
    expect(mergeForm8863(mergedBatch.taxInput.form8863, second8863)).toBe(mergedBatch.taxInput.form8863);
    expect(mergeForm8863(undefined, first8863)).toBe(first8863);
    expect(mergeForm8863(first8863, undefined)).toBe(first8863);
    expect(mergedBatch.stats.recordsAdded).toBe(1);
    expect(mergedBatch.stats.duplicatesSkipped).toBe(1);
  });

  it("reports Form 1098-T recordsAdded on initial import and warns without duplicating corrected or second-school Form 1098-T", () => {
    const original = reconcile([tuition({ recipientName: "Alex Smith", box1PaymentsReceived: "4000.00", box5ScholarshipsGrants: "0.00" })])
      .assembly.form8863!;
    const corrected = reconcile([tuition({ recipientName: "Alex Smith", box1PaymentsReceived: "3500.00", box5ScholarshipsGrants: "0.00" })])
      .assembly.form8863!;
    const secondSchool = reconcile([
      tuition({
        payerOrEmployerName: "City College",
        recipientName: "  alex smith ",
        box1PaymentsReceived: "2000.00",
        box5ScholarshipsGrants: "0.00",
      }),
    ]).assembly.form8863!;

    const initial = mergeIngestBatch(
      { taxInput: withWages(5_000_000, {}), audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { taxYear: 2025, form8863: original }, audit: [] },
    );
    expect(initial.stats.recordsAdded).toBe(1);
    expect(initial.stats.duplicatesSkipped).toBe(0);
    expect(initial.taxInput.form8863?.students).toHaveLength(1);

    const afterCorrected = mergeIngestBatch(
      { taxInput: initial.taxInput, audit: initial.audit, importWarnings: initial.importWarnings, totalCostUsd: 0 },
      { taxInput: { taxYear: 2025, form8863: corrected }, audit: [] },
    );
    expect(afterCorrected.stats.recordsAdded).toBe(0);
    expect(afterCorrected.stats.duplicatesSkipped).toBe(1);
    expect(afterCorrected.taxInput.form8863?.students).toHaveLength(1);
    expect(afterCorrected.taxInput.form8863?.students[0]?.qualifiedExpensesCents).toBe(400_000);
    expect(afterCorrected.importWarnings.some((w) => w.filename === "Form 1098-T" && w.message.includes("conflicting"))).toBe(true);
    expect(educationCreditCents(afterCorrected.taxInput)).toBe(250_000);

    const afterSecondSchool = mergeIngestBatch(
      { taxInput: initial.taxInput, audit: initial.audit, importWarnings: initial.importWarnings, totalCostUsd: 0 },
      { taxInput: { taxYear: 2025, form8863: secondSchool }, audit: [] },
    );
    expect(afterSecondSchool.stats.recordsAdded).toBe(0);
    expect(afterSecondSchool.stats.duplicatesSkipped).toBe(1);
    expect(afterSecondSchool.taxInput.form8863?.students).toHaveLength(1);
    expect(afterSecondSchool.importWarnings.some((w) => w.filename === "Form 1098-T" && w.message.includes("conflicting"))).toBe(true);
  });

  it("preserves an explicit Schedule A SALT update when a batch repeats a duplicate Form 1098-T", () => {
    runProperty({
      name: "form-1098-t-duplicate-preserves-explicit-salt-update",
      runs: 50,
      baseSeed: 0x8863_0102,
      generate: (rng) => ({ saltCents: rng.cents(100, 6_000), expensesCents: rng.cents(1_000, 8_000) }),
      check: (c) => {
        const student = {
          id: "s-1",
          creditType: "aotc" as const,
          qualifiedExpensesCents: c.expensesCents,
          meetsAotcEligibility: true,
          details: { name: "Alex Student", institution: "State University" },
        };
        const initial = mergeIngestBatch(
          { taxInput: withWages(5_000_000, {}), audit: [], importWarnings: [], totalCostUsd: 0 },
          { taxInput: { taxYear: 2025, form8863: { students: [student] } } },
        );
        const merged = mergeIngestBatch(
          { taxInput: initial.taxInput, audit: initial.audit, importWarnings: initial.importWarnings, totalCostUsd: 0 },
          {
            taxInput: {
              taxYear: 2025,
              form8863: { students: [student] },
              scheduleA: {
                stateAndLocalTaxesCents: c.saltCents,
                mortgageInterestCents: 0,
                charitableCashCents: 0,
                charitableNonCashCents: 0,
                medicalExpensesCents: 0,
                otherItemizedCents: 0,
              },
            },
          },
        );
        expect(merged.stats.recordsAdded).toBe(0);
        expect(merged.stats.duplicatesSkipped).toBe(1);
        expect(merged.taxInput.form8863?.students).toHaveLength(1);
        expect(merged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(c.saltCents);
      },
    });
  });
});
