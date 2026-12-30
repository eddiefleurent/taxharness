import * as fc from "fast-check";
import { Window } from "happy-dom";
import { PDFDocument, PDFTextField } from "pdf-lib";
import { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { acroformToFiledPacket, parseFiledDollarCents } from "../../src/export/acroform-to-filed-packet.js";
import { acroFormYearPipeline } from "../../src/export/acroform-year-registry.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { SCHEDULE_B_FIELDS } from "../../src/export/federal/f1040sb-fields.js";
import { SCHEDULE_C_FIELDS } from "../../src/export/federal/f1040sc-fields.js";
import { SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { SCHEDULE_E_FIELDS } from "../../src/export/federal/f1040se-field-defs.js";
import { SCHEDULE_SE_FIELDS } from "../../src/export/federal/f1040sse-fields.js";
import { FORM_8949_TOTAL_FIELDS } from "../../src/export/federal/f8949-fields.js";
import { formatAdjustment, formatIrsDollarString } from "../../src/export/field-format.js";
import { NC_D400_FIELDS } from "../../src/export/states/nc-field-maps.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type PacketReview, SecondOpinionPanel } from "../../src/ui/amend/SecondOpinionPanel.js";
import { audit, base, extract, filedPdf, template, wage } from "../helpers/filed-pdf-fixtures.js";

const HOUSEHOLDS: Record<string, (n: number) => TaxReturnInputDraft> = {
  brokerage: (n) => ({
    ...base,
    w2s: [wage(6_000_000 + n * 100)],
    form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: 250_000 + n * 100 }],
    form1099Divs: [{ id: "d1", payer: "Synthetic Fund", box1aOrdinaryDividendsCents: 300_000, box1bQualifiedDividendsCents: 200_000 }],
    capitalLots: [
      {
        id: "s1",
        source: "1099-b",
        covered: true,
        broker: "Synthetic",
        description: "Short",
        term: "short",
        proceedsCents: 900_000,
        costBasisCents: 700_000 + n * 100,
      },
      {
        id: "l1",
        source: "1099-b",
        covered: true,
        broker: "Synthetic",
        description: "Long",
        term: "long",
        proceedsCents: 1_500_000,
        costBasisCents: 400_000,
      },
    ],
  }),
  selfEmployed: (n) => ({ ...base, scheduleCBusinesses: [{ businessName: "Synthetic Studio", grossReceiptsCents: 8_000_000 + n * 100 }] }),
  itemized: (n) => ({
    ...base,
    w2s: [wage(22_000_000 + n * 100)],
    scheduleA: {
      stateAndLocalTaxesCents: 1_000_000,
      mortgageInterestCents: 2_800_000 + n * 100,
      charitableCashCents: 500_000,
      charitableNonCashCents: 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
    },
  }),
  rentalAndRetirement: (n) => ({
    ...base,
    scheduleEProperties: [{ rentsReceivedCents: 2_400_000 + n * 100, mortgageInterestCents: 600_000, repairsCents: 100_000 }],
    form1099Divs: [{ id: "d1", payer: "Intl Fund", box1aOrdinaryDividendsCents: 400_000, box7ForeignTaxPaidCents: 30_000 }],
    form1099Gs: [{ id: "g1", box1UnemploymentCents: 900_000, box4FederalWithholdingCents: 90_000 }],
    ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 100_000 }],
  }),
  jointBusinesses: (n) => ({
    ...base,
    filingStatus: "mfj",
    scheduleCBusinesses: [
      { businessName: "Primary Studio", grossReceiptsCents: 6_000_000 + n * 100 },
      { businessName: "Spouse Shop", owner: "spouse", grossReceiptsCents: 4_500_000 },
    ],
  }),
  northCarolina: (n) => ({ ...base, state: "NC", w2s: [wage(7_500_000 + n * 100, "NC")] }),
  manyTradesInCents: (n) => ({
    ...base,
    roundingMode: "cents",
    w2s: [wage(5_000_037 + n)],
    capitalLots: Array.from({ length: 31 }, (_, lot) => ({
      id: `t${lot}`,
      source: "1099-b" as const,
      covered: true,
      broker: "Synthetic",
      description: `Trade ${lot}`,
      term: lot % 3 === 0 ? ("long" as const) : ("short" as const),
      proceedsCents: 100_019 + lot * 1_013 + n,
      costBasisCents: 90_007 + lot * 977,
    })),
  }),
};

