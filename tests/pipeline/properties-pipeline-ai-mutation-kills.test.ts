import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents, verifyW2Identities } from "../../src/ai/index.js";
import { crossfootBoxes } from "../../src/pipeline/crossfoot.js";
import { dedupeExtractedRecords, reconcileVerifiedExtractedLots } from "../../src/pipeline/dedupe.js";
import { skippedSummaryWarnings } from "../../src/pipeline/ingest-warnings.js";
import { collectNativePageWarnings } from "../../src/pipeline/native-pdf/native-page-warnings.js";
import { reconcileNativePdfDocuments } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { attachRecordLifecycles } from "../../src/pipeline/statement-lifecycle.js";
import { inferRecordKind } from "../../src/pipeline/statement-scope.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { runProperty } from "../helpers/property-harness.js";

function blankResult(pageIndex: number, nativePage: ReturnType<typeof normalizePageToCents>["page"]): PageStageResult {
  return {
    audit: {
      filename: "doc.pdf",
      pageIndex,
      triage: { formType: "tax_form", formTypeConfidence: 1, route: "local", model: "deterministic", costUsd: 0 },
      skippedAsNoise: false,
      modelUsed: null,
      escalated: false,
      recordsExtracted: 0,
      totalCostUsd: 0,
      needsHumanReview: false,
      outcome: "nothing_to_import",
    },
    importWarnings: [],
    unsupportedForms: [],
    records: null,
    nativePage,
    pageIdentity: `p-${pageIndex}`,
    pagesNeedingReview: 0,
  };
}

describe("crossfoot and page-warning mutation boundaries", () => {
  it("treats identifiable broker rows with only washSaleCents as non-empty and flags rows without any amounts", () => {
    runProperty({
      name: "broker-empty-read-wash-sale-boundary",
      runs: 25,
      baseSeed: 0x0c01_0001,
      generate: (rng) => ({ washSaleCents: rng.int(0, 50_000) }),
      check: ({ washSaleCents }) => {
        expect(crossfootBoxes({ capitalLots: [{ source: "1099-b", term: "short", description: "ACME", washSaleCents }] })).toEqual([]);
        expect(crossfootBoxes({ capitalLots: [{ source: "1099-b", term: "short", description: "ACME" }] })).toContainEqual(
          expect.objectContaining({ code: "empty_read", path: "capitalLots[0]" }),
        );
      },
    });
  });

  it("allows withholding equal to gross and includes 1099-DIV Box 12 and 1099-INT Box 8 in gross anchors", () => {
    runProperty({
      name: "crossfoot-equality-and-exempt-anchors",
      runs: 30,
      baseSeed: 0x0c01_0002,
      generate: (rng) => ({ base: rng.int(100, 50_000), exempt: rng.int(1, 50_000) }),
      check: ({ base, exempt }) => {
        expect(crossfootBoxes({ w2s: [{ box1WagesCents: base, box2FedWithheldCents: base }] })).toEqual([]);
        expect(crossfootBoxes({ w2s: [{ box1WagesCents: base, box2FedWithheldCents: base + 1 }] })).toHaveLength(1);
        expect(
          crossfootBoxes({
            form1099Divs: [
              { box1aOrdinaryDividendsCents: base, box12ExemptInterestDividendsCents: exempt, box4FedWithheldCents: base + exempt },
            ],
          }),
        ).toEqual([]);
        expect(
          crossfootBoxes({
            form1099Ints: [{ box1InterestCents: base, box8TaxExemptInterestCents: exempt, box4FedWithheldCents: base + exempt }],
          }),
        ).toEqual([]);
      },
    });
  });

  it("flags anchorless 1099-INT Box 2 penalties and 1099-DIV Box 5 Section 199A dividends", () => {
    runProperty({
      name: "anchorless-secondary-boxes",
      runs: 25,
      baseSeed: 0x0c01_0003,
      generate: (rng) => ({ cents: rng.int(1, 90_000) }),
      check: ({ cents }) => {
        const intPage = normalizePageToCents(
          NativePageExtractionSchema.parse({
            pageKind: "tax_form",
            taxYear: 2025,
            legibility: "clear",
            form1099Ints: [{ payerOrEmployerName: "Bank", box2EarlyWithdrawalPenalty: (cents / 100).toFixed(2) }],
          }),
        ).page;
        const divPage = normalizePageToCents(
          NativePageExtractionSchema.parse({
            pageKind: "tax_form",
            taxYear: 2025,
            legibility: "clear",
            form1099Divs: [{ payerOrEmployerName: "Fund", box5Section199aDividends: (cents / 100).toFixed(2) }],
          }),
        ).page;
        expect(collectNativePageWarnings(intPage, 2025).some((w) => w.message.includes("secondary box amounts"))).toBe(true);
        expect(collectNativePageWarnings(divPage, 2025).some((w) => w.message.includes("secondary box amounts"))).toBe(true);
      },
    });
  });
});

