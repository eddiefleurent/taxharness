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

function searchMeta(query: string): { total: number; names: string[]; hasInlineArgKeys: boolean } {
  const result = searchTools(registered, { query });
  const structured = asRecord(result.structuredContent);
  const matches = Array.isArray(structured.matches) ? structured.matches.map(asRecord) : [];
  return {
    total: Number(structured.total),
    names: matches.map((match) => (typeof match.name === "string" ? match.name : "")).filter((name) => name.length > 0),
    hasInlineArgKeys: matches.length > 0 && matches.every((match) => match.argKeys !== undefined),
  };
}

function expectTop(query: string, expected: readonly string[]): void {
  const found = topMatches(query);
  for (const name of expected) expect(found, query).toContain(name);
}

describe("clean-agent MCP tool search ergonomics", () => {
  it("ranks natural-language savings queries to taxharness_check_gaps in top three matches without disrupting unrelated queries", () => {
    const headless = resolveStdioTools(true);
    const savingsQueries = [
      "lower my tax bill",
      "proactive tax savings",
      "tax savings",
      "optimize my taxes",
      "reduce my taxes",
      "save money on taxes",
    ] as const;
    fc.assert(
      fc.property(fc.constantFrom(...savingsQueries), fc.boolean(), (query, useHeadless) => {
        const pool = useHeadless ? headless : registered;
        const result = searchTools(pool, { query });
        const structured = asRecord(result.structuredContent);
        const matches = Array.isArray(structured.matches) ? structured.matches : [];
        const names = matches
          .map((match) => asRecord(match) as MatchRow)
          .map((match) => (typeof match.name === "string" ? match.name : ""))
          .filter((name) => name.length > 0)
          .slice(0, 3);
        expect(names, query).toContain("taxharness_check_gaps");
      }),
    );

    expect(topMatches("wash sale 8949 capital loss", 1)).toEqual(["taxharness_inspect_wash_sales"]);
    expect(topMatches("export filing packet pdf", 1)).toEqual(["taxharness_filing_packet"]);
    expect(topMatches("explain a line on form 1040", 1)).toEqual(["taxharness_explain_line"]);
  });

  it("ranks refund explanation questions ahead of savings checker while keeping tax-lowering queries ranked to check_gaps", () => {
    const headless = resolveStdioTools(true);
    const refundExplainQueries = ["why is my refund lower", "why did my refund drop", "why is my refund smaller"] as const;
    const taxLoweringQueries = [
      "how can I lower my taxes",
      "lower my tax bill",
      "lower taxes",
      "lower my AGI",
      "lower my MAGI",
      "reduce AGI",
      "lower taxable income",
      "reduce taxable income",
      "reduce my tax bill",
      "find tax savings",
    ] as const;

    fc.assert(
      fc.property(fc.constantFrom(...refundExplainQueries), fc.boolean(), (query, useHeadless) => {
        const pool = useHeadless ? headless : registered;
        const structured = asRecord(searchTools(pool, { query }).structuredContent);
        const matches = Array.isArray(structured.matches) ? structured.matches.map(asRecord) : [];
        expect(matches[0]?.name, query).toBe("taxharness_explain_line");
      }),
    );

    fc.assert(
      fc.property(fc.constantFrom(...taxLoweringQueries), fc.boolean(), (query, useHeadless) => {
        const pool = useHeadless ? headless : registered;
        const structured = asRecord(searchTools(pool, { query }).structuredContent);
        const matches = Array.isArray(structured.matches) ? structured.matches.map(asRecord) : [];
        expect(matches[0]?.name, query).toBe("taxharness_check_gaps");
      }),
    );
  });

  it("ranks deduction, credit and tax-break questions to interview and gap tools", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("what", "which", "show me", "help me find", "tell me about"),
        fc.constantFrom("tax breaks", "deductions", "credits", "deductions and credits", "qualify for"),
        (lead, topic) => {
          const found = topMatches(`${lead} ${topic}`);
          expect(found, `${lead} ${topic}`).toContain("taxharness_interview");
          expect(found, `${lead} ${topic}`).toContain("taxharness_check_gaps");
          expect(found, `${lead} ${topic}`).not.toContain("taxharness_diff_returns");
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

  it("ranks 1099 questions with ingestion and extraction near the top", () => {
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

  it("prioritizes targeted natural-language queries without stopword or synonym leakage", () => {
    expect(topMatches("what is my state tax", 1)).toEqual(["taxharness_calculate"]);
    expect(topMatches("what forms do I need", 1)).toEqual(["taxharness_filing_plan"]);
    expect(topMatches("crypto tax", 1)).toEqual(["taxharness_fill_wallet_basis"]);
    const deductionTop = topMatches("what deduction do I qualify for");
    expect(["taxharness_check_gaps", "taxharness_interview"]).toContain(deductionTop[0]);
    expect(deductionTop).not.toContain("taxharness_diff_returns");
    expect(topMatches("export zip", 1)).toEqual(["taxharness_workspace_export_workpaper"]);
    const exportJson = topMatches("export json", 4);
    expect(exportJson.indexOf("taxharness_workspace_export_carryforward")).toBeGreaterThanOrEqual(0);
    expect(exportJson.indexOf("taxharness_workspace_export_snapshot")).toBeGreaterThanOrEqual(0);
    const jsonCutoff = Math.max(
      exportJson.indexOf("taxharness_workspace_export_carryforward"),
      exportJson.indexOf("taxharness_workspace_export_snapshot"),
    );
    const txfIdx = exportJson.indexOf("taxharness_txf");
    const planIdx = exportJson.indexOf("taxharness_filing_plan");
    expect(txfIdx < 0 || jsonCutoff < txfIdx).toBe(true);
    expect(planIdx < 0 || jsonCutoff < planIdx).toBe(true);
    expect(topMatches("export carryforward", 1)).toEqual(["taxharness_workspace_export_carryforward"]);
    expect(topMatches("audit", 1)).toEqual(["taxharness_second_opinion"]);
    expect(topMatches("audit my return", 1)).toEqual(["taxharness_second_opinion"]);
    expect(topMatches("reconcile totals", 1)).toEqual(["taxharness_reconcile_external"]);
    expect(topMatches("totals", 1)).toEqual(["taxharness_reconcile_external"]);
    expect(topMatches("manual", 1)).toEqual(["taxharness_transfer_sheet"]);
    expect(topMatches("stock", 1)).toEqual(["taxharness_reconcile_equity_comp"]);
    expect(topMatches("digital", 1)).toEqual(["taxharness_fill_wallet_basis"]);
    expect(topMatches("loss", 1)).toEqual(["taxharness_inspect_wash_sales"]);
  });

  it("delivers inline argument keys for high-precision short queries", () => {
    for (const query of ["upload csv", "upload pdf", "pdf", "missing documents", "compare", "equity comp", "reconcile totals", "manual"]) {
      const meta = searchMeta(query);
      expect(meta.total, query).toBeGreaterThan(0);
      expect(meta.total, query).toBeLessThanOrEqual(3);
      expect(meta.hasInlineArgKeys, query).toBe(true);
    }
  });

  it("keeps full and compact tools/list payloads within their byte budgets", () => {
    const full = compactToolDefinitions(registered);
    const compact = compactToolDefinitions(DISCOVERY_TOOLS);
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: full }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compact }));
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
    expect(ingest?.description).toMatch(/Local imports/);
    expect(ingest?.description).toMatch(/upload/i);
    expect(ingest?.description).toMatch(/pdf/i);
    expect(ingest?.description).not.toMatch(/image\s+triage|pdf\/image/i);
  });

  it("resolves short tool names to exact single matches with inline argument keys", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "workspace_patch",
          "workspace_open",
          "workspace_confirm",
          "workspace_status",
          "hub_manage",
          "hub_list",
          "calculate",
          "validate",
        ),
        (shortName) => {
          const meta = searchMeta(shortName);
          expect(meta.total, shortName).toBe(1);
          expect(meta.names, shortName).toEqual([`taxharness_${shortName}`]);
          expect(meta.hasInlineArgKeys, shortName).toBe(true);
        },
      ),
    );
  });

  it("ranks ingest_files and submit_extraction above fill_wallet_basis with inline argument keys for generic 1099 forms", () => {
    fc.assert(
      fc.property(fc.constantFrom("1099-INT", "1099-DIV", "1099-NEC", "1099-MISC", "1099-R", "SSA-1099"), (formQuery) => {
        const meta = searchMeta(formQuery);
        expect(meta.total, formQuery).toBeLessThanOrEqual(3);
        expect(meta.hasInlineArgKeys, formQuery).toBe(true);
        const ingestIdx = meta.names.indexOf("taxharness_ingest_files");
        const submitIdx = meta.names.indexOf("taxharness_submit_extraction");
        const walletIdx = meta.names.indexOf("taxharness_fill_wallet_basis");
        expect(ingestIdx, formQuery).toBeGreaterThanOrEqual(0);
        expect(submitIdx, formQuery).toBeGreaterThanOrEqual(0);
        expect(walletIdx < 0 || (ingestIdx < walletIdx && submitIdx < walletIdx), formQuery).toBe(true);
      }),
    );
  });

  it("matches plural queries and newly added core workflow aliases", () => {
    const pluralExpectations = [
      ["workspaces", "taxharness_workspace_open"],
      ["snapshots", "taxharness_workspace_export_snapshot"],
      ["templates", "taxharness_template"],
      ["amendments", "taxharness_amend_return"],
      ["carryforwards", "taxharness_workspace_export_carryforward"],
      ["interviews", "taxharness_interview"],
    ] as const;
    for (const [query, expectedTool] of pluralExpectations) {
      expect(topMatches(query, 10), query).toContain(expectedTool);
    }

    const aliasExpectations: readonly [string, readonly string[]][] = [
      ["edit", ["taxharness_workspace_patch"]],
      ["update", ["taxharness_workspace_patch"]],
      ["modify", ["taxharness_workspace_patch"]],
      ["create workspace", ["taxharness_workspace_open"]],
      ["new workspace", ["taxharness_workspace_open"]],
      ["backup", ["taxharness_workspace_export_snapshot"]],
      ["carryover", ["taxharness_roll_forward"]],
      ["prior year", ["taxharness_roll_forward"]],
      ["delete return", ["taxharness_hub_manage"]],
      ["checkoffs", ["taxharness_hub_manage"]],
      ["1095-a", ["taxharness_ingest_files", "taxharness_submit_extraction"]],
      ["w-2g", ["taxharness_ingest_files", "taxharness_submit_extraction"]],
      ["browser", ["taxharness_ui_bridge_start"]],
    ];
    for (const [query, expectedTools] of aliasExpectations) {
      expectTop(query, expectedTools);
    }
  });

  it("keeps generic tax return, delete return and workspace setup queries ranked", () => {
    const taxReturn = topMatches("tax return", 10);
    expect(taxReturn.length).toBeGreaterThan(0);
    expect(taxReturn).toContain("taxharness_calculate");

    const deleteReturn = topMatches("delete a return", 10);
    expect(deleteReturn[0]).toBe("taxharness_hub_manage");
    expect(deleteReturn).toContain("taxharness_workspace_patch");

    const setup = topMatches("set up workspace", 10);
    const openIndex = setup.indexOf("taxharness_workspace_open");
    const patchIndex = setup.indexOf("taxharness_workspace_patch");
    expect(openIndex).toBeGreaterThanOrEqual(0);
    expect(patchIndex).toBeGreaterThanOrEqual(0);
    expect(openIndex).toBeLessThan(patchIndex);

    expect(topMatches("set up backup", 10)[0]).toBe("taxharness_workspace_export_snapshot");

    const filler = searchMeta("to");
    expect(filler.total).toBe(0);
    expect(filler.names).toEqual([]);
  });

  it("returns no-match guidance for pure filler queries", () => {
    const result = asRecord(searchTools(registered, { query: "to" }).structuredContent);
    expect(result.total).toBe(0);
    expect(result.matches).toEqual([]);
    expect(String(result.next)).toContain("No tools matched");
  });
});

