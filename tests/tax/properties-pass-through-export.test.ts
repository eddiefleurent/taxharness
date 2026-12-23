import { describe, expect, it } from "vitest";
import { parseExportInput } from "../../src/export/parse-export-input.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040ManualSteps } from "../../src/tax/family-filing-readiness.js";

const dollars = (n: number) => n * 100;

const DRAFT = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  w2s: [{ id: "w", employer: "Employer", owner: "primary" as const, box1WagesCents: dollars(220_000), box2FedWithheldCents: 0 }],
  isoBargainElementCents: dollars(250_000),
  sCorpBases: [{ id: "b", entityName: "Acme S Corp", k1Id: "k", beginningStockBasisCents: dollars(10_000) }],
  atRiskActivities: [{ id: "a", activityName: "Acme S Corp", k1Id: "k", beginningAtRiskCents: dollars(10_000) }],
  scheduleK1s: [
    {
      id: "k",
      entityName: "Acme S Corp",
      form: "1120S" as const,
      materialParticipation: true,
      ordinaryBusinessCents: -dollars(25_000),
      interestCents: dollars(500),
      netLongTermCapitalGainCents: dollars(3_000),
    },
  ],
};

function sheet() {
  const result = calculateReturn(DRAFT);
  const lines = buildFilingTransferSheet(result);
  const byKey = new Map(lines.map((l) => [`${l.form}::${l.line}`, l.amountCents]));
  return { result, lines, byKey };
}

describe("pass-through transfer sheet rows (Forms 7203, 6198, 8801 and the K-1 waterfall)", () => {
  it("lists every new row once and matches the engine's figures", () => {
    const { result, lines, byKey } = sheet();
    expect(new Set(lines.map((l) => `${l.form}::${l.line}`)).size).toBe(lines.length);
    const f7203 = result.federal.form7203s?.[0];
    expect(byKey.get("Form 7203 (Acme S Corp)::15")).toBe(f7203?.line15EndingStockBasisCents);
    expect(byKey.get("Form 7203 (Acme S Corp)::47(e)")).toBe(f7203?.suspendedLossCents);
    expect(byKey.get("Form 6198 (Acme S Corp)::21")).toBe(result.federal.form6198s?.[0]?.line21DeductibleLossCents);
    expect(byKey.get("Schedule K-1 (Acme S Corp)::Basis")).toBe(dollars(13_500));
    expect(byKey.get("Schedule K-1 (Acme S Corp)::At risk")).toBe(dollars(13_000));
    expect(byKey.get("Form 8801::Next year")).toBe(result.federal.form8801?.nextYearCreditAvailableCents);
    expect(result.federal.form8801?.creditGeneratedCents).toBeGreaterThan(0);
  });

  it("disambiguates two entities that share a name", () => {
    const result = calculateReturn({
      ...DRAFT,
      sCorpBases: [
        { id: "one", entityName: "Twin Co", beginningStockBasisCents: dollars(1_000) },
        { id: "two", entityName: "Twin Co", beginningStockBasisCents: dollars(2_000) },
      ],
    });
    const keys = buildFilingTransferSheet(result).map((l) => `${l.form}::${l.line}`);
    expect(keys).toEqual(expect.arrayContaining(["Form 7203 (Twin Co, one)::15", "Form 7203 (Twin Co, two)::15"]));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("exports read detailed K-1s the same way the engine does", () => {
  it("carries K-1 interest to Schedule B, the K-1 to Schedule E Part II and the TXF file", () => {
    const parsed = parseExportInput(DRAFT);
    expect(parsed.form1099Ints.map((f) => [f.payer, f.box1InterestCents])).toEqual([["Acme S Corp", dollars(500)]]);
    expect(parsed.k1s?.map((k) => [k.entityName, k.nonpassiveLossCents])).toEqual([["Acme S Corp", dollars(13_000)]]);
    expect(parsed.k1LongTermCapitalGainCents).toBe(dollars(3_000));
    const txf = exportTxf(TaxReturnInputSchema.parse(DRAFT), calculateReturn(DRAFT));
    expect(txf).toContain("Acme S Corp");
  });
});

describe("filing readiness names the forms TaxHarness computes but does not print", () => {
  it("asks for Form 7203 and Form 6198, and for Form 8801 only when a prior-year credit goes unused", () => {
    const { result } = sheet();
    const codes = form1040ManualSteps(0, result.federal).map((s) => s.code);
    expect(codes).toEqual(expect.arrayContaining(["FORM_7203_ATTACH", "FORM_6198_ATTACH"]));
    expect(codes).not.toContain("FORM_8801_CARRYFORWARD");
    const withPriorCredit = calculateReturn({ ...DRAFT, priorYearAmtCreditCents: dollars(5_000) });
    expect(withPriorCredit.federal.priorYearAmtCreditUsedCents).toBe(0);
    expect(form1040ManualSteps(0, withPriorCredit.federal).map((s) => s.code)).toContain("FORM_8801_CARRYFORWARD");
  });

  it("keeps K-1, basis and at-risk names out of every MCP export, calculation and readiness output", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "Employer Co", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
      scheduleK1s: [
        { id: "k", entityName: "Secret Holdings LP", form: "1065", ordinaryBusinessCents: -300_000, materialParticipation: true },
        { id: "s", entityName: "Hidden S Corp", form: "1120S", ordinaryBusinessCents: 400_000, materialParticipation: true },
      ],
      partnershipBases: [{ id: "pb", k1Id: "k", entityName: "Secret Holdings LP", beginningBasisCents: 1_000_000 }],
      sCorpBases: [{ id: "sb", k1Id: "s", entityName: "Hidden S Corp", beginningStockBasisCents: 100_000 }],
      atRiskActivities: [{ id: "ar", k1Id: "k", activityName: "Private Activity Name", beginningAtRiskCents: 1_000_000 }],
    });
    for (const tool of ["taxharness_txf", "taxharness_transfer_sheet", "taxharness_calculate", "taxharness_validate"]) {
      const out = dispatchToolCall(tool, { input });
      expect(out.isError).toBeUndefined();
      const text = JSON.stringify(out);
      for (const secret of ["Secret Holdings", "Hidden S Corp", "Private Activity Name"]) expect(text).not.toContain(secret);
    }
  });
});
