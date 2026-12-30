import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { FORM_SOURCES } from "../../src/export/acroform-packet-sources.js";
import { acroformToFiledPacket, parseFiledDollarCents } from "../../src/export/acroform-to-filed-packet.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { UNYIELDING_PDF_SAVE } from "../../src/export/pdf/pdf-merge.js";
import { STATE_ACROFORM_REGISTRY } from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { StateResidencySchema } from "../../src/tax/core/schemas-state-inputs.js";
import { audit, base, extract, filedPdf, wage } from "../helpers/filed-pdf-fixtures.js";

type Residency = "part_year" | "nonresident";

const residencyDraft = (code: string, residency: Residency, joint = false): TaxReturnInputDraft => {
  const state = StateResidencySchema.shape.state.parse(code);
  return {
    ...base,
    ...(joint && { filingStatus: "mfj" }),
    state,
    partYearStates: [{ state, residency, startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 }],
    w2s: [wage(joint ? 14_876_500 : 9_123_400, code)],
    form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: 210_000 }],
  };
};

const cases = Object.entries(STATE_ACROFORM_REGISTRY).flatMap(([code, resolver]) =>
  (["part_year", "nonresident"] as const).flatMap((residency) => {
    const keys: string[] = resolver(StateResidencySchema.parse({ state: code, residency })).map((spec) => spec.key);
    const sources = FORM_SOURCES.filter(
      (source) => source.state === code && keys.includes(source.key) && source.residency?.partial !== false,
    );
    return sources.length > 0 ? [[code, residency, sources] as const] : [];
  }),
);

const OFFICIAL_SAMPLE = new Set(["PA:part_year", "NJ:nonresident", "MO:part_year", "OR:nonresident"]);

const filedLines = (packet: { lines: readonly { state?: string | undefined; line: string }[] }, code: string) =>
  packet.lines
    .filter((line) => line.state === code)
    .map((line) => line.line)
    .sort();

describe("part-year and nonresident state forms round-trip into Second Opinion", { timeout: 120_000 }, () => {
  it.each(cases)("reads every mapped %s %s line", async (code, residency, sources) => {
    for (const draft of [residencyDraft(code, residency), residencyDraft(code, residency, true)]) {
      const { input, pdf, filled } = await filedPdf(draft, false, "synthetic", true);
      const printed = new Set(Object.keys(filled.stateForms ?? {}));
      const expected = sources.filter((source) => printed.has(source.key)).flatMap((source) => source.lines.map((line) => line.line));
      const { packet } = await extract(pdf);
      expect(filedLines(packet, code)).toEqual(expected.sort());
      const report = audit(input, packet);
      expect(report).toMatchObject({ differences: 0, unresolved: 0 });
      expect(report.rows.filter((row) => row.state === code).every((row) => row.status === "match")).toBe(true);
    }
  });

  it.each(cases.filter(([code, residency]) => OFFICIAL_SAMPLE.has(`${code}:${residency}`)))(
    "reads every mapped %s %s line from the official template",
    async (code, residency, sources) => {
      const stateOnly = !(code === "PA" && residency === "part_year");
      const synthetic = await filedPdf(residencyDraft(code, residency), false, "synthetic", stateOnly);
      const { input, pdf } = await filedPdf(residencyDraft(code, residency), false, "official", stateOnly);
      const { packet } = await extract(pdf);
      const printed = new Set(Object.keys(synthetic.filled.stateForms ?? {}));
      const expected = sources.filter((source) => printed.has(source.key)).flatMap((source) => source.lines.map((line) => line.line));
      expect(filedLines(packet, code)).toEqual(expected.sort());
      expect(packet.lines).toEqual((await extract(synthetic.pdf)).packet.lines);
      expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
    },
  );

  it.each(cases.filter(([, , sources]) => sources.every((source) => !source.residency || !("companion" in source.residency.marker))))(
    "reads a lone %s %s form on its own",
    async (code, residency, sources) => {
      const { input, filled } = await filedPdf(residencyDraft(code, residency), false, "synthetic", true);
      for (const source of sources) {
        const lone = Object.entries(filled.stateForms ?? {}).find(([key]) => key === source.key)?.[1];
        if (!lone) continue;
        const { packet } = await extract(lone);
        expect(filedLines(packet, code)).toEqual(source.lines.map((line) => line.line).sort());
        expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
      }
    },
  );

  it("reads a part-year DC return that gives resident months instead of dates", async () => {
    const draft = residencyDraft("DC", "part_year");
    const { input, pdf } = await filedPdf(
      { ...draft, partYearStates: [{ state: "DC", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }] },
      false,
      "synthetic",
      true,
    );
    const { packet } = await extract(pdf);
    expect(filedLines(packet, "DC")).toEqual(["Deductions", "Line 8", "Tax", "Taxable"]);
    expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
  });

  it.each([
    ["PA", "pa_40", "NRH"],
    ["IL", "il_schedule_nr", "NR 51"],
    ["NJ", "nj_1040nr", "42"],
    ["GA", "ga_500", "Sch 3 13"],
  ] as const)("pins a one-dollar edit to %s %s line %s", async (code, key, line) => {
    const source = FORM_SOURCES.find((candidate) => candidate.key === key && candidate.residency?.partial !== false);
    const target = source?.lines.find((candidate) => candidate.line === line);
    if (!target) throw new Error(`${key} ${line}`);
    const residency = key === "nj_1040nr" ? "nonresident" : "part_year";
    const { input, pdf } = await filedPdf(residencyDraft(code, residency), false, code === "NJ" ? "official" : "synthetic", true);
    const name = `${key}.${target.field}`;
    const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
    const field = doc.getForm().getTextField(name);
    const original = parseFiledDollarCents(field.getText() ?? "");
    if (original === null) throw new Error(name);
    field.setText(target.read === "cents" ? String(original / 100 + 1) : formatIrsDollarString(original + 100, "wholeDollar"));
    const report = audit(input, (await extract(await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }))).packet);
    expect(report.differences).toBe(1);
    expect(report.rows.find((row) => row.deltaCents !== 0 && row.deltaCents !== null)).toMatchObject({
      state: code,
      line,
      deltaCents: -100,
    });
  });
});

