import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import {
  dedupeExtractedRecords,
  hasVerifiedAccountId,
  hasVerifiedLotIdentity,
  type RecordAccountIds,
  type RecordDocIds,
  type RecordIdentities,
  type RecordOwners,
  type RecordSummaryFlags,
  reconcileTxfLots,
  reconcileVerifiedExtractedLots,
} from "../../src/pipeline/dedupe.js";
import { nativeIdentityKey, pageRecordKeys } from "../../src/pipeline/ingest-records.js";
import { collectNativePageWarnings } from "../../src/pipeline/native-pdf/native-page-warnings.js";
import { nativePageRecords, nativeRecordIdentity, nativeRecordIsSummary } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { dropPartialNativeInts } from "../../src/pipeline/partial-reads.js";
import type { RecordLifecycles } from "../../src/pipeline/statement-lifecycle.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { CapitalLot, Form1099Div, Form1099Int } from "../../src/tax/core/schemas.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { dollars } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

const ENV = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" } as const;

type NativeRowInput = Record<string, unknown>;

function runNativeDedupe(pages: readonly { doc: number; page: number; ints?: NativeRowInput[]; divs?: NativeRowInput[] }[]) {
  const accounts: RecordAccountIds = new WeakMap();
  const docs: RecordDocIds = new WeakMap();
  const owners: RecordOwners = new WeakMap();
  const ids: RecordIdentities = new WeakMap();
  const summaries: RecordSummaryFlags = new WeakMap();
  const lifecycles: RecordLifecycles = new WeakMap();
  const nativeRecords = new Map<object, { documentIndex: number; pageIndex: number; kind: string }>();
  const ints: Form1099Int[] = [];
  const divs: Form1099Div[] = [];
  for (const spec of pages) {
    const parsed = NativePageExtractionSchema.parse({
      ...ENV,
      ...(spec.ints ? { form1099Ints: spec.ints } : {}),
      ...(spec.divs ? { form1099Divs: spec.divs } : {}),
    });
    const { page } = normalizePageToCents(parsed);
    for (const batch of nativePageRecords(page, `native-${spec.doc}-${spec.page}`)) {
      for (const { record, key: valueKey } of pageRecordKeys(batch)) {
        nativeRecords.set(record, { documentIndex: spec.doc, pageIndex: spec.page, kind: batch.kind });
        docs.set(record, `doc:${spec.doc}`);
        const ownerHint = nativeRecordIdentity(record)?.ownerHint;
        if (ownerHint) owners.set(record, ownerHint.trim().toLowerCase());
        if (nativeRecordIsSummary(record)) summaries.set(record, true);
        const identity = nativeIdentityKey(
          record,
          valueKey,
          "native-pdf",
          accounts,
          lifecycles,
          { documentIndex: spec.doc, pageIndex: spec.page },
          batch.kind,
        );
        ids.set(record, JSON.stringify([identity, 0]));
      }
      if (batch.kind === "1099_int") ints.push(...batch.records);
      if (batch.kind === "1099_div") divs.push(...batch.records);
    }
  }
  return dedupeExtractedRecords(
    { w2s: [], form1099Ints: ints, form1099Divs: divs },
    ids,
    accounts,
    nativeRecords,
    docs,
    owners,
    summaries,
    lifecycles,
  );
}

function makeLot(overrides: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id: "lot-1",
    source: "1099-b",
    broker: "Synthetic Broker",
    description: "ACME 10 SH",
    symbol: "ACME",
    accountId: "ACCT-90001234",
    term: "short",
    covered: true,
    dateAcquired: "2025-01-10",
    dateSold: "2025-06-15",
    proceedsCents: 200_000,
    costBasisCents: 150_000,
    washSaleDisallowedCents: 0,
    ...overrides,
  };
}

interface CorpusCase {
  name: string;
  failureClass: "cropped_scan" | "empty_1099" | "values_only_noise" | "brokerage_reconcile" | "agreeing_inconsistent";
  pages: Parameters<typeof runPdf>[0];
  expectedMinInts?: number;
  expectedIntCents?: number;
  expectedMinDivs?: number;
  expectedDivCents?: number;
  expectedMinNecs?: number;
  expectedMinMiscs?: number;
  expectWarningPattern: RegExp;
  expectReview: boolean;
}

