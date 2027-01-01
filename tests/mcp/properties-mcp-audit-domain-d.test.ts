import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { describeTxfCoverage, MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS } from "../../src/export/index.js";
import { fieldPathFor } from "../../src/mcp/core/input-diagnostics.js";
import { attachExtractionReviews, EXTRACTION_REVIEW_CODE } from "../../src/mcp/core/review-queue.js";
import { auditPacket } from "../../src/mcp/core/second-opinion-tool.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { amendmentSchema, amendReturn } from "../../src/mcp/packet/amend.js";
import { dispatchLocalFilingPacket, LOCAL_FILING_PACKET_TOOL } from "../../src/mcp/packet/filing-packet.js";
import { LocalTemplateError, wrapTemplateLoad } from "../../src/mcp/packet/template-error.js";
import { dispatchLocalTxfWithOutputPath } from "../../src/mcp/packet/txf-output.js";
import { writeVoucherPackets } from "../../src/mcp/packet/vouchers.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function payloadOf(result: { content: Array<{ text?: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const READY_INPUT = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "TX" as const,
  roundingMode: "wholeDollar" as const,
  federalDependentCredits: { dependents: [] },
  w2s: [
    { id: "w1", owner: "primary" as const, employer: "Synthetic Employer", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 },
  ],
};

const FILER_NO_BANK = {
  firstName: "Ada",
  lastName: "Byron",
  ssn: "900-12-3456",
  streetAddress: "100 Main St",
  city: "Austin",
  state: "TX",
  zip: "78701",
};

const FILER_WITH_BANK = { ...FILER_NO_BANK, routingNumber: "011000015", accountNumber: "0012345678", accountType: "checking" as const };

const UNKNOWN_KEY = fc
  .stringMatching(/^[a-z][a-zA-Z0-9]{2,18}$/)
  .filter((key) => !["federal", "states", "code", "agiCents", "taxableIncomeCents", "totalTaxCents", "refundOrOwedCents"].includes(key));

describe("P1 reconcile_external strict schema, pending reviews, and numeric bounds", () => {
  const calc = calculateReturn(READY_INPUT);
  const matchingExternal = {
    federal: {
      agiCents: calc.federal.agiCents,
      taxableIncomeCents: calc.federal.taxableIncomeCents,
      totalTaxCents: calc.federal.totalTaxCents,
      refundOrOwedCents: calc.federal.refundOrOwedCents,
    },
  };

  it("rejects unknown keys on external root, federal, and states elements", () => {
    fc.assert(
      fc.property(UNKNOWN_KEY, fc.constantFrom("root", "federal", "state"), (key, where) => {
        const external =
          where === "root"
            ? { ...matchingExternal, [key]: 1 }
            : where === "federal"
              ? { federal: { ...matchingExternal.federal, [key]: 1 } }
              : { ...matchingExternal, states: [{ code: "CA", totalTaxCents: 0, refundOrOwedCents: 0, [key]: 1 }] };
        const res = dispatchToolCall("taxharness_reconcile_external", { input: READY_INPUT, external });
        expect(res.isError).toBe(true);
        const payload = payloadOf(res);
        expect(String(payload.error)).toContain("external");
        expect(JSON.stringify(payload.issues)).toContain(key);
      }),
      { numRuns: 30 },
    );
  });

  it("gates readyToSubmit on pending extraction reviews and clears once confirmed", () => {
    const withReview: Record<string, unknown> = { ...READY_INPUT };
    attachExtractionReviews(withReview, [{ code: "legibility", message: "Verify W-2 box 1", pathDigest: null }]);
    const blocked = dispatchToolCall("taxharness_reconcile_external", { input: withReview, external: matchingExternal });
    expect(blocked.isError).toBeUndefined();
    const blockedPayload = payloadOf(blocked);
    expect(blockedPayload.matched).toBe(true);
    expect(blockedPayload.readyToSubmit).toBe(false);
    expect((blockedPayload.likelyCauses as string[]).some((cause) => cause.includes(EXTRACTION_REVIEW_CODE))).toBe(true);

    const confirmed: Record<string, unknown> = { ...READY_INPUT, reviewedWarnings: [EXTRACTION_REVIEW_CODE] };
    attachExtractionReviews(confirmed, [{ code: "legibility", message: "Verify W-2 box 1", pathDigest: null }]);
    const ok = dispatchToolCall("taxharness_reconcile_external", { input: confirmed, external: matchingExternal });
    expect(ok.isError).toBeUndefined();
    expect(payloadOf(ok).readyToSubmit).toBe(true);
  });

  it("rejects invalid toleranceCents and irsFreeFileAgiLimitCents instead of silently coercing", () => {
    const badTolerances: unknown[] = [-1, MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS + 1, 1.5, "100", null, Number.NaN, true];
    for (const toleranceCents of badTolerances) {
      const res = dispatchToolCall("taxharness_reconcile_external", { input: READY_INPUT, external: matchingExternal, toleranceCents });
      expect(res.isError).toBe(true);
      expect(String(payloadOf(res).error)).toContain("toleranceCents");
    }

    const badLimits: unknown[] = [-1, -100, 12.5, "5100000", null, Number.POSITIVE_INFINITY, false];
    for (const irsFreeFileAgiLimitCents of badLimits) {
      const res = dispatchToolCall("taxharness_filing_plan", { input: READY_INPUT, irsFreeFileAgiLimitCents });
      expect(res.isError).toBe(true);
      expect(String(payloadOf(res).error)).toContain("irsFreeFileAgiLimitCents");
    }
  });
});

