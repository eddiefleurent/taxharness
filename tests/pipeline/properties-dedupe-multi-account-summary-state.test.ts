import { describe, expect, it } from "vitest";
import { buildFilingPlanSections } from "../../src/export/filing-plan/filing-plan-sections.js";
import { dedupeExtractedRecords, type RecordAccountIds } from "../../src/pipeline/dedupe.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta } from "../../src/pipeline/post-extract-assembly.js";
import {
  type Form1099Div,
  Form1099DivSchema,
  type Form1099Int,
  Form1099IntSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateWithholdingCentsForScheduleA } from "../../src/tax/schedule-a-seed.js";
import { form1099StateWithholdingCents } from "../../src/tax/states/state-withholding.js";
import { makeAccounts, makeDocIds, sumBoxes, summaryFlagsFor } from "../helpers/multi-account-summary.js";

function runAssembledScenario(input: {
  ints?: Form1099Int[];
  divs?: Form1099Div[];
  numbered: object[];
  summary: object;
  state: TaxReturnInputDraft["state"];
}) {
  const sinks = createNativeRecordSinks();
  sinks.form1099Ints.push(...(input.ints ?? []));
  sinks.form1099Divs.push(...(input.divs ?? []));
  const meta = createNativeAssemblyMeta();
  makeAccounts(input.numbered, meta.accountIds);
  const all = [...(input.ints ?? []), ...(input.divs ?? [])];
  for (const record of all) meta.docIds.set(record, "doc-consolidated");
  meta.summaryFlags.set(input.summary, true);
  const assembled = assemblePostExtractionRecords({ sinks, capitalLots: [], meta });
  const draft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    state: input.state,
    w2s: [],
    form1099Ints: assembled.reconciled.form1099Ints,
    form1099Divs: assembled.reconciled.form1099Divs,
  };
  const parsed = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(parsed);
  const sections = buildFilingPlanSections(draft, result, parsed);
  const scheduleACents = stateWithholdingCentsForScheduleA(
    {
      w2s: [],
      form1099Rs: [],
      form1099Necs: [],
      form1099Miscs: [],
      form1099Ints: parsed.form1099Ints,
      form1099Divs: parsed.form1099Divs,
      form1099Gs: [],
      form1099Ks: [],
      formW2Gs: [],
      capitalLots: [],
    },
    "single",
  );
  return { assembled, parsed, result, sections, scheduleACents, meta };
}

