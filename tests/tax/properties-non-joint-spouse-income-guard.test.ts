import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const NON_JOINT_MODES: readonly { filingStatus: FilingStatus; qualifyingSurvivingSpouse?: boolean }[] = [
  { filingStatus: "single" },
  { filingStatus: "mfs" },
  { filingStatus: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
];

interface SpouseFormCase {
  name: string;
  label: string;
  expectedTarget: { group?: string; index?: number; field?: string; section?: string };
  makeDraft: (amountCents: number) => Partial<TaxReturnInputDraft>;
}

const SPOUSE_FORM_CASES: readonly SpouseFormCase[] = [
  {
    name: "form1099Ints",
    label: "Form 1099-INT",
    expectedTarget: { group: "form1099Ints", index: 0, field: "owner" },
    makeDraft: (amountCents) => ({ form1099Ints: [{ id: "int-s", payer: "Bank", owner: "spouse", box1InterestCents: amountCents }] }),
  },
  {
    name: "form1099Divs",
    label: "Form 1099-DIV",
    expectedTarget: { group: "form1099Divs", index: 0, field: "owner" },
    makeDraft: (amountCents) => ({
      form1099Divs: [
        {
          id: "div-s",
          payer: "Broker",
          owner: "spouse",
          box1aOrdinaryDividendsCents: amountCents,
          box1bQualifiedDividendsCents: Math.trunc(amountCents / 2),
        },
      ],
    }),
  },
  {
    name: "form1099Necs",
    label: "Form 1099-NEC",
    expectedTarget: { section: "review-section-tech" },
    makeDraft: (amountCents) => ({
      form1099Necs: [{ id: "nec-s", payer: "Client", owner: "spouse", box1NonemployeeCompensationCents: amountCents }],
    }),
  },
  {
    name: "form1099Miscs",
    label: "Form 1099-MISC",
    expectedTarget: { section: "review-section-tech" },
    makeDraft: (amountCents) => ({ form1099Miscs: [{ id: "misc-s", payer: "Payer", owner: "spouse", box3OtherIncomeCents: amountCents }] }),
  },
  {
    name: "form1099Gs",
    label: "Form 1099-G",
    expectedTarget: { group: "form1099Gs", index: 0, field: "owner" },
    makeDraft: (amountCents) => ({
      form1099Gs: [{ id: "g-s", payerName: "State UI", owner: "spouse", box1UnemploymentCents: amountCents }],
    }),
  },
  {
    name: "form1099Ks",
    label: "Form 1099-K",
    expectedTarget: { group: "form1099Ks", index: 0, field: "owner" },
    makeDraft: (amountCents) => ({
      form1099Ks: [
        { id: "k-s", payerName: "Processor", owner: "spouse", box1aGrossAmountCents: amountCents, isPersonalOrNonBusiness: true },
      ],
    }),
  },
  {
    name: "formW2Gs",
    label: "Form W-2G",
    expectedTarget: { group: "formW2Gs", index: 0, field: "owner" },
    makeDraft: (amountCents) => ({
      formW2Gs: [{ id: "w2g-s", payerName: "Casino", owner: "spouse", box1GrossWinningsCents: amountCents }],
    }),
  },
  {
    name: "ssa1099s",
    label: "SSA-1099",
    expectedTarget: { section: "review-group-ssa1099s" },
    makeDraft: (amountCents) => ({ ssa1099s: [{ recipient: "spouse", box5NetBenefitsCents: amountCents }] }),
  },
  {
    name: "capitalLots",
    label: "capital lot",
    expectedTarget: { group: "capitalLots", index: 0, field: "owner" },
    makeDraft: (amountCents) => ({
      capitalLots: [
        {
          id: "lot-s",
          source: "1099-b",
          broker: "Broker",
          description: "ETF",
          owner: "spouse",
          term: "long",
          dateAcquired: "2020-01-10",
          dateSold: "2025-06-15",
          proceedsCents: amountCents + d(5_000),
          costBasisCents: d(5_000),
        },
      ],
    }),
  },
];

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return cleanReturn({ state: "none", ...overrides });
}

