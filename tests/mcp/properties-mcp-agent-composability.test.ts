import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import { dispatchExportToolCall } from "../../src/mcp/core/export-tools.js";
import { dispatchFilingToolCall, FILING_TOOLS } from "../../src/mcp/core/filing-tools.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function payloadOf<T = Record<string, unknown>>(result: McpToolCallResult): T {
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function baseInput(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      { id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 85_000_00, box2FedWithheldCents: 12_000_00 },
      { id: "w2", owner: "spouse", employer: "Synthetic Co", box1WagesCents: 42_000_00, box2FedWithheldCents: 5_000_00 },
    ],
  };
}

function penaltyInput(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 140_000_37, box2FedWithheldCents: 500_000 }],
    fedEstimatedPaymentsCents: 2_000_000,
    form2210: {
      priorYearTaxCents: 40_000_00,
      priorYearAgiCents: 180_000_00,
      penaltyTiming: { estimatedPayments: [{ date: "2026-01-14", amountCents: 2_000_000 }], asOfDate: "2026-04-15" },
    },
  };
}

function stateInput(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Co",
        box1WagesCents: 72_000_00,
        box2FedWithheldCents: 9_000_00,
        state: "NC",
        box16StateWagesCents: 72_000_00,
        box17StateWithheldCents: 3_000_00,
      },
    ],
  };
}

