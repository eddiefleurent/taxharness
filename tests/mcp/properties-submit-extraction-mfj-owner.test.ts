import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { reconcileNativePdfDocuments } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { MAX_OWNER_NAMES } from "../../src/redaction/index.js";
import { type FilingStatus, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";

const PRIMARY_NAME = "Jordan Primary";
const SPOUSE_NAME = "Alex Spouse";
const DOC_ID = `taxharness-pdf-v1:1:${"a".repeat(64)}`;
const NOW = "2026-05-01T00:00:00.000Z";
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-mfj-owner-")));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

function parsePayload(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const ELEVEN_NON_W2_FORMS: ReadonlyArray<{
  key: string;
  draftKey: string;
  ownerField: "owner" | "recipient";
  row: (recipientName?: string) => Record<string, unknown>;
}> = [
  {
    key: "form1099Rs",
    draftKey: "form1099Rs",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "Retirement Trust",
      ...(recipientName ? { recipientName } : {}),
      box1GrossDistribution: "12000.00",
      box2aTaxableAmount: "12000.00",
      box7DistributionCode: "7",
    }),
  },
  {
    key: "form1099Necs",
    draftKey: "form1099Necs",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "Consulting Client LLC",
      ...(recipientName ? { recipientName } : {}),
      box1NonemployeeComp: "15000.00",
    }),
  },
  {
    key: "form1099Miscs",
    draftKey: "form1099Miscs",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "Media Studio Inc",
      ...(recipientName ? { recipientName } : {}),
      box3OtherIncome: "4200.00",
    }),
  },
  {
    key: "form1099Gs",
    draftKey: "form1099Gs",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "State Labor Dept",
      ...(recipientName ? { recipientName } : {}),
      box1Unemployment: "3600.00",
    }),
  },
  {
    key: "form1099Ks",
    draftKey: "form1099Ks",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "Card Processor Inc",
      ...(recipientName ? { recipientName } : {}),
      box1aGrossAmount: "8500.00",
    }),
  },
  {
    key: "formW2Gs",
    draftKey: "formW2Gs",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "Grand Resort Casino",
      ...(recipientName ? { recipientName } : {}),
      box1GrossWinnings: "2500.00",
    }),
  },
  {
    key: "form1098Es",
    draftKey: "form1098Es",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "Education Loan Servicer",
      ...(recipientName ? { recipientName } : {}),
      box1StudentLoanInterest: "1800.00",
    }),
  },
  {
    key: "form1099Qs",
    draftKey: "form1099Qs",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "State 529 Plan",
      ...(recipientName ? { recipientName } : {}),
      box1GrossDistribution: "5000.00",
      box2Earnings: "1200.00",
      box3Basis: "3800.00",
    }),
  },
  {
    key: "form1099SAs",
    draftKey: "form1099SAs",
    ownerField: "owner",
    row: (recipientName) => ({
      payerOrEmployerName: "Health Savings Bank",
      ...(recipientName ? { recipientName } : {}),
      box1GrossDistribution: "1600.00",
      box3DistributionCode: "1",
    }),
  },
  {
    key: "ssa1099s",
    draftKey: "ssa1099s",
    ownerField: "recipient",
    row: (recipientName) => ({
      payerOrEmployerName: "Social Security Administration",
      ...(recipientName ? { recipientName } : {}),
      box5NetBenefits: "24000.00",
    }),
  },
  {
    key: "scheduleK1s",
    draftKey: "scheduleK1s",
    ownerField: "owner",
    row: (recipientName) => ({
      k1Form: "1065",
      payerOrEmployerName: "Venture Partners LP",
      ...(recipientName ? { recipientName } : {}),
      k1OrdinaryBusiness: "9500.00",
    }),
  },
];

