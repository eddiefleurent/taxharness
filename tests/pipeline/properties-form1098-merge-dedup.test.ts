import { describe, expect, it } from "vitest";
import type { Form1098Record } from "../../src/ai/index.js";
import { isReturnInputRedacted, redactReturnInput } from "../../src/export/workpaper/workpaper-redact.js";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { createNativeRecordSinks, mergeForm1098ScheduleA } from "../../src/pipeline/ingest-records.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

function baseInput() {
  return { taxYear: 2025 as const, filingStatus: "mfj" as const, state: "NC" as const, roundingMode: "cents" as const };
}

function form1098(interest: number, principal: number, pmi: number, points: number, propertyTax: number): Form1098Record {
  return {
    id: "1098-1",
    lender: "First Lender",
    box1MortgageInterestCents: interest,
    box2OutstandingPrincipalCents: principal,
    box5MortgageInsurancePremiumsCents: pmi,
    box6PointsPaidCents: points,
    box10PropertyTaxesCents: propertyTax,
  };
}

describe("property: incremental Form 1098 merge does not double-count duplicates", () => {
  it("keeps distinct loans within a batch and redacts the persisted lender", () => {
    const loan = form1098(900, 80000, 20, 10, 30);
    const form1098s = ["1234", "5678", "1234"].map((accountLast4, i) => ({ ...loan, accountLast4, id: String(i) }));
    const result = dedupeExtractedRecords({ ...createNativeRecordSinks(), form1098s });
    expect(result.form1098s.map((row) => row.accountLast4)).toEqual(["1234", "5678"]);
    expect(isReturnInputRedacted({ lender: loan.lender })).toBe(false);
    const { value } = redactReturnInput({ form1098s: result.form1098s });
    expect(JSON.stringify(value)).not.toContain(loan.lender);
    expect(isReturnInputRedacted(value)).toBe(true);
  });

  it("deduplicates repeated Form 1098 records and excludes their Schedule A contributions on re-upload", () => {
    runProperty({
      name: "form1098-draft-reupload-dedup",
      runs: 50,
      baseSeed: 0x1098_1000,
      generate: (rng) => ({
        interest: rng.cents(100, 80_000),
        principal: rng.cents(10_000, 1_000_000),
        pmi: rng.cents(50, 4_000),
        points: rng.cents(50, 3_000),
        propertyTax: rng.cents(100, 12_000),
        secondInterest: rng.cents(100, 20_000),
        secondPrincipal: rng.cents(10_000, 400_000),
        secondPropertyTax: rng.cents(100, 4_000),
      }),
      check: ({ interest, principal, pmi, points, propertyTax, secondInterest, secondPrincipal, secondPropertyTax }) => {
        const firstRecord = form1098(interest, principal, pmi, points, propertyTax);
        const firstScheduleA = mergeForm1098ScheduleA(undefined, [firstRecord], 0);
        const first = mergeDraftBatch(
          { taxInput: baseInput(), audit: [], fileKeys: [], importWarnings: [], totalCostUsd: 0 },
          { taxInput: { ...baseInput(), form1098s: [firstRecord], scheduleA: firstScheduleA }, fileKeys: ["first-1098.pdf"] },
        );
        expect(first.stats.recordsAdded).toBe(1);
        const firstParsed = TaxReturnInputSchema.parse(first.taxInput);
        expect(firstParsed.form1098s).toHaveLength(1);

        const duplicateSecond = mergeDraftBatch(
          { taxInput: first.taxInput, audit: first.audit, fileKeys: first.fileKeys, importWarnings: first.importWarnings, totalCostUsd: 0 },
          {
            taxInput: { ...baseInput(), form1098s: [{ ...firstRecord, id: "1098-1-copy" }], scheduleA: firstScheduleA },
            fileKeys: ["renamed-copy.pdf"],
          },
        );
        expect(duplicateSecond.stats.duplicatesSkipped).toBe(1);
        expect(duplicateSecond.stats.recordsAdded).toBe(0);
        const afterDuplicate = TaxReturnInputSchema.parse(duplicateSecond.taxInput).scheduleA;
        expect(afterDuplicate?.mortgageInterestCents).toBe(interest + points);
        expect(afterDuplicate?.mortgageAverageBalanceCents).toBe(principal);
        expect(afterDuplicate?.mortgageInsurancePremiumsCents).toBe(pmi);
        expect(afterDuplicate?.realEstateTaxesCents).toBe(propertyTax);
        expect(TaxReturnInputSchema.parse(duplicateSecond.taxInput).form1098s).toHaveLength(1);

        const newRecord: Form1098Record = {
          id: "1098-2",
          lender: "Second Lender",
          box1MortgageInterestCents: secondInterest,
          box2OutstandingPrincipalCents: secondPrincipal,
          box5MortgageInsurancePremiumsCents: 0,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: secondPropertyTax,
        };
        const duplicateAndNewScheduleA = mergeForm1098ScheduleA(undefined, [firstRecord, newRecord], 0);
        const duplicatePlusNew = mergeDraftBatch(
          {
            taxInput: duplicateSecond.taxInput,
            audit: duplicateSecond.audit,
            fileKeys: duplicateSecond.fileKeys,
            importWarnings: [],
            totalCostUsd: 0,
          },
          {
            taxInput: {
              ...baseInput(),
              form1098s: [{ ...firstRecord, id: "1098-1-again" }, newRecord],
              scheduleA: duplicateAndNewScheduleA,
            },
            fileKeys: ["copy-and-new.pdf"],
          },
        );
        const combined = TaxReturnInputSchema.parse(duplicatePlusNew.taxInput).scheduleA;
        expect(combined?.mortgageInterestCents).toBe(interest + points + secondInterest);
        expect(combined?.mortgageAverageBalanceCents).toBe(principal + secondPrincipal);
        expect(combined?.realEstateTaxesCents).toBe(propertyTax + secondPropertyTax);
      },
    });
  });

  it("keeps distinct Form 1098 records with different accounts or owners while deduping exact copies", () => {
    const base = baseInput();
    const first: Form1098Record = {
      id: "1098-a",
      lender: "Same Bank",
      box1MortgageInterestCents: 100_000,
      box2OutstandingPrincipalCents: 50_000_000,
      box5MortgageInsurancePremiumsCents: 1_000,
      box6PointsPaidCents: 500,
      box10PropertyTaxesCents: 2_000,
      accountLast4: "1234",
      ownerHint: "primary",
    };
    const otherAccount: Form1098Record = { ...first, id: "1098-b", accountLast4: "5678" };
    const otherOwner: Form1098Record = { ...first, id: "1098-c", ownerHint: "spouse" };
    const result = mergeDraftBatch(
      { taxInput: { ...base, form1098s: [first] }, audit: [], fileKeys: ["first.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...base, form1098s: [otherAccount, otherOwner, { ...first, id: "dup" }] }, fileKeys: ["others.pdf"] },
    );
    expect(result.stats.duplicatesSkipped).toBe(1);
    expect(result.stats.recordsAdded).toBe(2);
    expect(TaxReturnInputSchema.parse(result.taxInput).form1098s).toHaveLength(3);
  });

  it("handles duplicate-only schedules without materializing a zero-value Schedule A change", () => {
    const base = baseInput();
    const record = form1098(123_400, 40_000_000, 1_200, 300, 4_500);
    const scheduleA = mergeForm1098ScheduleA(undefined, [record], 0);
    const first = mergeDraftBatch(
      { taxInput: base, audit: [], fileKeys: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...base, form1098s: [record], scheduleA }, fileKeys: ["lender.pdf"] },
    );
    const duplicate = mergeDraftBatch(
      { taxInput: first.taxInput, audit: first.audit, fileKeys: first.fileKeys, importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...base, form1098s: [{ ...record, id: "dup" }], scheduleA }, fileKeys: ["lender-new.pdf"] },
    );
    expect(duplicate.stats.duplicatesSkipped).toBe(1);
    expect(TaxReturnInputSchema.parse(duplicate.taxInput).scheduleA).toEqual(TaxReturnInputSchema.parse(first.taxInput).scheduleA);
  });
});
