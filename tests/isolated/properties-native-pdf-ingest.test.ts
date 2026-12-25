import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import { normalizePageToCents, parseMoneyToCents } from "../../src/ai/native-pdf/native-pdf-money.js";
import { buildNativeTriageRequestBody, triageNativePdf } from "../../src/ai/native-pdf/native-pdf-triage.js";
import {
  nativePageRecords,
  nativePriorReturnSummary,
  reconcileNativePdfDocuments,
} from "../../src/pipeline/native-pdf/native-pdf-records.js";
import type { PageWorkItem } from "../../src/pipeline/stream-stage.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { app as worker } from "../../src/server/app.js";
import { priorSummaryToDiffContext } from "../../src/tax/prior-return-summary.js";
import { buildMissingDocRadar } from "../../src/tax/quick-check-sections.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { envelope, interest, models, read } from "../helpers/properties-native-pdf-ingest-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

describe("Native PDF tax document extraction", () => {
  it("reads printed amounts in cents and enforces the wire format", () => {
    expect(parseMoneyToCents("($1,234.5)")).toEqual({ ok: true, cents: -123450 });
    expect(parseMoneyToCents("-12.34")).toEqual({ ok: true, cents: -1234 });
    expect(parseMoneyToCents("12.345")).toEqual({ ok: false, reason: "too_many_decimals" });
    expect(
      parseNativeTranscription(JSON.stringify({ ...read, formTypes: ["X".repeat(120)] })).page.form1099Ints?.[0]?.box1InterestCents,
    ).toBe(1250);
    expect(() => parseNativeTranscription(JSON.stringify({ ...read, formTypes: ["X".repeat(121)] }))).toThrow();
    expect(() => parseNativeTranscription(JSON.stringify({ ...read, form1099Ints: [{ box1Interest: 12.5 }] }))).toThrow();
    expect(() => parseNativeTranscription(JSON.stringify({ ...read, form1099Ints: [{ box1Interest: "12.345" }] }))).toThrow();
    runProperty({
      name: "printed whole-dollar transcripts",
      runs: 80,
      baseSeed: 0x4a456,
      generate: (rng) => rng.int(1, 100_000),
      check: (dollars) => expect(parseMoneyToCents(`(${dollars.toLocaleString("en-US")})`)).toEqual({ ok: true, cents: -100 * dollars }),
    });
  });

  it("keeps money-equivalent reads, checks disputes, ignores recordless and wrong-year results, and preserves text imports", async () => {
    const w2 = { payerOrEmployerName: "Synthetic Employer", employeeName: "Synthetic Employee", box1Wages: "5150.94" };
    const { result, calls } = await runPdf([
      {
        a: {
          ...read,
          w2s: [
            { ...w2, copyLabel: "Copy B" },
            { ...w2, copyLabel: "Copy C" },
          ],
        },
        b: { ...read, w2s: [w2, w2], pageKind: "summary", formTypes: ["Consolidated form"], note: "cosmetic" },
      },
      { a: read, b: { ...read, form1099Ints: [] }, tie: { ...read, form1099Ints: [{ ...interest, box1Interest: "45.00" }] } },
      {
        a: read,
        b: { ...read, form1099Ints: [{ ...interest, box1Interest: "9.00" }] },
        tie: { ...read, form1099Ints: [{ ...interest, box1Interest: "48.00" }] },
      },
      { a: { ...read, pageKind: "instructions" } },
      { a: { ...read, taxYear: 2024 } },
      { a: read, b: "{malformed", tie: { ...read, form1099Ints: [{ ...interest, box1Interest: "49.00" }] } },
      { a: read, b: { ...read, form1099Ints: [{ ...interest, accountLast4: "9865" }] }, tie: { ...envelope, pageKind: "blank" } },
      { a: read, b: { ...read, taxYear: null }, tie: { ...envelope, pageKind: "blank" } },
      { a: read, b: { ...read, legibility: "illegible" }, tie: { ...envelope, pageKind: "blank" } },
      { a: read, b: "[]", tie: "unreadable JSON" },
      {
        a: { ...read, form1099Ints: [{ ...interest, box1Interest: "33.00" }, interest] },
        b: { ...read, form1099Ints: [interest, { ...interest, box1Interest: "33.00" }] },
      },
    ]);
    expect(
      calls
        .filter(({ model }) => model === models.escalation)
        .map(({ pageIndex }) => pageIndex)
        .sort(),
    ).toEqual([1, 2, 5, 6, 9]);
    expect(calls.filter(({ model }) => model === models.triage)).toEqual([]);
    expect(result.taxInput.form1099Ints.map((record) => record.box1InterestCents)).toEqual([1250, 4500, 4800, 4900, 3300]);
    expect(result.taxInput.w2s).toMatchObject([{ employer: "Synthetic Employer", box1WagesCents: 515094, owner: "spouse" }]);
    expect(result.recordSources.w2s[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
    expect(result.taxInput.capitalLots).toMatchObject([{ proceedsCents: 500, costBasisCents: 400 }]);
    expect(result.importWarnings).toContainEqual(expect.objectContaining({ message: expect.stringContaining("2024") }));
    expect(result.taxInput.unreadPages?.map((entry) => entry.reason)).toEqual(["schema_validation", "invalid_json"]);
  });

  it("uses native extraction by default at the local API entry point", async () => {
    const pdf = await PDFDocument.create();
    const fixedPdfDate = new Date("2026-12-16T00:00:00.000Z");
    pdf.setCreationDate(fixedPdfDate);
    pdf.setModificationDate(fixedPdfDate);
    pdf.addPage();
    const form = new FormData();
    form.set("taxYear", "2025");
    form.append("files", new Blob([new Uint8Array(await pdf.save())], { type: "application/pdf" }), "synthetic.pdf");
    const calls: string[] = [];
    const env = { OPENROUTER_API_KEY: "stub", TAXHARNESS_EXTRACTOR_B_MODEL: "test/override" };
    vi.stubGlobal("fetch", (async (url, init) => {
      expect(String(url)).toBe(`https://openrouter.ai/api/v1/chat/completions`);
      const body = JSON.parse(String(init?.body));
      calls.push(body.model);
      return Response.json({ choices: [{ message: { content: JSON.stringify(read) } }] });
    }) satisfies typeof fetch);
    try {
      const health = await worker.fetch(new Request("http://127.0.0.1/health"), env);
      expect(await health.json()).toEqual({ ok: true, service: "taxharness" });
      const response = await worker.fetch(
        new Request("http://127.0.0.1/api/ingest", { method: "POST", body: form, headers: { "x-taxharness-request": "1" } }),
        env,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({ taxInput: { form1099Ints: [{ box1InterestCents: 1250 }] } });
      expect(calls.sort()).toEqual([models.extractorA, "test/override"].sort());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("flags an illegible_scan page for review even when only one candidate parsed", async () => {
    const scan = { a: read, b: "{malformed", tie: read, triage: { choice: "illegible_scan", confidence: 0.8 } };
    expect((await runPdf([scan], async (_bytes, index) => btoa(String(index)))).result.audit[0]).toMatchObject({ needsHumanReview: true });
  });

  it("routes JPEG triage and fails open for unavailable images and triage errors", async () => {
    const { result, calls } = await runPdf(
      [
        { a: read, triage: { choice: "skip", confidence: 0.9 } },
        { a: read, triage: { choice: "illegible_scan", confidence: 0.8 } },
        { a: read, triage: { choice: "tax_data", confidence: 1 } },
        { a: read, triage: "error" },
        { a: read, triage: { choice: "skip", confidence: 0.89 } },
        { a: read },
        { a: read },
      ],
      async (_bytes, index) => {
        if (index === 5) return null;
        if (index === 6) throw new Error("renderer offline");
        return btoa(String(index));
      },
    );
    for (const [pageIndex, expected] of [
      [0, [models.triage]],
      [1, [models.triage, models.extractorA, models.extractorB]],
      [2, [models.triage, models.extractorA, models.extractorB]],
      [3, [models.triage, models.extractorA, models.extractorB]],
      [4, [models.triage, models.extractorA, models.extractorB]],
      [5, [models.extractorA, models.extractorB]],
      [6, [models.extractorA, models.extractorB]],
    ] as const) {
      expect(
        calls
          .filter((call) => call.pageIndex === pageIndex)
          .map((call) => call.model)
          .sort(),
      ).toEqual([...expected].sort());
    }
    expect(result.audit[0]).toMatchObject({ skippedAsNoise: true, recordsExtracted: 0, totalCostUsd: 0.001 });
    expect(result.audit[1]).toMatchObject({ escalated: false, modelUsed: models.extractorA, needsHumanReview: true });
    expect(result.taxInput.form1099Ints.map((record) => record.box1InterestCents)).toEqual([1250]);
  });

  it("propagates a triage redirect through the shared batch fence instead of failing open", async () => {
    const fence = { failed: false };
    await expect(
      triageNativePdf(btoa("0"), {
        apiKey: "stub",

        redirectFence: fence,
        fetchImpl: async () => Response.redirect("https://off-gateway.example/", 302),
      }),
    ).rejects.toThrow(/gateway_redirect/);
    expect(fence.failed).toBe(true);

    await expect(runPdf([{ a: read, triage: "redirect" }], async (_bytes, index) => btoa(String(index)))).rejects.toThrow(
      /gateway_redirect/,
    );
  });

  it("overrides a skip route to extract when triage reports a recognized tax-form profile", async () => {
    const body = JSON.stringify(buildNativeTriageRequestBody("data:image/jpeg;base64,AAAA", models.triage));
    expect(body).toContain("substitute tax statement");
    for (const profile of ["w2", "simple_1099", "brokerage_summary", "brokerage_detail", "prior_1040"] as const) {
      const result = await triageNativePdf(btoa("0"), {
        apiKey: "stub",
        fetchImpl: async () =>
          Response.json({
            answers: { page_profile: { choice: profile }, page_route: { choice: "skip", probabilities: { skip: 0.99 } } },
            usage: { cost: 0.001 },
          }),
      });
      expect(result).toMatchObject({ route: "extract", pageProfile: profile });
    }
    for (const profile of ["other", "supplemental_detail"] as const) {
      const result = await triageNativePdf(btoa("0"), {
        apiKey: "stub",
        fetchImpl: async () =>
          Response.json({
            answers: { page_profile: { choice: profile }, page_route: { choice: "skip", probabilities: { skip: 0.99 } } },
            usage: { cost: 0.001 },
          }),
      });
      expect(result).toMatchObject({ route: "skip", pageProfile: "other" });
    }
    const illegiblePrior = await triageNativePdf(btoa("0"), {
      apiKey: "stub",
      fetchImpl: async () =>
        Response.json({
          answers: {
            page_profile: { choice: "prior_1040" },
            page_route: { choice: "illegible_scan", probabilities: { illegible_scan: 0.8 } },
          },
          usage: { cost: 0.001 },
        }),
    });
    expect(illegiblePrior).toMatchObject({ route: "illegible_scan", pageProfile: "prior_1040" });
  });

  it("marks only the malformed native row's page unresolved and preserves valid pages", () => {
    const pageResult = (pageIndex: number, nativePage: PageStageResult["nativePage"]): PageStageResult =>
      ({
        audit: {
          filename: "synthetic.pdf",
          pageIndex,
          triage: {},
          skippedAsNoise: false,
          modelUsed: "test",
          escalated: false,
          recordsExtracted: 0,
          totalCostUsd: 0,
        },
        telemetry: [],
        disagreements: [],
        importWarnings: [],
        unsupportedForms: [],
        records: null,
        nativePage,
        pageIdentity: "native-pdf",
        pagesNeedingReview: 0,
        costUsd: 0,
        extractedPage: null,
      }) as unknown as PageStageResult;
    const work: PageWorkItem[] = [0, 1].map((pageIndex) => ({
      filename: "synthetic.pdf",
      documentIndex: 0,
      pageIndex,
      page: "",
      isPdf: true,
    }));
    const validInt = (box1InterestCents: number) => ({ payerOrEmployerName: "Synthetic Bank", accountLast4: "4321", box1InterestCents });
    const results: PageStageResult[] = [
      pageResult(0, {
        ...envelope,
        form1099Ints: [validInt(1250)],
        form3921s: [
          {
            payerOrEmployerName: "Synthetic Corp",
            exercisePricePerShareMicros: -1_000_000,
            fmvPerShareAtExerciseMicros: 2_000_000,
            sharesTransferred: "not-a-number",
          },
        ],
      } as PageStageResult["nativePage"]),
      pageResult(1, { ...envelope, form1099Ints: [validInt(4500)] } as PageStageResult["nativePage"]),
    ];
    reconcileNativePdfDocuments(work, results, undefined, "mfj");
    expect(results[0]).toMatchObject({
      extractionFailure: "schema_validation",
      pagesNeedingReview: 1,
      audit: { outcome: "unresolved", extractionFailure: "schema_validation", recordsExtracted: 1 },
    });
    expect(results[0]?.nativeRecords).toMatchObject([{ kind: "1099_int", records: [{ box1InterestCents: 1250 }] }]);
    expect(results[0]?.importWarnings).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("failed schema validation") }),
    );
    expect(results[1]).toMatchObject({
      audit: { outcome: "records_extracted", recordsExtracted: 1 },
      nativeRecords: [{ kind: "1099_int", records: [{ box1InterestCents: 4500 }] }],
    });
    expect(results[1]?.extractionFailure).toBeUndefined();
  });

  it("warns when an identical native non-1099-B record collapses as a duplicate", async () => {
    const { result } = await runPdf([{ a: read }, { a: read }]);
    expect(result.taxInput.form1099Ints.map((record) => record.box1InterestCents)).toEqual([1250]);
    expect(result.duplicatesDropped).toBeGreaterThan(0);
    expect(result.importWarnings).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("duplicate 1099_int record") }),
    );
    expect(result.importWarnings).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("collapsed as an identical duplicate") }),
    );
  });

  const priorFields = { variant: "1040", filingStatus: "mfj", dependentCount: 2, adjustedGrossIncome: "210000.00", totalTax: "32500.00" };
  const prior1040 = (overrides: Record<string, string> = {}) => ({
    ...envelope,
    pageKind: "prior_year_return",
    taxYear: 2024,
    priorYearForm1040: {
      ...priorFields,
      taxableInterest: "1250.00",
      longTermLossCarryforward: "4500.00",
      detectedPayers: ["Fidelity", "Ally"],
      hadBrokerage: true,
      hadBankInterest: true,
      ...overrides,
    },
  });

  it("populates priorReturnSummary from a native prior-year Form 1040 page and routes triage to extract", async () => {
    const body = JSON.stringify(buildNativeTriageRequestBody("data:image/jpeg;base64,AAAA", models.triage));
    expect(body.match(/prior-year Form 1040/g)).toHaveLength(2);
    const { result, calls } = await runPdf([{ a: prior1040() }]);
    expect(calls.filter(({ model }) => model === models.escalation)).toEqual([]);
    const prior = result.priorReturnSummary;
    expect(prior).toMatchObject({ source: "native_pdf", priorTaxYear: 2024, filingStatus: "mfj", dependentCount: 2 });
    expect(prior).toMatchObject({ agiCents: 21000000, totalTaxCents: 3250000, longTermLossCarryforwardCents: 450000 });
    expect(prior).toMatchObject({ detectedPayers: ["Fidelity", "Ally"], hadBrokerage: true, hadBankInterest: true, hadSideGig: false });
    expect(result.taxInput).toMatchObject({
      priorLongTermLossCarryforwardCents: 450000,
      form2210: { priorYearTaxCents: 3250000, priorYearAgiCents: 21000000 },
    });
    expect(result.audit[0]).toMatchObject({ skipReason: "prior_year_1040", recordsExtracted: 0, outcome: "nothing_to_import" });
  });

  it("escalates a Model A/B prior-year AGI disagreement and uses the verified tie-break value", async () => {
    const { result, calls } = await runPdf([
      { a: prior1040(), b: prior1040({ adjustedGrossIncome: "150000.00" }), tie: prior1040({ adjustedGrossIncome: "180000.00" }) },
    ]);
    expect(calls.filter(({ model }) => model === models.escalation).map(({ pageIndex }) => pageIndex)).toEqual([0]);
    expect(result.taxInput.form2210?.priorYearAgiCents).toBe(18000000);
    expect(result.audit[0]).toMatchObject({ escalated: true, modelUsed: models.escalation });
  });

  it("ignores a current-year Form 1040 page and a prior-year 1040-X variant as prior-year returns", async () => {
    const { result } = await runPdf([{ a: { ...prior1040(), taxYear: 2025 } }, { a: prior1040({ variant: "1040-x" }) }]);
    expect(result.priorReturnSummary).toBeUndefined();
    expect(result.taxInput.priorLongTermLossCarryforwardCents).toBe(0);
    expect(result.audit.some((entry) => entry.skipReason === "prior_year_1040")).toBe(false);
    expect(result.importWarnings).toContainEqual(expect.objectContaining({ message: expect.stringContaining("printed tax year is 2024") }));
  });

  it("warns and marks unresolved on standalone or ambiguous yearless prior-year Form 1040 pages", async () => {
    const yearless = {
      ...envelope,
      pageKind: "prior_year_return",
      taxYear: null,
      priorYearForm1040: { variant: "1040", totalTax: "32500.00", longTermLossCarryforward: "4500.00" },
    };
    const standalone = await runPdf([{ a: yearless }]);
    expect(standalone.result.priorReturnSummary).toBeUndefined();
    expect(standalone.result.audit[0]).toMatchObject({ outcome: "unresolved", needsHumanReview: true, recordsExtracted: 0 });
    expect(standalone.result.importWarnings).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("no printed tax year") }),
    );

    const ambiguous = await runPdf([
      { a: { ...prior1040(), taxYear: 2023 } },
      { a: { ...prior1040({ totalTax: "28000.00" }), taxYear: 2024 } },
      { a: yearless },
    ]);
    expect(ambiguous.result.priorReturnSummary).toMatchObject({ priorTaxYear: 2024, totalTaxCents: 2_800_000 });
    expect(ambiguous.result.audit[2]).toMatchObject({ outcome: "unresolved", needsHumanReview: true, recordsExtracted: 0 });
    expect(ambiguous.result.importWarnings).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("multiple prior tax years (2023, 2024)") }),
    );

    const { page: normalizedYearless } = normalizePageToCents({
      ...envelope,
      legibility: "clear" as const,
      pageKind: "prior_year_return" as const,
      taxYear: null,
      priorYearForm1040: { variant: "1040" as const, totalTax: "32500.00" },
    });
    expect(nativePriorReturnSummary(normalizedYearless, 2025)).toBeUndefined();
    expect(nativePriorReturnSummary(normalizedYearless, 2025, 2024)).toMatchObject({ priorTaxYear: 2024, totalTaxCents: 3_250_000 });

    const { page: normalizedCurrent } = normalizePageToCents({
      ...envelope,
      legibility: "clear" as const,
      pageKind: "prior_year_return" as const,
      taxYear: 2025,
      priorYearForm1040: { variant: "1040" as const, totalTax: "32500.00" },
    });
    expect(nativePriorReturnSummary(normalizedCurrent, 2025, 2024)).toBeUndefined();

    const { page: normalizedAmended } = normalizePageToCents({
      ...envelope,
      legibility: "clear" as const,
      pageKind: "prior_year_return" as const,
      taxYear: null,
      priorYearForm1040: { variant: "1040-x" as const, totalTax: "32500.00" },
    });
    expect(nativePriorReturnSummary(normalizedAmended, 2025, 2024)).toBeUndefined();
  });

  it("property: prior-year money normalization takes carryforwards as abs(), drops negative totalTax, and rejects unparseable AGI", () => {
    const carryKeys = [
      ["shortTermLossCarryforward", "shortTermLossCarryforwardCents"],
      ["longTermLossCarryforward", "longTermLossCarryforwardCents"],
      ["qbiLossCarryforward", "qbiLossCarryforwardCents"],
      ["charitableCarryover", "charitableCarryoverCents"],
    ] as const;
    const formatCents = (cents: number) => `${Math.floor(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;
    runProperty({
      name: "prior-year 1040 money normalization",
      runs: 60,
      baseSeed: 0x91a77,
      generate: (rng) => ({
        carry: rng.pick(carryKeys),
        magnitudeCents: rng.int(1, 99_999_999),
        form: rng.pick(["paren", "negative", "plain"] as const),
        totalTaxMagnitudeCents: rng.int(1, 9_999_999),
        negativeTotalTax: rng.bool(),
        agiMagnitudeCents: rng.int(1, 99_999_999),
        unparseableAgi: rng.bool(),
        capLoss: rng.pick(["none", "zero", "neg", "paren", "pos"] as const),
      }),
      check: ({ carry, magnitudeCents, form, totalTaxMagnitudeCents, negativeTotalTax, agiMagnitudeCents, unparseableAgi, capLoss }) => {
        const formatted = formatCents(magnitudeCents);
        const carryText = form === "paren" ? `(${formatted})` : form === "negative" ? `-${formatted}` : formatted;
        expect(parseMoneyToCents(carryText)).toEqual({ ok: true, cents: form === "plain" ? magnitudeCents : -magnitudeCents });
        const [carryKey, summaryKey] = carry;
        const capMap = { zero: "0.00", neg: "-3000.00", paren: "(3,000.00)", pos: "2500.00" } as const;
        const raw = {
          ...envelope,
          legibility: "clear" as const,
          pageKind: "prior_year_return" as const,
          taxYear: 2024,
          priorYearForm1040: {
            variant: "1040" as const,
            filingStatus: "mfj" as const,
            dependentCount: 1,
            adjustedGrossIncome: unparseableAgi ? "not-a-number" : formatCents(agiMagnitudeCents),
            totalTax: `${negativeTotalTax ? "-" : ""}${formatCents(totalTaxMagnitudeCents)}`,
            [carryKey]: carryText,
            ...(capLoss !== "none" ? { capitalGainOrLoss: capMap[capLoss] } : {}),
          },
        };
        const { page, issues } = normalizePageToCents(raw);
        const summary = nativePriorReturnSummary(page, 2025);
        expect(summary?.[summaryKey]).toBe(magnitudeCents);
        const isCapCarry = carryKey === "shortTermLossCarryforward" || carryKey === "longTermLossCarryforward";
        const wantBrokerage = isCapCarry || (capLoss !== "none" && capLoss !== "zero");
        expect(summary?.hadBrokerage).toBe(wantBrokerage);
        const radar = buildMissingDocRadar({ taxYear: 2025 }, priorSummaryToDiffContext(summary)).find((c) => c.id === "brokerage");
        expect(radar?.priorYearHad).toBe(wantBrokerage);
        if (negativeTotalTax) {
          expect(summary?.totalTaxCents).toBeUndefined();
          expect(page.priorYearForm1040?.totalTaxCents).toBe(-totalTaxMagnitudeCents);
          expect(issues).toContainEqual(expect.objectContaining({ path: "priorYearForm1040.totalTax", reason: "unexpected_negative" }));
        } else {
          expect(summary?.totalTaxCents).toBe(totalTaxMagnitudeCents);
        }
        if (unparseableAgi) {
          expect(page.priorYearForm1040?.adjustedGrossIncomeCents).toBeUndefined();
          expect(summary?.agiCents).toBeUndefined();
          expect(issues).toContainEqual(expect.objectContaining({ path: "priorYearForm1040.adjustedGrossIncome", reason: "unparseable" }));
        } else {
          expect(summary?.agiCents).toBe(agiMagnitudeCents);
        }
      },
    });
  });

  it("ignores prototype-pollution keys injected into raw native extraction nodes", () => {
    const raw = JSON.parse(
      '{"pageKind":"form_1098","taxYear":2025,"form1098s":[{"lenderName":"Bank","box1MortgageInterest":"1200.00","__proto__":{"box2OutstandingPrincipalCents":999999},"constructor":{"polluted":true},"prototype":{"bad":1}}]}',
    );
    const { page } = normalizePageToCents(raw);
    const row = page.form1098s?.[0] as Record<string, unknown> | undefined;
    expect(row?.box1MortgageInterestCents).toBe(120_000);
    expect(row?.box2OutstandingPrincipalCents).toBeUndefined();
    expect(Object.hasOwn(row ?? {}, "__proto__")).toBe(false);
    expect(Object.hasOwn(row ?? {}, "constructor")).toBe(false);
    expect(Object.hasOwn(row ?? {}, "prototype")).toBe(false);
  });

  it("delivers finalized native pages to onNativePage before record reconciliation", async () => {
    const pages: Array<{ filename: string; pageIndex: number; nativePage: unknown }> = [];
    await runPdf(
      [{ a: { ...read, form1098s: [{ lenderName: "Synthetic Mortgage", box1MortgageInterest: "8500.00" }] } }],
      undefined,
      undefined,
      undefined,
      undefined,
      ({ filename, pageIndex, nativePage }) => pages.push({ filename, pageIndex, nativePage }),
    );
    expect(pages).toEqual([
      {
        filename: "synthetic.pdf",
        pageIndex: 0,
        nativePage: expect.objectContaining({ form1098s: [expect.objectContaining({ box1MortgageInterestCents: 850_000 })] }),
      },
    ]);
  });

  it("normalizes printed money signs in native transcriptions and rejects negatives on unsigned fields", () => {
    const signed = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        form1099Ints: [{ payerOrEmployerName: "Synthetic Bank", box1Interest: "+1,234.56", box3UsTreasuryInterest: "+$500.00" }],
        form1099BSummaries: [
          { term: "short", proceeds: "+1,234.56", gainLoss: "\u2212500.00" },
          { term: "long", proceeds: "+$500.00", gainLoss: "\u2013500.00" },
          { term: "short", proceeds: "1,000.00", gainLoss: "- $500.00" },
        ],
      }),
    );
    expect(signed.page.form1099Ints?.[0]).toMatchObject({ box1InterestCents: 123_456, box3UsTreasuryInterestCents: 50_000 });
    expect(signed.page.form1099BSummaries?.map((row) => row.gainLossCents)).toEqual([-50_000, -50_000, -50_000]);

    for (const negativeText of ["\u2212500.00", "\u2013500.00", "- 500.00", "- $500.00"]) {
      const { issues } = normalizePageToCents({
        ...envelope,
        legibility: "clear" as const,
        pageKind: "tax_form" as const,
        form1099Ints: [{ box1Interest: negativeText }],
      });
      expect(issues).toContainEqual({ path: "form1099Ints[0].box1Interest", reason: "unexpected_negative" });
      expect(() => parseNativeTranscription(JSON.stringify({ ...envelope, form1099Ints: [{ box1Interest: negativeText }] }))).toThrow();
    }
  });

  it("normalizes comma-grouped Form 3921 and 3922 share counts and rejects malformed or negative shares", () => {
    const parsed = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        form3921s: [
          {
            payerOrEmployerName: "Synthetic Corp",
            dateGranted: "2022-01-15",
            dateExercised: "2025-02-20",
            exercisePricePerShare: "10.00",
            fmvPerShareAtExercise: "25.00",
            sharesTransferred: "1,000",
          },
        ],
        form3922s: [
          {
            payerOrEmployerName: "Synthetic Corp",
            dateGranted: "2024-07-01",
            datePurchased: "2025-01-15",
            fmvAtGrant: "20.00",
            fmvAtPurchase: "24.00",
            purchasePricePerShare: "17.00",
            sharesTransferred: "2,500.5",
          },
        ],
      }),
    );
    expect(parsed.page.form3921s?.[0]?.sharesTransferred).toBe("1000");
    expect(parsed.page.form3922s?.[0]?.sharesTransferred).toBe("2500.5");

    const records = nativePageRecords(parsed.page, "p0");
    expect(records).toContainEqual(
      expect.objectContaining({
        kind: "form_3921",
        records: [expect.objectContaining({ sharesTransferred: 1_000, bargainElementCents: 1_500_000 })],
      }),
    );
    expect(records).toContainEqual(
      expect.objectContaining({
        kind: "form_3922",
        records: [expect.objectContaining({ sharesTransferred: 2_500.5, discountCents: 1_750_350 })],
      }),
    );

    const badShares =
      "1,2|1,00|1,2345|1234,567|1,234,56|,100|1,,000|1,000.|.5|1 000||-100|-1,000|\u22121,000|(1,000)|+1,000|1,000,000,000,000,000,000".split(
        "|",
      );
    for (const bad of badShares) {
      expect(() => parseNativeTranscription(JSON.stringify({ ...envelope, form3921s: [{ sharesTransferred: bad }] }))).toThrow();
      expect(() => parseNativeTranscription(JSON.stringify({ ...envelope, form3922s: [{ sharesTransferred: bad }] }))).toThrow();
    }

    runProperty({
      name: "comma-grouped Form 3921 and 3922 share counts",
      runs: 60,
      baseSeed: 0x3921a,
      generate: (rng) => ({
        whole: rng.int(1_000, 9_999_999),
        fractional: rng.bool() ? `.${rng.int(1, 999)}` : "",
        formKey: rng.pick(["form3921s", "form3922s"] as const),
      }),
      check: ({ whole, fractional, formKey }) => {
        const printed = `${whole.toLocaleString("en-US")}${fractional}`;
        const canonical = `${whole}${fractional}`;
        const result = parseNativeTranscription(JSON.stringify({ ...envelope, [formKey]: [{ sharesTransferred: printed }] }));
        const rows = formKey === "form3921s" ? result.page.form3921s : result.page.form3922s;
        expect(rows?.[0]?.sharesTransferred).toBe(canonical);
      },
    });
  });
});
