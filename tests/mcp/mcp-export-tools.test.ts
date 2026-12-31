import { describe, expect, it } from "vitest";
import { handleMcpRequest, type JsonRpcSuccessResponse, type McpToolCallResult } from "../../src/mcp/core/server.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function callTool(name: string, args: Record<string, unknown>): { result: McpToolCallResult; payload: Record<string, unknown> } {
  const response = handleMcpRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  }) as JsonRpcSuccessResponse;
  const result = response.result as McpToolCallResult;
  return { result, payload: JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown> };
}

describe("MCP export tools readiness, parity, and PII redaction", () => {
  it("exports returns with SSA recipient, dependent TIN enum, and QBI trade aggregation without altering tax math or leaking PII", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [
        { id: "w2-ein-12-3456789", owner: "primary", employer: "Acme Holdings", box1WagesCents: 12000000, box2FedWithheldCents: 2000000 },
        { id: "w2-2", owner: "primary", employer: "acme   holdings", box1WagesCents: 8000000, box2FedWithheldCents: 1200000 },
      ],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 1500000, box6FederalTaxWithheldCents: 0 }],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [
          {
            age: 8,
            tin: "work_ssn",
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            eicDetails: {
              firstName: "SecretChildFirst",
              lastName: "SecretChildLast",
              relationship: "son",
              monthsInUs: 12,
              studentUnder24: false,
              disabled: false,
            },
          },
        ],
      },
      qbiTrades: [
        { id: "trade-alpha", qbiCents: 4000000, w2WagesCents: 1000000, ubiaCents: 0, isSstb: false },
        { id: "trade-beta", qbiCents: 2000000, w2WagesCents: 0, ubiaCents: 0, isSstb: false },
      ],
      qbiAggregations: [{ name: "Combined Ops", tradeIds: ["trade-alpha", "trade-beta"] }],
      form1099Ints: [{ id: "int-1", payer: "Private Wealth Bank 12-3456789", box1InterestCents: 150000 }],
    };
    const expected = calculateReturn(input);
    const sheet = callTool("taxharness_transfer_sheet", { input });
    expect(sheet.result.isError).toBeUndefined();
    const lines = sheet.payload.lines as Array<{ form: string; line: string; amountCents: number }>;
    const agiLine = lines.find((line) => line.form === "Form 1040" && line.line === "11a");
    expect(agiLine?.amountCents).toBe(expected.federal.agiCents);
    const sheetText = JSON.stringify(sheet.payload);
    for (const secret of ["Acme Holdings", "Private Wealth Bank", "SecretChildFirst", "SecretChildLast", "12-3456789"]) {
      expect(sheetText).not.toContain(secret);
    }

    const txf = callTool("taxharness_txf", { input });
    expect(txf.result.isError).toBeUndefined();
    expect(txf.payload.recordCount).toBe(6);
    const txfText = String(txf.payload.txf);
    expect(txfText).toContain("PPayer 1");
    for (const secret of ["Acme Holdings", "Private Wealth Bank", "SecretChildFirst", "SecretChildLast", "12-3456789"]) {
      expect(txfText).not.toContain(secret);
    }
  });

  it("does not leak K-1 entity, 1098-E lender, business, property, or payer names in MCP TXF", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Employer Co",
          box1WagesCents: 12000000,
          box2FedWithheldCents: 2000000,
          box3SsWagesCents: 12000000,
        },
      ],
      k1s: [{ entityName: "Oak Ventures LP", entityType: "P", nonpassiveIncomeCents: 900000 }],
      form1098Es: [{ id: "e1", lenderName: "Loan Co", box1StudentLoanInterestCents: 250000 }],
      scheduleCBusinesses: [{ owner: "primary", businessName: "Secret Biz Name", grossReceiptsCents: 3000000, advertisingCents: 500000 }],
      scheduleEProperties: [{ name: "Secret Property Name", rentsReceivedCents: 2400000, mortgageInterestCents: 600000 }],
      form1099Gs: [{ id: "g1", payerName: "Secret G Payer", box1UnemploymentCents: 1200000 }],
      form1099Miscs: [{ id: "m1", payer: "Secret Misc Payer", box3OtherIncomeCents: 200000 }],
      form1099Ks: [{ id: "k1", payerName: "Secret K Payer", box1aGrossAmountCents: 800000 }],
      reviewedWarnings: ["FORM_1099K_CLASSIFICATION_REVIEW"],
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    };
    const txf = callTool("taxharness_txf", { input });
    expect(txf.result.isError).toBeUndefined();
    const txfText = String(txf.payload.txf);
    for (const secret of [
      "Oak Ventures LP",
      "Loan Co",
      "Secret Biz Name",
      "Secret Property Name",
      "Secret G Payer",
      "Secret Misc Payer",
      "Secret K Payer",
    ]) {
      expect(txfText).not.toContain(secret);
    }
    expect(txfText).toContain("PK-1 1");
    expect(txfText).toContain("PStudent loan interest 1");
    expect(txfText).not.toContain("1099-K");
  });

  it("reports recordCount for W-2 wages and federal withholding on a W-2-only return", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2-1", owner: "primary", employer: "Solo Corp", box1WagesCents: 6000000, box2FedWithheldCents: 800000 }],
    };
    const txf = callTool("taxharness_txf", { input });
    expect(txf.result.isError).toBeUndefined();
    expect(txf.payload.recordCount).toBe(2);
    expect(String(txf.payload.txf)).not.toContain("Solo Corp");
  });

  it("blocks export via evaluateExportGate when return is not filing-ready", () => {
    const communityMfs: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      state: "CA",
      w2s: [{ id: "w2-1", owner: "primary", employer: "CA Corp", box1WagesCents: 7500000, box2FedWithheldCents: 1000000 }],
    };
    for (const tool of ["taxharness_transfer_sheet", "taxharness_txf"] as const) {
      const blocked = callTool(tool, { input: communityMfs });
      expect(blocked.result.isError).toBe(true);
      expect(JSON.stringify(blocked.payload)).toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
      expect(JSON.stringify(blocked.payload)).not.toContain("CA Corp");
    }

    const uncertainOwner: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w2-uncertain",
          owner: "primary",
          ownerUncertain: true,
          employer: "Uncertain Employer LLC",
          box1WagesCents: 5000000,
          box2FedWithheldCents: 600000,
        },
      ],
    };
    for (const tool of ["taxharness_transfer_sheet", "taxharness_txf"] as const) {
      const blocked = callTool(tool, { input: uncertainOwner });
      expect(blocked.result.isError).toBe(true);
      expect(JSON.stringify(blocked.payload)).toContain("W2_OWNER_UNCONFIRMED");
      expect(JSON.stringify(blocked.payload)).not.toContain("Uncertain Employer LLC");
    }
  });

  it("blocks on unresolved invariants even when filing-ready and never corrupts structured output with short caller labels", () => {
    const invariantInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "123-45-6789", owner: "primary", employer: "Secret Corp", box1WagesCents: 10000, box2FedWithheldCents: 20000 }],
    };
    for (const tool of ["taxharness_transfer_sheet", "taxharness_txf"] as const) {
      const blocked = callTool(tool, { input: invariantInput });
      expect(blocked.result.isError).toBe(true);
      expect(JSON.stringify(blocked.payload.invariants)).toContain("W2_FED_WITHHOLDING_EXCEEDS_WAGES");
      expect(JSON.stringify(blocked.payload)).not.toContain("123-45-6789");
    }

    const shortLabelInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "00", owner: "primary", employer: "Form", box1WagesCents: 5000000, box2FedWithheldCents: 600000 }],
      capitalLots: [
        {
          id: "01",
          source: "1099-b",
          broker: "01",
          description: "00",
          dateAcquired: "2024-01-15",
          dateSold: "2025-02-01",
          proceedsCents: 200000,
          costBasisCents: 100000,
          term: "long",
          covered: true,
          reportedOn1099B: true,
        },
      ],
    };
    const sheet = callTool("taxharness_transfer_sheet", { input: shortLabelInput });
    expect(sheet.result.isError).toBeUndefined();
    expect(String(sheet.payload.markdown)).toContain("| Form 1040 |");
    expect(String(sheet.payload.markdown)).not.toContain("[redacted]");
    const txf = callTool("taxharness_txf", { input: shortLabelInput });
    expect(txf.result.isError).toBeUndefined();
    expect(String(txf.payload.txf)).toContain("D01/15/2024");
    expect(String(txf.payload.txf)).not.toContain("[redacted]");
  });

  it("exports the same chained wash sales in MCP TXF as the engine when broker names differ only by case", () => {
    const security = {
      description: "ACME Corp",
      symbol: "ACME",
      term: "short" as const,
      covered: true,
      quantity: 10,
      washSaleDisallowedCents: 0,
    };
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2-1", owner: "primary", employer: "Solo Corp", box1WagesCents: 6000000, box2FedWithheldCents: 800000 }],
      capitalLots: [
        {
          id: "loss",
          source: "1099-b",
          broker: "Fidelity",
          accountId: "F-1",
          ...security,
          dateAcquired: "2025-02-01",
          dateSold: "2025-03-01",
          proceedsCents: 50000,
          costBasisCents: 100000,
        },
        {
          id: "repl",
          source: "1099-b",
          broker: "FIDELITY",
          accountId: "F-1",
          ...security,
          dateAcquired: "2025-03-05",
          dateSold: "2025-06-01",
          proceedsCents: 90000,
          costBasisCents: 60000,
        },
        {
          id: "own",
          source: "1099-b",
          broker: "Schwab",
          accountId: "S-1",
          ...security,
          dateAcquired: "2025-04-01",
          dateSold: "2025-05-01",
          proceedsCents: 40000,
          costBasisCents: 70000,
        },
      ],
      capitalAcquisitions: [
        {
          id: "buy",
          broker: "Schwab",
          accountId: "S-1",
          description: "ACME Corp",
          symbol: "ACME",
          quantity: 10,
          dateAcquired: "2025-05-05",
        },
      ],
    } as TaxReturnInputDraft;
    expect(calculateReturn(input).federal.scheduleD.washSaleChains?.links.map((link) => [link.lossLotId, link.replacementId])).toEqual([
      ["loss", "repl"],
      ["repl", "buy"],
    ]);
    const txf = callTool("taxharness_txf", { input });
    expect(txf.payload.error).toBeUndefined();
    expect(txf.result.isError).toBeUndefined();
    expect(String(txf.payload.txf)).not.toContain("Schwab");
  });
});
