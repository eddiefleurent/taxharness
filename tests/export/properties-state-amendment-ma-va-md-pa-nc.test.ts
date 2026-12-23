import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { AMENDMENT_STATE_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import { MA_FORM1_AMENDED_FIELDS, VA_760_AMENDED_FIELDS } from "../../src/export/amendments/state-amendment-ma-va-maps.js";
import { MD_502X_FIELDS, MD_502X_ROWS } from "../../src/export/amendments/state-amendment-md-map.js";
import {
  NC_D400_AMENDED_FIELDS,
  NC_SCHEDULE_AM_FIELDS,
  PA_40_AMENDED_CHECKBOX,
  PA_40X_FIELDS,
  PA_40X_ROWS,
} from "../../src/export/amendments/state-amendment-pa-nc-maps.js";
import {
  MD_502X_2025_TEMPLATE_SHA256,
  NC_D400_2025_TEMPLATE_SHA256,
  NC_D400_AM_TEMPLATE_SHA256,
  PA_40X_2025_TEMPLATE_SHA256,
} from "../../src/export/amendments/state-amendment-plans.js";
import { stateAmendmentRuleFor } from "../../src/export/filing-plan-state-amendments.js";
import { generateAmendmentPacket } from "../../src/export/index.js";
import { NC_D400_FIELDS } from "../../src/export/states/nc-field-maps.js";
import { MA_FORM1_FIELDS, VA_760_FIELDS } from "../../src/export/states/state-field-maps.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const requiredTemplates = [
  "f1040x",
  "states/md_502x",
  "states/pa_40x",
  "states/pa_40",
  "states/nc_d400_am",
  "states/nc_d400",
  "states/ma_form1",
  "states/va_760",
];
const installed = requiredTemplates.every((key) => existsSync(asset(key)));
const loadAll = async (key: string): Promise<Uint8Array | undefined> => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);

type AmendState = "MA" | "VA" | "MD" | "PA" | "NC";

interface Scenario {
  state: AmendState;
  originalInterestDollars: number;
  correctedInterestDollars: number;
  originalWithheldDollars: number;
  correctedWithheldDollars: number;
  priorPaidDollars: number;
  priorOverpaymentDollars: number;
  partYear?: boolean;
}

function buildInput(state: AmendState, interestDollars: number, withheldDollars: number, partYear = false) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    ...(state === "MD" ? { mdCounty: "Montgomery" } : {}),
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Example Payroll LLC",
        box1WagesCents: 7_500_000,
        box2FedWithheldCents: 2_500_000,
        state,
        box16StateWagesCents: 7_500_000,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Example Bank", box1InterestCents: interestDollars * 100 }] : [],
    ...(partYear ? { partYearStates: [{ state, residency: "part_year" as const, apportionmentRatio: 0.5, residentDays: 183 }] } : {}),
  });
}

async function packetFor(scenario: Scenario, loadTemplate = loadAll) {
  const original = buildInput(scenario.state, scenario.originalInterestDollars, scenario.originalWithheldDollars, scenario.partYear);
  const corrected = buildInput(scenario.state, scenario.correctedInterestDollars, scenario.correctedWithheldDollars, scenario.partYear);
  const packet = await generateAmendmentPacket(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: {
        [scenario.state]: { paidCents: scenario.priorPaidDollars * 100, overpaymentCents: scenario.priorOverpaymentDollars * 100 },
      },
      reason: "income",
      confirmed: true,
    },
    loadTemplate,
  );
  const statePacket = packet.statePackets.find((item) => item.code === scenario.state);
  const stateReport = packet.report.states.find((item) => item.code === scenario.state);
  return { packet, statePacket, stateReport, original, corrected };
}

const readInt = (form: PDFForm, name: string): number => {
  const raw = (form.getTextField(name).getText() ?? "").trim();
  expect(raw, `${name} must be an integer dollar amount`).toMatch(/^-?\d+$/);
  return Number(raw);
};

async function readPdfText(bytes: Uint8Array): Promise<string[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " "),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

const settlementNetDollars = (settlement: { additionalRefundCents: number; additionalOwedCents: number } | null | undefined): number => {
  if (!settlement) throw new Error("state amendment settlement missing");
  return (settlement.additionalRefundCents - settlement.additionalOwedCents) / 100;
};