describe("P2 D-2 taxharness_txf manualEntryNotices", () => {
  it("returns manualEntryNotices matching describeTxfCoverage inline and with outputPath", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 50_000 }), (reitCents) => {
        const input = {
          ...READY_INPUT,
          form1099Divs: [
            {
              id: "div-1",
              payer: "Private REIT Fund",
              box1aOrdinaryDividendsCents: 100_000 + reitCents,
              box1bQualifiedDividendsCents: 0,
              ...(reitCents > 0 ? { section199aDividendsCents: reitCents } : {}),
            },
          ],
        };
        const expected = describeTxfCoverage(input, calculateReturn(input)).manualEntryNotices;
        const inline = dispatchToolCall("taxharness_txf", { input });
        expect(inline.isError).toBeUndefined();
        const inlinePayload = payloadOf(inline);
        expect(inlinePayload.manualEntryNotices).toEqual(expected);
        expect(JSON.stringify(inlinePayload)).not.toContain("Private REIT Fund");

        const outPath = join(tempDir("txf-notices-"), "out.txf");
        const written = dispatchLocalTxfWithOutputPath({ input, outputPath: outPath });
        expect(written.isError).toBeUndefined();
        const writtenPayload = payloadOf(written);
        expect(writtenPayload.manualEntryNotices).toEqual(expected);
        expect(writtenPayload.path).toBe(outPath);
        expect(existsSync(outPath)).toBe(true);
      }),
      { numRuns: 6 },
    );
  });
});

describe("P2 D-3 second_opinion unresolved/not_compared hints and Zod issues", () => {
  it("never suggests no Form 1040-X when rows are unresolved or not_compared and asks for lines 24, 33, 38", () => {
    const unresolvedLine37 = auditPacket({
      input: READY_INPUT,
      packet: { taxYear: 2025, lines: [{ form: "Form 1040", line: "37", amountCents: 50_000 }] },
    });
    expect(unresolvedLine37.isError).toBeUndefined();
    const p37 = payloadOf(unresolvedLine37);
    const hints37 = (p37.amendReadiness as { hints: string[] }).hints.join(" ");
    expect(hints37).not.toContain("suggest no Form 1040-X");
    expect(hints37).toContain("24, 33, and 38");
    expect(hints37).toContain("0");

    const notCompared = auditPacket({
      input: READY_INPUT,
      packet: { taxYear: 2025, lines: [{ form: "Other", line: "999", amountCents: 1_000 }] },
    });
    expect(notCompared.isError).toBeUndefined();
    const hintsNc = (payloadOf(notCompared).amendReadiness as { hints: string[] }).hints.join(" ");
    expect(hintsNc).not.toContain("suggest no Form 1040-X");
    expect(hintsNc).toContain("24, 33, and 38");

    const calc = calculateReturn(READY_INPUT);
    const matched = auditPacket({
      input: READY_INPUT,
      packet: { taxYear: 2025, lines: [{ form: "Form 1040", line: "11", amountCents: calc.federal.agiCents }] },
    });
    expect(matched.isError).toBeUndefined();
    const hintsMatch = (payloadOf(matched).amendReadiness as { hints: string[] }).hints.join(" ");
    expect(hintsMatch).toContain("suggest no Form 1040-X");
  });

  it("returns sanitized Zod issues for unknown keys on input instead of claiming missing required fields", () => {
    fc.assert(
      fc.property(UNKNOWN_KEY, (key) => {
        const res = auditPacket({
          input: { ...READY_INPUT, [key]: 123 },
          packet: { taxYear: 2025, lines: [{ form: "Form 1040", line: "11", amountCents: 0 }] },
        });
        expect(res.isError).toBe(true);
        const payload = payloadOf(res);
        expect(payload.error).toBe("Invalid TaxReturnInput");
        expect(JSON.stringify(payload.issues)).toContain(key);
        expect(JSON.stringify(payload)).not.toContain("Synthetic Employer");
      }),
      { numRuns: 15 },
    );
  });
});