describe("native PDF voided/mixed-row and prior-year review guarantees", () => {
  it("never masks non-voided value-less records or schema failures as void statements", () => {
    const cases: Array<Record<string, unknown>> = [
      { w2s: [{ payerOrEmployerName: "Old Corp", voided: true, box1Wages: "1000.00" }, { payerOrEmployerName: "Real Corp" }] },
      { form1099Ints: [{ payerOrEmployerName: "Bank", voided: true, box1Interest: "100.00" }, { payerOrEmployerName: "Bank" }] },
      { form1098Ts: [{ payerOrEmployerName: "State U", voided: true }, { payerOrEmployerName: "State U" }] },
      {
        form1095As: [
          { payerOrEmployerName: "Market", policyNumber: "P1", voided: true },
          { payerOrEmployerName: "Market", policyNumber: "P1" },
        ],
      },
      {
        scheduleK1s: [
          { payerOrEmployerName: "Fund LP", k1Form: "1065", voided: true },
          { payerOrEmployerName: "Fund LP", k1Form: "1065" },
        ],
      },
      {
        capitalLots: [
          { payerOrEmployerName: "Broker", voided: true, source: "1099-b", term: "short", proceeds: "100.00" },
          { payerOrEmployerName: "Broker", source: "1099-b", term: "short", description: "ACME" },
        ],
      },
    ];
    for (const payload of cases) {
      const parsed = normalizePageToCents(
        NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...payload }),
      ).page;
      const results = [blankResult(0, parsed)];
      reconcileNativePdfDocuments(
        [{ filename: "doc.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true }],
        results,
        undefined,
        "single",
        2025,
      );
      expect(results[0]?.audit.skipReason).not.toBe("void_statement");
      expect(results[0]?.audit.needsHumanReview).toBe(true);
      expect(results[0]?.pagesNeedingReview).toBe(1);
    }

    const schemaFailPage = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        w2s: [{ payerOrEmployerName: "Old Corp", voided: true, box1Wages: "1000.00" }],
      }),
    ).page;
    const failedRes = { ...blankResult(0, schemaFailPage), extractionFailure: "schema_validation" as const };
    reconcileNativePdfDocuments(
      [{ filename: "doc.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true }],
      [failedRes],
      undefined,
      "single",
      2025,
    );
    expect(failedRes.audit.skipReason).not.toBe("void_statement");
    expect(failedRes.audit.needsHumanReview).toBe(true);

    const pureVoidPage = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        w2s: [{ payerOrEmployerName: "Old Corp", voided: true, box1Wages: "1000.00" }],
      }),
    ).page;
    const pureVoidRes = blankResult(0, pureVoidPage);
    reconcileNativePdfDocuments(
      [{ filename: "doc.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true }],
      [pureVoidRes],
      undefined,
      "single",
      2025,
    );
    expect(pureVoidRes.audit.skipReason).toBe("void_statement");
    expect(pureVoidRes.audit.needsHumanReview).toBe(false);
  });

  it("flags an empty broker summary page for review when corroborated summary has a mismatch", () => {
    const summaryPage = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "summary",
        taxYear: 2025,
        legibility: "clear",
        form1099BSummaries: [
          { payerOrEmployerName: "Broker", accountLast4: "1234", term: "short", proceeds: "100.00", basis: "50.00", rowCount: 1 },
          { payerOrEmployerName: "Broker", accountLast4: "5678", term: "long", proceeds: "200.00", basis: "100.00", rowCount: 2 },
        ],
      }),
    ).page;
    const detailPage = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        capitalLots: [
          {
            payerOrEmployerName: "Broker",
            accountLast4: "1234",
            source: "1099-b",
            term: "short",
            covered: true,
            proceeds: "100.00",
            basis: "50.00",
          },
          {
            payerOrEmployerName: "Broker",
            accountLast4: "5678",
            source: "1099-b",
            term: "long",
            covered: true,
            proceeds: "200.00",
            basis: "100.00",
          },
        ],
      }),
    ).page;
    const results = [blankResult(0, summaryPage), blankResult(1, detailPage)];
    reconcileNativePdfDocuments(
      [
        { filename: "doc.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true },
        { filename: "doc.pdf", documentIndex: 0, pageIndex: 1, page: "", isPdf: true },
      ],
      results,
      undefined,
      "single",
      2025,
    );
    expect(results[0]?.audit.needsHumanReview).toBe(true);
    expect(results[0]?.extractionFailure).toBe("empty_read");
  });

  it("imports prior-year Form 1040 pages instead of skipping them as wrong tax year", async () => {
    const { result } = await runPdf([
      {
        a: {
          pageKind: "prior_year_return",
          taxYear: 2024,
          legibility: "clear",
          priorYearForm1040: { adjustedGrossIncome: "75000.00", totalTax: "9000.00" },
        },
      },
    ]);
    expect(result.audit[0]?.skipReason).toBe("prior_year_1040");
    expect(result.importWarnings.some((w) => w.message.includes("tax year does not match"))).toBe(false);
    expect(result.priorReturnSummary?.agiCents).toBe(7_500_000);
  });
});

