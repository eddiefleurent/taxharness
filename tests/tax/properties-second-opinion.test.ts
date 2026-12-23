import * as fc from "fast-check";
import { expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { comparablePacketLines, FiledPacketSchema, secondOpinion } from "../../src/tax/index.js";

function household(n: number, year = 2025) {
  return TaxReturnInputSchema.parse({
    taxYear: year,
    filingStatus: "single",
    state: "NC",
    roundingMode: "cents",
    scheduleA: { stateAndLocalTaxesCents: 100_000 },
    form1099Ints: [{ id: "int", payer: "Secret Bank", box1InterestCents: n }],
    capitalLots: [
      {
        id: "lot",
        source: "1099-b",
        broker: "Synthetic",
        description: "Stock",
        term: "long",
        proceedsCents: 32_000,
        costBasisCents: 10_000,
      },
    ],
  });
}
const line = (amountCents: number) => ({ form: "Schedule B", line: "4", amountCents });
const interest = fc.integer({ min: 1, max: 12_000_000 });
const audit = (input: ReturnType<typeof household>, packet: unknown) =>
  secondOpinion(input, calculateReturn(input), FiledPacketSchema.parse(packet), calculateReturn);
it("matches every projected line on an identical filed return across years", () => {
  fc.assert(
    fc.property(interest, fc.constantFrom(2022, 2023, 2024, 2025, 2026), (n, taxYear) => {
      const input = household(n, taxYear);
      const lines = comparablePacketLines(input, calculateReturn(input));
      expect(new Set(lines.map((row) => row.form))).toEqual(
        new Set([
          "Form 1040",
          "Schedule 1",
          "Schedule 2",
          "Schedule 3",
          "Schedule A",
          "Schedule B",
          "Schedule C",
          "Schedule D",
          "Schedule E",
          "Schedule SE",
          "Form 8949",
          "State",
        ]),
      );
      const report = audit(input, { taxYear, input, inputsConfirmed: true, lines });
      expect(report).toMatchObject({ differences: 0, replayed: true, compared: lines.length });
      expect(report.rows.every((row) => row.status === "match" && row.deltaCents === 0 && row.filedCents === row.replayCents)).toBe(true);
    }),
    { numRuns: 25 },
  );
});
it("separates every injected source change from a formula error, including one cent", () => {
  fc.assert(
    fc.property(interest, fc.integer({ min: 1, max: 1000 }), (n, delta) => {
      const input = household(n);
      const packet = { taxYear: 2025, input, inputsConfirmed: true, lines: [line(n)] };
      expect(audit(household(n + delta), packet).rows[0]).toMatchObject({ status: "input_mismatch", deltaCents: delta, replayCents: n });
      const federal = calculateReturn(input).federal;
      const observed = (id: string, amt: number) => ({ form: "Form 1040", line: id, amountCents: amt });
      const lines = [
        observed("11a", federal.agiCents + delta),
        observed("9", federal.totalIncomeCents),
        observed("10", federal.adjustmentsCents),
      ];
      expect(audit(input, { ...packet, lines }).rows[0]).toMatchObject({
        status: "computation_disagreement",
        deltaCents: -delta,
        worksheet: "Form 1040 9 − 10",
      });
    }),
    { numRuns: 30 },
  );
});
it("skips unverified years, unsupported forms, duplicate aliases and ambiguous state IDs", () => {
  const input = household(500);
  for (const taxYear of [undefined, 2024]) {
    expect(audit(input, { taxYear, input, inputsConfirmed: true, lines: [line(500)] })).toMatchObject({
      compared: 0,
      replayed: false,
      rows: [{ status: "not_compared", workspaceCents: null }],
    });
  }
  const lines = [
    { form: "Other", line: "Private Name", amountCents: 100 },
    { form: "State", line: "XYZ", state: "NY", amountCents: 0 },
    ...["11", "11a"].map((id) => ({ form: "Form 1040", line: id, amountCents: 100 })),
  ];
  const report = audit(input, { taxYear: 2025, lines });
  expect(report.compared).toBe(0);
  expect(JSON.stringify(report)).not.toContain("Private Name");
  expect(FiledPacketSchema.safeParse({ lines: [{ form: "State", line: "12", amountCents: 0 }] }).success).toBe(false);
});
it("does not infer missing replay settings or treat a supplied zero as absent", () => {
  const input = household(500);
  for (const overrides of [
    {},
    { input },
    { input: household(100, 2024), inputsConfirmed: true },
    { input: { ...input, roundingMode: "wholeDollar" }, inputsConfirmed: true },
  ]) {
    expect(audit(input, { taxYear: 2025, lines: [line(0)], ...overrides })).toMatchObject({
      replayed: false,
      rows: [{ status: "unresolved", deltaCents: 500, replayCents: null }],
    });
  }
  for (const invalid of [{ taxYear: 2025 }, { ...input, state: undefined }, { ...input, typo: true }]) {
    expect(FiledPacketSchema.safeParse({ input: invalid, lines: [line(100)] }).success).toBe(false);
  }
});
it("exposes only sanitized observations and neutral findings through the reasoning tool", () => {
  const input = household(500);
  const packet = { taxYear: 2025, input, inputsConfirmed: true, lines: [line(400)] };
  const call = (value: unknown) => dispatchReasoningTool("taxharness_second_opinion", { input, packet: value });
  const response = call(packet);
  expect(response.structuredContent).toMatchObject({
    rows: [{ status: "computation_disagreement", worksheet: null }],
    warnings: expect.arrayContaining([expect.stringContaining("Neither result")]),
  });
  expect(JSON.stringify(response)).not.toContain("Secret Bank");
  for (const invalid of [
    { ...packet, lines: [line(0.01)] },
    { ...packet, lines: Array(501).fill(line(1)) },
    { ...packet, notes: "Secret Bank" },
  ]) {
    const error = call(invalid);
    expect(error.isError).toBe(true);
    expect(JSON.stringify(error)).not.toContain("Secret Bank");
  }
});
it("keeps an incomplete worksheet neutral and rejects an implicit MCP filing status", () => {
  const input = household(500);
  const packet = {
    taxYear: 2025,
    input: { ...input, scheduleA: undefined, itemizedDeductionsCents: 2_000_000 },
    inputsConfirmed: true,
    lines: [line(400)],
  };
  expect(audit(input, packet)).toMatchObject({ replayed: false, rows: [{ status: "unresolved" }] });
  expect(dispatchReasoningTool("taxharness_second_opinion", { input: { ...input, filingStatus: undefined }, packet }).isError).toBe(true);
});

it("keeps self-assessed line 38 penalties outside attribution and verifies filed arithmetic", () => {
  const input = household(500);
  const packet = { taxYear: 2025, input, inputsConfirmed: true };
  const observed = (line: string, amountCents: number) => ({ form: "Form 1040", line, amountCents });
  const report = (payments: number, overpayment?: number, owed?: number, penalty: number | null = 2500) =>
    audit(input, {
      ...packet,
      lines: [
        observed("24", 100_000),
        observed("33", payments),
        ...(overpayment === undefined ? [] : [observed("34", overpayment)]),
        ...(owed === undefined ? [] : [observed("37", owed)]),
        ...(penalty === null ? [] : [observed("38", penalty)]),
      ],
    });
  for (const [payments, overpayment, owed] of [
    [0, 0, 102500],
    [99000, 0, 3500],
    [101000, 1000, 1500],
  ] as const) {
    const result = report(payments, overpayment, owed);
    expect(result.rows.find((row) => row.line === "37")).toMatchObject({
      status: "unresolved",
      replayCents: null,
      deltaCents: null,
      worksheet: null,
    });
    expect(result.warnings.join(" ")).toContain("line 37 reconciles");
  }
  expect(report(200000, 100000).warnings.join(" ")).toContain("line 34 reconciles as gross overpayment");
  expect(report(200000, 97500, 0).warnings.join(" ")).toContain("do not reconcile");
  expect(report(200000, 100000, 5).warnings.join(" ")).not.toContain("line 34 reconciles");
  expect(report(0, 0, 102500, null).warnings.join(" ")).toContain("Enter a zero penalty only if verified");
  expect(report(0, 0, 100000, 0).rows.find((row) => row.line === "37")?.status).toBe("computation_disagreement");

  const neutral = { taxYear: 2025, lines: [observed("34", 0), observed("37", 0), observed("38", 2500)] };
  expect(dispatchReasoningTool("taxharness_second_opinion", { input, packet: neutral }).structuredContent).toMatchObject({
    differences: 0,
    unresolved: 1,
  });
});