describe("P2 D-4 & D-9 filing_plan supersession warning, eligible cons, and compact size", () => {
  it("includes STATE_SUPERSEDED_BY_PART_YEAR_STATES in both full and compact plans", () => {
    const input = {
      ...READY_INPUT,
      state: "CA" as const,
      partYearStates: [{ state: "NY" as const, residency: "full_year" as const, stateSourceIncomeCents: 9_000_000 }],
    };
    for (const compact of [false, true]) {
      const res = dispatchToolCall("taxharness_filing_plan", { input, compact });
      expect(res.isError).toBeUndefined();
      const warnings = payloadOf(res).warnings as Array<{ code: string }>;
      expect(warnings.some((w) => w.code === "STATE_SUPERSEDED_BY_PART_YEAR_STATES")).toBe(true);
    }
  });

  it("preserves cons on all eligible options in compact mode with self-contained TXF con within 6,000 bytes", () => {
    const input = {
      taxYear: 2025,
      filingStatus: "single" as const,
      state: "NC" as const,
      roundingMode: "wholeDollar" as const,
      w2s: [
        {
          id: "w2-1",
          owner: "primary" as const,
          employer: "Acme Corp",
          state: "NC" as const,
          box1WagesCents: 7_500_000,
          box2FedWithheldCents: 900_000,
          box16StateWagesCents: 7_500_000,
          box17StateWithheldCents: 300_000,
        },
      ],
    };
    const full = payloadOf(dispatchToolCall("taxharness_filing_plan", { input, compact: false }));
    const compactRes = dispatchToolCall("taxharness_filing_plan", { input, compact: true });
    const compactText = compactRes.content[0]?.text ?? "";
    expect(Buffer.byteLength(compactText)).toBeLessThanOrEqual(6_000);
    const compact = payloadOf(compactRes);
    const fullOptions = full.options as Array<{ id: string; eligible: boolean; cons: string[] }>;
    const compactOptions = compact.options as Array<{ id: string; eligible: boolean; cons?: string[] }>;
    for (const fullOpt of fullOptions) {
      const compactOpt = compactOptions.find((o) => o.id === fullOpt.id);
      if (!compactOpt) throw new Error(`Missing option ${fullOpt.id}`);
      if (fullOpt.id === "txf") {
        expect(compactOpt.cons).toHaveLength(fullOpt.cons.length);
        expect(compactOpt.cons?.slice(1)).toEqual(fullOpt.cons.slice(1));
        expect((compactOpt.cons ?? []).join(" ")).not.toContain("listed above");
      } else if (fullOpt.eligible) {
        expect(compactOpt.cons).toEqual(fullOpt.cons);
      }
    }
  });
});

