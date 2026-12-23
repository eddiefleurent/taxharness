import { describe, expect, it } from "vitest";
import { IngestRowLimitError, ingestDocuments } from "../../src/pipeline/ingest.js";
import { INGEST_MAX_STRUCTURED_ROWS } from "../../src/security/limits.js";
import { CSV, filesForm, ingestPost, spyFetch } from "../helpers/hardening-harness.js";
import { makeZip } from "../helpers/import-fixtures.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const CSV_HEADER = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n";

function csvWithRows(rows: number): string {
  return CSV_HEADER + "ETF,2025-01-01,2025-02-01,100.00,90.00\n".repeat(rows);
}

describe("Structured import row cap", () => {
  it("Property 73: ingestDocuments throws IngestRowLimitError for CSV and TXF over maxStructuredRows before any model call, and passes at the cap", async () => {
    await runAsyncProperty({
      name: "structured row cap",
      runs: 10,
      baseSeed: 0x2003_0003,
      generate: (rng) => ({ cap: rng.int(3, 40), over: rng.int(1, 30), kind: rng.pick(["csv", "txf"] as const), split: rng.bool() }),
      check: async ({ cap, over, kind, split }) => {
        const spy = spyFetch();
        try {
          const body = (lines: number): string =>
            kind === "csv" ? csvWithRows(lines - 1) : `V042\nAtest\n${"^\n".repeat(Math.max(0, lines - 2))}`;
          const doc = (lines: number, name: string) => ({
            filename: name,
            mimeType: (kind === "csv" ? "text/csv" : "application/x-txf") as "text/csv",
            content: body(lines),
          });
          const run = (docs: ReturnType<typeof doc>[]) =>
            ingestDocuments(docs, "case-1", 2025, {
              decisionsConfig: { apiKey: "k" },
              extractorConfig: { apiKey: "k" },
              maxStructuredRows: cap,
            });
          const ext = kind === "csv" ? "csv" : "txf";
          const docs = split
            ? [doc(Math.ceil((cap + over) / 2) + 1, `a.${ext}`), doc(Math.ceil((cap + over) / 2) + 1, `b.${ext}`)]
            : [doc(cap + over, `a.${ext}`)];
          await expect(run(docs)).rejects.toBeInstanceOf(IngestRowLimitError);
          expect(spy.calls()).toBe(0);
          if (kind === "csv") {
            const ok = await run([doc(cap, `ok.${ext}`)]);
            expect(ok.taxInput.capitalLots).toHaveLength(cap - 1);
            expect(spy.calls()).toBe(0);
          }
        } finally {
          spy.restore();
        }
      },
    });
  });

  it("Property 73b: /api/ingest answers 413 too_many_rows for an oversized CSV, a CSV inside a ZIP, and many small CSVs", async () => {
    await runAsyncProperty({
      name: "ingest http row cap",
      runs: 3,
      baseSeed: 0x2003_0004,
      generate: (rng) => ({ over: rng.int(1, 200), shape: rng.pick(["single", "zip", "many"] as const) }),
      check: async ({ over, shape }) => {
        const spy = spyFetch();
        try {
          const rows = INGEST_MAX_STRUCTURED_ROWS + over;
          const files =
            shape === "single"
              ? [{ name: "big.csv", content: csvWithRows(rows) }]
              : shape === "zip"
                ? [{ name: "big.zip", content: await makeZip([{ name: "inner.csv", content: csvWithRows(rows) }]) }]
                : Array.from({ length: 4 }, (_, i) => ({ name: `part${i}.csv`, content: csvWithRows(Math.ceil(rows / 4) + 1) }));
          const response = await ingestPost(filesForm(files), {});
          expect(response.status).toBe(413);
          expect(await response.json()).toEqual({ error: "too_many_rows" });
          expect(spy.calls()).toBe(0);
          const small = await ingestPost(filesForm([{ name: "ok.csv", content: CSV }]), {});
          expect(small.status).toBe(200);
        } finally {
          spy.restore();
        }
      },
    });
  });
});