const EXPECTED_FORMS: Record<string, readonly string[]> = {
  brokerage: ["Form 1040", "Schedule B", "Schedule D", "Form 8949"],
  selfEmployed: ["Form 1040", "Schedule 1", "Schedule 2", "Schedule C", "Schedule SE"],
  itemized: ["Form 1040", "Schedule 2", "Schedule A"],
  rentalAndRetirement: ["Form 1040", "Schedule 1", "Schedule 3", "Schedule B", "Schedule E"],
  jointBusinesses: ["Form 1040", "Schedule 1", "Schedule 2", "Schedule C", "Schedule SE"],
  northCarolina: ["Form 1040", "NC"],
  manyTradesInCents: ["Form 1040", "Schedule D", "Form 8949"],
};

describe("filed AcroForm PDFs round-trip into Second Opinion", { timeout: 120_000 }, () => {
  it.each(Object.keys(HOUSEHOLDS))("reads every comparable line of the %s household with zero differences", async (name) => {
    const household = HOUSEHOLDS[name];
    if (!household) throw new Error(name);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 50_000 }), async (n) => {
        const { input, pdf } = await filedPdf(household(n), false, "synthetic");
        const { packet, extractedFormCount } = await extract(pdf);
        const report = audit(input, packet);
        expect(extractedFormCount).toBeGreaterThan(1);
        const forms = new Set(packet.lines.map((line) => line.state ?? line.form));
        expect([...forms]).toEqual(expect.arrayContaining([...(EXPECTED_FORMS[name] ?? [])]));
        expect(report).toMatchObject({ differences: 0, unresolved: 0 });
        const compared = report.rows.filter((row) => row.status !== "not_compared");
        expect(compared.length).toBe(packet.lines.length);
        expect(compared.every((row) => row.status === "match" && row.deltaCents === 0)).toBe(true);
      }),
      { numRuns: 2 },
    );
  });

  it.each(["brokerage", "selfEmployed", "northCarolina"])(
    "reads the %s household from official templates exactly as from its field maps",
    async (name) => {
      const household = HOUSEHOLDS[name];
      if (!household) throw new Error(name);
      const official = await filedPdf(household(0));
      const synthetic = await filedPdf(household(0), false, "synthetic");
      const { packet } = await extract(official.pdf);
      expect(packet.lines).toEqual((await extract(synthetic.pdf)).packet.lines);
      expect(audit(official.input, packet)).toMatchObject({ differences: 0, unresolved: 0 });
    },
  );
});

async function perturb(pdf: Uint8Array, key: string, field: string, deltaCents: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf);
  const target = doc
    .getForm()
    .getFields()
    .find(
      (candidate) =>
        candidate.getName() === `${key}.${field}` ||
        (candidate.getName().startsWith(`${key}_`) && candidate.getName().endsWith(`.${field}`)),
    );
  if (!(target instanceof PDFTextField)) throw new Error(`No text field ${key}.${field}`);
  const filed = parseFiledDollarCents(target.getText() ?? "");
  if (filed === null) throw new Error(`Unparseable ${key}.${field}`);
  target.setText(formatIrsDollarString(filed + deltaCents, "wholeDollar"));
  return doc.save();
}