const scenarioArb = (state: AmendState) =>
  fc
    .record({
      originalInterestDollars: fc.integer({ min: 0, max: 20_000 }),
      deltaDollars: fc.integer({ min: 200, max: 15_000 }),
      increase: fc.boolean(),
      withheldDollars: fc.integer({ min: 500, max: 6_000 }),
      priorPaidDollars: fc.integer({ min: 0, max: 3_000 }),
      priorOverpaymentDollars: fc.integer({ min: 0, max: 1_500 }),
    })
    .map(
      (r): Scenario => ({
        state,
        originalInterestDollars: r.increase ? r.originalInterestDollars : r.originalInterestDollars + r.deltaDollars,
        correctedInterestDollars: r.increase ? r.originalInterestDollars + r.deltaDollars : r.originalInterestDollars,
        originalWithheldDollars: r.withheldDollars,
        correctedWithheldDollars: r.withheldDollars,
        priorPaidDollars: r.priorPaidDollars,
        priorOverpaymentDollars: r.priorOverpaymentDollars,
      }),
    );

const RUNS = { numRuns: 4, endOnFailure: true };

describe("MA/VA/MD/PA/NC state amendment filing rules", () => {
  it("classifies MA/VA as amended-checkbox and MD/PA/NC as dedicated forms with pinned amendment templates", () => {
    expect(stateAmendmentRuleFor("MA")?.filingMode).toBe("amended_checkbox");
    expect(stateAmendmentRuleFor("VA")?.filingMode).toBe("amended_checkbox");
    expect(stateAmendmentRuleFor("MD")?.filingMode).toBe("dedicated_form");
    expect(stateAmendmentRuleFor("PA")?.filingMode).toBe("dedicated_form");
    expect(stateAmendmentRuleFor("NC")?.filingMode).toBe("dedicated_form");
    const pinned = readFileSync("scripts/dev/forms-2025.sha256", "utf8");
    for (const [key, sha] of [
      ["md_502x", MD_502X_2025_TEMPLATE_SHA256],
      ["pa_40x", PA_40X_2025_TEMPLATE_SHA256],
      ["nc_d400_am", NC_D400_AM_TEMPLATE_SHA256],
    ] as const) {
      expect(AMENDMENT_STATE_FORM_TEMPLATE_KEYS).toContain(key);
      expect(pinned).toMatch(new RegExp(`^${sha} {2}states/${key}\\.pdf$`, "m"));
    }
    expect(pinned).toMatch(new RegExp(`^${NC_D400_2025_TEMPLATE_SHA256} {2}states/nc_d400\\.pdf$`, "m"));
  });
});