describe("New Jersey digit boxes and Iowa dollar and cents pairs", { timeout: 120_000 }, () => {
  const njDraft: TaxReturnInputDraft = { ...base, state: "NJ", w2s: [wage(8_123_400, "NJ")] };

  it("fails closed when a New Jersey digit box holds more than one character or skips a place", async () => {
    const source = FORM_SOURCES.find((candidate) => candidate.key === "nj_1040");
    const boxes = source?.lines.find((line) => line.line === "42");
    if (!boxes) throw new Error("nj_1040");
    const { pdf } = await filedPdf(njDraft, false, "official", true);
    const readNjLines = async (bytes: Uint8Array) => {
      const result = await acroformToFiledPacket(bytes);
      if (!result.ok) throw new Error(result.error);
      return result.packet.lines.filter((row) => row.state === "NJ").map((row) => row.line);
    };
    const saveOptions = { ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false };
    const names = [boxes.field, ...boxes.addends].map((name) => `nj_1040.${name}`);
    const last = names.at(-1) ?? "";
    const middle = names.at(-3) ?? "";
    const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
    const form = doc.getForm();
    const middleField = form.getTextField(middle);
    const originalMiddle = middleField.getText() ?? "";
    expect(await readNjLines(pdf)).toEqual(["29", "42"]);
    middleField.setText("");
    expect(await readNjLines(await doc.save(saveOptions))).toEqual(["29"]);
    middleField.setText(originalMiddle);
    const lastField = form.getTextField(last);
    lastField.setMaxLength(undefined);
    lastField.setText("12");
    expect(await readNjLines(await doc.save(saveOptions))).toEqual(["29"]);
  });

  it("reads Iowa dollars and cents together and rejects a stray decimal point", async () => {
    const { input, pdf } = await filedPdf(
      { ...base, roundingMode: "cents", state: "IA", w2s: [wage(8_123_457, "IA")] },
      false,
      "official",
      true,
    );
    const { packet } = await extract(pdf);
    expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
    const source = FORM_SOURCES.find((candidate) => candidate.key === "ia_1040");
    const taxable = source?.lines.find((line) => line.line === "3");
    if (!taxable) throw new Error("ia_1040");
    const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
    doc.getForm().getTextField(`ia_1040.${taxable.field}`).setText("12.50");
    const edited = await acroformToFiledPacket(await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }));
    if (!edited.ok) throw new Error(edited.error);
    expect(edited.packet.lines.filter((row) => row.state === "IA").map((row) => row.line)).toEqual(["4"]);
  });
});