const SYNTHETIC_CORPUS: readonly CorpusCase[] = [
  {
    name: "cropped degraded scan preserves exact cents and emits review warning",
    failureClass: "cropped_scan",
    pages: [
      {
        a: {
          pageKind: "tax_form",
          taxYear: 2025,
          legibility: "degraded",
          form1099Ints: [{ payerOrEmployerName: "Cropped Credit Union", box1Interest: "412.75" }],
        },
      },
    ],
    expectedMinInts: 1,
    expectedIntCents: 41_275,
    expectWarningPattern: /degraded scan legibility/i,
    expectReview: true,
  },
  {
    name: "empty 1099 tax_form page triggers empty_read warning instead of silent success",
    failureClass: "empty_1099",
    pages: [{ a: { ...ENV, formTypes: ["1099-INT"] } }],
    expectWarningPattern: /no records were extracted/i,
    expectReview: true,
  },
  {
    name: "consolidated page with valid 1099-DIV and cropped value-less 1099-INT preserves DIV and warns on empty INT",
    failureClass: "empty_1099",
    pages: [
      {
        a: {
          ...ENV,
          form1099Divs: [{ payerOrEmployerName: "Consolidated Broker", accountLast4: "4401", box1aOrdinaryDividends: "825.40" }],
          form1099Ints: [{ payerOrEmployerName: "Consolidated Broker", accountLast4: "4401" }],
        },
      },
    ],
    expectedMinDivs: 1,
    expectedDivCents: 82_540,
    expectWarningPattern: /no printed dollar amounts/i,
    expectReview: true,
  },
  {
    name: "values-only page mislabeled blank by extractor is promoted and never silently dropped",
    failureClass: "values_only_noise",
    pages: [
      {
        a: {
          pageKind: "blank",
          taxYear: 2025,
          legibility: "clear",
          form1099Ints: [{ payerOrEmployerName: "Values Only Bank", box1Interest: "93.18" }],
        },
      },
    ],
    expectedMinInts: 1,
    expectedIntCents: 9_318,
    expectWarningPattern: /.*/,
    expectReview: false,
  },
  {
    name: "noise-borderline disagreement between tax_form and blank escalates with review",
    failureClass: "values_only_noise",
    pages: [
      {
        a: { ...ENV, form1099Ints: [{ payerOrEmployerName: "Borderline Bank", box1Interest: "250.00" }] },
        b: { pageKind: "blank", taxYear: 2025, legibility: "clear" },
        tie: { pageKind: "blank", taxYear: 2025, legibility: "clear" },
      },
    ],
    expectWarningPattern: /no records were extracted|verify/i,
    expectReview: true,
  },
  {
    name: "brokerage summary and detail lot mismatch surfaces actionable warning",
    failureClass: "brokerage_reconcile",
    pages: [
      {
        a: {
          ...ENV,
          form1099BSummaries: [
            {
              payerOrEmployerName: "Synthetic Brokerage",
              accountLast4: "8812",
              term: "short",
              covered: true,
              proceeds: "5000.00",
              basis: "4000.00",
              rowCount: 2,
            },
          ],
          capitalLots: [
            {
              source: "1099-b",
              payerOrEmployerName: "Synthetic Brokerage",
              accountLast4: "8812",
              term: "short",
              covered: true,
              proceeds: "2000.00",
              basis: "1500.00",
              gainLoss: "500.00",
            },
          ],
        },
      },
    ],
    expectWarningPattern: /broker summary and overlapping sale details disagree/i,
    expectReview: true,
  },
  {
    name: "agreeing-but-wrong 1099-INT where Box 9 PAB exceeds Box 8 tax-exempt warns",
    failureClass: "agreeing_inconsistent",
    pages: [
      {
        a: {
          ...ENV,
          form1099Ints: [
            {
              payerOrEmployerName: "Muni Bank",
              box1Interest: "10.00",
              box8TaxExemptInterest: "50.00",
              box9PrivateActivityBondInterest: "75.00",
            },
          ],
        },
      },
    ],
    expectedMinInts: 1,
    expectedIntCents: 1_000,
    expectWarningPattern: /1099-INT private activity bond interest exceeds tax-exempt interest/i,
    expectReview: true,
  },
  {
    name: "agreeing-but-wrong 1099-INT with Box 6 foreign tax and missing anchor interest boxes warns",
    failureClass: "agreeing_inconsistent",
    pages: [{ a: { ...ENV, form1099Ints: [{ payerOrEmployerName: "Foreign Bank", box6ForeignTaxPaid: "45.00" }] } }],
    expectedMinInts: 1,
    expectedIntCents: 0,
    expectWarningPattern: /1099-INT secondary box amounts were reported without an anchor/i,
    expectReview: true,
  },
  {
    name: "agreeing-but-wrong 1099-DIV where Box 5 199A, Box 2b 1250, and Box 13 PAB exceed anchors warns",
    failureClass: "agreeing_inconsistent",
    pages: [
      {
        a: {
          ...ENV,
          form1099Divs: [
            {
              payerOrEmployerName: "REIT Fund",
              box1aOrdinaryDividends: "100.00",
              box5Section199aDividends: "150.00",
              box2aCapitalGainDistributions: "20.00",
              box2bUnrecap1250Gain: "40.00",
              box12ExemptInterestDividends: "10.00",
              box13SpecifiedPrivateActivityBondInterest: "25.00",
            },
          ],
        },
      },
    ],
    expectedMinDivs: 1,
    expectedDivCents: 10_000,
    expectWarningPattern: /1099-DIV Section 199A dividends exceed ordinary dividends/i,
    expectReview: true,
  },
  {
    name: "agreeing-but-wrong 1099-NEC where Box 4 withholding exceeds Box 1 compensation warns",
    failureClass: "agreeing_inconsistent",
    pages: [
      { a: { ...ENV, form1099Necs: [{ payerOrEmployerName: "Client LLC", box1NonemployeeComp: "1000.00", box4FedWithheld: "1500.00" }] } },
    ],
    expectedMinNecs: 1,
    expectWarningPattern: /1099-NEC federal withholding exceeds Box 1 nonemployee compensation/i,
    expectReview: true,
  },
  {
    name: "agreeing-but-wrong 1099-MISC where Box 4 withholding exceeds gross income warns",
    failureClass: "agreeing_inconsistent",
    pages: [{ a: { ...ENV, form1099Miscs: [{ payerOrEmployerName: "Royalty Co", box2Royalties: "200.00", box4FedWithheld: "300.00" }] } }],
    expectedMinMiscs: 1,
    expectWarningPattern: /1099-MISC federal withholding exceeds income in Boxes 1, 2, 3, 5, 6, and 8/i,
    expectReview: true,
  },
];

