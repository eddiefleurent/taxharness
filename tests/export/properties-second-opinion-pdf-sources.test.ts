import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { FORM_SOURCES } from "../../src/export/acroform-packet-sources.js";
import { acroformToFiledPacket, parseFiledDollarCents } from "../../src/export/acroform-to-filed-packet.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { UNYIELDING_PDF_SAVE } from "../../src/export/pdf/pdf-merge.js";
import { STATE_ACROFORM_REGISTRY } from "../../src/export/states/state-acroform-registry.js";
import { StateCodeSchema, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040BalanceLines } from "../../src/tax/form-1040-balance.js";
import { audit, base, extract, filedPdf, realTemplates, wage } from "../helpers/filed-pdf-fixtures.js";

const fullYearKeys = (code: string): string[] =>
  (Object.entries(STATE_ACROFORM_REGISTRY).find(([state]) => state === code)?.[1](undefined) ?? []).map((spec) => spec.key);
const STATE_SOURCES = FORM_SOURCES.filter(
  (source) => source.form === "State" && source.residency?.partial !== true && fullYearKeys(source.state ?? "").includes(source.key),
);

const stateHouseholds = (code: string): TaxReturnInputDraft[] => [
  { ...base, state: StateCodeSchema.parse(code), w2s: [wage(8_123_400, code)] },
  {
    ...base,
    filingStatus: "mfj",
    state: StateCodeSchema.parse(code),
    w2s: [wage(15_432_100, code)],
    form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: 210_000 }],
  },
];

const OFFICIAL_SAMPLE = ["CA", "NJ", "MO"];

const penaltyForm: NonNullable<TaxReturnInputDraft["form2210"]> = {
  priorYearTaxCents: 1_800_050,
  priorYearAgiCents: 16_000_000,
  penaltyTiming: {
    installmentDueDates: ["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"],
    estimatedPayments: [{ date: "2025-09-15", amountCents: 150_050 }],
    ratePeriods: [{ startDate: "2025-04-01", annualRateBasisPoints: 700 }],
    asOfDate: "2026-04-15",
  },
};

const penaltyHousehold: TaxReturnInputDraft = {
  ...base,
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 11_000_049, box2FedWithheldCents: 200_000 }],
  form2210: penaltyForm,
};

async function retyped(pdf: Uint8Array, field: string, text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
  doc.getForm().getTextField(field).setText(text);
  return doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
}

describe("state AcroForm lines round-trip into Second Opinion", { timeout: 120_000 }, () => {
  it.each(STATE_SOURCES.map((source) => [source.state ?? "", source] as const))("reads every mapped %s line", async (code, source) => {
    for (const [idx, draft] of stateHouseholds(code).entries()) {
      const { input, pdf, filled } = await filedPdf(draft, false, "synthetic", true);
      const { packet } = await extract(pdf);
      const stateLines = packet.lines.filter((line) => line.state === code).map((line) => line.line);
      expect(stateLines.sort()).toEqual(source.lines.map((line) => line.line).sort());
      expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
      if (idx === 0) {
        const lone = Object.entries(filled.stateForms ?? {}).find(([key]) => key === source.key)?.[1];
        if (!lone) throw new Error(`no standalone ${source.key}`);
        const single = await extract(lone);
        expect(new Set(single.packet.lines.map((line) => line.state))).toEqual(new Set([code]));
        expect(audit(input, single.packet)).toMatchObject({ differences: 0, unresolved: 0 });
      }
    }
  });

  it.each(
    STATE_SOURCES.filter((source) => OFFICIAL_SAMPLE.includes(source.state ?? "")).map((source) => [source.state ?? "", source] as const),
  )("reads every mapped %s line from the official template exactly as from its field map", async (code, source) => {
    const draft = stateHouseholds(code)[1];
    if (!draft) throw new Error(code);
    const stateOnly = code !== "CA";
    const { input, pdf } = await filedPdf(draft, false, "official", stateOnly);
    const { packet } = await extract(pdf);
    expect(
      packet.lines
        .filter((line) => line.state === code)
        .map((line) => line.line)
        .sort(),
    ).toEqual(source.lines.map((line) => line.line).sort());
    expect(packet.lines).toEqual((await extract((await filedPdf(draft, false, "synthetic", stateOnly)).pdf)).packet.lines);
    expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
  });

  it.each(["CA", "NY", "IL", "PA", "GA", "MI"])("pins a one-dollar edit to the last mapped %s line", async (code) => {
    const source = STATE_SOURCES.find((candidate) => candidate.state === code);
    const target = source?.lines.at(-1);
    if (!source || !target) throw new Error(code);
    const draft = stateHouseholds(code)[0];
    if (!draft) throw new Error(code);
    const { input, pdf } = await filedPdf(draft, false, code === "CA" ? "official" : "synthetic", true);
    const name = `${source.key}.${target.field}`;
    const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
    const textField = doc.getForm().getTextField(name);
    const original = parseFiledDollarCents(textField.getText() ?? "");
    if (original === null) throw new Error(name);
    textField.setText(formatIrsDollarString(original + 100, "wholeDollar"));
    const edited = await extract(await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }));
    const report = audit(input, edited.packet);
    expect(report.differences).toBe(1);
    expect(report.rows.find((row) => row.deltaCents !== 0 && row.deltaCents !== null)).toMatchObject({
      form: "State",
      state: code,
      line: target.line,
      deltaCents: -100,
    });
  });
});