describe("P2 D-5, D-6, D-8 & P3 filing packet handFillPiiFields, template errors, blockers, validation, annotations", () => {
  test("keeps signature always and bank when filer.bank is absent, and returns minified JSON", async () => {
    const outNoBank = tempDir("pkt-nobank-");
    const resNoBank = await dispatchLocalFilingPacket({ input: READY_INPUT, outputDir: outNoBank, filer: FILER_NO_BANK });
    expect(resNoBank.isError).toBeUndefined();
    expect(resNoBank.content[0]?.text ?? "").not.toContain('\n  "');
    expect(payloadOf(resNoBank).handFillPiiFields).toEqual([
      "Bank routing & account number (for direct deposit or debit)",
      "Signature(s), date, and occupation(s) (both spouses must sign if MFJ)",
    ]);

    const outWithBank = tempDir("pkt-bank-");
    const resWithBank = await dispatchLocalFilingPacket({ input: READY_INPUT, outputDir: outWithBank, filer: FILER_WITH_BANK });
    expect(resWithBank.isError).toBeUndefined();
    expect(payloadOf(resWithBank).handFillPiiFields).toEqual(["Signature(s), date, and occupation(s) (both spouses must sign if MFJ)"]);
  });

  it("rejects non-boolean flatten and includeState and omits idempotentHint: true", async () => {
    expect(LOCAL_FILING_PACKET_TOOL.annotations.idempotentHint).not.toBe(true);
    const out = tempDir("pkt-bool-");
    for (const bad of ["true", "false", 1, 0, null, {}]) {
      const r1 = await dispatchLocalFilingPacket({ input: READY_INPUT, outputDir: out, flatten: bad });
      expect(r1.isError).toBe(true);
      expect(String(payloadOf(r1).error)).toContain("flatten");
      const r2 = await dispatchLocalFilingPacket({ input: READY_INPUT, outputDir: out, includeState: bad });
      expect(r2.isError).toBe(true);
      expect(String(payloadOf(r2).error)).toContain("includeState");
    }
  });

  it("maps FORM_2210, MFS, and FORM_6251 blockers to MCP fieldPath across plan, TXF, transfer sheet, and packet", async () => {
    expect(fieldPathFor("FORM_2210_UNDERPAYMENT_REVIEW")).toBe("form2210");
    expect(fieldPathFor("MFS_SPOUSE_ITEMIZING_CHECK")).toBe("spouseItemizes");
    expect(fieldPathFor("FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe("privateActivityBondAmtConfirmed");

    const cases = [
      {
        code: "FORM_2210_UNDERPAYMENT_REVIEW",
        fieldPath: "form2210",
        input: {
          ...READY_INPUT,
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
        },
      },
      { code: "MFS_SPOUSE_ITEMIZING_CHECK", fieldPath: "spouseItemizes", input: { ...READY_INPUT, filingStatus: "mfs" } },
      {
        code: "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
        fieldPath: "privateActivityBondAmtConfirmed",
        input: {
          ...READY_INPUT,
          form1099Ints: [{ id: "i1", payer: "Muni", box1InterestCents: 0, box9PrivateActivityBondInterestCents: 50_000 }],
        },
      },
    ] as const;

    for (const item of cases) {
      const plan = payloadOf(dispatchToolCall("taxharness_filing_plan", { input: item.input }));
      expect(plan.blockingReasons).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: item.code, fieldPath: item.fieldPath })]),
      );

      for (const toolName of ["taxharness_txf", "taxharness_transfer_sheet"] as const) {
        const exp = dispatchToolCall(toolName, { input: item.input });
        expect(exp.isError).toBe(true);
        expect(payloadOf(exp).reasons).toEqual(
          expect.arrayContaining([expect.objectContaining({ code: item.code, fieldPath: item.fieldPath })]),
        );
      }

      const pkt = await dispatchLocalFilingPacket({ input: item.input, outputDir: tempDir("pkt-blocker-") });
      expect(pkt.isError).toBe(true);
      expect(payloadOf(pkt).reasons).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: item.code, fieldPath: item.fieldPath })]),
      );
    }
  });

  it("preserves actionable Run make fetch-forms messages on missing or corrupt templates", async () => {
    await expect(
      wrapTemplateLoad(async () => {
        throw new Error("SHA-256 mismatch for PDF template f1040.pdf.");
      }, "f1040"),
    ).rejects.toThrow(/Run make fetch-forms/);

    const emptyTemplates = tempDir("vouchers-empty-");
    const owedInput = TaxReturnInputSchema.parse({
      ...READY_INPUT,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    });
    const owedResult = calculateReturn(owedInput);
    await expect(
      writeVoucherPackets({
        input: owedInput,
        result: owedResult,
        templatesRoot: emptyTemplates,
        filer: undefined,
        flatten: false,
        outputDir: tempDir("vouchers-out-"),
        writtenFiles: [],
        files: [],
        options: { includeVouchers: true, includeExtension4868: true },
      }),
    ).rejects.toBeInstanceOf(LocalTemplateError);

    const badRoot = tempDir("amend-bad-root-");
    const amendArgs = {
      input: READY_INPUT,
      amendment: {
        original: { ...READY_INPUT, w2s: [] },
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        reason: "income",
        confirmed: true,
      },
      outputDir: tempDir("amend-out-"),
    };
    const missingManifest = await amendReturn(amendArgs, { packageRoot: badRoot });
    expect(missingManifest.isError).toBe(true);
    expect(String(payloadOf(missingManifest).error)).toContain("Run make fetch-forms");

    const missingPdf = await amendReturn(amendArgs, { templatesDir: tempDir("amend-empty-tpl-") });
    expect(missingPdf.isError).toBe(true);
    expect(String(payloadOf(missingPdf).error)).toContain("Run make fetch-forms");

    const corruptRoot = tempDir("amend-corrupt-root-");
    const validBytes = Buffer.from("%PDF-1.7\n% valid\n%%EOF\n");
    const hash = createHash("sha256").update(validBytes).digest("hex");
    mkdirSync(join(corruptRoot, "dist", "forms", "2025"), { recursive: true });
    writeFileSync(join(corruptRoot, "dist", "forms", "forms-2025.sha256"), `${hash}  f1040x.pdf\n`);
    writeFileSync(join(corruptRoot, "dist", "forms", "2025", "f1040x.pdf"), Buffer.from("%PDF-1.7\n% tampered\n%%EOF\n"));
    const corrupt = await amendReturn(amendArgs, { packageRoot: corruptRoot });
    expect(corrupt.isError).toBe(true);
    expect(String(payloadOf(corrupt).error)).toContain("Run make fetch-forms");
  });
});