describe("offline synthetic extraction completeness regression corpus", () => {
  it("enforces zero silent drops across every corpus failure class", async () => {
    for (const item of SYNTHETIC_CORPUS) {
      const { result } = await runPdf(item.pages);
      const pdfAudit = result.audit.slice(0, item.pages.length);
      if (item.expectedMinInts !== undefined) {
        expect(result.taxInput.form1099Ints.length, item.name).toBeGreaterThanOrEqual(item.expectedMinInts);
        if (item.expectedIntCents !== undefined) {
          expect(sumSafeCents(result.taxInput.form1099Ints.map((r) => r.box1InterestCents)), item.name).toBe(item.expectedIntCents);
        }
      }
      if (item.expectedMinDivs !== undefined) {
        expect(result.taxInput.form1099Divs.length, item.name).toBeGreaterThanOrEqual(item.expectedMinDivs);
        if (item.expectedDivCents !== undefined) {
          expect(sumSafeCents(result.taxInput.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents)), item.name).toBe(
            item.expectedDivCents,
          );
        }
      }
      if (item.expectedMinNecs !== undefined) {
        expect((result.taxInput.form1099Necs ?? []).length, item.name).toBeGreaterThanOrEqual(item.expectedMinNecs);
      }
      if (item.expectedMinMiscs !== undefined) {
        expect((result.taxInput.form1099Miscs ?? []).length, item.name).toBeGreaterThanOrEqual(item.expectedMinMiscs);
      }
      if (item.expectReview) {
        const flagged = pdfAudit.some((entry) => entry.needsHumanReview === true || entry.outcome === "unresolved");
        expect(flagged, `${item.name}: expected needsHumanReview/unresolved`).toBe(true);
        const matchedWarning = result.importWarnings.some((w) => item.expectWarningPattern.test(w.message));
        expect(matchedWarning, `${item.name}: expected actionable warning`).toBe(true);
      }
    }
  });
});