describe("MCP agent composability and input-shape ergonomics", () => {
  it("reports the missing companion input for packetPdfPath before considering the filesystem path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-composability-"));
    roots.push(dir);
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,20}$/), async (name) => {
        const result = await dispatchLocalReasoningTool("taxharness_second_opinion", { packetPdfPath: join(dir, `${name}.pdf`) });
        expect(result.isError).toBe(true);
        expect(payloadOf<{ error: string }>(result).error).toBe("packetPdfPath requires input, inputPath, or workspace.");
      }),
      { numRuns: 25 },
    );
  });

  it("round-trips transfer_sheet lines through cross_check and compares printed refund lines", () => {
    const input = baseInput();
    const sheetResult = dispatchExportToolCall("taxharness_transfer_sheet", { input });
    expect(sheetResult?.isError, sheetResult?.content[0]?.text).not.toBe(true);
    const sheet = payloadOf<{ lines: Array<{ form: string; line: string; label: string; amountCents: number }> }>(sheetResult!);
    expect(sheet.lines.some((line) => line.form === "Form 1040" && line.line === "35a")).toBe(true);

    const fromArray = dispatchCrossCheck({ input, filedLines: sheet.lines });
    expect(fromArray.isError, fromArray.content[0]?.text).not.toBe(true);
    const arrayPayload = payloadOf<{ rows: Array<{ line: string; filedCents: number | null; status: string }> }>(fromArray);
    const compared35a = arrayPayload.rows.find((row) => row.line === "35a");
    const emitted35a = sheet.lines.find((line) => line.form === "Form 1040" && line.line === "35a");
    expect(compared35a).toMatchObject({ filedCents: emitted35a?.amountCents, status: "match" });

    const asObject = Object.fromEntries(
      sheet.lines
        .filter((line) => line.form === "Form 1040" && ["2a", "20", "26", "35a"].includes(line.line))
        .map((line) => [line.line, line.amountCents]),
    );
    const fromObject = dispatchCrossCheck({ input, filedLines: asObject });
    expect(fromObject.isError, fromObject.content[0]?.text).not.toBe(true);

    fc.assert(
      fc.property(fc.integer({ min: -1_000_000, max: 1_000_000 }), (wageDeltaCents) => {
        const variedInput = {
          ...input,
          w2s: (input.w2s ?? []).map((w2, index) => (index === 0 ? { ...w2, box1WagesCents: w2.box1WagesCents + wageDeltaCents } : w2)),
        };
        const variedSheetResult = dispatchExportToolCall("taxharness_transfer_sheet", { input: variedInput });
        expect(variedSheetResult?.isError, variedSheetResult?.content[0]?.text).not.toBe(true);
        const variedSheet = payloadOf<{ lines: Array<{ form: string; line: string; amountCents: number }> }>(variedSheetResult!);
        const roundTrip = dispatchCrossCheck({ input: variedInput, filedLines: variedSheet.lines });
        expect(roundTrip.isError, roundTrip.content[0]?.text).not.toBe(true);
      }),
      { numRuns: 10, seed: 3500 },
    );
  });

  it("round-trips the 2026 non-itemizer charity line 12f", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2_500 }).map((dollars) => dollars * 100),
        (charityCents) => {
          const input: TaxReturnInputDraft = {
            taxYear: 2026,
            filingStatus: "single",
            state: "none",
            roundingMode: "wholeDollar",
            federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
            obbbDeductions: { nonItemizerCharitableCashCents: charityCents },
            w2s: [{ id: "w", owner: "primary", employer: "Synthetic Co", box1WagesCents: 8_000_000, box2FedWithheldCents: 1_000_000 }],
          };
          const sheetResult = dispatchExportToolCall("taxharness_transfer_sheet", { input });
          expect(sheetResult?.isError, sheetResult?.content[0]?.text).not.toBe(true);
          const sheet = payloadOf<{ lines: Array<{ form: string; line: string; amountCents: number }> }>(sheetResult!);
          const emitted = sheet.lines.find((line) => line.form === "Form 1040" && line.line === "12f");
          expect(emitted?.amountCents).toBe(Math.min(charityCents, 100_000));
          const result = dispatchCrossCheck({ input, filedLines: sheet.lines });
          expect(result.isError, result.content[0]?.text).not.toBe(true);
          const payload = payloadOf<{ rows: Array<{ line: string; filedCents: number | null; status: string }> }>(result);
          expect(payload.rows.find((row) => row.line === "12f")).toMatchObject({ filedCents: emitted?.amountCents, status: "match" });
        },
      ),
      { numRuns: 10, seed: 1206 },
    );
  });

  it("does not treat the line 6d checkbox zero as an unchecked numeric amount", () => {
    const inputFor = (livedApart: boolean): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "none",
      roundingMode: "wholeDollar",
      mfsLivedApartAllYear: livedApart,
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    fc.assert(
      fc.property(fc.boolean(), (livedApart) => {
        const result = dispatchCrossCheck({ input: inputFor(livedApart), filedLines: { "6d": 0 } });
        expect(result.isError, result.content[0]?.text).not.toBe(true);
        const payload = payloadOf<{
          rows: Array<{
            line: string;
            filedCents: number | null;
            diffCents: number | null;
            status: string;
            taxHarnessChecked?: boolean;
            filedChecked?: boolean;
          }>;
        }>(result);
        const row = payload.rows.find((candidate) => candidate.line === "6d");
        expect(row).toMatchObject({
          filedCents: 0,
          diffCents: null,
          taxHarnessChecked: livedApart,
          filedChecked: true,
          status: livedApart ? "match" : "mismatch",
        });
      }),
      { numRuns: 10, seed: 606 },
    );
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: -10_000, max: 10_000 }).filter((value) => value !== 0),
        (livedApart, checkboxCents) => {
          const result = dispatchCrossCheck({ input: inputFor(livedApart), filedLines: { "6d": checkboxCents } });
          expect(result.isError).toBe(true);
          expect(payloadOf<{ error: string }>(result).error).toContain("line 6d represents a checked checkbox");
        },
      ),
      { numRuns: 20, seed: 607 },
    );
  });

  it("uses the independent Form 1040 balance oracle for lines 34, 35a and 38", () => {
    fc.assert(
      fc.property(fc.integer({ min: -150, max: 150 }), (deltaCents) => {
        const input = penaltyInput();
        const federal = calculateReturn(input).federal;
        const balance = federal.totalPaymentsCents - federal.totalTaxCents;
        const penalty = federal.form2210?.estimatedPenaltyCents ?? 0;
        const overpayment = Math.max(0, balance);
        const refunded = Math.max(0, overpayment - penalty);
        expect(penalty).toBeGreaterThan(0);
        expect(refunded).toBeGreaterThan(0);
        expect(refunded).toBeLessThan(overpayment);
        const filed35a = refunded + deltaCents;
        const result = dispatchCrossCheck({ input, filedLines: { "34": overpayment, "35a": filed35a, "38": penalty } });
        expect(result.isError, result.content[0]?.text).not.toBe(true);
        const payload = payloadOf<{
          rows: Array<{ line: string; taxHarnessCents: number; filedCents: number | null; diffCents: number | null; status: string }>;
        }>(result);
        expect(payload.rows.find((row) => row.line === "34")).toMatchObject({
          taxHarnessCents: overpayment,
          filedCents: overpayment,
          status: "match",
        });
        const row35a = payload.rows.find((row) => row.line === "35a");
        const diff =
          row35a?.taxHarnessCents === undefined || row35a.filedCents === null ? null : row35a.taxHarnessCents - row35a.filedCents;
        const expectedStatus = diff === null ? "missing" : Math.abs(diff) === 0 ? "match" : Math.abs(diff) <= 100 ? "rounding" : "mismatch";
        expect(row35a).toMatchObject({
          taxHarnessCents: refunded,
          filedCents: filed35a,
          diffCents: refunded - filed35a,
          status: expectedStatus,
        });
      }),
      { numRuns: 50, seed: 3538 },
    );
  });

  it("caps unmatched explain_line catalogs while preserving their ordering and count", () => {
    const input = baseInput();
    const listing = dispatchReasoningTool("taxharness_explain_line", { input });
    expect(listing.isError).not.toBe(true);
    const full = payloadOf<{ lines: unknown[] }>(listing).lines;
    expect(full.length).toBeGreaterThan(15);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 999 }), (suffix) => {
        const result = dispatchReasoningTool("taxharness_explain_line", { input, line: `federal.totalTaxCents.${suffix}` });
        expect(result.isError).toBe(true);
        const payload = payloadOf<{ available: unknown[]; availableTotalCount?: number; availableTruncatedCount?: number; hint?: string }>(
          result,
        );
        expect(payload.available.length).toBeLessThanOrEqual(15);
        expect(payload.available).toEqual(full.slice(0, payload.available.length));
        if (full.length > payload.available.length) {
          expect(payload.availableTotalCount).toBe(full.length);
          expect(payload.availableTruncatedCount).toBe(full.length - payload.available.length);
          expect(payload.hint).toMatch(/omit line|pass form|state/i);
        }
      }),
      { numRuns: 25, seed: 3360 },
    );
  });

  it("never echoes PII-shaped filedLines keys in error messages", async () => {
    const input = baseInput();
    const digits = (length: number) =>
      fc.array(fc.integer({ min: 0, max: 9 }), { minLength: length, maxLength: length }).map((parts) => parts.join(""));
    const word = (prefix: string) => fc.stringMatching(/^[a-z]{3,8}$/).map((tail) => `${prefix}${tail}`);
    const ssn = fc
      .tuple(digits(3), digits(2), digits(4), fc.constantFrom("-", " ", "_", "/"))
      .map(([a, b, c, separator]) => [a, b, c].join(separator));
    const ein = fc.tuple(digits(2), digits(7)).map(([a, b]) => `${a}-${b}`);
    const phone = fc.tuple(digits(3), digits(3), digits(4)).map(([a, b, c]) => `(${a}) ${b}-${c}`);
    const account = fc.integer({ min: 6, max: 12 }).chain(digits);
    const accountLabel = account.map((number) => `Acct ${number}`);
    const name = fc.tuple(word("Zq"), word("Xv")).map(([first, last]) => `${first} ${last}`);
    const annotatedName = name.map((value) => `99 (${value})`);
    await fc.assert(
      fc.property(fc.oneof(ssn, ein, phone, account, accountLabel, name, annotatedName), (secret) => {
        const attempts = [{ [secret]: 100 }, { [secret]: 1.5 }, [{ form: "Form 1040", line: secret, amountCents: 100 }]];
        for (const filedLines of attempts) {
          const result = dispatchCrossCheck({ input, filedLines });
          expect(result.isError).toBe(true);
          expect(payloadOf<{ error: string }>(result).error).toContain("<invalid key>");
          expect(result.content[0]?.text).not.toContain(secret);
        }
      }),
      { numRuns: 100, seed: 898 },
    );
    await fc.assert(
      fc.property(fc.constantFrom("4b / 5b", "30 (Form 8839 L13)", "Sch 1 L8z", "35a", "line13bBogusCents"), (label) => {
        const result = dispatchCrossCheck({ input, filedLines: { [label]: 1.5 } });
        expect(result.isError).toBe(true);
        expect(payloadOf<{ error: string }>(result).error).toContain(`"${label}"`);
      }),
      { numRuns: 20, seed: 899 },
    );
  });

  it("accepts calculate-shaped state balances as refund minus amount owed", async () => {
    const input = stateInput();
    const calculated = calculateReturn(input);
    const state = calculated.state;
    expect(state.code).toBe("NC");
    const federal = {
      agiCents: calculated.federal.agiCents,
      taxableIncomeCents: calculated.federal.taxableIncomeCents,
      totalTaxCents: calculated.federal.totalTaxCents,
      refundOrOwedCents: calculated.federal.refundOrOwedCents,
    };
    await fc.assert(
      fc.property(fc.integer({ min: -500_000, max: 500_000 }), (signedCents) => {
        const refundCents = Math.max(0, signedCents);
        const amountOwedCents = Math.max(0, -signedCents);
        const result = dispatchFilingToolCall("taxharness_reconcile_external", {
          input,
          external: {
            federal,
            states: [
              { code: "NC", totalTaxCents: state.totalTaxCents, withholdingCents: state.withholdingCents, refundCents, amountOwedCents },
            ],
          },
        });
        expect(result?.isError, result?.content[0]?.text).not.toBe(true);
        const payload = payloadOf<{ stateDiffs: Array<{ field: string; externalCents: number }> }>(result!);
        expect(payload.stateDiffs.find((diff) => diff.field === "refundOrOwedCents")?.externalCents).toBe(refundCents - amountOwedCents);
      }),
      { numRuns: 50, seed: 2025 },
    );

    const missing = dispatchFilingToolCall("taxharness_reconcile_external", {
      input,
      external: { federal, states: [{ code: "NC", totalTaxCents: state.totalTaxCents }] },
    });
    expect(missing?.isError).toBe(true);
    expect(
      payloadOf<{ missingCheckpoints: { states: Array<{ code: string; missing: string[] }> } }>(missing!).missingCheckpoints.states,
    ).toEqual([{ code: "NC", missing: ["refundOrOwedCents"] }]);

    const conflict = dispatchFilingToolCall("taxharness_reconcile_external", {
      input,
      external: {
        federal,
        states: [{ code: "NC", totalTaxCents: state.totalTaxCents, refundOrOwedCents: 1, refundCents: 0, amountOwedCents: 0 }],
      },
    });
    expect(conflict?.isError).toBe(true);
    expect(payloadOf<{ error: string }>(conflict!).error).toContain("refundOrOwedCents conflicts with refundCents - amountOwedCents");

    const reconcileSchema = FILING_TOOLS.find((tool) => tool.name === "taxharness_reconcile_external")?.inputSchema.properties as
      | Record<string, unknown>
      | undefined;
    const externalSchema = reconcileSchema?.external as { description?: unknown; properties?: Record<string, unknown> } | undefined;
    const statesSchema = externalSchema?.properties?.states as { items?: { properties?: Record<string, unknown> } } | undefined;
    const stateSchema = statesSchema?.items;
    expect(stateSchema?.properties).toHaveProperty("refundCents");
    expect(stateSchema?.properties).toHaveProperty("amountOwedCents");
    expect(String(externalSchema?.description)).toContain("refundCents - amountOwedCents");
  });
});