const PERTURBATIONS = [
  { household: "brokerage", key: "f1040", field: FORM_1040_FIELDS.line9TotalIncome, form: "Form 1040", line: "9" },
  { household: "brokerage", key: "f1040sb", field: SCHEDULE_B_FIELDS.part1Line4TaxableInterest, form: "Schedule B", line: "4" },
  { household: "brokerage", key: "f1040sd", field: SCHEDULE_D_FIELDS.line16CombinedGainLoss, form: "Schedule D", line: "16" },
  { household: "brokerage", key: "f8949", field: FORM_8949_TOTAL_FIELDS.part1Proceeds, form: "Form 8949", line: "A.d" },
  { household: "selfEmployed", key: "f1040sc", field: SCHEDULE_C_FIELDS.line31NetProfit, form: "Schedule C", line: "31" },
  { household: "selfEmployed", key: "f1040sse", field: SCHEDULE_SE_FIELDS.line12SelfEmploymentTax, form: "Schedule SE", line: "12" },
  { household: "itemized", key: "f1040sa", field: SCHEDULE_A_FIELDS.line17Total, form: "Schedule A", line: "17" },
  { household: "rentalAndRetirement", key: "f1040se", field: SCHEDULE_E_FIELDS.line41TotalIncomeOrLoss, form: "Schedule E", line: "41" },
  { household: "northCarolina", key: "nc_d400", field: NC_D400_FIELDS.taxableIncome, form: "State", line: "14", state: "NC" },
] as const;

describe("single-field perturbations in a filed PDF", { timeout: 120_000 }, () => {
  it.each(PERTURBATIONS)("finds the exact cent delta on $form $line", async (target) => {
    const household = HOUSEHOLDS[target.household];
    if (!household) throw new Error(target.household);
    const { input, pdf } = await filedPdf(household(0), false, "synthetic");
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: -2_000, max: 2_000 }).filter((dollars) => dollars !== 0),
        async (dollars) => {
          const { packet } = await extract(await perturb(pdf, target.key, target.field, dollars * 100));
          const report = audit(input, packet);
          const changed = report.rows.filter((row) => row.deltaCents !== null && row.deltaCents !== 0);
          expect(report.differences).toBe(1);
          expect(changed).toHaveLength(1);
          expect(changed[0]).toMatchObject({ form: target.form, line: target.line, deltaCents: -dollars * 100 });
          if ("state" in target) expect(changed[0]?.state).toBe(target.state);
        },
      ),
      { numRuns: 2 },
    );
  });
});

describe("filed dollar strings parse into exact integer cents", { timeout: 120_000 }, () => {
  const cents = fc.integer({ min: -9_000_000_000_000, max: 9_000_000_000_000 });
  it("round-trips the IRS cents and whole-dollar formats and parenthesized adjustments", () => {
    fc.assert(
      fc.property(cents, (amount) => {
        expect(parseFiledDollarCents(formatIrsDollarString(amount, "cents"))).toBe(amount);
        expect(parseFiledDollarCents(formatAdjustment(amount, "cents"))).toBe(amount);
        const whole = amount - (amount % 100);
        expect(parseFiledDollarCents(formatIrsDollarString(whole, "wholeDollar"))).toBe(whole);
        expect(parseFiledDollarCents(String(Math.abs(whole) / 100))).toBe(Math.abs(whole));
      }),
    );
  });
  it.each(["", "1.5", "1,23", "12,3456", "1e3", "12.345", "--1", "$1", "1.2.3", "(12", "0x10", "1 000", "99999999999999999999"])(
    "rejects %j",
    (raw) => expect(parseFiledDollarCents(raw)).toBeNull(),
  );
});

async function formPdf(fields: Record<string, string>, encrypted = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  Object.entries(fields).forEach(([name, value], position) => {
    const field = doc.getForm().createTextField(name);
    field.addToPage(page, { x: 20, y: 700 - position * 20, width: 200, height: 14 });
    field.setText(value);
  });
  if (encrypted) doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: "Standard", V: 2, R: 3 });
  return doc.save();
}