describe.skipIf(!installed && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
  "MA/VA/MD/PA/NC official amended-return PDFs",
  () => {
    it("MD Form 502X: every A/B/C row satisfies A + B = C, columns match the original and corrected returns, and Lines 22-27 settle to the engine result", async () => {
      await fc.assert(
        fc.asyncProperty(scenarioArb("MD"), async (scenario) => {
          const { statePacket, stateReport, original, corrected } = await packetFor(scenario);
          expect(statePacket?.tier).toBe("official");
          expect(statePacket?.templateKeys).toEqual(["md_502x"]);
          const doc = await PDFDocument.load(statePacket?.pdf ?? new Uint8Array(), { parseSpeed: ParseSpeeds.Fastest });
          const form = doc.getForm();
          const f = (name: string) => `md_502x.${name}`;
          for (const [a, b, c] of Object.values(MD_502X_ROWS)) {
            expect(readInt(form, f(a)) + readInt(form, f(b))).toBe(readInt(form, f(c)));
          }
          const [agiA, , agiC] = MD_502X_ROWS.federalAgi;
          expect(readInt(form, f(agiA))).toBe(calculateReturn(original).federal.agiCents / 100);
          expect(readInt(form, f(agiC))).toBe(calculateReturn(corrected).federal.agiCents / 100);
          const line14 = readInt(form, f(MD_502X_ROWS.totalWithContributions[2]));
          const line21 = readInt(form, f(MD_502X_ROWS.totalPayments[2]));
          const line22 = readInt(form, f(MD_502X_FIELDS.balanceDue));
          const line23 = readInt(form, f(MD_502X_FIELDS.overpayment));
          expect(line22).toBe(Math.max(0, line14 - line21));
          expect(line23).toBe(Math.max(0, line21 - line14));
          expect(readInt(form, f(MD_502X_FIELDS.priorPaid))).toBe(scenario.priorPaidDollars);
          expect(readInt(form, f(MD_502X_FIELDS.priorOverpayment))).toBe(scenario.priorOverpaymentDollars);
          const refund = readInt(form, f(MD_502X_FIELDS.refund));
          const due = readInt(form, f(MD_502X_FIELDS.additionalDue));
          expect(refund * due).toBe(0);
          expect(refund - due).toBe(line23 - line22 + scenario.priorPaidDollars - scenario.priorOverpaymentDollars);
          expect(refund - due).toBe(settlementNetDollars(stateReport?.settlement));
          expect(readInt(form, f(MD_502X_FIELDS.totalAmountDue))).toBe(due);
          expect(form.getCheckBox(f(MD_502X_FIELDS.amendedFederal)).isChecked()).toBe(true);
          expect(statePacket?.warnings.some((w) => w.startsWith("MD_502X_LINE10_CORRECTED_MANUAL"))).toBe(true);
        }),
        RUNS,
      );
    }, 180_000);

    it("PA Schedule PA-40 X: A + B = C on every line, Section II arithmetic follows the printed instructions, and the PA-40 carries the Amended Return oval", async () => {
      await fc.assert(
        fc.asyncProperty(scenarioArb("PA"), async (scenario) => {
          const { statePacket, stateReport } = await packetFor(scenario);
          expect(statePacket?.tier).toBe("official");
          expect(statePacket?.templateKeys).toEqual(["pa_40x", "pa_40"]);
          const doc = await PDFDocument.load(statePacket?.pdf ?? new Uint8Array(), { parseSpeed: ParseSpeeds.Fastest });
          const form = doc.getForm();
          const f = (name: string) => `pa_40x.${name}`;
          for (const [a, b, c] of Object.values(PA_40X_ROWS)) {
            expect(readInt(form, f(a)) + readInt(form, f(b))).toBe(readInt(form, f(c)));
          }
          const [interestA, , interestC] = PA_40X_ROWS.interest;
          expect(readInt(form, f(interestA))).toBe(scenario.originalInterestDollars);
          expect(readInt(form, f(interestC))).toBe(scenario.correctedInterestDollars);
          const lineA = readInt(form, f(PA_40X_FIELDS.amendedTax));
          const lineB = readInt(form, f(PA_40X_FIELDS.amendedPayments));
          expect(lineA).toBe(readInt(form, f(PA_40X_ROWS.taxLiability[2])));
          expect(lineB).toBe(readInt(form, f(PA_40X_ROWS.totalPaymentsCredits[2])));
          const lineC = readInt(form, f(PA_40X_FIELDS.taxLessPayments));
          expect(lineC).toBe(lineA - lineB);
          const lineD = readInt(form, f(PA_40X_FIELDS.priorOverpayment));
          expect(lineD).toBe(scenario.priorOverpaymentDollars);
          const lineG = readInt(form, f(PA_40X_FIELDS.subtotal));
          expect(lineG).toBe(lineC + lineD + readInt(form, f(PA_40X_FIELDS.useTax)) + readInt(form, f(PA_40X_FIELDS.penalties)));
          const lineH = readInt(form, f(PA_40X_FIELDS.priorPaid));
          expect(lineH).toBe(scenario.priorPaidDollars);
          const lineI = readInt(form, f(PA_40X_FIELDS.balance));
          expect(lineI).toBe(lineG - lineH);
          expect(-lineI).toBe(settlementNetDollars(stateReport?.settlement));
          expect(form.getCheckBox(`pa_40.${PA_40_AMENDED_CHECKBOX}`).isChecked()).toBe(true);
        }),
        RUNS,
      );
    }, 180_000);

    it("NC Schedule AM + amended D-400: reason and explanation on Schedule AM, Lines 22-28 settle to the engine result", async () => {
      await fc.assert(
        fc.asyncProperty(scenarioArb("NC"), async (scenario) => {
          const { statePacket, stateReport } = await packetFor(scenario);
          expect(statePacket?.tier).toBe("official");
          expect(statePacket?.templateKeys).toEqual(["nc_d400_am", "nc_d400"]);
          expect(statePacket?.pageCount).toBe(4);
          const doc = await PDFDocument.load(statePacket?.pdf ?? new Uint8Array(), { parseSpeed: ParseSpeeds.Fastest });
          expect(doc.getPageCount()).toBe(4);
          const form = doc.getForm();
          expect(form.getCheckBox(`nc_d400_am.${NC_SCHEDULE_AM_FIELDS.additionalIncome}`).isChecked()).toBe(true);
          expect(form.getCheckBox(`nc_d400_am.${NC_SCHEDULE_AM_FIELDS.others}`).isChecked()).toBe(false);
          expect(form.getTextField(`nc_d400_am.${NC_SCHEDULE_AM_FIELDS.explanation}`).getText() ?? "").toMatch(
            /Correction category: income/,
          );
          const d = (name: string) => `nc_d400.${name}`;
          expect(form.getCheckBox(d(NC_D400_AMENDED_FIELDS.amendedCheckbox)).isChecked()).toBe(true);
          const line19 = readInt(form, d(NC_D400_FIELDS.totalTax));
          const line22 = readInt(form, d(NC_D400_AMENDED_FIELDS.additionalPayments));
          const line23 = readInt(form, d(NC_D400_FIELDS.totalPayments));
          const line24 = readInt(form, d(NC_D400_AMENDED_FIELDS.previousRefunds));
          const line20a = readInt(form, d(NC_D400_FIELDS.withholding));
          const line21a = readInt(form, d(NC_D400_FIELDS.estimatedPayments));
          expect(line22).toBe(scenario.priorPaidDollars);
          expect(line24).toBe(scenario.priorOverpaymentDollars);
          expect(line23).toBe(line20a + line21a + line22);
          const owed = readInt(form, d(NC_D400_FIELDS.amountDue));
          const refund = readInt(form, d(NC_D400_FIELDS.refund));
          expect(owed * refund).toBe(0);
          expect(refund - owed).toBe(line23 - line24 - line19);
          expect(refund - owed).toBe(settlementNetDollars(stateReport?.settlement));
        }),
        RUNS,
      );
    }, 180_000);

    it("NC packet slices D-400 to 4 total pages and excludes the Do Not Include instruction cover sheet", async () => {
      const { statePacket } = await packetFor({
        state: "NC",
        originalInterestDollars: 1_000,
        correctedInterestDollars: 4_000,
        originalWithheldDollars: 3_000,
        correctedWithheldDollars: 3_000,
        priorPaidDollars: 100,
        priorOverpaymentDollars: 0,
      });
      expect(statePacket?.tier).toBe("official");
      expect(statePacket?.pageCount).toBe(4);
      const pages = await readPdfText(statePacket?.pdf ?? new Uint8Array());
      expect(pages).toHaveLength(4);
      expect(pages.join(" ")).not.toMatch(/Do Not Include This Page|Instructions for Web Fill-In Forms/i);
      expect(pages[3]).toMatch(/THREE-COLUMN LINE COMPARISON/);
    }, 60_000);

    it("MA Form 1 (Amended): Amended oval, Lines 36/42 prior amounts, and Lines 52-55 settle to the engine result", async () => {
      await fc.assert(
        fc.asyncProperty(scenarioArb("MA"), async (scenario) => {
          const { statePacket, stateReport } = await packetFor(scenario);
          expect(statePacket?.tier).toBe("official");
          expect(statePacket?.filingMode).toBe("amended_checkbox");
          const doc = await PDFDocument.load(statePacket?.pdf ?? new Uint8Array(), { parseSpeed: ParseSpeeds.Fastest });
          const form = doc.getForm();
          const f = (name: string) => `ma_form1.${name}`;
          expect(form.getCheckBox(f(MA_FORM1_AMENDED_FIELDS.amendedCheckbox)).isChecked()).toBe(true);
          expect(form.getCheckBox(f(MA_FORM1_AMENDED_FIELDS.federalAmendmentCheckbox)).isChecked()).toBe(true);
          const line36 = readInt(form, f(MA_FORM1_AMENDED_FIELDS.priorOverpayment));
          const line42 = readInt(form, f(MA_FORM1_AMENDED_FIELDS.priorPaid));
          expect(line36).toBe(scenario.priorOverpaymentDollars);
          expect(line42).toBe(scenario.priorPaidDollars);
          expect(readInt(form, f(MA_FORM1_FIELDS.totalTaxLine37)) - line36).toBe(readInt(form, f(MA_FORM1_FIELDS.taxAfterCredits)));
          const line37 = readInt(form, f(MA_FORM1_FIELDS.totalTaxLine37));
          const line51 = readInt(form, f(MA_FORM1_FIELDS.totalPayments));
          const refund = readInt(form, f(MA_FORM1_FIELDS.refund));
          const due = readInt(form, f(MA_FORM1_FIELDS.taxDue));
          expect(refund).toBe(Math.max(0, line51 - line37));
          expect(due).toBe(Math.max(0, line37 - line51));
          expect(refund - due).toBe(settlementNetDollars(stateReport?.settlement));
        }),
        RUNS,
      );
    }, 180_000);

    it("VA Form 760 (Amended): Amended oval with reason code 03 for federal changes, corrected figures shown as if original", async () => {
      await fc.assert(
        fc.asyncProperty(scenarioArb("VA"), async (scenario) => {
          const { statePacket, corrected } = await packetFor(scenario);
          expect(statePacket?.tier).toBe("official");
          expect(statePacket?.filingMode).toBe("amended_checkbox");
          const doc = await PDFDocument.load(statePacket?.pdf ?? new Uint8Array(), { parseSpeed: ParseSpeeds.Fastest });
          const form = doc.getForm();
          expect(form.getCheckBox(`va_760.${VA_760_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(form.getTextField(`va_760.${VA_760_AMENDED_FIELDS.reasonCode}`).getText()).toBe("03");
          const correctedState = calculateReturn(corrected).state;
          expect(readInt(form, `va_760.${VA_760_FIELDS.refund}`)).toBe(correctedState.refundCents / 100);
          expect(readInt(form, `va_760.${VA_760_FIELDS.amountOwed}`)).toBe(correctedState.amountOwedCents / 100);
        }),
        RUNS,
      );
    }, 180_000);

    it("VA uses reason code 04 when only Virginia figures change", async () => {
      const { statePacket, packet } = await packetFor({
        state: "VA",
        originalInterestDollars: 500,
        correctedInterestDollars: 500,
        originalWithheldDollars: 2_000,
        correctedWithheldDollars: 3_100,
        priorPaidDollars: 0,
        priorOverpaymentDollars: 0,
      });
      expect(packet.report.rows.every((row) => row.changeCents === 0)).toBe(true);
      const doc = await PDFDocument.load(statePacket?.pdf ?? new Uint8Array(), { parseSpeed: ParseSpeeds.Fastest });
      expect(doc.getForm().getTextField(`va_760.${VA_760_AMENDED_FIELDS.reasonCode}`).getText()).toBe("04");
    }, 60_000);

    it("falls back to the worksheet for part-year filers and for tampered dedicated templates", async () => {
      const base = {
        originalInterestDollars: 1_000,
        correctedInterestDollars: 4_000,
        originalWithheldDollars: 3_000,
        correctedWithheldDollars: 3_000,
        priorPaidDollars: 100,
        priorOverpaymentDollars: 0,
      };
      for (const state of ["MA", "VA", "MD", "PA", "NC"] as const) {
        const { statePacket } = await packetFor({ ...base, state, partYear: true });
        expect(statePacket?.tier).toBe("worksheet");
        expect(statePacket?.fallbackReason).toMatch(/part-year/i);
      }
      for (const [state, key] of [
        ["MD", "md_502x"],
        ["PA", "pa_40x"],
        ["NC", "nc_d400_am"],
        ["NC", "nc_d400"],
      ] as const) {
        const tampered = async (requested: string) => {
          const bytes = await loadAll(requested);
          return requested === `states/${key}` && bytes ? new Uint8Array([...bytes, 0x0a]) : bytes;
        };
        const { statePacket } = await packetFor({ ...base, state }, tampered);
        expect(statePacket?.tier).toBe("worksheet");
        expect(statePacket?.fallbackReason).toMatch(/hash mismatch/i);
      }
    }, 180_000);
  },
);
