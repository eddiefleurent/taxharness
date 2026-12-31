import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction, pathDigestFor } from "../../src/mcp/submit/extraction.js";
import { readWorkspaceSidecar } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

async function submit(args: unknown): Promise<Record<string, unknown>> {
  const result = await dispatchLocalSubmitExtraction(args);
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return payloadOf(result);
}

describe("taxharness_submit_extraction disjoint-state merge lineage", () => {
  it("tracks multi-state W-2 merge lineage, persists workspace path digests, and stays idempotent on resubmission", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-multistate-ws-")));
    const now = () => "2026-03-15T12:00:00.000Z";
    const sourcePath = "/home/alice/tax-2025/multistate-w2.pdf";
    const multiStateW2Doc = {
      sourcePath,
      w2s: [
        {
          payerOrEmployerName: "Acme Corp",
          box1Wages: "100,000.00",
          box2FedWithheld: "15,000.00",
          box3SsWages: "100,000.00",
          box4SsWithheld: "6,200.00",
          box5MedicareWages: "100,000.00",
          box6MedicareWithheld: "1,450.00",
          states: [{ box15State: "CA", box16StateWages: "60,000.00", box17StateWithheld: "4,000.00" }],
        },
        {
          payerOrEmployerName: "Acme Corp",
          box1Wages: "100,000.00",
          box2FedWithheld: "15,000.00",
          box3SsWages: "100,000.00",
          box4SsWithheld: "6,200.00",
          box5MedicareWages: "100,000.00",
          box6MedicareWithheld: "1,450.00",
          states: [{ box15State: "NY", box16StateWages: "40,000.00", box17StateWithheld: "2,500.00" }],
        },
      ],
    };
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: "multistate-w2", input: { taxYear: 2025, filingStatus: "single", state: "CA" } },
        { root, now },
      );
      expect(opened.isError, opened.content[0]?.text).toBeUndefined();
      const firstResult = await dispatchLocalSubmitExtraction(
        { workspace: "multistate-w2", expectedRevision: 1, includeInput: true, documents: [multiStateW2Doc] },
        { root, now },
      );
      expect(firstResult.isError, firstResult.content[0]?.text).toBeUndefined();
      const first = payloadOf(firstResult);
      expect(first.needs_review).toEqual([]);
      expect(first.appliedCount).toBe(1);
      const firstDocs = first.documents as Array<{ status: string; pathDigest: string | null }>;
      expect(firstDocs).toHaveLength(1);
      expect(firstDocs[0]?.status).toBe("applied");
      const firstW2s = (first.draft as { w2s: Array<{ state: string; additionalStates?: Array<{ state: string }> }> }).w2s;
      expect(firstW2s).toHaveLength(1);
      expect(firstW2s[0]?.state).toBe("CA");
      expect(firstW2s[0]?.additionalStates?.map((row) => row.state)).toEqual(["NY"]);

      const ref = resolveWorkspaceRef("multistate-w2", root);
      expect(ref.ok).toBe(true);
      if (!ref.ok) throw new Error(ref.error);
      const sidecar = readWorkspaceSidecar(ref.value);
      expect(sidecar.ok).toBe(true);
      if (!sidecar.ok) throw new Error(sidecar.error);
      expect(sidecar.value.submittedPathDigests).toContain(pathDigestFor(sourcePath));

      const replayResult = await dispatchLocalSubmitExtraction(
        { workspace: "multistate-w2", expectedRevision: first.revision, includeInput: true, documents: [multiStateW2Doc] },
        { root, now },
      );
      expect(replayResult.isError, replayResult.content[0]?.text).toBeUndefined();
      const replay = payloadOf(replayResult);
      expect(replay.appliedCount).toBe(0);
      expect((replay.documents as Array<{ status: string }>)[0]?.status).toBe("duplicate");
      expect(JSON.stringify(replay.draft)).toBe(JSON.stringify(first.draft));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("emits cross_format_duplicate warnings for merged multi-state 1099-INT and 1099-DIV records", async () => {
    const baseDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      form1099Ints: [
        {
          id: "int-draft",
          payer: "Acme Bank",
          box1InterestCents: 150_000,
          box4FedWithheldCents: 0,
          state: "CA",
          box17StateWithholdingCents: 7_500,
          additionalStates: [{ state: "NY", withheldCents: 5_000 }],
        },
      ],
      form1099Divs: [
        {
          id: "div-draft",
          payer: "Summit Brokerage",
          box1aOrdinaryDividendsCents: 200_000,
          box1bQualifiedDividendsCents: 150_000,
          box2aCapitalGainDistributionsCents: 0,
          box4FedWithheldCents: 0,
          state: "CA",
          box16StateWithholdingCents: 10_000,
          additionalStates: [{ state: "NY", withheldCents: 8_000 }],
        },
      ],
    };
    const intPayload = await submit({
      draft: baseDraft,
      documents: [
        {
          sourcePath: "/home/alice/tax-2025/multistate-int.pdf",
          form1099Ints: [
            { payerOrEmployerName: "Acme Bank NA", box1Interest: "1,500.00", states: [{ state: "CA", stateTaxWithheld: "75.00" }] },
            { payerOrEmployerName: "Acme Bank NA", box1Interest: "1,500.00", states: [{ state: "NY", stateTaxWithheld: "50.00" }] },
          ],
        },
      ],
    });
    expect(intPayload.needs_review).toEqual([]);
    expect(intPayload.appliedCount).toBe(1);
    expect((intPayload.documents as Array<{ status: string }>)[0]?.status).toBe("applied");
    expect(intPayload.warnings as Array<{ code: string }>).toContainEqual(expect.objectContaining({ code: "cross_format_duplicate" }));
    const mergedInts = (intPayload.draft as { form1099Ints: Array<{ state?: string; additionalStates?: Array<{ state: string }> }> })
      .form1099Ints;
    expect(mergedInts).toHaveLength(2);
    expect(mergedInts[1]?.additionalStates?.map((row) => row.state)).toEqual(["NY"]);

    const divPayload = await submit({
      draft: baseDraft,
      documents: [
        {
          sourcePath: "/home/alice/tax-2025/multistate-div.pdf",
          form1099Divs: [
            {
              payerOrEmployerName: "Summit Brokerage Services",
              box1aOrdinaryDividends: "2,000.00",
              box1bQualifiedDividends: "1,500.00",
              states: [{ state: "CA", stateTaxWithheld: "100.00" }],
            },
            {
              payerOrEmployerName: "Summit Brokerage Services",
              box1aOrdinaryDividends: "2,000.00",
              box1bQualifiedDividends: "1,500.00",
              states: [{ state: "NY", stateTaxWithheld: "80.00" }],
            },
          ],
        },
      ],
    });
    expect(divPayload.needs_review).toEqual([]);
    expect(divPayload.appliedCount).toBe(1);
    expect((divPayload.documents as Array<{ status: string }>)[0]?.status).toBe("applied");
    expect(divPayload.warnings as Array<{ code: string }>).toContainEqual(expect.objectContaining({ code: "cross_format_duplicate" }));
    const mergedDivs = (divPayload.draft as { form1099Divs: Array<{ state?: string; additionalStates?: Array<{ state: string }> }> })
      .form1099Divs;
    expect(mergedDivs).toHaveLength(2);
    expect(mergedDivs[1]?.additionalStates?.map((row) => row.state)).toEqual(["NY"]);
  });

  it("counts merged multi-state 1099-R records once and asks for their unstated owner", async () => {
    const payload = await submit({
      documents: [
        {
          sourcePath: "/home/alice/tax-2025/multistate-1099r.pdf",
          form1099Rs: [
            {
              payerOrEmployerName: "Pension Trust",
              box1GrossDistribution: "30,000.00",
              box2aTaxableAmount: "30,000.00",
              box4FedWithheld: "3,000.00",
              box7DistributionCode: "7",
              states: [{ state: "CA", stateTaxWithheld: "1,500.00" }],
            },
            {
              payerOrEmployerName: "Pension Trust",
              box1GrossDistribution: "30,000.00",
              box2aTaxableAmount: "30,000.00",
              box4FedWithheld: "3,000.00",
              box7DistributionCode: "7",
              states: [{ state: "NY", stateTaxWithheld: "1,000.00" }],
            },
          ],
        },
      ],
    });
    expect(payload.needs_review).toMatchObject([
      { code: "owner_uncertain", path: "form1099Rs[0]" },
      { code: "owner_uncertain", path: "form1099Rs[1]" },
    ]);
    expect(payload.appliedCount).toBe(1);
    expect((payload.documents as Array<{ status: string }>)[0]?.status).toBe("needs_review");
    const rs = (payload.draft as { form1099Rs: Array<{ state?: string; additionalStates?: Array<{ state: string }> }> }).form1099Rs;
    expect(rs).toHaveLength(1);
    expect(rs[0]?.state).toBe("CA");
    expect(rs[0]?.additionalStates?.map((row) => row.state)).toEqual(["NY"]);
  });

  it("resolves 3-state chained merges across pages: each page reports applied while appliedCount counts the merged return once", async () => {
    const sourcePath = "/home/alice/tax-2025/three-state-w2.pdf";
    const pageFor = (pageNumber: number, box15State: string, box16StateWages: string, box17StateWithheld: string) => ({
      sourcePath,
      pageNumber,
      pageCount: 3,
      pageKind: "w2",
      w2s: [
        {
          payerOrEmployerName: "Tri-State Corp",
          box1Wages: "120,000.00",
          box2FedWithheld: "20,000.00",
          box3SsWages: "120,000.00",
          box4SsWithheld: "7,440.00",
          box5MedicareWages: "120,000.00",
          box6MedicareWithheld: "1,740.00",
          states: [{ box15State, box16StateWages, box17StateWithheld }],
        },
      ],
    });
    const docs = [
      pageFor(1, "CA", "50,000.00", "3,000.00"),
      pageFor(2, "NY", "40,000.00", "2,400.00"),
      pageFor(3, "NJ", "30,000.00", "1,800.00"),
    ];
    const first = await submit({ documents: docs });
    expect(first.needs_review).toEqual([]);
    expect(first.appliedCount).toBe(1);
    expect((first.documents as Array<{ status: string }>).map((d) => d.status)).toEqual(["applied", "applied", "applied"]);
    const w2s = (first.draft as { w2s: Array<{ state: string; additionalStates?: Array<{ state: string }> }> }).w2s;
    expect(w2s).toHaveLength(1);
    expect([w2s[0]?.state, ...(w2s[0]?.additionalStates?.map((row) => row.state) ?? [])].sort()).toEqual(["CA", "NJ", "NY"]);

    const replay = await submit({ draft: first.draft, documents: docs });
    expect(replay.appliedCount).toBe(0);
    expect((replay.documents as Array<{ status: string }>).map((d) => d.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(JSON.stringify(replay.draft)).toBe(JSON.stringify(first.draft));
  });
});