describe("unreadable PDFs fail closed", { timeout: 120_000 }, () => {
  it("rejects a flattened filing packet as flat", async () => {
    const household = HOUSEHOLDS.brokerage;
    if (!household) throw new Error("brokerage");
    const { pdf } = await filedPdf(household(0), true);
    expect(await acroformToFiledPacket(pdf)).toEqual({ ok: false, error: "flat_or_non_acroform" });
  });
  it("rejects blank and unfilled forms as flat", async () => {
    expect(await acroformToFiledPacket(await formPdf({}))).toEqual({ ok: false, error: "flat_or_non_acroform" });
    expect(await acroformToFiledPacket(await template("f1040"))).toEqual({ ok: false, error: "flat_or_non_acroform" });
  });
  it("rejects filled forms that are not a TaxHarness packet", async () => {
    const unrelated = await formPdf({ notes: "1,234", [`f1040.${FORM_1040_FIELDS.line9TotalIncome}`]: "1,234" });
    expect(await acroformToFiledPacket(unrelated)).toEqual({ ok: false, error: "no_recognized_fields" });
  });
  it("rejects empty, corrupt, truncated and encrypted bytes", async () => {
    const household = HOUSEHOLDS.brokerage;
    if (!household) throw new Error("brokerage");
    const { pdf } = await filedPdf(household(0));
    const corrupt = [new Uint8Array(), new TextEncoder().encode("%PDF-1.7\nnot a pdf"), pdf.slice(0, 400)];
    for (const bytes of corrupt) expect(await acroformToFiledPacket(bytes)).toMatchObject({ ok: false });
    expect(await acroformToFiledPacket(new Uint8Array())).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
    expect(await acroformToFiledPacket(await formPdf({ notes: "1" }, true))).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
  });
  it("skips a line whose filed amount is not a clean dollar string and counts it", async () => {
    const household = HOUSEHOLDS.brokerage;
    if (!household) throw new Error("brokerage");
    const { input, pdf } = await filedPdf(household(0));
    const before = await extract(pdf);
    const doc = await PDFDocument.load(pdf);
    doc.getForm().getTextField(`f1040.${FORM_1040_FIELDS.line9TotalIncome}`).setText("12.5");
    const after = await extract(await doc.save());
    expect(after.packet.lines.some((line) => line.form === "Form 1040" && line.line === "9")).toBe(false);
    expect(after.skippedFieldCount).toBe(before.skippedFieldCount + 1);
    expect(audit(input, after.packet)).toMatchObject({ differences: 0, unresolved: 0 });
  });
});

const mounted: { root: Root; win: Window }[] = [];
afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

