import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchTemplateCall } from "../../src/mcp/core/template-tool.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { searchTools } from "../../src/mcp/tool-discovery.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

type ExplainedLine = {
  line: {
    form: string;
    line: string;
    amountCents: number;
    given: Array<{ id: string; source?: string; amountCents?: number }>;
    steps: Array<{ id: string; ruleId: string; from: string[]; amountCents: number }>;
  };
};

function explain<T>(args: Record<string, unknown>): T {
  const res = dispatchReasoningTool("taxharness_explain_line", args);
  expect(res.isError, res.content[0]?.text).not.toBe(true);
  return res.structuredContent as T;
}

function selfEmployed(necDollars: number, wagesDollars: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    form1099Necs: [{ id: "nec-1", payer: "Client", box1NonemployeeCompensationCents: necDollars * 100 }],
    w2s:
      wagesDollars > 0
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "Co",
              box1WagesCents: wagesDollars * 100,
              box3SsWagesCents: wagesDollars * 100,
              box2FedWithheldCents: 0,
            },
          ]
        : [],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  };
}

function given(line: ExplainedLine["line"], suffix: string) {
  return line.given.find((fact) => fact.id.endsWith(suffix));
}

function stepDollars(line: ExplainedLine["line"], ruleId: string): number {
  const step = line.steps.find((s) => s.ruleId === ruleId);
  if (!step) throw new Error(`missing step ${ruleId}`);
  return step.amountCents / 100;
}

function matchedNames(query: string): string[] {
  const result = searchTools(resolveStdioTools(false), { query });
  const { matches } = result.structuredContent as { matches: Array<{ name: string }> };
  return matches.map((match) => match.name);
}

describe("explain_line line-key and form ergonomics", () => {
  const input = selfEmployed(60_000, 0);

  it("treats underscores and hyphens in state line keys as the same key", () => {
    const stateInput: TaxReturnInputDraft = { ...input, state: "IL" };
    const hyphen = explain<ExplainedLine>({ input: stateInput, state: "IL", line: "total-tax" });
    for (const spelling of ["total_tax", "TOTAL_TAX"]) {
      expect(explain<ExplainedLine>({ input: stateInput, state: "IL", line: spelling }).line).toEqual(hyphen.line);
    }
  });

  it("filters the line listing by form and returns available forms when nothing matches", () => {
    type Listing = { lines: Array<{ form: string }>; availableForms?: string[]; hint?: string };
    const all = explain<Listing>({ input }).lines;
    const filtered = explain<Listing>({ input, form: "  schedule se " }).lines;
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered).toEqual(all.filter((l) => l.form === "Schedule SE"));
    const missing = explain<Listing>({ input, form: "Form 9999" });
    expect(missing.lines).toEqual([]);
    expect(missing.availableForms).toEqual(expect.arrayContaining(["Schedule SE", "Form 1040"]));
    expect(missing.hint).toContain("No federal lines match");
  });
});

describe("explain_line QBI and Schedule SE breakdowns", () => {
  it("shows the income cap binding for a sole proprietor", () => {
    const { line } = explain<ExplainedLine>({ input: selfEmployed(60_000, 0), form: "Form 8995", line: "15" });
    expect(stepDollars(line, "8995.11.taxable-before-qbi")).toBe(40_011);
    expect(stepDollars(line, "8995.4.qbi-base")).toBe(55_761);
    expect(stepDollars(line, "8995.10.qbi-component")).toBe(11_152);
    expect(stepDollars(line, "8995.14.income-limitation")).toBe(8_002);
    expect(line.amountCents).toBe(800_200);
  });

  it("shows the 20% QBI component binding for a W-2 earner with side income", () => {
    const { line } = explain<ExplainedLine>({ input: selfEmployed(10_000, 100_000), form: "Form 8995", line: "15" });
    expect(stepDollars(line, "8995.4.qbi-base")).toBe(9_293);
    expect(stepDollars(line, "8995.10.qbi-component")).toBe(1_859);
    expect(stepDollars(line, "8995.14.income-limitation")).toBe(18_709);
    expect(line.amountCents).toBe(185_900);
  });

  it("breaks Schedule SE line 12 into profit, net earnings, both portions and the deductible half", () => {
    const { line } = explain<ExplainedLine>({ input: selfEmployed(60_000, 0), form: "Schedule SE", line: "12" });
    expect(given(line, "se-net")?.source).toBe("input.form1099Necs");
    expect(stepDollars(line, "schedule-se.3")).toBe(60_000);
    expect(stepDollars(line, "schedule-se.6")).toBe(55_410);
    expect(stepDollars(line, "schedule-se.10")).toBe(6_871);
    expect(stepDollars(line, "schedule-se.11")).toBe(1_607);
    expect(stepDollars(line, "schedule-se.13.preview")).toBe(4_239);
    expect(line.amountCents).toBe(847_800);
    const known = new Set([...line.given, ...line.steps].map((node) => node.id));
    for (const step of line.steps) {
      for (const ref of step.from) expect(known.has(ref), ref).toBe(true);
    }
  });
});

