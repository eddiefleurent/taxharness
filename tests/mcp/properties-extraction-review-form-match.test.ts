import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const NOW = () => "2026-04-15T12:00:00.000Z";
const BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
};
const w2 = (employer: string) => ({
  owner: "primary",
  employer,
  box1WagesCents: 8_000_000,
  box2FedWithheldCents: 1_200_000,
  box3SsWagesCents: 8_000_000,
  socialSecurityTaxWithheldCents: 496_000,
  box5MedicareWagesCents: 8_000_000,
  box6MedicareWithheldCents: 116_000,
});
const interest = (payer: string, cents: number) => ({ payer, box1InterestCents: cents });
const summary = (cents: number) => ({
  payerOrEmployerName: "Example Broker",
  term: "short",
  form8949Box: "A",
  proceedsCents: cents,
  basisCents: cents,
});
const lot = (cents: number) => ({
  description: "Example Shares",
  broker: "Example Broker",
  dateAcquired: "2025-01-02",
  dateSold: "2025-02-03",
  proceedsCents: cents,
  costBasisCents: cents,
  term: "short",
  covered: true,
  source: "1099-b",
});
const broken = <T extends object>(record: T) => ({ ...record, mysteryCents: 7 });

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

async function openWorkspace(name: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-form-match-")));
  dirs.push(root);
  await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: name, input: BASE_INPUT }, { root, now: NOW });
  const submit = async (documents: unknown[]) =>
    payloadOf(await dispatchLocalSubmitExtraction({ workspace: name, documents }, { root, now: NOW }));
  const status = async () => payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: name }, { root }));
  return { submit, status };
}

const openPagesOf = (payload: Record<string, unknown>) =>
  ((payload.needs_review ?? []) as Array<{ pageNumber?: number }>).map((review) => review.pageNumber);

describe("synthetic-page extraction review matching by form type", () => {
  it("retrying one form clears only that form's review when both failed under one unnumbered document", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), fc.integer({ min: 100, max: 99_999 }), async (w2First, retryW2, cents) => {
        const { submit, status } = await openWorkspace("one-form-retry");
        const documentId = "shared-doc";
        const failed = [
          { documentId, w2s: [broken(w2("Bad Employer"))] },
          { documentId, form1099Ints: [broken(interest("Bad Bank", cents))] },
        ];
        await submit(w2First ? failed : [...failed].reverse());
        const retry = retryW2 ? { documentId, w2s: [w2("Good Employer")] } : { documentId, form1099Ints: [interest("Good Bank", cents)] };
        expect((await submit([retry])).appliedCount).toBe(1);
        const after = await status();
        expect(openPagesOf(after)).toEqual([retryW2 === w2First ? 2 : 1]);
        expect(after.filingReadiness).not.toBe("ready");
      }),
      { numRuns: 8 },
    );
  });

  it("a retry carrying both corrected forms in one entry clears reviews recorded by separate submissions", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 100, max: 99_999 }), async (samePage, cents) => {
        const { submit, status } = await openWorkspace("both-forms-retry");
        const documentId = "shared-doc";
        await submit([{ documentId, w2s: [broken(w2("Bad Employer"))] }]);
        const second = { documentId, form1099Ints: [broken(interest("Bad Bank", cents))] };
        await submit(samePage ? [second] : [{ documentId: "other-doc", form1099Ints: [interest("Other Bank", 100)] }, second]);
        expect(openPagesOf(await status())).toEqual([1, samePage ? 1 : 2]);
        await submit([{ documentId, w2s: [w2("Good Employer")], form1099Ints: [interest("Good Bank", cents)] }]);
        const after = await status();
        expect(after.needs_review ?? []).toEqual([]);
        expect(after.filingReadiness).toBe("ready");
      }),
      { numRuns: 6 },
    );
  });

  it("keeps one of two same-form reviews open until the retry covers both records", async () => {
    const { submit, status } = await openWorkspace("same-form-retry");
    const documentId = "shared-doc";
    await submit([{ documentId, w2s: [broken(w2("Bad One"))] }]);
    await submit([
      { documentId: "other-doc", w2s: [w2("Other Employer")] },
      { documentId, w2s: [broken(w2("Bad Two"))] },
    ]);
    await submit([{ documentId, w2s: [w2("Good One")] }]);
    expect(openPagesOf(await status())).toEqual([2]);
    await submit([{ documentId, w2s: [w2("Good One"), w2("Good Two")] }]);
    expect((await status()).needs_review ?? []).toEqual([]);
  });

  it("a corrected 1099-B summary and lot clear the summary review but not an unrelated W-2 review", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 100, max: 99_999 }), async (w2First, cents) => {
        const { submit, status } = await openWorkspace("summary-retry");
        const documentId = "shared-doc";
        const failed = [
          { documentId, w2s: [broken(w2("Bad Employer"))] },
          { documentId, form1099BSummaries: [broken(summary(cents))] },
        ];
        await submit(w2First ? failed : [...failed].reverse());
        const retried = await submit([{ documentId, form1099BSummaries: [summary(cents)], capitalLots: [lot(cents)] }]);
        expect(retried).toMatchObject({ appliedCount: 1 });
        const after = await status();
        expect(openPagesOf(after)).toEqual([w2First ? 1 : 2]);
        expect(after.filingReadiness).not.toBe("ready");
      }),
      { numRuns: 6 },
    );
  });

  it("a corrected 1098-E submitted in printed-document form clears its earlier review", async () => {
    const { submit, status } = await openWorkspace("student-loan-retry");
    const documentId = "loan-doc";
    await submit([{ documentId, form1098Es: [{ lenderName: "Bad Lender", box1StudentLoanInterestCents: 50_000, mysteryCents: 7 }] }]);
    expect(openPagesOf(await status())).toEqual([1]);
    const retried = await submit([{ documentId, form1098Es: [{ payerOrEmployerName: "Good Lender", box1StudentLoanInterest: "500.00" }] }]);
    expect(retried).toMatchObject({ appliedCount: 1 });
    expect((await status()).needs_review ?? []).toEqual([]);
  });
});