describe("completeness warnings reach users without flagging legitimate forms", () => {
  it("surfaces ambiguity and summary-mismatch warnings in the ingest result", async () => {
    const bank = { payerOrEmployerName: "Dual Account Bank" };
    const ambiguous = [
      { ...bank, accountLast4: "1111", box1Interest: "100.00", box4FedWithheld: "10.00" },
      { ...bank, accountLast4: "2222", box1Interest: "100.00", box4FedWithheld: "10.00" },
      { ...bank, box1Interest: "100.00" },
    ];
    const mismatched = [
      { payerOrEmployerName: "Summary Broker", accountLast4: "3001", box1aOrdinaryDividends: "100.00" },
      { payerOrEmployerName: "Summary Broker", accountLast4: "3002", box1aOrdinaryDividends: "200.00" },
      { payerOrEmployerName: "Summary Broker", box1aOrdinaryDividends: "450.00", isSummary: true },
    ];
    const { result } = await runPdf([{ a: { ...ENV, form1099Ints: ambiguous, form1099Divs: mismatched } }]);
    const surfaced = (pattern: RegExp) => result.importWarnings.filter((w) => pattern.test(w.message)).map((w) => w.filename);
    expect(surfaced(/1099-INT for Dual Account Bank has ambiguous account attribution/)).toEqual(["Document 1"]);
    expect(surfaced(/1099-DIV summary for Summary Broker does not equal the sum/)).toEqual(["Document 1"]);
  });

  it("accepts subset boxes up to their containing box and flags one cent more", () => {
    const messages = (forms: Record<string, unknown>) =>
      collectNativePageWarnings(normalizePageToCents(NativePageExtractionSchema.parse({ ...ENV, ...forms })).page, 2025).map(
        (w) => w.message,
      );
    const forms = (subset: string) => ({
      form1099Ints: [{ box8TaxExemptInterest: "50.00", box9PrivateActivityBondInterest: subset }],
      form1099Divs: [
        {
          box1aOrdinaryDividends: "50.00",
          box5Section199aDividends: subset,
          box2aCapitalGainDistributions: "50.00",
          box2bUnrecap1250Gain: subset,
          box12ExemptInterestDividends: "50.00",
          box13SpecifiedPrivateActivityBondInterest: subset,
        },
      ],
      form1099Necs: [{ box1NonemployeeComp: "50.00", box4FedWithheld: subset }],
      form1099Miscs: [{ box1Rents: "20.00", box8SubstitutePayments: "30.00", box4FedWithheld: subset }],
    });
    expect(messages(forms("50.00"))).toEqual([]);
    expect(messages(forms("50.01"))).toHaveLength(6);
    const unmodeledIncome = messages({ form1099Miscs: [{ box4FedWithheld: "2400.00" }] });
    expect(unmodeledIncome).toEqual([expect.stringMatching(/income in other boxes is not imported/)]);
  });
});

