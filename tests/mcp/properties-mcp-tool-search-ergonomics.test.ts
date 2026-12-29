import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS, searchTools } from "../../src/mcp/tool-discovery.js";

const registered = resolveStdioTools(false);

type MatchRow = { name?: unknown };

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function topMatches(query: string, limit = 3): string[] {
  const result = searchTools(registered, { query });
  const structured = asRecord(result.structuredContent);
  const matches = Array.isArray(structured.matches) ? structured.matches : [];
  return matches
    .map((match) => asRecord(match) as MatchRow)
    .map((match) => (typeof match.name === "string" ? match.name : ""))
    .filter((name) => name.length > 0)
    .slice(0, limit);
}

function expectTop(query: string, expected: readonly string[]): void {
  const found = topMatches(query);
  for (const name of expected) expect(found, query).toContain(name);
}

describe("clean-agent MCP tool search ergonomics", () => {
  it("ranks deduction, credit and tax-break questions to interview, gap and what-if tools", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("what", "which", "show me", "help me find", "tell me about"),
        fc.constantFrom("tax breaks", "deductions", "credits", "deductions and credits", "qualify for"),
        (lead, topic) => {
          expectTop(`${lead} ${topic}`, ["taxharness_interview", "taxharness_check_gaps", "taxharness_diff_returns"]);
        },
      ),
    );
  });

  it("ranks upload, PDF, W-2 and 1099 questions to ingest and extraction tools", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "upload a pdf",
          "upload my W-2 and PDF",
          "upload a 1099 pdf",
          "parse a 1099 pdf",
          "submit 1099 extraction pages",
          "submit pdf",
          "upload",
        ),
        (query) => {
          expectTop(query, ["taxharness_ingest_files", "taxharness_submit_extraction"]);
        },
      ),
    );
  });

  it("ranks staying on 1099 questions with ingestion and extraction near the top", () => {
    fc.assert(
      fc.property(fc.constantFrom("1099", "1099s", "1099 form upload", "1099 pdf extract"), (query) => {
        expectTop(query, ["taxharness_ingest_files", "taxharness_submit_extraction"]);
      }),
    );
  });

  it("ranks file, export and print questions to filing plan, packet and TXF tools", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "how do I file my return",
          "file my return",
          "file taxes",
          "export my return",
          "export txf",
          "print my return",
          "print paper return",
        ),
        (query) => {
          expectTop(query, ["taxharness_filing_plan", "taxharness_filing_packet", "taxharness_txf"]);
        },
      ),
    );
  });

  it("prioritizes carryforward exports over generic filing tools", () => {
    expect(topMatches("export carryforward", 1)).toEqual(["taxharness_workspace_export_carryforward"]);
  });

  it.each(["inventory", "answers"])("finds interview by %s", (query) => {
    expectTop(query, ["taxharness_interview"]);
  });

  it("ranks compare and what-if questions to diff_returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "compare two returns",
          "compare my return to last year",
          "what if",
          "what if I contribute to an IRA",
          "what if I sell stock",
          "what if I earn more",
        ),
        (query) => {
          expectTop(query, ["taxharness_diff_returns"]);
        },
      ),
    );
  });

  it("ranks audit, why and formula questions to explain_line and receipts", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "audit my return",
          "why is line 16 so high",
          "why did my refund change",
          "formula for line 16",
          "show the formula for my tax",
          "how is my refund calculated",
        ),
        (query) => {
          expectTop(query, ["taxharness_explain_line", "taxharness_receipts"]);
        },
      ),
    );
  });

  it("keeps natural-language queries within the ranked result cap and registered tools", () => {
    const names = registered.map((tool) => tool.name);
    fc.assert(
      fc.property(
        fc.constantFrom(
          "what deductions do I qualify for",
          "upload my w2 pdf",
          "print my paper filing packet",
          "what if I max my 401k",
          "explain line 16 formula",
          "compare two returns line by line",
        ),
        (query) => {
          const found = topMatches(query, 10);
          expect(found.length).toBeGreaterThan(0);
          expect(found.length).toBeLessThanOrEqual(10);
          for (const name of found) expect(names).toContain(name);
        },
      ),
    );
  });

  it("keeps full and compact tools/list payloads within their byte budgets", () => {
    const full = compactToolDefinitions(registered);
    const compact = compactToolDefinitions(DISCOVERY_TOOLS);
    const fullBytes = Buffer.byteLength(JSON.stringify(full));
    const compactBytes = Buffer.byteLength(JSON.stringify(compact));
    expect(fullBytes).toBeLessThanOrEqual(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
    expect(fullBytes).toBeGreaterThan(compactBytes);
  });

  it("describes interview and intake tools in clean-agent language", () => {
    const listed = compactToolDefinitions(registered);
    const byName = new Map(listed.map((tool) => [tool.name, tool]));
    const interview = byName.get("taxharness_interview");
    const ingest = byName.get("taxharness_ingest_files");
    expect(interview?.description).not.toContain("Checklist:");
    expect(interview?.description).toMatch(/interview questions/i);
    expect(interview?.description).toMatch(/deductions/i);
    expect(interview?.description).toMatch(/credits/i);
    expect(ingest?.description).toMatch(/upload/i);
    expect(ingest?.description).toMatch(/pdf/i);
  });
});