describe("joint returns split across spouse columns", { timeout: 120_000 }, () => {
  it.each(["MO", "MS"])("adds both %s spouse columns before comparing", async (code) => {
    const source = STATE_SOURCES.find((candidate) => candidate.state === code);
    const draft = stateHouseholds(code)[1];
    if (!source || !draft) throw new Error(code);
    const { input, pdf } = await filedPdf(draft, false, code === "MO" ? "official" : "synthetic", true);
    const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
    const split = source.lines.filter((line) => line.addends.length > 0);
    expect(split.length).toBeGreaterThan(0);
    for (const { field, addends } of split) {
      const name = `${source.key}.${field}`;
      const spouse = `${source.key}.${addends[0]}`;
      const combined = parseFiledDollarCents(doc.getForm().getTextField(name).getText() ?? "") ?? 0;
      const share = Math.round(combined / 200) * 100;
      doc
        .getForm()
        .getTextField(name)
        .setText(formatIrsDollarString(combined - share, "wholeDollar"));
      doc.getForm().getTextField(spouse).setText(formatIrsDollarString(share, "wholeDollar"));
    }
    const { packet } = await extract(await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }));
    expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
  });
});

describe("single forms saved outside the merged packet", { timeout: 120_000 }, () => {
  const lots = [
    {
      id: "s1",
      source: "1099-b",
      covered: true,
      broker: "B",
      description: "Short",
      term: "short",
      proceedsCents: 900_000,
      costBasisCents: 700_000,
    },
  ] as const;
  const business: TaxReturnInputDraft = { ...base, scheduleCBusinesses: [{ businessName: "Studio", grossReceiptsCents: 8_000_000 }] };
  const itemized: TaxReturnInputDraft = {
    ...base,
    w2s: [wage(22_000_000)],
    scheduleA: {
      stateAndLocalTaxesCents: 1_000_000,
      mortgageInterestCents: 2_800_000,
      charitableCashCents: 500_000,
      charitableNonCashCents: 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
    },
  };
  const rental: TaxReturnInputDraft = {
    ...base,
    scheduleEProperties: [{ rentsReceivedCents: 2_400_000, mortgageInterestCents: 600_000, repairsCents: 100_000 }],
    form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 400_000, box7ForeignTaxPaidCents: 30_000 }],
  };
  const cases: ReadonlyArray<readonly [string, TaxReturnInputDraft, string]> = [
    ["f1040", { ...base, w2s: [wage(6_000_000)] }, "Form 1040"],
    ["f1040sb", { ...base, form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 250_000 }] }, "Schedule B"],
    ["f1040sd", { ...base, capitalLots: [...lots] }, "Schedule D"],
    ["f8949", { ...base, capitalLots: [...lots] }, "Form 8949"],
    ["f1040sc", business, "Schedule C"],
    ["f1040s1", business, "Schedule 1"],
    ["f1040s2", business, "Schedule 2"],
    ["f1040sse", business, "Schedule SE"],
    ["f1040sa", itemized, "Schedule A"],
    ["f1040s3", rental, "Schedule 3"],
    ["f1040se", rental, "Schedule E"],
    ["ny_it201", { ...base, state: "NY", w2s: [wage(7_500_000, "NY")] }, "NY"],
    ["il_1040", { ...base, state: "IL", w2s: [wage(7_500_000, "IL")] }, "IL"],
    ["nc_d400", { ...base, state: "NC", w2s: [wage(7_500_000, "NC")] }, "NC"],
    ["ca_540", { ...base, state: "CA", w2s: [wage(7_500_000, "CA")] }, "CA"],
  ];

  it.each(cases)("reads a lone %s with zero differences", async (key, draft, form) => {
    const { input, filled } = await filedPdf(
      draft,
      false,
      key === "f1040" || key === "ca_540" ? "official" : "synthetic",
      key.includes("_"),
    );
    const single = Object.entries({ ...filled.forms, ...filled.stateForms }).find(([name]) => name === key)?.[1];
    if (!single) throw new Error(`no standalone ${key}`);
    const { packet } = await extract(single);
    expect(packet.lines.length).toBeGreaterThan(0);
    expect(new Set(packet.lines.map((line) => line.state ?? line.form))).toEqual(new Set([form]));
    expect(audit(input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
  });

  it("still fails closed on a lone form whose fields match no known form", async () => {
    const doc = await PDFDocument.create();
    doc.getForm().createTextField("Unrelated.Amount").addToPage(doc.addPage(), { x: 10, y: 10, width: 100, height: 12 });
    doc.getForm().getTextField("Unrelated.Amount").setText("1,234");
    expect(await acroformToFiledPacket(await doc.save())).toEqual({ ok: false, error: "no_recognized_fields" });
  });
});