describe("ambiguous attribution and summary reconciliation never silently drop income", () => {
  it("retains cropped unnumbered 1099-INT matching two distinct accounts and emits an actionable ambiguity warning", () => {
    const out = runNativeDedupe([
      {
        doc: 0,
        page: 0,
        ints: [
          { payerOrEmployerName: "Dual Account Bank", accountLast4: "1111", box1Interest: "100.00", box4FedWithheld: "10.00" },
          { payerOrEmployerName: "Dual Account Bank", accountLast4: "2222", box1Interest: "100.00", box4FedWithheld: "10.00" },
          { payerOrEmployerName: "Dual Account Bank", box1Interest: "100.00" },
        ],
      },
    ]);
    expect(out.form1099Ints).toHaveLength(3);
    expect(sumSafeCents(out.form1099Ints.map((r) => r.box1InterestCents))).toBe(30_000);
    expect(out.ambiguityWarnings.some((w) => /ambiguous account attribution/i.test(w.message))).toBe(true);
  });

  it("retains richer unknown-payer read matching two named payers and emits an actionable payer ambiguity warning", () => {
    const out = runNativeDedupe([
      {
        doc: 0,
        page: 0,
        ints: [
          { payerOrEmployerName: "Alpha Bank", box1Interest: "75.00" },
          { payerOrEmployerName: "Beta Bank", box1Interest: "75.00" },
          { payerOrEmployerName: "Unknown payer", box1Interest: "75.00", box4FedWithheld: "5.00" },
        ],
      },
    ]);
    expect(out.form1099Ints).toHaveLength(3);
    expect(out.ambiguityWarnings.some((w) => /ambiguous payer attribution/i.test(w.message))).toBe(true);
  });

  it("never drops a zero-anchor 1099-INT vacuously when it shares no positive box with a richer record", () => {
    const rich: Form1099Int = {
      id: "int-rich",
      payer: "Treasury Bank",
      box1InterestCents: 0,
      box3UsTreasuryInterestCents: 50_000,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    };
    const zeroAnchor: Form1099Int = {
      id: "int-zero",
      payer: "Treasury Bank",
      box1InterestCents: 0,
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    };
    const native = new Set<object>([rich, zeroAnchor]);
    const docs = new WeakMap<object, string>([
      [rich, "doc:0"],
      [zeroAnchor, "doc:0"],
    ]);
    expect(dropPartialNativeInts([rich, zeroAnchor], native, undefined, undefined, docs)).toHaveLength(2);
  });

  it("retains mismatched consolidated 1099 summary and emits an actionable reconciliation warning", () => {
    const out = runNativeDedupe([
      {
        doc: 0,
        page: 0,
        ints: [
          { payerOrEmployerName: "Consolidated Bank", accountLast4: "1001", box1Interest: "100.00" },
          { payerOrEmployerName: "Consolidated Bank", accountLast4: "1002", box1Interest: "200.00" },
          { payerOrEmployerName: "Consolidated Bank", box1Interest: "450.00", isSummary: true },
        ],
      },
    ]);
    expect(out.form1099Ints).toHaveLength(3);
    expect(sumSafeCents(out.form1099Ints.map((r) => r.box1InterestCents))).toBe(75_000);
    expect(out.ambiguityWarnings.some((w) => /does not equal the sum of its numbered accounts/i.test(w.message))).toBe(true);
  });

  it("rejects placeholder account IDs and placeholder brokers so distinct lots are never silently dropped", () => {
    const placeholders = ["Unknown", "N/A", "na", "None", "Redacted", "Missing", "Unassigned", "-"];
    for (const value of placeholders) {
      expect(hasVerifiedAccountId(value)).toBe(false);
      expect(hasVerifiedLotIdentity(makeLot({ accountId: value }))).toBe(false);
      expect(hasVerifiedLotIdentity(makeLot({ broker: value }))).toBe(false);
    }
    const lotA = makeLot({ id: "a", accountId: "Unknown" });
    const lotB = makeLot({ id: "b", accountId: "Unknown" });
    const reconciled = reconcileVerifiedExtractedLots([lotA], [lotB]);
    expect(reconciled.kept).toHaveLength(1);
    expect(reconciled.dropped).toBe(0);
    expect(reconciled.ambiguous).toBe(1);

    const unknownBroker = reconcileVerifiedExtractedLots(
      [makeLot({ id: "pdf", broker: "Unknown broker" })],
      [makeLot({ id: "csv", broker: "Unknown broker" })],
    );
    expect(unknownBroker).toMatchObject({ dropped: 0, ambiguous: 1 });

    for (const legitimate of ["NA-1234567", "Unknown-7654321", "10-20-30-40"]) expect(hasVerifiedAccountId(legitimate)).toBe(true);
    for (const legitimate of ["Bank of Nashville", "Smith-Barnes", "None Such Capital"])
      expect(hasVerifiedLotIdentity(makeLot({ broker: legitimate }))).toBe(true);

    const txfCounts = new Map<string, number>();
    const first = reconcileTxfLots([lotA], txfCounts);
    const second = reconcileTxfLots([lotB], txfCounts);
    expect(first.kept).toHaveLength(1);
    expect(second.kept).toHaveLength(1);
    expect(second.dropped).toBe(0);
  });

  it("reports ambiguous overlap when an extracted PDF lot matches a structured CSV lot with missing or masked account ID", () => {
    const pdfLot = makeLot({ id: "pdf-1", accountId: "****1234" });
    const csvUnverified = makeLot({ id: "csv-1", accountId: undefined });
    const csvMasked = makeLot({ id: "csv-2", accountId: "****1234" });
    for (const structured of [csvUnverified, csvMasked]) {
      const out = reconcileVerifiedExtractedLots([pdfLot], [structured]);
      expect(out.kept).toEqual([pdfLot]);
      expect(out.dropped).toBe(0);
      expect(out.ambiguous).toBe(1);
    }
  });
});