describe("submit extraction MFJ owner hints and uncertain owner findings", () => {
  it("computes exact 2025 MFJ Schedule SE and total federal tax when spouse 1099-NEC is attributed via primaryNames and spouseNames", async () => {
    const documents = [
      {
        w2s: [
          {
            payerOrEmployerName: "Primary Tech Corp",
            employeeName: PRIMARY_NAME,
            box1Wages: "180000.00",
            box3SsWages: "176100.00",
            box4SsWithheld: "10918.20",
            box5MedicareWages: "180000.00",
            box6MedicareWithheld: "2610.00",
          },
        ],
      },
      { form1099Necs: [{ payerOrEmployerName: "Spouse Consulting Client", recipientName: SPOUSE_NAME, box1NonemployeeComp: "60000.00" }] },
    ];

    const withHints = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      documents,
    });
    expect(withHints.isError).toBeUndefined();
    const hintedPayload = parsePayload(withHints);
    expect(hintedPayload.needs_review).toEqual([]);
    const hintedDraft = TaxReturnInputSchema.parse(hintedPayload.draft);
    expect(hintedDraft.w2s[0]?.owner).toBe("primary");
    expect(hintedDraft.w2s[0]?.ownerUncertain).toBe(false);
    expect(hintedDraft.form1099Necs[0]?.owner).toBe("spouse");

    const hintedCalc = calculateReturn(hintedDraft);
    expect(hintedCalc.federal.seTaxCents).toBe(847_773);
    expect(hintedCalc.federal.totalTaxCents).toBe(4_078_969);

    const withoutHints = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", documents });
    expect(withoutHints.isError).toBeUndefined();
    const unhintedPayload = parsePayload(withoutHints);
    const reviews = unhintedPayload.needs_review as Array<{ code: string }>;
    expect(reviews.some((entry) => entry.code === "owner_uncertain")).toBe(true);
    const unhintedCalc = calculateReturn(TaxReturnInputSchema.parse(unhintedPayload.draft));
    expect(unhintedCalc.federal.seTaxCents).toBe(160_689);
    expect(unhintedCalc.federal.totalTaxCents).toBe(3_452_348);
  });

  it("matches independent Schedule SE oracle across random primary W-2 wages above OASDI cap and spouse 1099-NEC amounts", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 180_000, max: 300_000 }),
        fc.integer({ min: 10_000, max: 120_000 }),
        async (primaryWagesDollars, spouseNecDollars) => {
          const hinted = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfj",
            primaryNames: PRIMARY_NAME,
            spouseNames: SPOUSE_NAME,
            documents: [
              {
                w2s: [
                  {
                    payerOrEmployerName: "Primary Co",
                    employeeName: PRIMARY_NAME,
                    box1Wages: `${primaryWagesDollars}.00`,
                    box3SsWages: "176100.00",
                    box5MedicareWages: `${primaryWagesDollars}.00`,
                  },
                ],
                form1099Necs: [
                  { payerOrEmployerName: "Spouse Client", recipientName: SPOUSE_NAME, box1NonemployeeComp: `${spouseNecDollars}.00` },
                ],
              },
            ],
          });
          expect(hinted.isError).toBeUndefined();
          const payload = parsePayload(hinted);
          expect(payload.needs_review).toEqual([]);
          const calc = calculateReturn(TaxReturnInputSchema.parse(payload.draft));
          const netSeCents = Math.round(spouseNecDollars * 100 * 0.9235);
          const expectedSeTaxCents = Math.round(netSeCents * 0.124) + Math.round(netSeCents * 0.029);
          expect(Math.abs(calc.federal.seTaxCents - expectedSeTaxCents)).toBeLessThanOrEqual(2);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("attributes W-2 and all eleven non-W-2 form types to spouse from primaryNames and spouseNames with zero owner_uncertain findings", async () => {
    const documents = [
      { w2s: [{ payerOrEmployerName: "Spouse Employer", employeeName: SPOUSE_NAME, box1Wages: "75000.00" }] },
      ...ELEVEN_NON_W2_FORMS.map((spec) => ({ [spec.key]: [spec.row(SPOUSE_NAME)] })),
    ];

    const result = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      documents,
    });
    expect(result.isError).toBeUndefined();
    const payload = parsePayload(result);
    const reviews = payload.needs_review as Array<{ code: string }>;
    expect(reviews.filter((entry) => entry.code === "owner_uncertain")).toEqual([]);
    const draft = payload.draft as Record<string, Array<Record<string, unknown>>>;
    expect(draft.w2s?.[0]?.owner).toBe("spouse");
    expect(draft.w2s?.[0]?.ownerUncertain).toBe(false);
    for (const spec of ELEVEN_NON_W2_FORMS) {
      const records = draft[spec.draftKey] ?? [];
      expect(records).toHaveLength(1);
      expect(records[0]?.[spec.ownerField]).toBe("spouse");
    }
  });

  it("emits owner_uncertain finding and warning and keeps workspace filingReadiness draft for each of the eleven MFJ non-W-2 forms without hints", async () => {
    for (const spec of ELEVEN_NON_W2_FORMS) {
      const root = makeTempDir();
      const household = createHousehold(root, "MFJ Owner Check", NOW);
      const created = createHubReturn(root, {
        householdId: household.id,
        label: `2025 ${spec.key}`,
        taxYear: 2025,
        input: { taxYear: 2025, filingStatus: "mfj", state: "TX" },
        now: NOW,
      });

      const submitted = await dispatchLocalSubmitExtraction(
        {
          workspace: created.workspaceId,
          expectedRevision: 1,
          includeInput: true,
          taxYear: 2025,
          filingStatus: "mfj",
          documents: [{ [spec.key]: [spec.row(SPOUSE_NAME)] }],
        },
        { root, now: () => NOW },
      );
      expect(submitted.isError).toBeUndefined();
      const payload = parsePayload(submitted);
      const draft = payload.draft as Record<string, Array<Record<string, unknown>>>;
      expect(draft[spec.draftKey]?.[0]?.[spec.ownerField]).toBe("primary");
      const reviews = payload.needs_review as Array<{ code: string }>;
      const warnings = payload.warnings as Array<{ code: string }>;
      expect(reviews.some((entry) => entry.code === "owner_uncertain")).toBe(true);
      expect(warnings.some((entry) => entry.code === "owner_uncertain")).toBe(true);

      const statusRes = await dispatchWorkspaceTool(
        "taxharness_workspace_status",
        { workspace: created.workspaceId },
        { root, now: () => NOW },
      );
      expect(statusRes.isError).toBeUndefined();
      const statusPayload = parsePayload(statusRes);
      expect(statusPayload.filingReadiness).toBe("draft");
      const blockingReasons = statusPayload.blockingReasons as Array<{ code: string }>;
      expect(blockingReasons.some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
    }
  });

  it("accepts primaryNames and spouseNames in staged batch start and applies them on finalize", async () => {
    const root = makeTempDir();
    const staged = createStagedSubmit({ root });
    const started = await staged.dispatch({
      action: "start",
      documentId: DOC_ID,
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
    });
    expect(started.isError).toBeUndefined();
    const token = String(parsePayload(started).token ?? "");

    const appended = await staged.dispatch({
      action: "append",
      token,
      documents: [
        {
          documentId: DOC_ID,
          pageNumber: 1,
          form1099Necs: [{ payerOrEmployerName: "Batch Client LLC", recipientName: SPOUSE_NAME, box1NonemployeeComp: "60000.00" }],
        },
      ],
    });
    expect(appended.isError).toBeUndefined();

    const finalized = await staged.dispatch({ action: "finalize", token });
    expect(finalized.isError).toBeUndefined();
    const finalMeta = parsePayload(finalized);
    expect(finalMeta.reviewCount).toBe(0);

    const readRes = await staged.dispatch({ action: "read", token, offset: 0 });
    expect(readRes.isError).toBeUndefined();
    const readJson = JSON.parse(String(parsePayload(readRes).json ?? "{}")) as {
      draft: { form1099Necs: Array<{ owner: string }> };
      needs_review: unknown[];
    };
    expect(readJson.draft.form1099Necs[0]?.owner).toBe("spouse");
    expect(readJson.needs_review).toEqual([]);

    const tooManyNames = Array.from({ length: MAX_OWNER_NAMES + 1 }, (_, i) => `Person ${i}`);
    const badStart = await staged.dispatch({
      action: "start",
      documentId: DOC_ID,
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: tooManyNames,
    });
    expect(badStart.isError).toBe(true);
  });

  it("emits no owner_uncertain findings on single, hoh, or mfs returns without name hints", async () => {
    const statuses: readonly FilingStatus[] = ["single", "hoh", "mfs"];
    for (const filingStatus of statuses) {
      const documents = ELEVEN_NON_W2_FORMS.map((spec) => ({ [spec.key]: [spec.row(PRIMARY_NAME)] }));
      const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus, documents });
      expect(result.isError).toBeUndefined();
      const payload = parsePayload(result);
      const reviews = payload.needs_review as Array<{ code: string }>;
      expect(reviews.filter((entry) => entry.code === "owner_uncertain")).toEqual([]);
      const draft = payload.draft as Record<string, Array<Record<string, unknown>>>;
      for (const spec of ELEVEN_NON_W2_FORMS) {
        expect(draft[spec.draftKey]?.[0]?.[spec.ownerField]).toBe("primary");
      }
    }
  });

  it("rejects invalid or oversized primaryNames and spouseNames on direct submit", async () => {
    const tooMany = Array.from({ length: MAX_OWNER_NAMES + 1 }, (_, i) => `Name ${i}`);
    const overLimit = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: tooMany,
      documents: [{ form1099Necs: [{ payerOrEmployerName: "Client", box1NonemployeeComp: "1000.00" }] }],
    });
    expect(overLimit.isError).toBe(true);

    const overChars = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      spouseNames: "a".repeat(8193),
      documents: [{ form1099Necs: [{ payerOrEmployerName: "Client", box1NonemployeeComp: "1000.00" }] }],
    });
    expect(overChars.isError).toBe(true);
  });

  it("propagates MFJ non-W-2 ownership uncertainty in reconcileNativePdfDocuments into importWarnings and needsHumanReview", () => {
    const runReconcile = (
      key: string,
      row: Record<string, unknown>,
      filingStatus: FilingStatus,
      hints?: { primaryNames?: string[]; spouseNames?: string[] },
    ): PageStageResult => {
      const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", [key]: [row] });
      const page = normalizePageToCents(parsed).page;
      const result: PageStageResult = {
        audit: {
          filename: "doc.pdf",
          pageIndex: 0,
          triage: { formType: "tax_data", formTypeConfidence: 1, route: "extract", model: "test", costUsd: 0 },
          skippedAsNoise: false,
          modelUsed: "test",
          escalated: false,
          recordsExtracted: 0,
          totalCostUsd: 0,
          needsHumanReview: false,
          outcome: "nothing_to_import",
        },
        importWarnings: [],
        unsupportedForms: [],
        records: null,
        nativePage: page,
        pageIdentity: "native-pdf",
        pagesNeedingReview: 0,
      };
      reconcileNativePdfDocuments(
        [{ filename: "doc.pdf", documentIndex: 1, pageIndex: 0, page: "", isPdf: true }],
        [result],
        hints,
        filingStatus,
      );
      return result;
    };

    for (const spec of ELEVEN_NON_W2_FORMS) {
      const uncertain = runReconcile(spec.key, spec.row(SPOUSE_NAME), "mfj");
      expect(uncertain.audit.needsHumanReview).toBe(true);
      expect(uncertain.pagesNeedingReview).toBe(1);
      expect(uncertain.importWarnings.some((w) => w.message.includes("defaulted to primary"))).toBe(true);

      const resolved = runReconcile(spec.key, spec.row(SPOUSE_NAME), "mfj", { primaryNames: [PRIMARY_NAME], spouseNames: [SPOUSE_NAME] });
      expect(resolved.audit.needsHumanReview).toBe(false);
      expect(resolved.importWarnings.some((w) => w.message.includes("defaulted to primary"))).toBe(false);

      const single = runReconcile(spec.key, spec.row(PRIMARY_NAME), "single");
      expect(single.audit.needsHumanReview).toBe(false);
      expect(single.importWarnings.some((w) => w.message.includes("defaulted to primary"))).toBe(false);
    }
  });

  it("flags every unmatched owner on a declared or default joint return and always cites the submitted page", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ELEVEN_NON_W2_FORMS),
        fc.constantFrom("implicit", "argument", "draft", "single"),
        fc.constantFrom(undefined, "Casey Unlisted", SPOUSE_NAME),
        fc.boolean(),
        fc.integer({ min: 1, max: 400 }),
        async (spec, declaration, recipient, roster, pageNumber) => {
          const result = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            ...(declaration === "argument" ? { filingStatus: "mfj" } : {}),
            ...(declaration === "single" ? { filingStatus: "single" } : {}),
            ...(declaration === "draft" ? { draft: { taxYear: 2025, filingStatus: "mfj", state: "TX" } } : {}),
            ...(roster ? { primaryNames: [PRIMARY_NAME], spouseNames: [SPOUSE_NAME] } : {}),
            documents: [{ pageNumber, [spec.key]: [spec.row(recipient)] }],
          });
          expect(result.isError).toBeUndefined();
          const payload = parsePayload(result);
          const matched = roster && recipient === SPOUSE_NAME;
          const expected = declaration !== "single" && !matched;
          for (const list of [payload.needs_review, payload.warnings]) {
            const flagged = (list as Array<{ code: string; pageNumber?: number }>).filter((entry) => entry.code === "owner_uncertain");
            expect(flagged.map((entry) => entry.pageNumber)).toEqual(expected ? [pageNumber] : []);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it("attributes submitted 1099-B, 1099-DA, and 1099-B summary lots via ownerHints and excludes spouse gains on TY2025 MFS", async () => {
    const primaryW2 = { payerOrEmployerName: "Primary Corp", employeeName: PRIMARY_NAME, box1Wages: "100000.00" };
    const lot = (payerOrEmployerName: string, term: "short" | "long", proceeds: string, basis: string, extra: Record<string, unknown>) => ({
      payerOrEmployerName,
      term,
      covered: true,
      proceeds,
      basis,
      ...extra,
    });
    const brokerDocs = [
      {
        w2s: [primaryW2],
        capitalLots: [
          lot("Spouse Equity Broker", "long", "150000.00", "100000.00", { source: "1099-b", recipientName: SPOUSE_NAME }),
          lot("Spouse Crypto Exchange", "short", "50000.00", "30000.00", { source: "crypto", recipientName: SPOUSE_NAME }),
          lot("Primary Equity Broker", "long", "20000.00", "20000.00", { source: "1099-b", recipientName: PRIMARY_NAME }),
          lot("Joint Equity Broker", "long", "10000.00", "10000.00", { source: "1099-b", ownerHint: "joint" }),
        ],
        form1099BSummaries: [
          lot("Spouse Summary Broker", "short", "15000.00", "5000.00", { recipientName: SPOUSE_NAME }),
          lot("Primary Summary Broker", "long", "8000.00", "8000.00", { recipientName: PRIMARY_NAME }),
        ],
      },
    ];
    const hinted = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfs",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      documents: brokerDocs,
    });
    expect(hinted.isError).toBeUndefined();
    const hintedDraft = TaxReturnInputSchema.parse(parsePayload(hinted).draft);
    const ownerByBroker = Object.fromEntries(hintedDraft.capitalLots.map((item) => [item.broker, item.owner]));
    expect(ownerByBroker).toEqual({
      "Spouse Equity Broker": "spouse",
      "Spouse Crypto Exchange": "spouse",
      "Spouse Summary Broker": "spouse",
      "Primary Equity Broker": "primary",
      "Primary Summary Broker": "primary",
      "Joint Equity Broker": "joint",
    });

    const baseline = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        w2s: [{ id: "w2-1", employer: "Primary Corp", owner: "primary", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      }),
    );
    const hintedCalc = calculateReturn(hintedDraft);
    expect(hintedCalc.federal.agiCents).toBe(baseline.federal.agiCents);
    expect(hintedCalc.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);

    const unhinted = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfs", documents: brokerDocs });
    expect(unhinted.isError).toBeUndefined();
    const unhintedDraft = TaxReturnInputSchema.parse(parsePayload(unhinted).draft);
    const unhintedByBroker = Object.fromEntries(unhintedDraft.capitalLots.map((item) => [item.broker, item.owner]));
    expect(unhintedByBroker).toEqual({
      "Spouse Equity Broker": undefined,
      "Spouse Crypto Exchange": undefined,
      "Spouse Summary Broker": undefined,
      "Primary Equity Broker": undefined,
      "Primary Summary Broker": undefined,
      "Joint Equity Broker": "joint",
    });

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 5_000, max: 100_000 }),
        fc.integer({ min: 5_000, max: 50_000 }),
        async (ltcgDollars, stcgDollars) => {
          const submitted = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfs",
            primaryNames: [PRIMARY_NAME],
            spouseNames: [SPOUSE_NAME],
            documents: [
              {
                w2s: [primaryW2],
                capitalLots: [
                  lot("Spouse Equity Broker", "long", `${ltcgDollars + 10_000}.00`, "10000.00", {
                    source: "1099-b",
                    recipientName: SPOUSE_NAME,
                  }),
                  lot("Spouse Crypto Exchange", "short", `${stcgDollars + 5_000}.00`, "5000.00", {
                    source: "crypto",
                    recipientName: SPOUSE_NAME,
                  }),
                ],
              },
            ],
          });
          expect(submitted.isError).toBeUndefined();
          const draft = TaxReturnInputSchema.parse(parsePayload(submitted).draft);
          expect(draft.capitalLots.every((item) => item.owner === "spouse")).toBe(true);
          const calc = calculateReturn(draft);
          expect(calc.federal.agiCents).toBe(baseline.federal.agiCents);
          expect(calc.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);
        },
      ),
      { numRuns: 20 },
    );
  });
});