describe("non-joint spouse income blocking guard across all income forms", () => {
  it("property: every spouse-owned income form blocks non-joint export and leaves MFJ ready", () => {
    runProperty({
      name: "non-joint spouse income guard across all 9 form groups",
      runs: 90,
      baseSeed: 0x5005_2025,
      generate: (rng) => ({ formCase: rng.pick(SPOUSE_FORM_CASES), mode: rng.pick(NON_JOINT_MODES), amountCents: rng.cents(500, 15_000) }),
      check: ({ formCase, mode, amountCents }) => {
        const spousePatch = formCase.makeDraft(amountCents);
        const baselineDraft = baseReturn({
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
        });
        const nonJointDraft = baseReturn({ ...baselineDraft, ...spousePatch });
        const baselineResult = calculateReturn(baselineDraft);
        const nonJointResult = calculateReturn(nonJointDraft);

        expect(nonJointResult.invariants).toEqual([]);
        expect(nonJointResult.federal.agiCents).toBe(baselineResult.federal.agiCents);
        expect(nonJointResult.federal.totalTaxCents).toBe(baselineResult.federal.totalTaxCents);

        const spouseWarnings = nonJointResult.warnings.filter((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
        expect(spouseWarnings).toHaveLength(1);
        expect(spouseWarnings[0]?.message).toContain(formCase.label);
        expect(spouseWarnings[0]?.target).toEqual(formCase.expectedTarget);

        const readiness = filingReadiness(nonJointDraft, nonJointResult);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("SPOUSE_INCOME_ON_NON_JOINT_RETURN");

        const gate = evaluateExportGate(nonJointDraft, nonJointResult);
        expect(gate.ok).toBe(false);

        const mfjDraft = baseReturn({ filingStatus: "mfj", ...spousePatch });
        const mfjResult = calculateReturn(mfjDraft);
        expect(mfjResult.invariants).toEqual([]);
        expect(mfjResult.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
        expect(filingReadiness(mfjDraft, mfjResult).status).toBe("ready");
        expect(evaluateExportGate(mfjDraft, mfjResult).ok).toBe(true);
      },
    });
  });

  it("matches exact miscOwner and ssa1099 recipient and non-spouse ownership rules", () => {
    const miscSeImplicitSpouse = baseReturn({
      scheduleCOwner: "spouse",
      form1099Miscs: [{ id: "m1", payer: "Client", box3OtherIncomeCents: d(4_000), subjectToSeTax: true }],
    });
    const seSpouseRes = calculateReturn(miscSeImplicitSpouse);
    expect(seSpouseRes.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
    expect(evaluateExportGate(miscSeImplicitSpouse, seSpouseRes).ok).toBe(false);

    const miscNonSeImplicitPrimary = baseReturn({
      scheduleCOwner: "spouse",
      form1099Miscs: [{ id: "m2", payer: "Payer", box3OtherIncomeCents: d(4_000), subjectToSeTax: false }],
    });
    const nonSeRes = calculateReturn(miscNonSeImplicitPrimary);
    expect(nonSeRes.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
    expect(evaluateExportGate(miscNonSeImplicitPrimary, nonSeRes).ok).toBe(true);

    const miscSeExplicitPrimary = baseReturn({
      scheduleCOwner: "spouse",
      form1099Miscs: [{ id: "m3", payer: "Client", owner: "primary", box3OtherIncomeCents: d(4_000), subjectToSeTax: true }],
    });
    const explicitPrimaryRes = calculateReturn(miscSeExplicitPrimary);
    expect(explicitPrimaryRes.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);

    const ssaPrimaryAndOmitted = baseReturn({
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(10_000) }, { box5NetBenefitsCents: d(5_000) }],
    });
    const ssaPrimaryRes = calculateReturn(ssaPrimaryAndOmitted);
    expect(ssaPrimaryRes.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);

    const jointAndPrimaryOwned = baseReturn({
      form1099Ints: [
        { id: "i1", payer: "Bank", owner: "joint", box1InterestCents: d(2_000) },
        { id: "i2", payer: "Bank", box1InterestCents: d(1_000) },
      ],
      form1099Divs: [{ id: "d1", payer: "Broker", owner: "joint", box1aOrdinaryDividendsCents: d(3_000) }],
      capitalLots: [
        {
          id: "l1",
          source: "1099-b",
          broker: "Broker",
          description: "ETF",
          owner: "joint",
          term: "long",
          dateAcquired: "2020-01-10",
          dateSold: "2025-06-15",
          proceedsCents: d(12_000),
          costBasisCents: d(10_000),
        },
      ],
    });
    const jointOwnedRes = calculateReturn(jointAndPrimaryOwned);
    expect(jointOwnedRes.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
    expect(evaluateExportGate(jointAndPrimaryOwned, jointOwnedRes).ok).toBe(true);
  });

  it("summarizes multiple excluded spouse form categories in one blocking warning", () => {
    const multiFormDraft = baseReturn({
      filingStatus: "single",
      form1099Ints: [{ id: "int-s", payer: "Bank", owner: "spouse", box1InterestCents: d(10_000) }],
      form1099Divs: [{ id: "div-s", payer: "Broker", owner: "spouse", box1aOrdinaryDividendsCents: d(12_000) }],
      form1099Necs: [{ id: "nec-s", payer: "Client", owner: "spouse", box1NonemployeeCompensationCents: d(15_000) }],
      form1099Miscs: [{ id: "misc-s", payer: "Payer", owner: "spouse", box3OtherIncomeCents: d(8_000) }],
      form1099Gs: [{ id: "g-s", payerName: "State", owner: "spouse", box1UnemploymentCents: d(9_000) }],
      form1099Ks: [{ id: "k-s", payerName: "Pay", owner: "spouse", box1aGrossAmountCents: d(11_000), isPersonalOrNonBusiness: true }],
      formW2Gs: [{ id: "w2g-s", payerName: "Casino", owner: "spouse", box1GrossWinningsCents: d(7_000) }],
      ssa1099s: [{ recipient: "spouse", box5NetBenefitsCents: d(14_000) }],
      capitalLots: [
        {
          id: "lot-s",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          owner: "spouse",
          term: "long",
          dateAcquired: "2021-02-01",
          dateSold: "2025-07-01",
          proceedsCents: d(22_000),
          costBasisCents: d(10_000),
        },
      ],
    });
    const result = calculateReturn(multiFormDraft);
    const warnings = result.warnings.filter((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
    expect(warnings).toHaveLength(1);
    for (const formCase of SPOUSE_FORM_CASES) {
      expect(warnings[0]?.message).toContain(formCase.label);
    }
    expect(warnings[0]?.target).toEqual({ group: "form1099Ints", index: 0, field: "owner" });
    expect(result.invariants).toEqual([]);
    const gate = evaluateExportGate(multiFormDraft, result);
    expect(gate.ok).toBe(false);
    expect(gate.readiness.status).toBe("draft");
    expect(gate.readiness.manualSteps.some((step) => step.message.includes("SSA-1099") && step.message.includes("capital lots"))).toBe(
      true,
    );
  });

  it("blocks community-property MFS export when excluded spouse forms are present while preserving Form 8958 behavior", () => {
    const mfsCaDraft = baseReturn({
      filingStatus: "mfs",
      state: "CA",
      form1099Ints: [{ id: "int-s", payer: "Bank", owner: "spouse", box1InterestCents: d(6_000) }],
      form8958: {
        wages: { totalCents: d(85_000), taxpayerCents: d(85_000), spouseCents: 0 },
        taxesWithheld: { totalCents: d(12_000), taxpayerCents: d(12_000), spouseCents: 0 },
      },
    });
    const withoutSpouse = calculateReturn({ ...mfsCaDraft, form1099Ints: [] });
    const withSpouse = calculateReturn(mfsCaDraft);

    expect(withSpouse.federal.agiCents).toBe(withoutSpouse.federal.agiCents);
    expect(withSpouse.federal.form8958).toEqual(withoutSpouse.federal.form8958);
    expect(withSpouse.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
    expect(evaluateExportGate(mfsCaDraft, withSpouse).ok).toBe(false);
  });
});