it("ranks tool name fragments first", () => {
  for (const query of ["taxharness_ingest", "ingest", "GEST_FILE"]) expect(topMatches(query)[0], query).toBe("taxharness_ingest_files");
  expect(topMatches("wash_sale")[0]).toBe("taxharness_inspect_wash_sales");
});

it("ranks all 15 frozen intents and natural-language probes first with inline argument keys", () => {
  const expectedTop1: readonly (readonly [string, string])[] = [
    ["ingest W-2 and 1099 files", "taxharness_ingest_files"],
    ["submit extracted W-2 data", "taxharness_submit_extraction"],
    ["check missing tax breaks and gaps", "taxharness_check_gaps"],
    ["explain a line on form 1040", "taxharness_explain_line"],
    ["compare what-if scenarios", "taxharness_diff_returns"],
    ["export filing packet pdf", "taxharness_filing_packet"],
    ["calculate federal and state refund", "taxharness_calculate"],
    ["validate return input", "taxharness_validate"],
    ["open workspace", "taxharness_workspace_open"],
    ["filing plan instructions", "taxharness_filing_plan"],
    ["crypto 1099-DA wallet cost basis", "taxharness_fill_wallet_basis"],
    ["wash sale 8949 capital loss", "taxharness_inspect_wash_sales"],
    ["amend 1040-X return", "taxharness_amend_return"],
    ["export TXF for TurboTax", "taxharness_txf"],
    ["reconcile RSU equity comp W-2 1099-B", "taxharness_reconcile_equity_comp"],
    ["submit W-2 form data", "taxharness_submit_extraction"],
    ["archive a tax return", "taxharness_hub_archive"],
    ["child tax credit eligibility", "taxharness_check_gaps"],
    ["delete a W-2 from workspace", "taxharness_workspace_patch"],
    ["add a deduction to my return", "taxharness_workspace_patch"],
  ];
  for (const [query, expected] of expectedTop1) {
    const structured = asRecord(searchTools(registered, { query }).structuredContent);
    const list = Array.isArray(structured.matches) ? structured.matches.map(asRecord) : [];
    expect(list[0]?.name, query).toBe(expected);
    expect(list[0]?.argKeys, query).toEqual(expect.any(Object));
  }
});