describe("W-2 identity verifier rounding and Box 12 uncollected tax boundaries", () => {
  it("enforces exact-cent SS withholding cap and credits Box 12 uncollected SS/Medicare codes", () => {
    const federal = taxParamsFor(2025, "single").federal;
    const ssCapCents = Math.floor((federal.oasdiWageBaseCents * Math.round(federal.employeeOasdiRate * 10000) + 5000) / 10000);
    const overCapWarnings = verifyW2Identities(
      [{ box3SsWagesCents: federal.oasdiWageBaseCents, box4SsWithheldCents: ssCapCents + 1 }],
      2025,
    );
    expect(overCapWarnings.some((w) => w.message.includes("annual maximum"))).toBe(true);

    const wages = 5_000_000;
    const ssExpected = Math.floor((wages * 620 + 5000) / 10000);
    const medExpected = Math.floor((wages * 145 + 5000) / 10000);
    for (const code of ["A", "M"] as const) {
      const ok = verifyW2Identities(
        [{ box3SsWagesCents: wages, box4SsWithheldCents: ssExpected - 10_000, box12: [{ code, amountCents: 10_000 }] }],
        2025,
      );
      expect(ok.some((w) => w.message.includes("Social Security"))).toBe(false);
    }
    for (const code of ["B", "N"] as const) {
      const ok = verifyW2Identities(
        [{ box5MedicareWagesCents: wages, box6MedicareWithheldCents: medExpected - 5_000, box12: [{ code, amountCents: 5_000 }] }],
        2025,
      );
      expect(ok.some((w) => w.message.includes("Medicare"))).toBe(false);
    }
  });
});