async function mountPanel(input: TaxReturnInput) {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, win });
  const result = calculateReturn(input);
  function Harness() {
    const [review, setReview] = useState<PacketReview | null>(null);
    return createElement(SecondOpinionPanel, { input, result, report: review?.report, onReport: setReview });
  }
  await act(async () => root.render(createElement(Harness)));
  const select = (selector: string) => container.querySelector(selector);
  const notice = () => select('[role="status"]')?.textContent ?? "";
  const pick = async (...files: File[]) => {
    const fileInput = select('[data-testid="opinion-pdf-input"]');
    if (!fileInput) throw new Error("no picker");
    await act(async () => {
      for (const file of files) {
        Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  };
  const settle = async (done: () => boolean) => {
    for (let attempt = 0; attempt < 800 && !done(); attempt += 1)
      await act(async () => {
        await new Promise((wait) => setTimeout(wait, 25));
      });
  };
  return { select, notice, pick, settle };
}

const pdfFile = (bytes: Uint8Array, name = "filed-2025.pdf") => new File([bytes.slice()], name, { type: "application/pdf" });

describe("SecondOpinionPanel reads a filed PDF locally", { timeout: 120_000 }, () => {
  it("compares a picked filing packet PDF with no differences", async () => {
    const household = HOUSEHOLDS.brokerage;
    if (!household) throw new Error("brokerage");
    const { input, pdf } = await filedPdf(household(0));
    const panel = await mountPanel(input);
    await panel.pick(pdfFile(pdf));
    await panel.settle(() => panel.select('[data-testid="opinion-results"]') !== null);
    expect(panel.notice()).toMatch(/^Read \d+ lines from \d+ forms in this PDF/);
    expect(panel.select('[data-testid="opinion-results"]')?.textContent).toContain("0 differences · 0 need review");
    expect(panel.select('[data-testid="opinion-input"]')?.textContent).toContain('"Schedule B"');
  });
  it("drops a perturbed PDF and shows the filed difference", async () => {
    const household = HOUSEHOLDS.brokerage;
    if (!household) throw new Error("brokerage");
    const { input, pdf } = await filedPdf(household(0));
    const panel = await mountPanel(input);
    const zone = panel.select('[data-testid="opinion-pdf-drop"]');
    if (!zone) throw new Error("no drop zone");
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { files: [pdfFile(await perturb(pdf, "f1040sb", SCHEDULE_B_FIELDS.part1Line4TaxableInterest, 500))] },
    });
    await act(async () => {
      zone.dispatchEvent(drop);
    });
    await panel.settle(() => panel.select('[data-testid="opinion-results"]') !== null);
    expect(drop.defaultPrevented).toBe(true);
    const results = panel.select('[data-testid="opinion-results"]')?.textContent ?? "";
    expect(results).toContain("1 differences");
    expect(results).toContain("Schedule B · 4");
  });
  it("gives local guidance for a flattened PDF and keeps only the newest upload", async () => {
    const household = HOUSEHOLDS.brokerage;
    if (!household) throw new Error("brokerage");
    const { input, pdf } = await filedPdf(household(0));
    const flat = await filedPdf(household(0), true);
    const panel = await mountPanel(input);
    await panel.pick(pdfFile(pdf), pdfFile(flat.pdf, "printed.pdf"));
    await panel.settle(() => panel.notice().includes("taxharness_second_opinion"));
    await act(async () => {
      await new Promise((wait) => setTimeout(wait, 200));
    });
    expect(panel.notice()).toContain("looks flattened");
    expect(panel.notice()).toContain("taxharness_second_opinion");
    expect(panel.select('[data-testid="opinion-results"]')).toBeNull();
    expect(panel.select('[data-testid="opinion-input"]')?.textContent).toBe("");
  });
  it("refuses an oversized PDF before reading it", async () => {
    const household = HOUSEHOLDS.brokerage;
    if (!household) throw new Error("brokerage");
    const panel = await mountPanel(TaxReturnInputSchema.parse(household(0)));
    const huge = pdfFile(new Uint8Array(8));
    Object.defineProperty(huge, "size", { value: 26_000_000 });
    Object.defineProperty(huge, "arrayBuffer", { value: () => Promise.reject(new Error("read")) });
    await panel.pick(huge);
    expect(panel.notice()).toContain("over 25 MB");
    expect(panel.select('[data-testid="opinion-results"]')).toBeNull();
  });
  it("reads an exported 2026 filing packet PDF and shows year-agnostic guidance on unrecognized fields", async () => {
    const input2026 = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [wage(9_000_000)],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 180_000 }],
    });
    const result2026 = calculateReturn(input2026);
    const sources2026 = acroFormYearPipeline(2026).federalFormSources;
    const makeTemplate = async (names: readonly string[]) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([612, 792]);
      const form = doc.getForm();
      for (const name of new Set(names)) {
        if (name.includes(".c")) form.createCheckBox(name).addToPage(page, { x: 10, y: 10, width: 12, height: 12 });
        else form.createTextField(name).addToPage(page, { x: 10, y: 10, width: 40, height: 10 });
      }
      return doc.save();
    };
    const f1040Source = sources2026.find((source) => source.key === "f1040");
    const f1040sbSource = sources2026.find((source) => source.key === "f1040sb");
    if (!f1040Source || !f1040sbSource) throw new Error("missing 2026 sources");
    const filled2026 = await fillOfficialIrsForms(input2026, result2026, {
      f1040: await makeTemplate(f1040Source.signature),
      f1040sb: await makeTemplate(f1040sbSource.signature),
    });
    const panel = await mountPanel(input2026);
    expect(panel.select('[data-testid="opinion-pdf-drop"]')?.textContent).not.toContain("TaxHarness 2025");
    await panel.pick(pdfFile(filled2026.pdf, "filed-2026.pdf"));
    await panel.settle(() => panel.select('[data-testid="opinion-results"]') !== null);
    expect(panel.select('[data-testid="opinion-results"]')?.textContent).toContain("0 differences · 0 need review");
    expect(panel.select('[data-testid="opinion-input"]')?.textContent).toContain('"taxYear":2026');

    const unrelated = await formPdf({ customField: "1,234" });
    await panel.pick(pdfFile(unrelated, "unrelated.pdf"));
    await panel.settle(() => panel.notice().includes("TaxHarness AcroForm"));
    expect(panel.notice()).not.toContain("TaxHarness 2025");
    expect(panel.notice()).toContain("TaxHarness AcroForm");
  });
});