describe("property: duplicate vs distinct same-payer 1099s conserve exact cents with zero silent drops", () => {
  it("collapses exact same-account duplicates while preserving every distinct account and owner", () => {
    runProperty({
      name: "same-payer-duplicate-vs-distinct-cent-conservation",
      runs: 40,
      baseSeed: 0xc0a9_0001,
      generate: (rng) => ({
        centsA: rng.int(100, 500_000),
        centsB: rng.int(100, 500_000),
        dupCount: rng.int(1, 3),
        distinctAccounts: rng.bool(),
      }),
      check: ({ centsA, centsB, dupCount, distinctAccounts }) => {
        const acctA = "1001";
        const acctB = distinctAccounts ? "2002" : "1001";
        const ownerB = distinctAccounts ? "primary" : "spouse";
        const rowA = { payerOrEmployerName: "Property Bank", accountLast4: acctA, ownerHint: "primary", box1Interest: dollars(centsA) };
        const rowB = { payerOrEmployerName: "Property Bank", accountLast4: acctB, ownerHint: ownerB, box1Interest: dollars(centsB) };
        const pages = [
          ...Array.from({ length: dupCount }, (_, i) => ({ doc: 0, page: i, ints: [rowA] })),
          { doc: 0, page: dupCount, ints: [rowB] },
        ];
        const out = runNativeDedupe(pages);
        expect(out.form1099Ints).toHaveLength(2);
        expect(sumSafeCents(out.form1099Ints.map((r) => r.box1InterestCents))).toBe(sumSafeCents([centsA, centsB]));
        expect(out.duplicatesDropped).toBe(dupCount - 1);
      },
    });
  });

  it("preserves exact cent totals for distinct same-payer accounts when an explicit matching summary is dropped", () => {
    runProperty({
      name: "multi-account-summary-collapse-vs-mismatch",
      runs: 40,
      baseSeed: 0xc0a9_0002,
      generate: (rng) => ({ centsA: rng.int(100, 300_000), centsB: rng.int(100, 300_000), delta: rng.pick([0, 1, 500, 10_000]) }),
      check: ({ centsA, centsB, delta }) => {
        const sumCents = sumSafeCents([centsA, centsB]);
        const summaryCents = sumSafeCents([sumCents, delta]);
        const out = runNativeDedupe([
          {
            doc: 0,
            page: 0,
            divs: [
              { payerOrEmployerName: "Summary Broker", accountLast4: "3001", box1aOrdinaryDividends: dollars(centsA) },
              { payerOrEmployerName: "Summary Broker", accountLast4: "3002", box1aOrdinaryDividends: dollars(centsB) },
              { payerOrEmployerName: "Summary Broker", box1aOrdinaryDividends: dollars(summaryCents), isSummary: true },
            ],
          },
        ]);
        if (delta === 0) {
          expect(out.form1099Divs).toHaveLength(2);
          expect(sumSafeCents(out.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents))).toBe(sumCents);
          expect(out.ambiguityWarnings).toEqual([]);
        } else {
          expect(out.form1099Divs).toHaveLength(3);
          expect(sumSafeCents(out.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents))).toBe(sumSafeCents([sumCents, summaryCents]));
          expect(out.ambiguityWarnings).toHaveLength(1);
        }
      },
    });
  });
});