describe("Form 1040 line 38 estimated tax penalty", { timeout: 120_000 }, () => {
  it("compares the filed penalty and pins an edit to line 38", async () => {
    const { input, pdf } = await filedPdf(penaltyHousehold);
    const penalty = calculateReturn(input).federal.form2210?.estimatedPenaltyCents ?? 0;
    expect(penalty).toBeGreaterThan(0);
    const { packet } = await extract(pdf);
    const row = audit(input, packet).rows.find((candidate) => candidate.form === "Form 1040" && candidate.line === "38");
    expect(row).toMatchObject({ status: "match", deltaCents: 0, filedCents: Math.round(penalty / 100) * 100 });
    const name = `f1040.${FORM_1040_FIELDS.line38EstimatedTaxPenalty}`;
    const edited = await extract(await retyped(pdf, name, formatIrsDollarString(Math.round(penalty / 100) * 100 + 100, "wholeDollar")));
    const report = audit(input, edited.packet);
    expect(report.rows.find((candidate) => candidate.line === "38")).toMatchObject({ form: "Form 1040", deltaCents: -100 });
  });

  it("leaves line 38 uncompared when no penalty timing was entered", async () => {
    const { penaltyTiming: _, ...withoutTiming } = penaltyForm;
    const { input, pdf } = await filedPdf({ ...penaltyHousehold, form2210: withoutTiming }, false, "synthetic");
    const { packet } = await extract(pdf);
    const withPenalty = { ...packet, lines: [...packet.lines, { form: "Form 1040" as const, line: "38", amountCents: 41_200 }] };
    expect(audit(input, withPenalty).rows.at(-1)).toMatchObject({ form: "Form 1040", status: "not_compared", filedCents: 41_200 });
  });

  it("leaves line 38 uncompared when the IRS is asked to figure the penalty", async () => {
    const draft = { ...penaltyHousehold, form2210: { ...penaltyForm, letIrsCalculatePenalty: true } };
    const { input, pdf } = await filedPdf(draft, false, "synthetic");
    const { packet } = await extract(pdf);
    const withPenalty = { ...packet, lines: [...packet.lines, { form: "Form 1040" as const, line: "38", amountCents: 5_000 }] };
    expect(audit(input, withPenalty).rows.at(-1)).toMatchObject({ form: "Form 1040", status: "not_compared", filedCents: 5_000 });
  });
});

describe("Form 1040 balance lines after a line 38 penalty", { timeout: 120_000 }, () => {
  it.each([
    ["the refund is reduced", 28_000_00],
    ["the penalty exceeds the overpayment", 23_000_00],
  ])("reconciles lines 34 and 37 when %s", async (_, latePaymentCents) => {
    const draft: TaxReturnInputDraft = {
      ...penaltyHousehold,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 140_000_37, box2FedWithheldCents: 0 }],
      fedEstimatedPaymentsCents: latePaymentCents,
      form2210: {
        priorYearTaxCents: 40_000_00,
        priorYearAgiCents: 180_000_00,
        penaltyTiming: { estimatedPayments: [{ date: "2026-01-14", amountCents: latePaymentCents }], asOfDate: "2026-04-15" },
      },
    };
    const { input, pdf } = await filedPdf(draft, false, "synthetic");
    const federal = calculateReturn(input).federal;
    expect(federal.refundOrOwedCents).toBeGreaterThan(0);
    expect(federal.form2210?.estimatedPenaltyCents ?? 0).toBeGreaterThan(0);
    const { packet } = await extract(pdf);
    const report = audit(input, packet);
    expect(report.differences).toBe(0);
    expect(report.warnings.some((warning) => warning.includes("do not reconcile"))).toBe(false);
    expect(report.rows.find((row) => row.form === "Form 1040" && row.line === "34")).toMatchObject({ status: "match" });
    const owedCents = form1040BalanceLines(federal).owedCents;
    const filedOwed = packet.lines.find((line) => line.form === "Form 1040" && line.line === "37")?.amountCents;
    expect(filedOwed).toBe(owedCents > 0 ? owedCents : undefined);
  });
});

