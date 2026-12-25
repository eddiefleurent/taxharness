import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { AMENDMENT_STATE_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import {
  IA_102_2025_TEMPLATE_SHA256,
  IA_102_FIELDS,
  IA_1040_AMENDED_FIELDS,
  IN_IT40_AMENDED_FIELDS,
  KS_K40_AMENDED_FIELDS,
  KY_740_AMENDED_FIELDS,
  OR_40_AMENDED_FIELDS,
  WI_FORM1_AMENDED_FIELDS,
  WI_SCHEDULE_AR_2025_TEMPLATE_SHA256,
  WI_SCHEDULE_AR_FIELDS,
} from "../../src/export/amendments/state-amendment-wi-in-ia-ks-ky-or-maps.js";
import { stateAmendmentRuleFor } from "../../src/export/filing-plan-state-amendments.js";
import { generateAmendmentPacket } from "../../src/export/index.js";
import { IN_IT40_FIELDS } from "../../src/export/states/co-az-md-in-field-maps.js";
import { KY_740_FIELDS } from "../../src/export/states/la-ky-or-field-maps.js";
import { IA_1040_FIELDS, KS_K40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { WI_FORM1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { AuditInputSchema } from "../../src/tax/index.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const loadAll = async (key: string): Promise<Uint8Array | undefined> => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);

type AmendState = "WI" | "IN" | "IA" | "KS" | "KY" | "OR";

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
    ...(state === "IN" ? { inCounty: "Marion" } : {}),
    ...(state === "IA" ? { iaSchoolDistrictSurtaxRate: 0 } : {}),
    ...(state === "OR" ? { orLocalResidency: { metroShsResident: false, multnomahPfaResident: false } } : {}),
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
  return { packet, statePacket, stateReport };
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

const baseScenario = {
  originalInterestDollars: 1000,
  correctedInterestDollars: 9000,
  originalWithheldDollars: 3200,
  correctedWithheldDollars: 3400,
  priorPaidDollars: 400,
  priorOverpaymentDollars: 150,
};

const requiredAssets = [
  "f1040x",
  "states/wi_form1",
  "states/wi_schedule_ar",
  "states/in_it40",
  "states/ia_1040",
  "states/ia_102",
  "states/ks_k40",
  "states/ky_740",
  "states/or_40",
];
const installed = requiredAssets.every((key) => existsSync(asset(key)));

describe("WI, IN, IA, KS, KY, and OR amendment registry wiring", () => {
  it("registers dedicated_form for WI/IA and amended_checkbox for IN/KS/KY/OR", () => {
    expect(stateAmendmentRuleFor("WI")?.filingMode).toBe("dedicated_form");
    expect(stateAmendmentRuleFor("IA")?.filingMode).toBe("dedicated_form");
    expect(stateAmendmentRuleFor("IN")?.filingMode).toBe("amended_checkbox");
    expect(stateAmendmentRuleFor("KS")?.filingMode).toBe("amended_checkbox");
    expect(stateAmendmentRuleFor("KY")?.filingMode).toBe("amended_checkbox");
    expect(stateAmendmentRuleFor("OR")?.filingMode).toBe("amended_checkbox");
    expect(AMENDMENT_STATE_FORM_TEMPLATE_KEYS).toContain("wi_schedule_ar");
    expect(AMENDMENT_STATE_FORM_TEMPLATE_KEYS).toContain("ia_102");
    expect(WI_SCHEDULE_AR_2025_TEMPLATE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(IA_102_2025_TEMPLATE_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe.skipIf(!installed && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
  "WI, IN, IA, KS, KY, and OR official resident amendment PDFs",
  () => {
    const cases: ReadonlyArray<readonly [AmendState, string, readonly string[]]> = [
      ["WI", "wi_schedule_ar", ["wi_schedule_ar", "wi_form1"]],
      ["IN", "in_it40", ["in_it40"]],
      ["IA", "ia_102", ["ia_102", "ia_1040"]],
      ["KS", "ks_k40", ["ks_k40"]],
      ["KY", "ky_740", ["ky_740"]],
      ["OR", "or_40", ["or_40"]],
    ];

    for (const [state, tamperKey, expectedKeys] of cases) {
      it(`${state} produces an official amended PDF matching independent settlement math`, async () => {
        const { statePacket, stateReport } = await packetFor({ ...baseScenario, state });
        if (statePacket?.tier !== "official") throw Error(statePacket?.fallbackReason ?? state);
        expect(statePacket.templateKeys).toEqual(expectedKeys);
        const settlement = stateReport?.settlement;
        if (!settlement) throw Error(`${state} missing settlement`);
        const expectedNet = Math.round((settlement.additionalRefundCents - settlement.additionalOwedCents) / 100);
        const doc = await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest });
        const form = doc.getForm();

        if (state === "WI") {
          expect(form.getCheckBox(`wi_schedule_ar.${WI_SCHEDULE_AR_FIELDS.federalAmended}`).isChecked()).toBe(true);
          expect((form.getTextField(`wi_schedule_ar.${WI_SCHEDULE_AR_FIELDS.detail}`).getText() ?? "").length).toBeGreaterThan(10);
          expect(form.getCheckBox(`wi_form1.${WI_FORM1_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(readInt(form, `wi_form1.${WI_FORM1_FIELDS.previousPayments}`)).toBe(400);
          expect(readInt(form, `wi_form1.${WI_FORM1_FIELDS.previousRefunds}`)).toBe(150);
          expect(readInt(form, `wi_form1.${WI_FORM1_FIELDS.netPayments}`)).toBe(3650);
          const net = readInt(form, `wi_form1.${WI_FORM1_FIELDS.refund}`) - readInt(form, `wi_form1.${WI_FORM1_FIELDS.amountOwed}`);
          expect(net).toBe(expectedNet);
        }

        if (state === "IN") {
          expect(form.getCheckBox(`in_it40.${IN_IT40_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          const line12 = readInt(form, `in_it40.${IN_IT40_FIELDS.credits}`);
          const line14 = readInt(form, `in_it40.${IN_IT40_FIELDS.totalCredits}`);
          const line15 = readInt(form, `in_it40.${IN_IT40_FIELDS.taxesCarried}`);
          const line21 = readInt(form, `in_it40.${IN_IT40_FIELDS.refund}`);
          const line26 = readInt(form, `in_it40.${IN_IT40_FIELDS.amountOwed}`);
          expect(line12).toBe(3800);
          expect(line14).toBe(3800);
          expect(line21 - line26).toBe(line14 - line15);
          expect(statePacket.warnings.some((w) => w.includes("Schedule 5"))).toBe(true);
        }

        if (state === "IA") {
          expect(form.getTextField(`ia_102.${IA_102_FIELDS.taxPeriod}`).getText()).toBe("12312025");
          expect(form.getTextField(`ia_102.${IA_102_FIELDS.reasonCode}`).getText()).toBe("3");
          expect((form.getTextField(`ia_102.${IA_102_FIELDS.explanation}`).getText() ?? "").length).toBeGreaterThan(10);
          expect(form.getCheckBox(`ia_1040.${IA_1040_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(readInt(form, `ia_1040.${IA_1040_FIELDS.estimatedPayments}`)).toBe(400);
          expect(readInt(form, `ia_1040.${IA_1040_AMENDED_FIELDS.previousRefunds}`)).toBe(150);
          const net = readInt(form, `ia_1040.${IA_1040_FIELDS.refund}`) - readInt(form, `ia_1040.${IA_1040_FIELDS.totalAmountDue}`);
          expect(net).toBe(expectedNet);
        }

        if (state === "KS") {
          expect(form.getCheckBox(`ks_k40.${KS_K40_AMENDED_FIELDS.amendedFederal}`).isChecked()).toBe(true);
          expect(readInt(form, `ks_k40.${KS_K40_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readInt(form, `ks_k40.${KS_K40_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `ks_k40.${KS_K40_FIELDS.totalRefundable}`)).toBe(3650);
          const net = readInt(form, `ks_k40.${KS_K40_FIELDS.refund}`) - readInt(form, `ks_k40.${KS_K40_FIELDS.amountOwed}`);
          expect(net).toBe(expectedNet);
        }

        if (state === "KY") {
          expect(statePacket.pageCount).toBe(4);
          expect(doc.getPageCount()).toBe(4);
          const pages = await readPdfText(statePacket.pdf);
          expect(pages).toHaveLength(4);
          expect(pages.every((page) => page.trim().length > 0)).toBe(true);
          expect(pages[3]).toMatch(/THREE-COLUMN LINE COMPARISON/);
          expect(form.getCheckBox(`ky_740.${KY_740_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(readInt(form, `ky_740.${KY_740_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `ky_740.${KY_740_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readInt(form, `ky_740.${KY_740_FIELDS.line32}`)).toBe(3800);
          const net = readInt(form, `ky_740.${KY_740_FIELDS.line41}`) - readInt(form, `ky_740.${KY_740_FIELDS.line36}`);
          expect(net).toBe(expectedNet);
        }

        if (state === "OR") {
          expect(form.getCheckBox(`or_40.${OR_40_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect((form.getTextField(`or_40.${OR_40_AMENDED_FIELDS.amendedStatement}`).getText() ?? "").length).toBeGreaterThan(10);
          expect(statePacket.warnings.some((w) => w.includes("Oregon Amended Worksheet"))).toBe(true);
        }
      }, 30_000);

      it(`${state} part-year falls back to a structured worksheet`, async () => {
        const { statePacket } = await packetFor({ ...baseScenario, state, partYear: true });
        expect(statePacket?.tier).toBe("worksheet");
      });

      it(`${state} fails closed to worksheet when template bytes are tampered`, async () => {
        const { statePacket } = await packetFor({ ...baseScenario, state }, async (key) =>
          key === `states/${tamperKey}` ? new Uint8Array([1]) : loadAll(key),
        );
        expect(statePacket?.tier).toBe("worksheet");
      });
    }

    it("preserves exact settlement parity across randomized prior payments and prior refunds on WI, IA, KS, and KY", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<AmendState>("WI", "IA", "KS", "KY"),
          fc.integer({ min: 0, max: 1500 }),
          fc.integer({ min: 0, max: 4500 }),
          async (state, priorPaidDollars, priorOverpaymentDollars) => {
            const { statePacket, stateReport } = await packetFor({ ...baseScenario, state, priorPaidDollars, priorOverpaymentDollars });
            if (statePacket?.tier !== "official" || !stateReport?.settlement) throw Error(statePacket?.fallbackReason ?? state);
            const expectedNet = Math.round(
              (stateReport.settlement.additionalRefundCents - stateReport.settlement.additionalOwedCents) / 100,
            );
            const form = (await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
            if (state === "WI") {
              const net = readInt(form, `wi_form1.${WI_FORM1_FIELDS.refund}`) - readInt(form, `wi_form1.${WI_FORM1_FIELDS.amountOwed}`);
              expect(net).toBe(expectedNet);
            }
            if (state === "IA") {
              const net = readInt(form, `ia_1040.${IA_1040_FIELDS.refund}`) - readInt(form, `ia_1040.${IA_1040_FIELDS.totalAmountDue}`);
              expect(net).toBe(expectedNet);
            }
            if (state === "KS") {
              const adjusted = 3400 + priorPaidDollars - priorOverpaymentDollars;
              expect(form.getCheckBox(`ks_k40.${KS_K40_AMENDED_FIELDS.totalRefundableNegative}`).isChecked()).toBe(adjusted < 0);
              expect(readInt(form, `ks_k40.${KS_K40_FIELDS.totalRefundable}`)).toBe(Math.abs(adjusted));
              const net = readInt(form, `ks_k40.${KS_K40_FIELDS.refund}`) - readInt(form, `ks_k40.${KS_K40_FIELDS.amountOwed}`);
              expect(net).toBe(expectedNet);
            }
            if (state === "KY") {
              const net = readInt(form, `ky_740.${KY_740_FIELDS.line41}`) - readInt(form, `ky_740.${KY_740_FIELDS.line36}`);
              expect(net).toBe(expectedNet);
            }
          },
        ),
        { numRuns: 8 },
      );
    }, 60_000);
  },
);