describe("consolidated 1099 summary state withholding reconciliation scenarios", () => {
  it("Scenario 1 (INT): preserves 15000 cents CA state withholding from dropped summary in state return, Schedule A, and filing plan", () => {
    const a = Form1099IntSchema.parse({ id: "int-a", payer: "Acme Brokerage", box1InterestCents: 100_000, state: "CA" });
    const b = Form1099IntSchema.parse({ id: "int-b", payer: "Acme Brokerage", box1InterestCents: 200_000, state: "CA" });
    const summary = Form1099IntSchema.parse({
      id: "int-summary",
      payer: "Acme Brokerage",
      box1InterestCents: 300_000,
      state: "CA",
      box17StateWithholdingCents: 15_000,
    });
    const { assembled, parsed, sections, scheduleACents, meta } = runAssembledScenario({
      ints: [a, b, summary],
      numbered: [a, b],
      summary,
      state: "CA",
    });
    expect(sumBoxes(parsed.form1099Ints, "box1InterestCents")).toBe(300_000);
    expect(form1099StateWithholdingCents(parsed, "CA")).toBe(15_000);
    expect(scheduleACents).toBe(15_000);
    expect(sections.find((s) => s.id === "interest")?.present).toBe(true);
    expect(assembled.duplicateWarnings.some((w) => w.message.includes("CA $150.00") && w.message.includes("residual"))).toBe(true);
    const second = dedupeExtractedRecords(
      { w2s: [], form1099Ints: parsed.form1099Ints, form1099Divs: [] },
      meta.identities,
      meta.accountIds,
      undefined,
      meta.docIds,
      meta.recordOwners,
      meta.summaryFlags,
    );
    expect(second.duplicatesDropped).toBe(0);
    expect(second.summaryStateWithholdingEvents).toEqual([]);
  });

  it("Scenario 2 (DIV): preserves 35000 cents NY total (10000 accounts + 25000 residual) without double-counting federal dividends", () => {
    const a = Form1099DivSchema.parse({
      id: "div-a",
      payer: "Acme Brokerage",
      box1aOrdinaryDividendsCents: 120_000,
      box1bQualifiedDividendsCents: 80_000,
      state: "NY",
      box16StateWithholdingCents: 5_000,
    });
    const b = Form1099DivSchema.parse({
      id: "div-b",
      payer: "Acme Brokerage",
      box1aOrdinaryDividendsCents: 180_000,
      box1bQualifiedDividendsCents: 120_000,
      state: "NY",
      box16StateWithholdingCents: 5_000,
    });
    const summary = Form1099DivSchema.parse({
      id: "div-summary",
      payer: "Acme Brokerage",
      box1aOrdinaryDividendsCents: 300_000,
      box1bQualifiedDividendsCents: 200_000,
      state: "NY",
      box16StateWithholdingCents: 35_000,
    });
    const { assembled, parsed, sections, scheduleACents } = runAssembledScenario({
      divs: [a, b, summary],
      numbered: [a, b],
      summary,
      state: "NY",
    });
    expect(sumBoxes(parsed.form1099Divs, "box1aOrdinaryDividendsCents")).toBe(300_000);
    expect(sumBoxes(parsed.form1099Divs, "box1bQualifiedDividendsCents")).toBe(200_000);
    expect(form1099StateWithholdingCents(parsed, "NY")).toBe(35_000);
    expect(scheduleACents).toBe(35_000);
    expect(sections.find((s) => s.id === "dividends")?.present).toBe(true);
    expect(assembled.duplicateWarnings.some((w) => w.message.includes("NY $250.00") && w.message.includes("residual"))).toBe(true);
  });

  it("DIV retains account withholding for a disputed state and preserves an independent state delta", () => {
    const make = (id: string, box1aOrdinaryDividendsCents: number, box16StateWithholdingCents: number) =>
      Form1099DivSchema.parse({ id, payer: "Bank", state: "NY", box1aOrdinaryDividendsCents, box16StateWithholdingCents });
    const a = make("a", 10_000, 400);
    const b = make("b", 20_000, 600);
    const summary = { ...make("summary", 30_000, 800), additionalStates: [{ state: "CA", withheldCents: 250 }] };
    const { assembled, parsed, scheduleACents } = runAssembledScenario({ divs: [summary, a, b], numbered: [a, b], summary, state: "NY" });
    expect(sumBoxes(parsed.form1099Divs, "box1aOrdinaryDividendsCents")).toBe(30_000);
    expect(form1099StateWithholdingCents(parsed, "NY")).toBe(1_000);
    expect(form1099StateWithholdingCents(parsed, "CA")).toBe(250);
    expect(scheduleACents).toBe(1_250);
    expect(assembled.duplicateWarnings.some((w) => w.message.includes("NY summary $8.00 vs accounts $10.00"))).toBe(true);
  });

  it("Scenario 3 (INT): preserves 12500 cents NY additionalStates alongside 10000 cents CA", () => {
    const a = Form1099IntSchema.parse({
      id: "int-a",
      payer: "Acme Brokerage",
      box1InterestCents: 100_000,
      state: "CA",
      box17StateWithholdingCents: 4_000,
    });
    const b = Form1099IntSchema.parse({
      id: "int-b",
      payer: "Acme Brokerage",
      box1InterestCents: 150_000,
      state: "CA",
      box17StateWithholdingCents: 6_000,
    });
    const summary = Form1099IntSchema.parse({
      id: "int-summary",
      payer: "Acme Brokerage",
      box1InterestCents: 250_000,
      state: "CA",
      box17StateWithholdingCents: 10_000,
      additionalStates: [{ state: "NY", withheldCents: 12_500 }],
    });
    const { assembled, parsed, scheduleACents } = runAssembledScenario({ ints: [a, b, summary], numbered: [a, b], summary, state: "CA" });
    expect(sumBoxes(parsed.form1099Ints, "box1InterestCents")).toBe(250_000);
    expect(form1099StateWithholdingCents(parsed, "CA")).toBe(10_000);
    expect(form1099StateWithholdingCents(parsed, "NY")).toBe(12_500);
    expect(scheduleACents).toBe(22_500);
    expect(assembled.duplicateWarnings.some((w) => w.message.includes("NY $125.00") && w.message.includes("residual"))).toBe(true);
  });

  it("Scenario 4 (DIV): preserves 20000 cents MA additionalStates when summary primary state is blank", () => {
    const a = Form1099DivSchema.parse({ id: "div-a", payer: "Acme Brokerage", box1aOrdinaryDividendsCents: 75_000 });
    const b = Form1099DivSchema.parse({ id: "div-b", payer: "Acme Brokerage", box1aOrdinaryDividendsCents: 125_000 });
    const summary = Form1099DivSchema.parse({
      id: "div-summary",
      payer: "Acme Brokerage",
      box1aOrdinaryDividendsCents: 200_000,
      state: "",
      additionalStates: [{ state: "MA", withheldCents: 20_000 }],
    });
    const { assembled, parsed, scheduleACents } = runAssembledScenario({ divs: [a, b, summary], numbered: [a, b], summary, state: "MA" });
    expect(sumBoxes(parsed.form1099Divs, "box1aOrdinaryDividendsCents")).toBe(200_000);
    expect(form1099StateWithholdingCents(parsed, "MA")).toBe(20_000);
    expect(scheduleACents).toBe(20_000);
    expect(assembled.duplicateWarnings.some((w) => w.message.includes("MA $200.00") && w.message.includes("residual"))).toBe(true);
  });

  it("emits conflict warning via assemblePostExtractionRecords when summary state withholding is less than account sum", () => {
    const a = Form1099IntSchema.parse({
      id: "int-a",
      payer: "Acme Brokerage",
      box1InterestCents: 100_000,
      state: "CA",
      box17StateWithholdingCents: 8_000,
    });
    const b = Form1099IntSchema.parse({
      id: "int-b",
      payer: "Acme Brokerage",
      box1InterestCents: 200_000,
      state: "CA",
      box17StateWithholdingCents: 7_000,
    });
    const summary = Form1099IntSchema.parse({
      id: "int-summary",
      payer: "Acme Brokerage",
      box1InterestCents: 300_000,
      state: "CA",
      box17StateWithholdingCents: 10_000,
    });
    const { assembled } = runAssembledScenario({ ints: [a, b, summary], numbered: [a, b], summary, state: "CA" });
    expect(assembled.reconciled.form1099Ints.map((r) => r.id)).toEqual(["int-a", "int-b"]);
    expect(assembled.duplicateWarnings.some((w) => w.message.includes("conflicts") && w.message.includes("CA"))).toBe(true);
  });

  it("propagates docIds, recordOwners, and identities metadata to emitted residual records", () => {
    const a = Form1099IntSchema.parse({ id: "int-a", payer: "Bank", box1InterestCents: 10_000, owner: "spouse" });
    const b = Form1099IntSchema.parse({ id: "int-b", payer: "Bank", box1InterestCents: 20_000, owner: "spouse" });
    const summary = Form1099IntSchema.parse({
      id: "int-summary",
      payer: "Unknown payer",
      box1InterestCents: 30_000,
      owner: "spouse",
      state: "CA",
      box17StateWithholdingCents: 5_000,
    });
    const accountIds: RecordAccountIds = new WeakMap();
    makeAccounts([a, b], accountIds);
    const docIds = makeDocIds([a, b, summary], new WeakMap(), "doc-7");
    const owners = new WeakMap<object, string>([
      [a, "spouse"],
      [b, "spouse"],
      [summary, "spouse"],
    ]);
    const identities = new WeakMap<object, string>([[summary, "summary-page-3"]]);
    const out = dedupeExtractedRecords(
      { w2s: [], form1099Ints: [a, b, summary], form1099Divs: [] },
      identities,
      accountIds,
      undefined,
      docIds,
      owners,
      summaryFlagsFor(summary),
    );
    const residual = out.form1099Ints.find((r) => r.id === "int-summary:state-withholding");
    expect(residual?.box17StateWithholdingCents).toBe(5_000);
    if (!residual) return;
    expect(residual.payer).toBe("Bank");
    expect(residual.owner).toBe("spouse");
    expect(docIds.get(residual)).toBe("doc-7");
    expect(owners.get(residual)).toBe("spouse");
    expect(identities.get(residual)).toBe("summary-page-3");
  });
});