describe("P2 D-7 & P3 #15 amendReturn Zod issues, EEXIST, statePayments schema, and absolute paths", () => {
  const amendment = {
    original: { ...READY_INPUT, w2s: [] },
    previouslyAdjusted: false,
    paidCents: 0,
    overpaymentCents: 0,
    reason: "income",
    confirmed: true,
  };

  it("documents statePayments shape while keeping tools/list under byte caps", () => {
    const amendProps = (amendmentSchema.properties.amendment.properties as Record<string, Record<string, unknown>>).statePayments;
    expect(String(amendProps?.description)).toContain("paidCents");
    expect(String(amendProps?.description)).toContain("overpaymentCents");
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(resolveStdioTools(false)) }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(fullBytes).toBeLessThan(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
  });

  it("returns sanitized Zod issues on invalid amendment and input payloads", async () => {
    const badStatePay = await amendReturn({ input: READY_INPUT, amendment: { ...amendment, statePayments: { CA: { paidCents: -10 } } } });
    expect(badStatePay.isError).toBe(true);
    const badPayload = payloadOf(badStatePay);
    expect(Array.isArray(badPayload.issues)).toBe(true);
    expect(JSON.stringify(badPayload.issues)).toContain("statePayments");
    expect(JSON.stringify(badPayload)).not.toContain("Synthetic Employer");

    const badInput = await amendReturn({ input: { ...READY_INPUT, bogusKeyForTest: 1 }, amendment });
    expect(badInput.isError).toBe(true);
    expect(JSON.stringify(payloadOf(badInput).issues)).toContain("bogusKeyForTest");
  });

  test("returns absolute paths on draft write and clear EEXIST error on overwrite attempt", async () => {
    const out = tempDir("amend-draft-abs-");
    const first = await amendReturn({ input: READY_INPUT, amendment, outputDir: out });
    expect(first.isError).toBeUndefined();
    const expectedPath = join(out, "f1040x-draft.pdf");
    expect(payloadOf(first)).toMatchObject({ draft: "f1040x-draft.pdf", path: expectedPath });
    expect(readFileSync(expectedPath).subarray(0, 5).toString()).toBe("%PDF-");

    const second = await amendReturn({ input: READY_INPUT, amendment, outputDir: out });
    expect(second.isError).toBe(true);
    expect(String(payloadOf(second).error)).toContain("already exists");
  });
});