it("lists argument keys on every multi-match result by default and attaches full schemas to the top 3 with detail full", () => {
  const leanRes = asRecord(searchTools(registered, { query: "open workspace" }).structuredContent);
  const leanMatches = Array.isArray(leanRes.matches) ? leanRes.matches.map(asRecord) : [];
  expect(leanMatches.length).toBeGreaterThan(3);
  expect(leanMatches.every((match) => match.argKeys !== undefined && match.inputSchema === undefined)).toBe(true);
  expect(String(leanRes.next)).toContain('detail: "full"');

  const defaultRes = asRecord(searchTools(registered, { query: "open workspace", detail: "full" }).structuredContent);
  const defaultMatches = Array.isArray(defaultRes.matches) ? defaultRes.matches.map(asRecord) : [];
  expect(Number(defaultRes.total)).toBeGreaterThan(3);
  expect(defaultMatches.slice(0, 3).every((match) => match.inputSchema !== undefined)).toBe(true);
  expect(defaultMatches.slice(3).every((match) => match.inputSchema === undefined && match.outputSchema === undefined)).toBe(true);
  expect(String(defaultRes.next)).toContain("names: [...]");
  expect(String(defaultRes.next)).toContain("includeSchema: true");
  expect(String(defaultRes.next)).toContain("remaining matches");

  const withoutSchemas = asRecord(searchTools(registered, { query: "open workspace", includeSchema: false }).structuredContent);
  const noSchemaMatches = Array.isArray(withoutSchemas.matches) ? withoutSchemas.matches.map(asRecord) : [];
  expect(noSchemaMatches.every((match) => match.inputSchema === undefined && match.outputSchema === undefined)).toBe(true);

  const allSchemas = asRecord(searchTools(registered, { query: "open workspace", includeSchema: true }).structuredContent);
  const allSchemaMatches = Array.isArray(allSchemas.matches) ? allSchemas.matches.map(asRecord) : [];
  expect(allSchemaMatches.every((match) => match.inputSchema !== undefined)).toBe(true);
  expect(allSchemas.next).toBeUndefined();
});
