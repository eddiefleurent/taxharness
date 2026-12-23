import { afterEach, describe, expect, it, vi } from "vitest";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { app } from "../../src/server/app.js";
import { FILING_STATUSES, STATE_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";

const interestTxf = txfFile([txfRecord(287, ["PBank", "$4000.00"], "S")]);
const documents = [{ filename: "bank.txf", mimeType: "application/x-txf" as const, content: interestTxf }];

const ingestWith = (options: { filingStatus?: (typeof FILING_STATUSES)[number]; state?: (typeof STATE_CODES)[number] }) =>
  ingestDocuments(documents, "status", 2025, { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" }, ...options });

const postIngest = (fields: Record<string, string>) => {
  const form = new FormData();
  form.append("files", new Blob([interestTxf]), "bank.txf");
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return app.request("/api/ingest", { method: "POST", body: form }, {});
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ingestDocuments filing status and state", () => {
  it("defaults to mfj and no state return", async () => {
    const { taxInput } = await ingestWith({});
    expect(taxInput.filingStatus).toBe("mfj");
    expect(taxInput.state).toBe("none");
  });

  it.each(FILING_STATUSES.flatMap((filingStatus) => STATE_CODES.map((state) => [filingStatus, state] as const)))(
    "propagates %s / %s into the input and calculated result",
    async (filingStatus, state) => {
      const { taxInput } = await ingestWith({ filingStatus, state });
      expect(taxInput.filingStatus).toBe(filingStatus);
      expect(taxInput.state).toBe(state);
      const result = calculateReturn(taxInput);
      expect(result.filingStatus).toBe(filingStatus);
      expect(result.state.code).toBe(state);
      expect(result.federal.taxableInterestCents).toBe(400_000);
    },
  );

  it("changes federal tax between statuses for the same documents", async () => {
    const single = calculateReturn((await ingestWith({ filingStatus: "single" })).taxInput);
    const mfj = calculateReturn((await ingestWith({ filingStatus: "mfj" })).taxInput);
    expect(single.federal.deductionCents).toBeLessThan(mfj.federal.deductionCents);
  });
});

describe("/api/ingest filing status and state", () => {
  it("defaults to mfj and no state return when the fields are omitted", async () => {
    const response = await postIngest({});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      taxInput: { filingStatus: "mfj", state: "none" },
      result: { filingStatus: "mfj", state: { code: "none" } },
    });
  });

  it.each(FILING_STATUSES.flatMap((filingStatus) => STATE_CODES.map((state) => [filingStatus, state] as const)))(
    "propagates %s / %s",
    async (filingStatus, state) => {
      const response = await postIngest({ filingStatus, state });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ taxInput: { filingStatus, state }, result: { filingStatus, state: { code: state } } });
    },
  );

  it.each(["MFJ", "joint", "", "widow"])("rejects filingStatus %j with 400", async (filingStatus) => {
    const response = await postIngest({ filingStatus });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_filing_status" });
  });

  it.each(["nc", "ca", "XX", "", "NC ", "USA"])("rejects state %j with 400", async (state) => {
    const response = await postIngest({ state });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_state" });
  });
});
