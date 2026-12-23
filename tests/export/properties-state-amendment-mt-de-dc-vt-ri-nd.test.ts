import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  DC_D40_AMENDED_FIELDS,
  DE_PIT_RES_AMENDED_FIELDS,
  MT_FORM2_AMENDED_FIELDS,
  ND_ND1_AMENDED_FIELDS,
  RI_RI1040_AMENDED_FIELDS,
  VT_IN111_AMENDED_FIELDS,
} from "../../src/export/amendments/state-amendment-mt-de-dc-vt-ri-nd-maps.js";
import { stateAmendmentRuleFor } from "../../src/export/filing-plan-state-amendments.js";
import { generateAmendmentPacket } from "../../src/export/index.js";
import { DC_D40_FIELDS, MT_FORM2_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import { RI_RI1040_FIELDS } from "../../src/export/states/nd-ri-field-maps.js";
import { AuditInputSchema } from "../../src/tax/index.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const loadAll = async (key: string): Promise<Uint8Array | undefined> => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);

type AmendState = "MT" | "DE" | "DC" | "VT" | "RI" | "ND";
type ReconcilingState = "MT" | "DE" | "DC" | "RI";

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

function readReconciledNet(state: ReconcilingState, form: PDFForm): number {
  if (state === "MT") return readInt(form, `mt_form2.${MT_FORM2_FIELDS.refund}`) - readInt(form, `mt_form2.${MT_FORM2_FIELDS.taxDue}`);
  if (state === "DE") {
    return (
      readInt(form, `de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.netRefund59}`) -
      readInt(form, `de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.netBalanceDue58}`)
    );
  }
  if (state === "DC") {
    return readInt(form, `dc_d40.${DC_D40_FIELDS.refund}`) - readInt(form, `dc_d40.${DC_D40_FIELDS.totalAmountDue}`);
  }
  return readInt(form, `ri_ri1040.${RI_RI1040_FIELDS.refund}`) - readInt(form, `ri_ri1040.${RI_RI1040_FIELDS.totalAmountDue}`);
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
  "states/mt_form2",
  "states/de_pit_res",
  "states/dc_d40",
  "states/vt_in111",
  "states/ri_ri1040",
  "states/nd_nd1",
];
const installed = requiredAssets.every((key) => existsSync(asset(key)));

describe("MT, DE, DC, VT, RI, and ND amendment registry wiring", () => {
  it("registers amended_checkbox filing mode for all 6 states", () => {
    for (const code of ["MT", "DE", "DC", "VT", "RI", "ND"] as const) {
      expect(stateAmendmentRuleFor(code)?.filingMode).toBe("amended_checkbox");
    }
    expect(stateAmendmentRuleFor("MT")?.formNumber).toBe("MT Form 2 (Amended)");
    expect(stateAmendmentRuleFor("DE")?.formNumber).toBe("DE Form PIT-RES (Amended)");
    expect(stateAmendmentRuleFor("DC")?.formNumber).toBe("DC Form D-40 (Amended)");
    expect(stateAmendmentRuleFor("VT")?.formNumber).toBe("VT Form IN-111 (Amended)");
    expect(stateAmendmentRuleFor("RI")?.formNumber).toBe("RI Form RI-1040 (Amended)");
    expect(stateAmendmentRuleFor("ND")?.formNumber).toBe("ND Form ND-1 (Amended)");
  });
});

describe.skipIf(!installed && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
  "MT, DE, DC, VT, RI, and ND official resident amendment PDFs",
  () => {
    const cases: ReadonlyArray<readonly [AmendState, string]> = [
      ["MT", "mt_form2"],
      ["DE", "de_pit_res"],
      ["DC", "dc_d40"],
      ["VT", "vt_in111"],
      ["RI", "ri_ri1040"],
      ["ND", "nd_nd1"],
    ];

    for (const [state, templateKey] of cases) {
      it(`${state} produces an official amended PDF matching independent settlement math`, async () => {
        const { statePacket, stateReport } = await packetFor({ ...baseScenario, state });
        if (statePacket?.tier !== "official") throw Error(statePacket?.fallbackReason ?? state);
        expect(statePacket.templateKeys).toEqual([templateKey]);
        const settlement = stateReport?.settlement;
        if (!settlement) throw Error(`${state} missing settlement`);
        const expectedNet = Math.round((settlement.additionalRefundCents - settlement.additionalOwedCents) / 100);
        const doc = await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest });
        const form = doc.getForm();

        if (state === "MT") {
          expect(form.getCheckBox(`mt_form2.${MT_FORM2_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(form.getCheckBox(`mt_form2.${MT_FORM2_AMENDED_FIELDS.adjustmentTypeCheckbox}`).acroField.getValue()?.toString()).toBe(
            "/Amended#20federal#20return",
          );
          expect(readInt(form, `mt_form2.${MT_FORM2_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readInt(form, `mt_form2.${MT_FORM2_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `mt_form2.${MT_FORM2_FIELDS.totalPayments}`)).toBe(3650);
          expect((form.getTextField(`mt_form2.${MT_FORM2_AMENDED_FIELDS.schVReason1}`).getText() ?? "").length).toBeGreaterThan(10);
          expect(readReconciledNet("MT", form)).toBe(expectedNet);
        }

        if (state === "DE") {
          expect(form.getCheckBox(`de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(form.getRadioGroup(`de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.amendedFederalRadio}`).getSelected()).toBe("true");
          expect(form.getRadioGroup(`de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.auditAdvisedRadio}`).getSelected()).toBe("false");
          expect(form.getRadioGroup(`de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.protectiveClaimRadio}`).getSelected()).toBe("No");
          expect(readInt(form, `de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.priorPaid49}`)).toBe(400);
          expect(readInt(form, `de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.priorRefund51}`)).toBe(150);
          expect(readInt(form, `de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.netPayments53}`)).toBe(3650);
          expect((form.getTextField(`de_pit_res.${DE_PIT_RES_AMENDED_FIELDS.line62Detail}`).getText() ?? "").length).toBeGreaterThan(10);
          expect(readReconciledNet("DE", form)).toBe(expectedNet);
        }

        if (state === "DC") {
          expect(form.getCheckBox(`dc_d40.${DC_D40_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(readInt(form, `dc_d40.${DC_D40_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readInt(form, `dc_d40.${DC_D40_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `dc_d40.${DC_D40_FIELDS.totalPayments}`)).toBe(3800);
          expect(readReconciledNet("DC", form)).toBe(expectedNet);
        }

        if (state === "VT") {
          expect(form.getCheckBox(`vt_in111.${VT_IN111_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(statePacket.warnings.some((w) => w.includes("For Amended Returns Only"))).toBe(true);
        }

        if (state === "RI") {
          expect(form.getCheckBox(`ri_ri1040.${RI_RI1040_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(readInt(form, `ri_ri1040.${RI_RI1040_FIELDS.otherPayments}`)).toBe(400);
          expect(readInt(form, `ri_ri1040.${RI_RI1040_FIELDS.totalPayments}`)).toBe(3800);
          expect(readInt(form, `ri_ri1040.${RI_RI1040_FIELDS.previouslyIssued}`)).toBe(150);
          expect(readInt(form, `ri_ri1040.${RI_RI1040_FIELDS.netPayments}`)).toBe(3650);
          expect(readReconciledNet("RI", form)).toBe(expectedNet);
        }

        if (state === "ND") {
          expect(form.getCheckBox(`nd_nd1.${ND_ND1_AMENDED_FIELDS.amendedGeneralCheckbox}`).isChecked()).toBe(true);
          expect(statePacket.warnings.some((w) => w.includes("Amended: General"))).toBe(true);
        }
      }, 30_000);

      it(`${state} part-year falls back to a structured worksheet`, async () => {
        const { statePacket } = await packetFor({ ...baseScenario, state, partYear: true });
        expect(statePacket?.tier).toBe("worksheet");
      });

      it(`${state} fails closed to worksheet when template bytes are tampered`, async () => {
        const { statePacket } = await packetFor({ ...baseScenario, state }, async (key) =>
          key === `states/${templateKey}` ? new Uint8Array([1]) : loadAll(key),
        );
        expect(statePacket?.tier).toBe("worksheet");
      });
    }

    it("handles zero-delta, additional-refund, and balance-due settlements accurately on MT, DE, DC, and RI", async () => {
      for (const state of ["MT", "DE", "DC", "RI"] as const) {
        const { stateReport: probeReport } = await packetFor({ ...baseScenario, state, priorPaidDollars: 0, priorOverpaymentDollars: 0 });
        const probeSettlement = probeReport?.settlement;
        if (!probeSettlement) throw Error(`${state} missing probe settlement`);
        const baseDiffDollars = Math.round((probeSettlement.additionalRefundCents - probeSettlement.additionalOwedCents) / 100);
        const zeroDeltaScenario: Scenario =
          baseDiffDollars >= 0
            ? { ...baseScenario, state, priorPaidDollars: 0, priorOverpaymentDollars: baseDiffDollars }
            : { ...baseScenario, state, priorPaidDollars: -baseDiffDollars, priorOverpaymentDollars: 0 };

        for (const [scenario, sign] of [
          [zeroDeltaScenario, 0],
          [{ ...baseScenario, state, priorPaidDollars: 2500, priorOverpaymentDollars: 0 }, 1],
          [{ ...baseScenario, state, priorPaidDollars: 0, priorOverpaymentDollars: 4500 }, -1],
        ] as const) {
          const { statePacket, stateReport } = await packetFor(scenario);
          if (statePacket?.tier !== "official" || !stateReport?.settlement) throw Error(statePacket?.fallbackReason ?? state);
          const expectedNet = Math.round((stateReport.settlement.additionalRefundCents - stateReport.settlement.additionalOwedCents) / 100);
          if (sign === 0) expect(expectedNet).toBe(0);
          if (sign > 0) expect(expectedNet).toBeGreaterThan(0);
          if (sign < 0) expect(expectedNet).toBeLessThan(0);
          const form = (await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
          expect(readReconciledNet(state, form)).toBe(expectedNet);
        }
      }
    }, 60_000);

    it("preserves exact settlement parity across randomized prior payments and prior refunds on MT, DE, DC, and RI", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<ReconcilingState>("MT", "DE", "DC", "RI"),
          fc.integer({ min: 0, max: 1500 }),
          fc.integer({ min: 0, max: 4500 }),
          async (state, priorPaidDollars, priorOverpaymentDollars) => {
            const { statePacket, stateReport } = await packetFor({ ...baseScenario, state, priorPaidDollars, priorOverpaymentDollars });
            if (statePacket?.tier !== "official" || !stateReport?.settlement) throw Error(statePacket?.fallbackReason ?? state);
            const expectedNet = Math.round(
              (stateReport.settlement.additionalRefundCents - stateReport.settlement.additionalOwedCents) / 100,
            );
            const form = (await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
            expect(readReconciledNet(state, form)).toBe(expectedNet);
          },
        ),
        { numRuns: 10 },
      );
    }, 60_000);
  },
);
