import { describe, expect, it } from "vitest";
import {
  ExtractedForm1099MiscSchema,
  FORM_1099_MISC_SE_TAX_REVIEW_WARNING,
  type Form1098Record,
  NativePageExtractionSchema,
  normalizePageToCents,
  toEngine1099Misc,
  toEngineRecords,
} from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dedupeExtractedRecords, form1099DivDedupKey, form1099IntDedupKey, form1099QDedupKey } from "../../src/pipeline/dedupe.js";
import { dedupeInfoReturnRecords } from "../../src/pipeline/dedupe-info-returns.js";
import { mergeForm1098ScheduleA } from "../../src/pipeline/ingest-records.js";
import {
  assembleEducationHealth,
  dedupeEducationHealth,
  type Native1095A,
  type Native1098T,
} from "../../src/pipeline/native-pdf/native-education-health.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { Form1099DivSchema, Form1099IntSchema } from "../../src/tax/core/schemas.js";
import { Form1099QSchema } from "../../src/tax/core/schemas-form-1099q.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function unlabelled1098T(documentIndex: number, pageIndex: number, cents: number): Native1098T {
  return {
    institution: "State University",
    studentName: undefined,
    box1Cents: cents,
    box4Cents: 0,
    box5Cents: 0,
    box6Cents: 0,
    box7: false,
    halfTime: true,
    graduate: false,
    documentIndex,
    pageIndex,
  };
}

function unlabelled1095A(documentIndex: number, pageIndex: number, cents: number): Native1095A {
  const annual = { enrollmentPremiumsCents: cents, slcspCents: cents + 100, aptcCents: 50 };
  return { documentIndex, pageIndex, months: [{ month: 1, ...annual }], annual };
}

