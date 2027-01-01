import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { reconcileExternalTotals } from "../../src/export/index.js";
import { handleMcpRequest, type JsonRpcSuccessResponse, type McpToolCallResult } from "../../src/mcp/core/server.js";
import { app } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

function callMcpTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  id = 1,
): { raw: McpToolCallResult; payload: T } {
  const res = handleMcpRequest({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  if (res === null || "error" in res) throw new Error(`Unexpected MCP error: ${JSON.stringify(res)}`);
  const raw = res.result as McpToolCallResult;
  const payload = JSON.parse(raw.content[0]?.text ?? "{}") as T;
  return { raw, payload };
}

function runStdioExchange(lines: readonly string[]): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", (exitCode) => resolvePromise({ stdout, stderr, exitCode }));
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}
function baseInput(overrides?: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-secret-id",
        owner: "primary",
        employer: "Acme Secret Employer LLC",
        state: overrides?.state ?? "NC",
        box1WagesCents: 9500000,
        box2FedWithheldCents: 1800000,
        box16StateWagesCents: 9500000,
        box17StateWithheldCents: 450000,
      },
    ],
    form1099Ints: [
      {
        id: "int-1",
        payer: "Secret Bank NA",
        box1InterestCents: 25000,
        box3UsTreasuryInterestCents: 10000,
        box4FedWithheldCents: 0,
        box8TaxExemptInterestCents: 0,
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        source: "1099-b",
        broker: "Secret Brokerage Corp",
        description: "SECRET_TICKER_100_SHARES",
        term: "long",
        covered: true,
        dateAcquired: "2024-01-15",
        dateSold: "2025-06-01",
        proceedsCents: 1500000,
        costBasisCents: 1000000,
        washSaleDisallowedCents: 0,
      },
    ],
    ...overrides,
  };
}