async function filledWithOnes(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
  for (const field of doc.getForm().getFields()) {
    if (!(field instanceof PDFTextField)) continue;
    const room = field.getMaxLength() ?? 9;
    if (room > 0) field.setText(room >= 4 ? "1.00" : "1");
  }
  return doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
}

const officialForms = (folder: string): string[] =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => name.endsWith(".pdf"))
        .map((name) => resolve(folder, name))
    : [];

describe("a lone form whose title names another official form", { timeout: 120_000 }, () => {
  it("never reads an Indiana form titled as the part-year form with the resident lines", async () => {
    const draft = stateHouseholds("IN")[0];
    if (!draft) throw new Error("IN");
    const { filled } = await filedPdf(draft, false, "official", true);
    const lone = Object.entries(filled.stateForms ?? {}).find(([key]) => key === "in_it40")?.[1];
    if (!lone) throw new Error("no standalone in_it40");
    const lines = async (title: string) => {
      const doc = await PDFDocument.load(lone, { parseSpeed: ParseSpeeds.Fastest });
      doc.setTitle(title);
      const result = await acroformToFiledPacket(await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }));
      return result.ok ? result.packet.lines.map((row) => row.line).sort() : result.error;
    };
    const sourceLines = (key: string) => (FORM_SOURCES.find((source) => source.key === key)?.lines ?? []).map((line) => line.line).sort();
    expect([sourceLines("in_it40pnr"), "no_recognized_fields"]).toContainEqual(await lines("IT-40PNR"));
    expect(await lines("IT-40")).toEqual(sourceLines("in_it40"));
  });

  it("still reads a lone form whose title code is shared with other states", async () => {
    const draft = stateHouseholds("IL")[0];
    if (!draft) throw new Error("IL");
    const { filled } = await filedPdf(draft, false, "official", true);
    const lone = Object.entries(filled.stateForms ?? {}).find(([key]) => key === "il_1040")?.[1];
    if (!lone) throw new Error("no standalone il_1040");
    const doc = await PDFDocument.load(lone, { parseSpeed: ParseSpeeds.Fastest });
    doc.setTitle("1040");
    expect(await acroformToFiledPacket(await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }))).toMatchObject({
      ok: true,
    });
  });
});

describe("unsupported official forms saved on their own", { timeout: 600_000 }, () => {
  it.skipIf(!existsSync("assets/forms/2025/states/ga_500x.pdf"))(
    "rejects standalone Georgia 500X with either Schedule 3 marker even without a title",
    async () => {
      const doc = await PDFDocument.load(readFileSync("assets/forms/2025/states/ga_500x.pdf"), { parseSpeed: ParseSpeeds.Fastest });
      doc.setTitle("");
      const form = doc.getForm();
      for (const name of ["L8", "L15C", "L16"]) form.getTextField(name).setText("100");
      for (const marker of ["", "100"]) {
        form.getTextField("S3L8C").setText(marker);
        expect((await acroformToFiledPacket(await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }))).ok).toBe(false);
      }
    },
  );

  it.skipIf(!realTemplates)("fails closed instead of reading them as a supported form", async () => {
    const supported = new Set([...FORM_SOURCES.map((source) => source.key), "f8949"]);
    const misread: string[] = [];
    for (const path of [...officialForms(resolve("assets/forms/2025")), ...officialForms(resolve("assets/forms/2025/states"))]) {
      const key = path.slice(path.lastIndexOf("/") + 1, -4);
      if (supported.has(key)) continue;
      const bytes = new Uint8Array(readFileSync(path));
      let filled: Uint8Array;
      try {
        filled = await filledWithOnes(bytes);
      } catch {
        continue;
      }
      const result = await acroformToFiledPacket(filled);
      if (!result.ok) continue;
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const fields = doc.getForm().getFields().length;
      const forms = [...new Set(result.packet.lines.map((line) => line.state ?? line.form))].join("+");
      misread.push(`${key} read as ${forms} (title ${JSON.stringify(doc.getTitle() ?? "")}, ${fields} fields)`);
    }
    expect(misread).toEqual([]);
  });
});
