import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  AL_FORM40_AMENDED_FIELDS,
  AR_AR1000F_AMENDED_FIELDS,
  HI_N11_AMENDED_FIELDS,
  ID_40_AMENDED_FIELDS,
  LA_IT540_AMENDED_FIELDS,
  NE_1040N_AMENDED_FIELDS,
  planLaAlArUtIdHiNeAmendment,
  UT_TC40_AMENDED_FIELDS,
} from "../../src/export/amendments/state-amendment-la-al-ar-ut-id-hi-ne-maps.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { stateAmendmentRuleFor } from "../../src/export/filing-plan-state-amendments.js";
import { generateAmendmentPacket } from "../../src/export/index.js";
import { AL_FORM40_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { NE_1040N_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { AR_AR1000F_FIELDS } from "../../src/export/states/ut-ar-field-maps.js";
import { UT_TC40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import type { FilingStatus } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";
import { buildUtAmendmentInputs, expectedUtAmendedFields } from "../helpers/ut-amendment-oracle.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const loadAll = async (key: string): Promise<Uint8Array | undefined> => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);

type AmendState = "LA" | "AL" | "AR" | "UT" | "ID" | "HI" | "NE";
type ReconcilingState = "AL" | "AR" | "UT" | "ID" | "NE";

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
  if (state === "AL") return readInt(form, `al_40.${AL_FORM40_FIELDS.refund}`) - readInt(form, `al_40.${AL_FORM40_FIELDS.amountOwed}`);
  if (state === "AR") {
    return readInt(form, `ar_ar1000f.${AR_AR1000F_FIELDS.refund50}`) - readInt(form, `ar_ar1000f.${AR_AR1000F_FIELDS.totalDue52c}`);
  }
  if (state === "UT") return readInt(form, `ut_tc40.${UT_TC40_FIELDS.refund}`) - readInt(form, `ut_tc40.${UT_TC40_FIELDS.totalDue}`);
  if (state === "ID") return 0 - readInt(form, `id_40.${ID_40_AMENDED_FIELDS.amendedNet}`);
  return readInt(form, `ne_1040n.${NE_1040N_FIELDS.refund}`) - readInt(form, `ne_1040n.${NE_1040N_FIELDS.amountOwed}`);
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
  "states/la_it540",
  "states/al_40",
  "states/ar_ar1000f",
  "states/ut_tc40",
  "states/id_40",
  "states/hi_n11",
  "states/ne_1040n",
];
const installed = requiredAssets.every((key) => existsSync(asset(key)));

function planNeAmendmentEntry(
  original: ReturnType<typeof AuditInputSchema.parse>,
  corrected: ReturnType<typeof AuditInputSchema.parse>,
  priorPaidDollars = 0,
  priorOverpaymentDollars = 0,
  code: "NE" | "UT" = "NE",
) {
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const reportBaseline =
    original.filingStatus === corrected.filingStatus
      ? original
      : AuditInputSchema.parse({ ...original, filingStatus: corrected.filingStatus });
  const report = calculateAmendment(
    corrected,
    {
      original: reportBaseline,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { [code]: { paidCents: priorPaidDollars * 100, overpaymentCents: priorOverpaymentDollars * 100 } },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const baseStateReport = report.states.find((item) => item.code === code);
  if (!baseStateReport) throw Error(`missing ${code} state report`);
  const stateReport = original.filingStatus === corrected.filingStatus ? baseStateReport : { ...baseStateReport, changed: true };
  const entries = planLaAlArUtIdHiNeAmendment({
    code,
    input: corrected,
    beforeState: before.state,
    before,
    afterState: after.state,
    after,
    stateReport,
    report,
    amendInput: {
      isAmended: true,
      priorPaidCents: priorPaidDollars * 100,
      priorOverpaymentCents: priorOverpaymentDollars * 100,
      explanation: report.explanation,
    },
  });
  const entry = entries?.[0];
  if (!entry) throw Error(`missing ${code} amended entry`);
  return { entry, stateReport, report };
}

const NE_DEPENDENT = {
  age: 6,
  qualifyingChildUnder17: true,
  tin: "work_ssn" as const,
  meetsCitizenshipRequirement: true,
  eicDetails: {
    firstName: "Ari",
    lastName: "Example",
    ssn: "000-00-0001",
    birthYear: 2019,
    relationship: "Child",
    monthsInUs: 12,
    qualifyingForEic: true,
    youngerChild: true,
  },
};

describe("LA, AL, AR, UT, ID, HI, and NE amendment registry wiring", () => {
  it("registers amended_checkbox filing mode for all 7 states", () => {
    for (const code of ["LA", "AL", "AR", "UT", "ID", "HI", "NE"] as const) {
      expect(stateAmendmentRuleFor(code)?.filingMode).toBe("amended_checkbox");
    }
    expect(stateAmendmentRuleFor("NE")?.formNumber).toBe("NE Form 1040N (Amended)");
    expect(stateAmendmentRuleFor("AR")?.formNumber).toBe("AR Form AR1000F (Amended)");
  });

  it("sets NE Page 3 radios accurately for balance-due, overpayment, zero-delta, and state-only overpayment", () => {
    const A = NE_1040N_AMENDED_FIELDS;
    const origFed = buildInput("NE", 1000, 3000);
    const corrFed = buildInput("NE", 9000, 3000);
    const balanceDue = planNeAmendmentEntry(origFed, corrFed, 0, 0);
    expect(Number(balanceDue.entry.values.text[NE_1040N_FIELDS.amountOwed])).toBeGreaterThan(0);
    expect(Number(balanceDue.entry.values.text[NE_1040N_FIELDS.overpayment])).toBe(0);
    expect(balanceDue.entry.values.radios?.[A.federalAmendedRadio]).toBe("No");
    expect(balanceDue.entry.values.radios?.[A.dorAuditRadio]).toBe("No");
    expect(balanceDue.entry.values.radios?.[A.irsCorrectedRadio]).toBe("No");
    expect(balanceDue.entry.values.radios?.[A.nolCarrybackRadio]).toBe("No");
    expect(balanceDue.entry.reconcileRadios).toEqual(
      expect.arrayContaining([
        [A.dorAuditRadio, "No"],
        [A.irsCorrectedRadio, "No"],
        [A.federalAmendedRadio, "No"],
        [A.nolCarrybackRadio, "No"],
      ]),
    );

    const overpayment = planNeAmendmentEntry(origFed, corrFed, 2500, 0);
    expect(Number(overpayment.entry.values.text[NE_1040N_FIELDS.overpayment])).toBeGreaterThan(0);
    expect(overpayment.entry.values.radios?.[A.federalAmendedRadio]).toBe("Yes");
    expect(overpayment.entry.values.radios?.[A.dorAuditRadio]).toBe("No");
    expect(overpayment.entry.values.radios?.[A.irsCorrectedRadio]).toBe("No");
    expect(overpayment.entry.values.radios?.[A.nolCarrybackRadio]).toBe("No");

    const dueDollars = Number(balanceDue.entry.values.text[NE_1040N_FIELDS.amountOwed]);
    const zeroDelta = planNeAmendmentEntry(origFed, corrFed, dueDollars, 0);
    expect(Number(zeroDelta.entry.values.text[NE_1040N_FIELDS.amountOwed])).toBe(0);
    expect(Number(zeroDelta.entry.values.text[NE_1040N_FIELDS.overpayment])).toBe(0);
    expect(zeroDelta.entry.values.radios?.[A.federalAmendedRadio]).toBe("No");

    const stateOnlyOrig = buildInput("NE", 1000, 3000);
    const stateOnlyCorr = buildInput("NE", 1000, 4500);
    const stateOnlyOverpayment = planNeAmendmentEntry(stateOnlyOrig, stateOnlyCorr, 0, 0);
    expect(Number(stateOnlyOverpayment.entry.values.text[NE_1040N_FIELDS.overpayment])).toBeGreaterThan(0);
    expect(stateOnlyOverpayment.entry.values.radios?.[A.federalAmendedRadio]).toBe("No");
    expect(stateOnlyOverpayment.entry.reconcileCheckboxes).toEqual([A.amendedCheckbox, A.otherReasonCheckbox]);
  });

  it("derives NE Page 3 reason checkboxes from return diffs without unconditionally checking Other", () => {
    const A = NE_1040N_AMENDED_FIELDS;
    const base = buildInput("NE", 1000, 3200);

    const fedOnlyCorr = AuditInputSchema.parse({ ...base, w2s: [{ ...base.w2s[0], box2FedWithheldCents: 2_800_000 }] });
    const fedOnly = planNeAmendmentEntry(base, fedOnlyCorr);
    expect(fedOnly.entry.reconcileCheckboxes).toEqual([A.amendedCheckbox, A.onlyFederalChangeCheckbox]);
    expect(fedOnly.entry.values.checkboxes[A.otherReasonCheckbox]).toBe(undefined);

    const statusBase = AuditInputSchema.parse({ ...base, federalDependentCredits: { dependents: [NE_DEPENDENT] } });
    const statusOnly = planNeAmendmentEntry(statusBase, AuditInputSchema.parse({ ...statusBase, filingStatus: "hoh" }));
    expect(statusOnly.entry.reconcileCheckboxes).toEqual([A.amendedCheckbox, A.filingStatusChangeCheckbox]);
    expect(statusOnly.entry.values.checkboxes[A.otherReasonCheckbox]).toBe(undefined);

    const statusAndIncome = planNeAmendmentEntry(
      statusBase,
      AuditInputSchema.parse({
        ...statusBase,
        filingStatus: "hoh",
        form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: 500_000 }],
      }),
    );
    expect(statusAndIncome.entry.reconcileCheckboxes).toEqual([A.amendedCheckbox, A.filingStatusChangeCheckbox, A.otherReasonCheckbox]);

    const exemptionOnly = planNeAmendmentEntry(base, statusBase);
    expect(exemptionOnly.entry.reconcileCheckboxes).toEqual([A.amendedCheckbox, A.exemptionCountChangeCheckbox]);
    expect(exemptionOnly.entry.values.checkboxes[A.otherReasonCheckbox]).toBe(undefined);

    const childcareOnly = planNeAmendmentEntry(
      statusBase,
      AuditInputSchema.parse({ ...statusBase, dependentCareExpensesCents: 300_000, dependentCareQualifyingPersons: 1 }),
    );
    expect(childcareOnly.entry.reconcileCheckboxes).toEqual([A.amendedCheckbox, A.childcareCreditChangeCheckbox]);
    expect(childcareOnly.entry.values.checkboxes[A.otherReasonCheckbox]).toBe(undefined);

    const childcareAndIncome = planNeAmendmentEntry(
      statusBase,
      AuditInputSchema.parse({
        ...statusBase,
        dependentCareExpensesCents: 300_000,
        dependentCareQualifyingPersons: 1,
        form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: 500_000 }],
      }),
    );
    expect(childcareAndIncome.entry.reconcileCheckboxes).toEqual([
      A.amendedCheckbox,
      A.childcareCreditChangeCheckbox,
      A.otherReasonCheckbox,
    ]);

    const lowWageBase = AuditInputSchema.parse({
      ...statusBase,
      w2s: [
        {
          ...statusBase.w2s[0],
          box1WagesCents: 2_400_000,
          box2FedWithheldCents: 200_000,
          box16StateWagesCents: 2_400_000,
          box17StateWithheldCents: 100_000,
        },
      ],
      form1099Ints: [],
    });
    const eitcOnly = planNeAmendmentEntry(
      lowWageBase,
      AuditInputSchema.parse({
        ...lowWageBase,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
      }),
    );
    expect(eitcOnly.entry.reconcileCheckboxes).toEqual([A.amendedCheckbox, A.earnedIncomeCreditChangeCheckbox]);
    expect(eitcOnly.entry.values.checkboxes[A.otherReasonCheckbox]).toBe(undefined);
  });

  it("maps 2024 and 2025 UT amended TC-40 lines against independent tax-year formulas and full verifyReconciliation", () => {
    const F = UT_TC40_FIELDS;
    fc.assert(
      fc.property(
        fc.record({
          taxYear: fc.constantFrom<2024 | 2025>(2024, 2025),
          filingStatus: fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
          wages: fc.integer({ min: 65_000, max: 140_000 }),
          refundD: fc.integer({ min: 500, max: 3_000 }),
          muniD: fc.integer({ min: 500, max: 4_000 }),
          ostcD: fc.integer({ min: 100, max: 500 }),
          priorPaid: fc.integer({ min: 0, max: 800 }),
          priorOverpay: fc.integer({ min: 0, max: 800 }),
        }),
        (c) => {
          const { orig, corr } = buildUtAmendmentInputs(c);
          const { entry } = planNeAmendmentEntry(orig, corr, c.priorPaid, c.priorOverpay, "UT");
          const expected = expectedUtAmendedFields(c);
          expect(entry.values.text).toMatchObject(expected.text);
          expect(entry.values.warnings.some((w) => w.startsWith("UT_TC40S_REQUIRED:"))).toBe(true);
          const checkWith = (k: string, val: string) =>
            verifyReconciliation(entry, { ...entry.values, text: { ...entry.values.text, [k]: val } });
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
          expect(checkWith(F.filingStatus, "")).toContain(F.filingStatus);
          expect(checkWith(F.totalIncome, String(expected.totalIncome + 1))).toContain("Line 6 = Line 4 + Line 5");
          expect(checkWith(F.afterExemptions, String(expected.std + 1))).toContain("Line 13 = Line 11 + Line 12");
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe.skipIf(!installed && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
  "LA, AL, AR, UT, ID, HI, and NE official resident amendment PDFs",
  () => {
    const cases: ReadonlyArray<readonly [AmendState, string]> = [
      ["LA", "la_it540"],
      ["AL", "al_40"],
      ["AR", "ar_ar1000f"],
      ["UT", "ut_tc40"],
      ["ID", "id_40"],
      ["HI", "hi_n11"],
      ["NE", "ne_1040n"],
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

        if (state === "LA") {
          expect(form.getCheckBox(`la_it540.${LA_IT540_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(statePacket.warnings.some((w) => w.includes("as-if-original"))).toBe(true);
        }

        if (state === "AL") {
          expect(form.getCheckBox(`al_40.${AL_FORM40_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(readInt(form, `al_40.${AL_FORM40_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readInt(form, `al_40.${AL_FORM40_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `al_40.${AL_FORM40_FIELDS.adjustedTotalPayments}`)).toBe(3650);
          expect(readReconciledNet("AL", form)).toBe(expectedNet);
        }

        if (state === "AR") {
          expect(form.getCheckBox(`ar_ar1000f.${AR_AR1000F_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(readInt(form, `ar_ar1000f.${AR_AR1000F_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readInt(form, `ar_ar1000f.${AR_AR1000F_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `ar_ar1000f.${AR_AR1000F_FIELDS.adjustedPayments46}`)).toBe(3650);
          expect(readReconciledNet("AR", form)).toBe(expectedNet);
        }

        if (state === "UT") {
          expect(form.getTextField(`ut_tc40.${UT_TC40_AMENDED_FIELDS.amendedCode}`).getText()).toBe("1");
          expect(readInt(form, `ut_tc40.${UT_TC40_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `ut_tc40.${UT_TC40_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readInt(form, `ut_tc40.${UT_TC40_FIELDS.totalWithholdingRefundable}`)).toBe(3800);
          expect(readReconciledNet("UT", form)).toBe(expectedNet);
        }

        if (state === "ID") {
          expect(form.getCheckBox(`id_40.${ID_40_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(form.getTextField(`id_40.${ID_40_AMENDED_FIELDS.reasonCodeDigit}`).getText()).toBe("3");
          expect(readInt(form, `id_40.${ID_40_AMENDED_FIELDS.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `id_40.${ID_40_AMENDED_FIELDS.priorPaid}`)).toBe(400);
          expect(readReconciledNet("ID", form)).toBe(expectedNet);
        }

        if (state === "HI") {
          expect(form.getCheckBox(`hi_n11.${HI_N11_AMENDED_FIELDS.amendedCheckbox}`).isChecked()).toBe(true);
          expect(statePacket.warnings.some((w) => w.includes("Schedule AMD"))).toBe(true);
        }

        if (state === "NE") {
          const A = NE_1040N_AMENDED_FIELDS;
          expect(form.getCheckBox(`ne_1040n.${A.amendedCheckbox}`).isChecked()).toBe(true);
          expect(form.getCheckBox(`ne_1040n.${A.otherReasonCheckbox}`).isChecked()).toBe(true);
          expect(form.getCheckBox(`ne_1040n.${A.onlyFederalChangeCheckbox}`).isChecked()).toBe(false);
          expect(form.getCheckBox(`ne_1040n.${A.filingStatusChangeCheckbox}`).isChecked()).toBe(false);
          expect(form.getCheckBox(`ne_1040n.${A.exemptionCountChangeCheckbox}`).isChecked()).toBe(false);
          expect(form.getCheckBox(`ne_1040n.${A.childcareCreditChangeCheckbox}`).isChecked()).toBe(false);
          expect(form.getCheckBox(`ne_1040n.${A.earnedIncomeCreditChangeCheckbox}`).isChecked()).toBe(false);
          expect(form.getRadioGroup(`ne_1040n.${A.dorAuditRadio}`).getSelected()).toBe("No");
          expect(form.getRadioGroup(`ne_1040n.${A.irsCorrectedRadio}`).getSelected()).toBe("No");
          expect(form.getRadioGroup(`ne_1040n.${A.federalAmendedRadio}`).getSelected()).toBe(expectedNet > 0 ? "Yes" : "No");
          expect(form.getRadioGroup(`ne_1040n.${A.nolCarrybackRadio}`).getSelected()).toBe("No");
          expect((form.getTextField(`ne_1040n.${A.explanation}`).getText() ?? "").length).toBeGreaterThan(10);
          expect(readInt(form, `ne_1040n.${A.priorPaid}`)).toBe(400);
          expect(readInt(form, `ne_1040n.${A.priorOverpayment}`)).toBe(150);
          expect(readInt(form, `ne_1040n.${NE_1040N_FIELDS.actualTaxPaid}`)).toBe(3650);
          expect(readReconciledNet("NE", form)).toBe(expectedNet);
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

    it.each(["AL", "AR", "UT", "ID", "NE"] as const)(
      "handles zero-delta, additional-refund, and balance-due settlements accurately on %s",
      async (state) => {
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
          if (state === "NE") {
            const A = NE_1040N_AMENDED_FIELDS;
            expect(form.getRadioGroup(`ne_1040n.${A.dorAuditRadio}`).getSelected()).toBe("No");
            expect(form.getRadioGroup(`ne_1040n.${A.irsCorrectedRadio}`).getSelected()).toBe("No");
            expect(form.getRadioGroup(`ne_1040n.${A.federalAmendedRadio}`).getSelected()).toBe(sign > 0 ? "Yes" : "No");
            expect(form.getRadioGroup(`ne_1040n.${A.nolCarrybackRadio}`).getSelected()).toBe("No");
          }
        }
      },
      60_000,
    );

    it("renders NE Page 3 specific reason checkboxes and state-only overpayment radio on official PDF", async () => {
      const A = NE_1040N_AMENDED_FIELDS;
      const stateOnly = await packetFor({
        state: "NE",
        originalInterestDollars: 1000,
        correctedInterestDollars: 1000,
        originalWithheldDollars: 3200,
        correctedWithheldDollars: 4500,
        priorPaidDollars: 0,
        priorOverpaymentDollars: 0,
      });
      if (stateOnly.statePacket?.tier !== "official") throw Error(stateOnly.statePacket?.fallbackReason ?? "NE");
      const stateOnlyForm = (await PDFDocument.load(stateOnly.statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      expect(readInt(stateOnlyForm, `ne_1040n.${NE_1040N_FIELDS.overpayment}`)).toBeGreaterThan(0);
      expect(stateOnlyForm.getRadioGroup(`ne_1040n.${A.federalAmendedRadio}`).getSelected()).toBe("No");
      expect(stateOnlyForm.getRadioGroup(`ne_1040n.${A.dorAuditRadio}`).getSelected()).toBe("No");
      expect(stateOnlyForm.getRadioGroup(`ne_1040n.${A.irsCorrectedRadio}`).getSelected()).toBe("No");
      expect(stateOnlyForm.getRadioGroup(`ne_1040n.${A.nolCarrybackRadio}`).getSelected()).toBe("No");
      expect(stateOnlyForm.getCheckBox(`ne_1040n.${A.otherReasonCheckbox}`).isChecked()).toBe(true);

      const original = buildInput("NE", 1000, 3200);
      const corrected = AuditInputSchema.parse({
        ...original,
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [NE_DEPENDENT] },
      });
      const exemptionPacket = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NE: { paidCents: 0, overpaymentCents: 0 } },
          reason: "credits",
          confirmed: true,
        },
        loadAll,
      );
      const neExemptionPacket = exemptionPacket.statePackets.find((item) => item.code === "NE");
      if (neExemptionPacket?.tier !== "official") throw Error(neExemptionPacket?.fallbackReason ?? "NE");
      const exemptionForm = (await PDFDocument.load(neExemptionPacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      expect(exemptionForm.getCheckBox(`ne_1040n.${A.exemptionCountChangeCheckbox}`).isChecked()).toBe(true);
      expect(exemptionForm.getCheckBox(`ne_1040n.${A.otherReasonCheckbox}`).isChecked()).toBe(false);
    }, 30_000);

    it("preserves exact settlement parity across randomized prior payments and prior refunds on AL, AR, UT, ID, and NE", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<ReconcilingState>("AL", "AR", "UT", "ID", "NE"),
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