describe("MCP Last-Mile Filing Bridge", () => {
  it("evaluates option eligibility, mailing addresses, draft blocking, and zero-PII source sections", () => {
    const ncInput = baseInput();
    const ncPlan = callMcpTool<{
      readyToFile: boolean;
      options: Array<{ id: string; eligible: boolean; recommended: boolean; disqualifiers: string[] }>;
      sections: Array<{ id: string; wizardOrder: number; present: boolean; items: Array<{ label: string; amountCents?: number }> }>;
      paperPacket: {
        irsMailingAddress: { address: string; mailWithoutPaymentEnclosed: string; mailWithPaymentEnclosed: string; owesTax: boolean };
      };
    }>("taxharness_filing_plan", { input: ncInput, compact: false }).payload;

    expect(ncPlan.readyToFile).toBe(true);
    const serialized = JSON.stringify(ncPlan);
    expect(serialized).not.toContain("Acme Secret Employer LLC");
    expect(serialized).not.toContain("Secret Bank NA");
    expect(serialized).not.toContain("Secret Brokerage Corp");
    expect(serialized).not.toContain("SECRET_TICKER_100_SHARES");

    const ffffNc = ncPlan.options.find((o) => o.id === "ffff");
    expect(ffffNc?.eligible).toBe(false);
    expect(ffffNc?.disqualifiers.join(" ")).toContain("NC");
    const cashAppNc = ncPlan.options.find((o) => o.id === "cashapp");
    expect(cashAppNc?.eligible).toBe(true);
    expect(ncPlan.paperPacket.irsMailingAddress.owesTax).toBe(false);
    expect(ncPlan.paperPacket.irsMailingAddress.address).toContain("Austin, TX 73301-0002");
    expect(ncPlan.paperPacket.irsMailingAddress.mailWithoutPaymentEnclosed).toContain("Austin, TX 73301-0002");
    expect(ncPlan.paperPacket.irsMailingAddress.mailWithPaymentEnclosed).toContain("Charlotte, NC 28201-1214");

    const wagesSection = ncPlan.sections.find((s) => s.id === "wages");
    expect(wagesSection?.present).toBe(true);
    expect(wagesSection?.items.some((i) => i.amountCents === 9500000)).toBe(true);
    const capSection = ncPlan.sections.find((s) => s.id === "capital_gains");
    expect(capSection?.items.some((i) => i.label.includes("Box D") && i.amountCents === 1500000)).toBe(true);

    const ncOwesInput = baseInput({
      w2s: [{ id: "w2-1", owner: "primary", employer: "E", box1WagesCents: 9500000, box2FedWithheldCents: 100000 }],
    });
    const { payload: ncOwesPlan } = callMcpTool<{
      paperPacket: {
        irsMailingAddress: { address: string; mailWithoutPaymentEnclosed: string; mailWithPaymentEnclosed: string; owesTax: boolean };
      };
    }>("taxharness_filing_plan", { input: ncOwesInput });
    expect(ncOwesPlan.paperPacket.irsMailingAddress.owesTax).toBe(true);
    expect(ncOwesPlan.paperPacket.irsMailingAddress.address).toContain("Austin, TX 73301-0002");
    expect(ncOwesPlan.paperPacket.irsMailingAddress.mailWithoutPaymentEnclosed).toContain("Austin, TX 73301-0002");
    expect(ncOwesPlan.paperPacket.irsMailingAddress.mailWithPaymentEnclosed).toContain("Charlotte, NC 28201-1214");
    const { payload: nonePlan } = callMcpTool<{ paperPacket: { irsMailingAddress: { address: string } } }>("taxharness_filing_plan", {
      input: baseInput({ state: "none" }),
    });
    expect(nonePlan.paperPacket.irsMailingAddress.address).toBe("");

    const { payload: caPlan } = callMcpTool<{
      paperPacket: { irsMailingAddress: { mailWithoutPaymentEnclosed: string; mailWithPaymentEnclosed: string } };
    }>("taxharness_filing_plan", { input: baseInput({ state: "CA" }) });
    expect(caPlan.paperPacket.irsMailingAddress.mailWithoutPaymentEnclosed).toContain("Ogden, UT 84201-0002");
    expect(caPlan.paperPacket.irsMailingAddress.mailWithPaymentEnclosed).toContain("Louisville, KY 40293-1000");

    const { payload: nyPlan } = callMcpTool<{
      paperPacket: { irsMailingAddress: { mailWithoutPaymentEnclosed: string; mailWithPaymentEnclosed: string } };
    }>("taxharness_filing_plan", { input: baseInput({ state: "NY" }) });
    expect(nyPlan.paperPacket.irsMailingAddress.mailWithoutPaymentEnclosed).toContain("Kansas City, MO 64999-0002");
    expect(nyPlan.paperPacket.irsMailingAddress.mailWithPaymentEnclosed).toContain("Louisville, KY 40293-1000");

    const { payload: priorYearPlan } = callMcpTool<{ options: Array<{ id: string; eligible: boolean; recommended: boolean }> }>(
      "taxharness_filing_plan",
      { input: baseInput({ taxYear: 2024, state: "TX" }) },
    );
    const ffffPrior = priorYearPlan.options.find((o) => o.id === "ffff");
    expect(ffffPrior?.eligible).toBe(false);
    expect(ffffPrior?.recommended).toBe(false);

    const multiStateInput = baseInput({
      partYearStates: [
        { state: "NC", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "CA", residency: "part_year", apportionmentRatio: 0.5 },
      ],
    });
    const { payload: multiPlan } = callMcpTool<{ options: Array<{ id: string; eligible: boolean; disqualifiers: string[] }> }>(
      "taxharness_filing_plan",
      { input: multiStateInput },
    );
    const cashAppMulti = multiPlan.options.find((o) => o.id === "cashapp");
    expect(cashAppMulti?.eligible).toBe(false);
    expect(cashAppMulti?.disqualifiers[0]).toContain("multiple states or part-year");

    const fedOnlyInput = baseInput({ state: "TX" });
    const { payload: fedOnlyPlan } = callMcpTool<{ options: Array<{ id: string; eligible: boolean; recommended: boolean }> }>(
      "taxharness_filing_plan",
      { input: fedOnlyInput },
    );
    const ffffTx = fedOnlyPlan.options.find((o) => o.id === "ffff");
    expect(ffffTx?.eligible).toBe(true);
    expect(ffffTx?.recommended).toBe(true);

    const draftInput = baseInput({
      w2s: [
        {
          id: "w2-draft",
          owner: "primary",
          employer: "Acme Secret Employer LLC",
          state: "",
          box1WagesCents: 9500000,
          box2FedWithheldCents: 1800000,
          box16StateWagesCents: 9500000,
          box17StateWithheldCents: 450000,
        },
      ],
    });
    const { payload: draftPlan } = callMcpTool<{
      readyToFile: boolean;
      readinessStatus: string;
      blockingReasons: Array<{ code: string; message: string }>;
    }>("taxharness_filing_plan", { input: draftInput });
    expect(draftPlan.readyToFile).toBe(false);
    expect(draftPlan.readinessStatus).toBe("draft");
    expect(draftPlan.blockingReasons.length).toBeGreaterThan(0);
  });

  it("reconciles external totals for exact match, within-$1 tolerance, >$1 mismatch, and state diffs", () => {
    const input = baseInput();
    const calc = calculateReturn(input);
    const f = calc.federal;
    const nc = calc.state;

    const { payload: exact } = callMcpTool<{ matched: boolean; readyToSubmit: boolean; likelyCauses: string[] }>(
      "taxharness_reconcile_external",
      {
        input,
        external: {
          federal: {
            wagesCents: f.wagesCents,
            agiCents: f.agiCents,
            taxableIncomeCents: f.taxableIncomeCents,
            totalTaxCents: f.totalTaxCents,
            totalWithheldCents: f.totalWithheldCents,
            refundOrOwedCents: f.refundOrOwedCents,
          },
          states: [
            {
              code: "NC",
              taxableIncomeCents: nc.taxableIncomeCents,
              totalTaxCents: nc.totalTaxCents,
              withholdingCents: nc.withholdingCents,
              refundOrOwedCents: nc.refundCents - nc.amountOwedCents,
            },
          ],
        },
      },
    );
    expect(exact.matched).toBe(true);
    expect(exact.readyToSubmit).toBe(true);
    expect(exact.likelyCauses).toEqual([]);

    const { payload: withinDollar } = callMcpTool<{ matched: boolean; readyToSubmit: boolean }>("taxharness_reconcile_external", {
      input,
      external: {
        federal: {
          agiCents: f.agiCents + 80,
          taxableIncomeCents: f.taxableIncomeCents,
          totalTaxCents: f.totalTaxCents - 100,
          refundOrOwedCents: f.refundOrOwedCents,
        },
        states: [
          {
            code: "NC",
            taxableIncomeCents: nc.taxableIncomeCents,
            totalTaxCents: nc.totalTaxCents,
            withholdingCents: nc.withholdingCents,
            refundOrOwedCents: nc.refundCents - nc.amountOwedCents,
          },
        ],
      },
    });
    expect(withinDollar.matched).toBe(true);
    expect(withinDollar.readyToSubmit).toBe(true);

    const missingFedCheckpoint = callMcpTool<{
      missingCheckpoints: { federal: string[]; states: Array<{ code: string; missing: string[] }>; missingStates: string[] };
    }>("taxharness_reconcile_external", {
      input,
      external: {
        federal: { agiCents: f.agiCents, totalTaxCents: f.totalTaxCents },
        states: [{ code: "NC", totalTaxCents: nc.totalTaxCents }],
      },
    });
    expect(missingFedCheckpoint.raw.isError).toBe(true);
    expect(missingFedCheckpoint.payload.missingCheckpoints.federal).toEqual(["taxableIncomeCents", "refundOrOwedCents"]);
    expect(missingFedCheckpoint.payload.missingCheckpoints.states).toEqual([{ code: "NC", missing: ["refundOrOwedCents"] }]);

    const fullFed = {
      agiCents: f.agiCents,
      taxableIncomeCents: f.taxableIncomeCents,
      totalTaxCents: f.totalTaxCents,
      refundOrOwedCents: f.refundOrOwedCents,
    };
    const ncRefund = nc.refundCents - nc.amountOwedCents;
    const missingState = callMcpTool<{ missingCheckpoints: { missingStates: string[] } }>("taxharness_reconcile_external", {
      input,
      external: { federal: fullFed },
    });
    expect(missingState.raw.isError).toBe(true);
    expect(missingState.payload.missingCheckpoints.missingStates).toEqual(["NC"]);

    const { payload: unexpectedState } = callMcpTool<{ matched: boolean; readyToSubmit: boolean; likelyCauses: string[] }>(
      "taxharness_reconcile_external",
      {
        input,
        external: {
          federal: fullFed,
          states: [
            { code: "NC", totalTaxCents: nc.totalTaxCents, refundOrOwedCents: ncRefund },
            { code: "CA", totalTaxCents: 0 },
          ],
        },
      },
    );
    expect(unexpectedState.matched).toBe(false);
    expect(unexpectedState.readyToSubmit).toBe(false);
    expect(unexpectedState.likelyCauses.join(" ")).toContain("Unexpected state code");

    const { payload: duplicateState } = callMcpTool<{ matched: boolean; readyToSubmit: boolean; likelyCauses: string[] }>(
      "taxharness_reconcile_external",
      {
        input,
        external: {
          federal: fullFed,
          states: [
            { code: "NC", totalTaxCents: nc.totalTaxCents, refundOrOwedCents: ncRefund },
            { code: "NC", totalTaxCents: nc.totalTaxCents, refundOrOwedCents: ncRefund },
          ],
        },
      },
    );
    expect(duplicateState.matched).toBe(false);
    expect(duplicateState.readyToSubmit).toBe(false);
    expect(duplicateState.likelyCauses.join(" ")).toContain("Duplicate state code");

    const unsafeReconcile = reconcileExternalTotals(input, calc, {
      federal: { ...fullFed, agiCents: Number.NaN },
      states: [{ code: "NC", totalTaxCents: nc.totalTaxCents, refundOrOwedCents: ncRefund }],
    });
    expect(unsafeReconcile.matched).toBe(false);
    expect(unsafeReconcile.readyToSubmit).toBe(false);

    const { payload: taxMismatch } = callMcpTool<{
      matched: boolean;
      readyToSubmit: boolean;
      likelyCauses: string[];
      federalDiffs: Array<{ field: string; diffCents: number; withinTolerance: boolean }>;
    }>("taxharness_reconcile_external", {
      input,
      external: {
        federal: { ...fullFed, totalTaxCents: f.totalTaxCents + 5000 },
        states: [{ code: "NC", totalTaxCents: nc.totalTaxCents, refundOrOwedCents: ncRefund }],
      },
    });
    expect(taxMismatch.matched).toBe(false);
    expect(taxMismatch.readyToSubmit).toBe(false);
    expect(taxMismatch.federalDiffs.find((d) => d.field === "totalTaxCents")?.withinTolerance).toBe(false);
    expect(taxMismatch.likelyCauses.join(" ")).toContain("QDCG");

    const { payload: stateMismatch } = callMcpTool<{
      matched: boolean;
      readyToSubmit: boolean;
      stateDiffs: Array<{ scope: string; field: string; withinTolerance: boolean }>;
      likelyCauses: string[];
    }>("taxharness_reconcile_external", {
      input,
      external: { federal: fullFed, states: [{ code: "NC", totalTaxCents: nc.totalTaxCents + 2500, refundOrOwedCents: ncRefund }] },
    });
    expect(stateMismatch.matched).toBe(false);
    expect(stateMismatch.readyToSubmit).toBe(false);
    expect(stateMismatch.stateDiffs[0]?.scope).toBe("NC");
    expect(stateMismatch.stateDiffs[0]?.withinTolerance).toBe(false);
    expect(stateMismatch.likelyCauses.join(" ")).toContain("State totals differ");
  });

  it("registers file_return prompt and taxharness://guides/filing resource", () => {
    const promptRes = handleMcpRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "prompts/get",
      params: { name: "file_return", arguments: { taxYear: 2025, filingStatus: "single", state: "NC" } },
    });
    if (promptRes === null || "error" in promptRes) throw new Error("Expected prompt success");
    const promptText = JSON.stringify(promptRes.result);
    expect(promptText).toContain("taxharness_filing_plan");
    expect(promptText).toContain("taxharness_reconcile_external");
    expect(promptText).toContain("taxharness_filing_packet");
    expect(promptText).toContain("never bypass CAPTCHAs");
    expect(promptText).toContain("readyToSubmit === true");

    const resourceRes = handleMcpRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "resources/read",
      params: { uri: "taxharness://guides/filing" },
    });
    if (resourceRes === null || "error" in resourceRes) throw new Error("Expected resource success");
    const content = (resourceRes.result as { contents: Array<{ mimeType: string; text: string }> }).contents[0]!;
    expect(content.mimeType).toBe("text/markdown");
    expect(content.text).toContain("taxharness_filing_plan");
    expect(content.text).toContain("00-cover-checklist.pdf");
    expect(content.text).toContain("never bypass CAPTCHAs");
    expect(content.text).toContain("readyToSubmit === true");
  });

  it("suppresses non-allowlisted W-2 Box 12 and 1099-R Box 7 codes in filing-plan sections", () => {
    const piiInput = baseInput({
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme Secret Employer LLC",
          state: "NC",
          box1WagesCents: 9500000,
          box2FedWithheldCents: 1800000,
          box16StateWagesCents: 9500000,
          box17StateWithheldCents: 450000,
          box12: [
            { code: "D", amountCents: 500000 },
            { code: "123-45-6789", amountCents: 10000 },
          ],
        },
      ],
      form1099Rs: [
        {
          id: "r-1",
          payer: "Secret IRA",
          box1GrossDistributionCents: 100000,
          box2aTaxableAmountCents: 100000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "ACME_EIN_987654321",
          iraSepSimple: true,
          isRothConversion: false,
          box2bTaxableAmountNotDetermined: false,
        },
      ],
    });
    const { payload } = callMcpTool<{ sections: Array<{ id: string; items: Array<{ label: string }> }> }>("taxharness_filing_plan", {
      input: piiInput,
      compact: false,
    });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("123-45-6789");
    expect(serialized).not.toContain("ACME_EIN_987654321");
    expect(payload.sections.find((s) => s.id === "wages")?.items.some((i) => i.label.includes("Code D"))).toBe(true);
    expect(payload.sections.find((s) => s.id === "wages")?.items.some((i) => i.label.includes("Code Other"))).toBe(true);
    expect(payload.sections.find((s) => s.id === "retirement")?.items.some((i) => i.label.includes("Code Other"))).toBe(true);
  });

  it("exposes taxharness_filing_packet only on local stdio MCP (never on remote HTTP MCP) and writes 3 separated PDFs", async () => {
    const httpListRes = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(httpListRes.status).toBe(200);
    const httpListBody = (await httpListRes.json()) as { result: { tools: Array<{ name: string }> } };
    const httpToolNames = httpListBody.result.tools.map((t) => t.name);
    expect(httpToolNames).toContain("taxharness_filing_plan");
    expect(httpToolNames).toContain("taxharness_reconcile_external");
    expect(httpToolNames).not.toContain("taxharness_filing_packet");

    const httpCallRes = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "taxharness_filing_packet", arguments: { input: baseInput(), outputDir: "/tmp/should-not-run" } },
      }),
    });
    const httpCallBody = (await httpCallRes.json()) as { result: McpToolCallResult };
    expect(httpCallBody.result.isError).toBe(true);
    expect(httpCallBody.result.content[0]?.text).toContain("Unknown TaxHarness tool. Use tools/list to find exact tool names.");

    const tempDir = mkdtempSync(join(tmpdir(), "taxharness-filing-packet-"));
    try {
      const exchange = await runStdioExchange([
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "taxharness_filing_packet",
            arguments: { input: baseInput(), outputDir: "/tmp/taxharness-escape/../escape-attempt" },
          },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "taxharness_filing_packet", arguments: { input: baseInput(), outputDir: tempDir } },
        }),
      ]);
      expect(exchange.exitCode).toBe(0);
      expect(exchange.stderr).toBe("");
      const responses = exchange.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as JsonRpcSuccessResponse);
      expect(responses).toHaveLength(3);

      const stdioTools = (responses[0]!.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
      expect(stdioTools).toContain("taxharness_filing_packet");

      const traversalCall = responses[1]!.result as McpToolCallResult;
      expect(traversalCall.isError).toBe(true);
      expect(traversalCall.content[0]?.text).toContain("traversal");
      const packetCall = responses[2]!.result as McpToolCallResult;
      if (existsSync(resolve(process.cwd(), "assets/forms/2025/f1040.pdf"))) {
        expect(packetCall.isError).toBeUndefined();
        const packetPayload = JSON.parse(packetCall.content[0]?.text ?? "{}") as {
          files: Array<{ kind: string; path: string; bytes: number }>;
          mailingAddress: { address: string };
        };
        expect(packetPayload.files.map((f) => f.kind)).toEqual([
          "cover_checklist",
          "federal_packet",
          "form_8949_attachment",
          "state_packet",
        ]);
        expect(packetPayload.files.every((f) => existsSync(f.path))).toBe(true);
        expect(packetPayload.mailingAddress.address).toContain("Austin, TX 73301-0002");
        const symlinkPath = join(tempDir, "symlink-dir");
        symlinkSync(tempDir, symlinkPath);
        const existingDir = mkdtempSync(join(tmpdir(), "taxharness-existing-"));
        const sentinelPath = join(existingDir, "01-federal-1040-packet.pdf");
        writeFileSync(sentinelPath, "keep-me");
        const wsDir = mkdtempSync(join(tmpdir(), "taxharness-ws-"));
        const draftDir = mkdtempSync(join(tmpdir(), "taxharness-draft-"));
        try {
          const packetReq = (id: number, input: ReturnType<typeof baseInput>, outputDir: string) =>
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              method: "tools/call",
              params: { name: "taxharness_filing_packet", arguments: { input, outputDir } },
            });
          const secExchange = await runStdioExchange([
            packetReq(10, baseInput(), symlinkPath),
            packetReq(11, baseInput(), existingDir),
            packetReq(12, baseInput({ state: "WV" }), wsDir),
            packetReq(
              13,
              baseInput({
                w2s: [
                  {
                    id: "w2-d",
                    owner: "primary",
                    employer: "E",
                    state: "",
                    box1WagesCents: 9500000,
                    box2FedWithheldCents: 1800000,
                    box16StateWagesCents: 9500000,
                    box17StateWithheldCents: 450000,
                  },
                ],
              }),
              draftDir,
            ),
          ]);
          const secResponses = secExchange.stdout
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as JsonRpcSuccessResponse);
          const [r0, r1, r2, r3] = secResponses.map((r) => r.result as McpToolCallResult);
          expect(r0?.isError).toBe(true);
          expect(r0?.content[0]?.text).toContain("symlink");
          expect(r1?.isError).toBe(true);
          expect(readFileSync(sentinelPath, "utf8")).toBe("keep-me");
          expect(existsSync(join(existingDir, "00-cover-checklist.pdf"))).toBe(false);
          expect(r2?.isError).toBeUndefined();
          const wsPayload = JSON.parse(r2?.content[0]?.text ?? "{}") as {
            files: Array<{ kind: string; path: string; isOfficialForm: boolean }>;
            stateExports: Array<{ code: string; isOfficialForm: boolean }>;
            worksheetNotice?: string;
          };
          expect(existsSync(join(wsDir, "02-state-WV-worksheet-DO-NOT-MAIL.pdf"))).toBe(true);
          expect(wsPayload.stateExports[0]?.isOfficialForm).toBe(false);
          expect(wsPayload.worksheetNotice).toContain("NOT mail-ready");
          expect(r3?.isError).toBe(true);
          expect(existsSync(join(draftDir, "00-cover-checklist.pdf"))).toBe(false);
        } finally {
          for (const dir of [existingDir, wsDir, draftDir]) rmSync(dir, { recursive: true, force: true });
        }
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 15_000);
});