describe("tool_search high-frequency tax concepts", () => {
  it("surfaces template, calculate or gap tools and never wash sales", () => {
    const concepts = [
      "qbi",
      "QBI",
      "8995",
      "home office",
      "8829",
      "sep",
      "SEP IRA",
      "self-employed",
      "schedule c",
      "business expenses",
      "educator",
      "529",
    ];
    for (const query of concepts) {
      const names = matchedNames(query);
      for (const tool of ["taxharness_template", "taxharness_calculate", "taxharness_check_gaps"]) {
        expect(names.slice(0, 5), query).toContain(tool);
      }
      expect(names, query).not.toContain("taxharness_inspect_wash_sales");
    }
  });
});

describe("template field-schema lookup limit", () => {
  it("accepts up to 50 fields and rejects 51", () => {
    const fieldsOf = (count: number) => Array.from({ length: count }, (_, i) => `field${i}`);
    for (const count of [25, 50]) {
      const res = dispatchTemplateCall({ fields: fieldsOf(count) });
      expect(res.isError, res.content[0]?.text).not.toBe(true);
      expect((res.structuredContent as { unknownFieldCount: number }).unknownFieldCount).toBe(count);
    }
    expect(dispatchTemplateCall({ fields: fieldsOf(51) }).isError).toBe(true);
  });
});

describe("explain_line QBI and Schedule SE source fidelity", () => {
  const dividend = (id: string, qualifiedCents: number, reitCents: number) => ({
    id,
    payer: "Fund",
    box1aOrdinaryDividendsCents: Math.max(qualifiedCents, reitCents),
    box1bQualifiedDividendsCents: qualifiedCents,
    section199aDividendsCents: reitCents,
  });

  it("attributes net capital gain to dividends rather than business income", () => {
    const input: TaxReturnInputDraft = { ...selfEmployed(60_000, 0), form1099Divs: [dividend("d1", 500_000, 0)] };
    const { line } = explain<ExplainedLine>({ input, form: "Form 8995", line: "15" });
    const fact = given(line, "net-capital-gain");
    expect(fact?.amountCents).toBe(500_000);
    expect(fact?.source).toBe("input.form1099Divs");
  });

  it.each([
    [1_345_249, -208_799, ["input.form4797Section1231GainCents", "input.k1LongTermCapitalGainCents"]],
    [1_345_249, 0, ["input.form4797Section1231GainCents"]],
    [0, 208_799, ["input.k1LongTermCapitalGainCents"]],
  ] as const)("cites only contributing gain sources for Form 4797 %i and K-1 %i", (gain, k1, expected) => {
    const input = {
      ...selfEmployed(60_000, 0),
      form4797Section1231GainCents: gain,
      k1LongTermCapitalGainCents: k1,
      capitalLots: [],
      form1099Divs: [],
    };
    const { line } = explain<ExplainedLine>({ input, form: "Form 8995", line: "15" });
    expect(given(line, "net-capital-gain")?.source?.split(" / ")).toEqual(expected);
  });

  it("sums section 199A dividends before whole-dollar rounding", () => {
    const input: TaxReturnInputDraft = { ...selfEmployed(10_000, 100_000), form1099Divs: [dividend("d1", 0, 149), dividend("d2", 0, 149)] };
    const { line } = explain<ExplainedLine>({ input, form: "Form 8995", line: "15" });
    expect(stepDollars(line, "8995.10.qbi-component")).toBe(1_860);
    expect(line.amountCents).toBe(186_000);
  });

  it("cites Form 8995-A lines above the threshold", () => {
    const input: TaxReturnInputDraft = { ...selfEmployed(300_000, 0), qbiW2WagesCents: 10_000_000 };
    const { line } = explain<ExplainedLine>({ input, form: "Form 8995-A", line: "39" });
    const citations = (line.steps as Array<{ citation?: string }>).map((step) => step.citation ?? "");
    expect(citations.join("|")).toContain("Form 8995-A lines 34-36");
    for (const citation of citations) expect(citation).toContain("Form 8995-A");
  });

  it.each([0, 200_000])("rounds each spouse's Schedule SE separately with $%i primary wages", (wages) => {
    const nec = (owner: "primary" | "spouse") => ({ id: owner, owner, payer: "Client", box1NonemployeeCompensationCents: 2_000_000 });
    const input: TaxReturnInputDraft = {
      ...selfEmployed(0, wages),
      filingStatus: "mfj",
      form1099Necs: [nec("primary"), nec("spouse")],
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    };
    const { line } = explain<ExplainedLine>({ input, form: "Schedule SE", line: "12" });
    for (const owner of ["primary", "spouse"]) expect(given(line, `se-sources.${owner}`)?.source).toBe("input.form1099Necs");
    expect(stepDollars(line, "schedule-se.10.primary")).toBe(wages ? 0 : 2_290);
    expect(stepDollars(line, "schedule-se.10.spouse")).toBe(2_290);
    expect(stepDollars(line, "schedule-se.11.primary")).toBe(536);
    expect(stepDollars(line, "schedule-se.11.spouse")).toBe(536);
    expect(stepDollars(line, "schedule-se.11")).toBe(1_072);
    expect(stepDollars(line, "schedule-se.10") + stepDollars(line, "schedule-se.11")).toBe(line.amountCents / 100);
    const amounts = new Map(line.steps.map((step) => [step.id, step.amountCents]));
    for (const step of line.steps) {
      if (!step.ruleId.match(/^schedule-se\.(6|10|11)$/)) continue;
      expect(step.from.reduce((total, ref) => total + (amounts.get(ref) ?? 0), 0)).toBe(step.amountCents);
    }
  });
});