describe("round 3 pipeline/ai audit properties", () => {
  it("dedupes omitted-owner structured 1099-INT/DIV with primary PDF records while keeping spouse and joint distinct", () => {
    runProperty({
      name: "round3-dedupe-1099-int-div-default-owner",
      runs: 40,
      baseSeed: 0x3003_0001,
      generate: (rng) => ({ intCents: rng.cents(100, 50_000), divCents: rng.cents(100, 50_000) }),
      check: ({ intCents, divCents }) => {
        const pdfInt = Form1099IntSchema.parse({ id: "pdf-int", payer: "Example Bank", owner: "primary", box1InterestCents: intCents });
        const structuredInt = Form1099IntSchema.parse({ id: "csv-int", payer: "Example Bank", box1InterestCents: intCents });
        expect(structuredInt.owner).toBeUndefined();
        const spouseInt = Form1099IntSchema.parse({ ...pdfInt, id: "spouse-int", owner: "spouse" });
        const jointInt = Form1099IntSchema.parse({ ...pdfInt, id: "joint-int", owner: "joint" });
        expect(form1099IntDedupKey(pdfInt)).toBe(form1099IntDedupKey(structuredInt));
        const intKeys = new Set([pdfInt, spouseInt, jointInt].map(form1099IntDedupKey));
        expect(intKeys.size).toBe(3);
        const dedupedInts = dedupeExtractedRecords({
          w2s: [],
          form1099Ints: [pdfInt, structuredInt, spouseInt, jointInt],
          form1099Divs: [],
        });
        expect(dedupedInts.form1099Ints).toHaveLength(3);
        expect(dedupedInts.duplicatesDropped).toBe(1);

        const pdfDiv = Form1099DivSchema.parse({
          id: "pdf-div",
          payer: "Example Fund",
          owner: "primary",
          box1aOrdinaryDividendsCents: divCents,
        });
        const structuredDiv = Form1099DivSchema.parse({ id: "csv-div", payer: "Example Fund", box1aOrdinaryDividendsCents: divCents });
        expect(structuredDiv.owner).toBeUndefined();
        const spouseDiv = Form1099DivSchema.parse({ ...pdfDiv, id: "spouse-div", owner: "spouse" });
        const jointDiv = Form1099DivSchema.parse({ ...pdfDiv, id: "joint-div", owner: "joint" });
        expect(form1099DivDedupKey(pdfDiv)).toBe(form1099DivDedupKey(structuredDiv));
        const divKeys = new Set([pdfDiv, spouseDiv, jointDiv].map(form1099DivDedupKey));
        expect(divKeys.size).toBe(3);
        const dedupedDivs = dedupeExtractedRecords({
          w2s: [],
          form1099Ints: [],
          form1099Divs: [pdfDiv, structuredDiv, spouseDiv, jointDiv],
        });
        expect(dedupedDivs.form1099Divs).toHaveLength(3);
        expect(dedupedDivs.duplicatesDropped).toBe(1);
      },
    });
  });

  it("retains unlabelled 1098-T and 1095-A forms from different documents and warns on true duplicates", () => {
    runProperty({
      name: "round3-education-health-doc-scoped-dedupe",
      runs: 40,
      baseSeed: 0x3003_0002,
      generate: (rng) => ({ cents: rng.cents(100, 20_000) }),
      check: ({ cents }) => {
        const crossDoc = dedupeEducationHealth([
          { form1098Ts: [unlabelled1098T(0, 0, cents)], form1095As: [unlabelled1095A(0, 0, cents)] },
          { form1098Ts: [unlabelled1098T(1, 0, cents)], form1095As: [unlabelled1095A(1, 0, cents)] },
        ]);
        expect(crossDoc.form1098Ts).toHaveLength(2);
        expect(crossDoc.form1095As).toHaveLength(2);
        expect(crossDoc.duplicatesDropped).toBe(0);
        expect(crossDoc.warnings).toEqual([]);

        const crossPage = dedupeEducationHealth([
          {
            form1098Ts: [unlabelled1098T(0, 0, cents), unlabelled1098T(0, 1, cents)],
            form1095As: [unlabelled1095A(0, 0, cents), unlabelled1095A(0, 1, cents)],
          },
        ]);
        expect(crossPage.form1098Ts).toHaveLength(2);
        expect(crossPage.form1095As).toHaveLength(2);
        expect(crossPage.duplicatesDropped).toBe(0);

        const hosted = {
          form1098Ts: [unlabelled1098T(0, 0, cents), unlabelled1098T(0, 0, cents)],
          form1095As: [unlabelled1095A(0, 0, cents), unlabelled1095A(0, 0, cents)],
        };
        const duplicates = dedupeEducationHealth([hosted]);
        expect(duplicates.form1098Ts).toHaveLength(1);
        expect(duplicates.form1095As).toHaveLength(1);
        expect(duplicates.duplicatesDropped).toBe(2);
        expect(duplicates.warnings).toHaveLength(2);
        expect(duplicates.warnings.some((w) => w.filename === "Form 1098-T" && w.message.includes("Dropped 1 duplicate Form 1098-T"))).toBe(
          true,
        );
        expect(duplicates.warnings.some((w) => w.filename === "Form 1095-A" && w.message.includes("Dropped 1 duplicate Form 1095-A"))).toBe(
          true,
        );
        const assembled = assembleEducationHealth([hosted], "single");
        expect(assembled.warnings.some((w) => w.message.includes("Dropped 1 duplicate Form 1098-T"))).toBe(true);
        expect(assembled.warnings.some((w) => w.message.includes("Dropped 1 duplicate Form 1095-A"))).toBe(true);
      },
    });
  });

  it("seeds Schedule A SALT from state withholding even when all Form 1098 totals are zero", () => {
    runProperty({
      name: "round3-merge-1098-salt-seeding",
      runs: 40,
      baseSeed: 0x3003_0003,
      generate: (rng) => ({ withheld: rng.cents(1, 10_000), explicitSalt: rng.cents(1, 20_000), baseMortgage: rng.cents(100, 20_000) }),
      check: ({ withheld, explicitSalt, baseMortgage }) => {
        const zero1098: Form1098Record = {
          id: "1098-zero",
          lender: "Example Bank",
          box1MortgageInterestCents: 0,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 0,
        };
        const seededEmpty = mergeForm1098ScheduleA(undefined, [], withheld);
        expect(seededEmpty?.stateAndLocalTaxesCents).toBe(withheld);
        expect(seededEmpty?.mortgageInterestCents).toBe(0);
        const seededZero = mergeForm1098ScheduleA(undefined, [zero1098], withheld);
        expect(seededZero?.stateAndLocalTaxesCents).toBe(withheld);
        expect(mergeForm1098ScheduleA(undefined, [], 0)).toBeUndefined();
        expect(mergeForm1098ScheduleA(undefined, [zero1098], 0)).toBeUndefined();

        const explicitBase = { stateAndLocalTaxesCents: explicitSalt };
        expect(mergeForm1098ScheduleA(explicitBase, [], withheld)).toEqual(explicitBase);
        const baseWithoutSalt = { mortgageInterestCents: baseMortgage };
        const seededBase = mergeForm1098ScheduleA(baseWithoutSalt, [], withheld);
        expect(seededBase?.stateAndLocalTaxesCents).toBe(withheld);
        expect(seededBase?.mortgageInterestCents).toBe(baseMortgage);
      },
    });
  });

  it("warns on imported 1099-MISC income in Box 1, 2, 3, or 8 and stays silent when all are zero", () => {
    runProperty({
      name: "round3-1099-misc-se-tax-review-warning",
      runs: 40,
      baseSeed: 0x3003_0004,
      generate: (rng) => {
        const mode = rng.int(0, 4);
        const cents = rng.cents(1, 10_000);
        return {
          mode,
          box1: mode === 1 ? cents : 0,
          box2: mode === 2 ? cents : 0,
          box3: mode === 3 ? cents : 0,
          box8: mode === 4 ? cents : 0,
        };
      },
      check: ({ mode, box1, box2, box3, box8 }) => {
        const extracted = ExtractedForm1099MiscSchema.parse({
          id: "misc-1",
          payer: "Example Studio",
          box1RentsCents: box1,
          box2RoyaltiesCents: box2,
          box3OtherIncomeCents: box3,
          box8SubstitutePaymentsCents: box8,
        });
        const expected = mode > 0;
        const legacyWarnings: string[] = [];
        toEngineRecords({ kind: "1099_misc", records: [extracted] }, legacyWarnings);
        expect(legacyWarnings.includes(FORM_1099_MISC_SE_TAX_REVIEW_WARNING)).toBe(expected);
        const directWarnings: string[] = [];
        const record = toEngine1099Misc(extracted, directWarnings);
        expect(record.subjectToSeTax).toBe(false);
        expect(directWarnings.includes(FORM_1099_MISC_SE_TAX_REVIEW_WARNING)).toBe(expected);

        const normalized = normalizePageToCents(
          NativePageExtractionSchema.parse({
            pageKind: "tax_form",
            taxYear: 2025,
            legibility: "clear",
            form1099Miscs: [
              {
                payerOrEmployerName: "Example Studio",
                box1Rents: dollars(box1),
                box2Royalties: dollars(box2),
                box3OtherIncome: dollars(box3),
                box4FedWithheld: "0.00",
                box8SubstitutePayments: dollars(box8),
              },
            ],
          }),
        ).page;
        const nativeWarnings: string[] = [];
        const batches = nativePageRecords(normalized, "native-misc", undefined, "single", [], nativeWarnings);
        expect(batches.find((batch) => batch.kind === "1099_misc")?.records).toHaveLength(1);
        expect(nativeWarnings.includes(FORM_1099_MISC_SE_TAX_REVIEW_WARNING)).toBe(expected);
      },
    });
  });

  it("keeps a hand-entered itemized total when an import only brings state withholding", () => {
    runProperty({
      name: "round3-lump-sum-survives-withholding-only-import",
      runs: 40,
      baseSeed: 0x3003_0005,
      generate: (rng) => ({ lumpSum: rng.cents(100, 80_000), withheld: rng.cents(1, 20_000), mortgage: rng.cents(100, 20_000) }),
      check: ({ lumpSum, withheld, mortgage }) => {
        const merge = (itemized: number, incomingMortgage: number) =>
          mergeDraftBatch(
            {
              taxInput: { taxYear: 2025, filingStatus: "single", itemizedDeductionsCents: itemized },
              audit: [],
              fileKeys: [],
              importWarnings: [],
              totalCostUsd: 0,
            },
            {
              taxInput: {
                taxYear: 2025,
                filingStatus: "single",
                w2s: [
                  {
                    id: "w2",
                    employer: "Example Co",
                    owner: "primary",
                    box1WagesCents: 10_000_000,
                    box2FedWithheldCents: 0,
                    box17StateWithheldCents: withheld,
                  },
                ],
                scheduleA: { mortgageInterestCents: incomingMortgage, stateAndLocalTaxesCents: withheld },
              },
              audit: [],
              fileKeys: ["w2"],
              importWarnings: [],
            },
          ).taxInput;

        const kept = merge(lumpSum, 0);
        expect(kept.itemizedDeductionsCents).toBe(lumpSum);
        expect(kept.scheduleA).toBeUndefined();
        expect(merge(0, 0).scheduleA?.stateAndLocalTaxesCents).toBe(withheld);
        expect(merge(lumpSum, mortgage).scheduleA?.mortgageInterestCents).toBe(mortgage);
      },
    });
  });

  it("keeps identical 1095-A forms from different documents when only the exchange is named", () => {
    runProperty({
      name: "round3-1095a-marketplace-is-not-identity",
      runs: 40,
      baseSeed: 0x3003_0006,
      generate: (rng) => ({ cents: rng.cents(100, 20_000) }),
      check: ({ cents }) => {
        const form = (documentIndex: number): Native1095A => ({ ...unlabelled1095A(documentIndex, 0, cents), marketplaceIdentifier: "CA" });
        expect(dedupeEducationHealth([{ form1098Ts: [], form1095As: [form(0), form(1)] }]).form1095As).toHaveLength(2);
      },
    });
  });

  it("labels the MCP 1099-MISC review warning as a 1099-MISC finding", async () => {
    const result = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [{ form1099Miscs: [{ payerOrEmployerName: "Example Studio", box3OtherIncome: "1200.00" }] }],
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.warnings).toContainEqual(
      expect.objectContaining({ code: "form_1099_misc", message: FORM_1099_MISC_SE_TAX_REVIEW_WARNING }),
    );
  });

  it("keeps 1099-Q distributions that differ only in rollover eligibility facts", () => {
    runProperty({
      name: "dedupe-1099q-rollover-eligibility",
      runs: 40,
      baseSeed: 0x3003_0099,
      generate: (rng) => ({ grossCents: rng.cents(100_00, 9_000_00), compensationCents: rng.cents(0, 9_000_00), age: rng.int(18, 80) }),
      check: ({ grossCents, compensationCents, age }) => {
        const base = {
          payerName: "Example 529 Plan",
          owner: "primary" as const,
          box1GrossDistributionCents: grossCents,
          box2EarningsCents: Math.trunc(grossCents / 4),
          rothRolloverCents: grossCents,
        };
        const older = Form1099QSchema.parse({ ...base, accountMaintainedAtLeast15Years: true });
        const distinct = [
          { accountMaintainedAtLeast15Years: false },
          { unseasonedRolloverCents: grossCents },
          { beneficiaryAge: age },
          { beneficiaryTaxableCompensationCents: compensationCents },
        ].map((change) => Form1099QSchema.parse({ ...older, ...change }));
        for (const newer of distinct) {
          expect(dedupeInfoReturnRecords({ form1099Qs: [older, newer] }).form1099Qs).toEqual([older, newer]);
        }
        const spelledOut = Form1099QSchema.parse({ ...base, unseasonedRolloverCents: 0 });
        expect(form1099QDedupKey(spelledOut)).toBe(form1099QDedupKey(Form1099QSchema.parse(base)));
        expect(dedupeInfoReturnRecords({ form1099Qs: [older, spelledOut] }).duplicatesDropped).toBe(1);
      },
    });
  });
});