describe("dedupe, ingest warning, and record-kind lifecycle boundaries", () => {
  it("preserves corrected vs original 1098s, prefers certain W-2s, preserves 1099-Q Roth rollovers, and refuses masked lot dedupe", () => {
    const base1098 = {
      id: "m1",
      lender: "First Bank",
      box1MortgageInterestCents: 1_200_000,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 0,
    };
    const w2Uncertain = {
      id: "w1",
      owner: "primary" as const,
      ownerUncertain: true,
      employer: "Acme",
      box1WagesCents: 1_000_000,
      box2FedWithheldCents: 100_000,
      box3SsWagesCents: 1_000_000,
      box7SocialSecurityTipsCents: 0,
      socialSecurityTaxWithheldCents: 62_000,
      box5MedicareWagesCents: 1_000_000,
      box6MedicareWithheldCents: 14_500,
      state: "CA",
      box16StateWagesCents: 1_000_000,
      box17StateWithheldCents: 50_000,
      box12: [],
    };
    const qBase = {
      id: "q1",
      payerName: "Plan",
      owner: "primary" as const,
      accountType: "529" as const,
      box1GrossDistributionCents: 500_000,
      box2EarningsCents: 100_000,
      box3BasisCents: 400_000,
      qualifiedEducationExpensesCents: 0,
      educationCreditClaimedExpensesCents: 0,
      penaltyExceptionAmountCents: 0,
      rothRolloverCents: 0,
      priorRothRolloverCents: 0,
    };
    const deduped = dedupeExtractedRecords({
      w2s: [w2Uncertain, { ...w2Uncertain, id: "w2", ownerUncertain: false }],
      form1099Ints: [],
      form1099Divs: [],
      form1098s: [base1098, { ...base1098, id: "m2", corrected: true }],
      form1099Qs: [qBase, { ...qBase, id: "q2", rothRolloverCents: 200_000 }],
    });
    expect(deduped.form1098s).toHaveLength(2);
    expect(deduped.w2s).toHaveLength(1);
    expect(deduped.w2s[0]?.ownerUncertain).toBe(false);
    expect(deduped.form1099Qs).toHaveLength(2);

    const maskedLot = {
      id: "l1",
      source: "1099-b" as const,
      broker: "Fidelity",
      accountId: "****1234",
      description: "ACME",
      term: "short" as const,
      covered: true,
      proceedsCents: 100_000,
      costBasisCents: 80_000,
      washSaleDisallowedCents: 0,
    };
    const verified = reconcileVerifiedExtractedLots([maskedLot], [{ ...maskedLot, id: "l2" }]);
    expect(verified.dropped).toBe(0);
    expect(verified.kept).toHaveLength(1);
    expect(verified.ambiguous).toBe(1);
  });

  it("emits rollup and digital-asset summary skip warnings only when zero matching records were imported", () => {
    const baseAudit = {
      filename: "doc.pdf",
      pageIndex: 0,
      triage: { formType: "summary", formTypeConfidence: 1, route: "skip" as const, model: "deterministic", costUsd: 0 },
      skippedAsNoise: true as const,
      outcome: "nothing_to_import" as const,
      modelUsed: null,
      escalated: false as const,
      recordsExtracted: 0 as const,
      totalCostUsd: 0,
    };
    expect(
      skippedSummaryWarnings([{ ...baseAudit, skipReason: "rollup_total" }], { interestOrDividendForms: 0, digitalAssetLots: 0 }),
    ).toHaveLength(1);
    expect(
      skippedSummaryWarnings([{ ...baseAudit, skipReason: "rollup_total" }], { interestOrDividendForms: 1, digitalAssetLots: 0 }),
    ).toEqual([]);
    expect(
      skippedSummaryWarnings([{ ...baseAudit, skipReason: "digital_asset_summary" }], { interestOrDividendForms: 0, digitalAssetLots: 0 }),
    ).toHaveLength(1);
    expect(
      skippedSummaryWarnings([{ ...baseAudit, skipReason: "digital_asset_summary" }], { interestOrDividendForms: 0, digitalAssetLots: 1 }),
    ).toEqual([]);
  });

  it("distinguishes Form 1099-Q from Form 1099-R and identifies SSA-1099 during lifecycle continuation", () => {
    const qRec = {
      id: "q1",
      owner: "primary" as const,
      accountType: "529" as const,
      box1GrossDistributionCents: 100_000,
      box2EarningsCents: 20_000,
      box3BasisCents: 80_000,
      qualifiedEducationExpensesCents: 0,
      educationCreditClaimedExpensesCents: 0,
      penaltyExceptionAmountCents: 0,
      rothRolloverCents: 0,
      priorRothRolloverCents: 0,
    };
    const rRec = {
      id: "r1",
      payer: "Trust",
      owner: "primary" as const,
      box1GrossDistributionCents: 100_000,
      box2bTaxableAmountNotDetermined: false,
      box4FedWithheldCents: 0,
      box7DistributionCode: "7",
      iraSepSimple: false,
      isRothConversion: false,
      earlyDistributionException: false,
    };
    const ssaRec = { box5NetBenefitsCents: 200_000, box6FederalTaxWithheldCents: 0 };
    expect(inferRecordKind([qRec])).toBe("1099_q");
    expect(inferRecordKind([rRec])).toBe("1099_r");
    expect(inferRecordKind([ssaRec])).toBe("ssa_1099");

    const lifecycles = new WeakMap();
    const afterCorrectedQ = attachRecordLifecycles(
      [qRec],
      lifecycles,
      { lifecycle: "corrected", account: "1234", uniqueAccount: "1234", recipient: null, continuation: false },
      "normal",
      { documentIndex: 0, pageIndex: 0 },
    );
    expect(afterCorrectedQ).toBe("corrected");
    const afterR = attachRecordLifecycles(
      [rRec],
      lifecycles,
      { lifecycle: "normal", account: "1234", uniqueAccount: "1234", recipient: null, continuation: true },
      afterCorrectedQ,
      { documentIndex: 0, pageIndex: 1 },
    );
    expect(afterR).toBe("normal");
    expect(lifecycles.get(rRec)?.lifecycle).toBe("normal");
  });
});
