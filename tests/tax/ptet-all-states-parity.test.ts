import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { PTET_RULES } from "../../src/tax/states/ptet-rules.js";
import { applyPtetCreditSettlement } from "../../src/tax/states/ptet-settlement.js";
import type { FilingStateCode, StateReturnResult } from "../../src/tax/states/types.js";

const ALL_RULES = Object.values(PTET_RULES);
const ADDBACK_STATES = ALL_RULES.filter((r) => r.hasPtet && r.addbackTreatment === "addback").map((r) => r.state);
const EXCLUSION_STATES = ALL_RULES.filter((r) => r.hasPtet && r.addbackTreatment === "exclusion").map((r) => r.state);
const NONE_ACTIVE_STATES = ALL_RULES.filter((r) => r.hasPtet && r.addbackTreatment === "none").map((r) => r.state);
const INACTIVE_STATES = ALL_RULES.filter((r) => !r.hasPtet).map((r) => r.state);

function baseSingleDraft(state: FilingStateCode): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    w2s: [
      {
        id: "w1",
        employer: "Parity Corp",
        owner: "primary",
        state,
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 1_500_000,
        box17StateWithheldCents: 400_000,
      },
    ],
    k1s: [{ id: "k1", entityName: "Parity Partners LP", entityType: "P", nonpassiveIncomeCents: 5_000_000 }],
    ptetNotElectedConfirmed: true,
  };
}

describe("PTET 36-state parity suite", () => {
  it("classifies all 42 calculated states across 25 addback, 8 exclusion, 3 none-active, and 6 inactive", () => {
    expect(ALL_RULES).toHaveLength(42);
    expect(ADDBACK_STATES).toHaveLength(25);
    expect(EXCLUSION_STATES.sort()).toEqual(["AR", "GA", "LA", "NC", "NM", "OK", "SC", "WI"]);
    expect(NONE_ACTIVE_STATES.sort()).toEqual(["AL", "CT", "MA"]);
    expect(INACTIVE_STATES.sort()).toEqual(["DC", "DE", "ME", "ND", "PA", "VT"]);
    for (const code of [...EXCLUSION_STATES, ...INACTIVE_STATES]) {
      expect(PTET_RULES[code]?.creditRefundability).toBe("none");
      expect(PTET_RULES[code]?.carryforwardYears).toBeUndefined();
    }
    expect(PTET_RULES.HI?.creditRefundability).toBe("nonrefundable_no_carryforward");
    expect(PTET_RULES.HI?.carryforwardYears).toBeUndefined();
  });

  it("wires PTET add-back and credit refundability/carryforward across all 27 addback states", () => {
    const addbackCents = 200_000;
    const ownerCreditCents = 2_500_000;

    for (const code of ADDBACK_STATES) {
      const rule = PTET_RULES[code];
      const base = baseSingleDraft(code);
      const withoutPtet = calculateReturn(base);
      const withPtet = calculateReturn({
        ...base,
        ptetNotElectedConfirmed: false,
        k1s: [
          {
            id: "k1",
            entityName: "Parity Partners LP",
            entityType: "P",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state: code, entityPtetPaidCents: addbackCents, ownerCreditCents }],
          },
        ],
      });

      expect(withPtet.state.status, `${code} status`).toBe("calculated");
      expect(withPtet.state.taxableIncomeCents, `${code} taxable income increases`).toBeGreaterThan(withoutPtet.state.taxableIncomeCents);
      expect(withPtet.state.ptetAddbackCents, `${code} ptetAddbackCents`).toBe(addbackCents);
      expect(withPtet.state.lines.find((l) => l.line === "PTET-ADD")?.amountCents, `${code} PTET-ADD line`).toBe(addbackCents);

      const applied = withPtet.state.ptetCreditAppliedCents ?? 0;
      const refundable = withPtet.state.ptetCreditRefundableCents ?? 0;
      const carryforward = withPtet.state.ptetCreditCarryforwardCents ?? 0;
      const cfLine = withPtet.state.lines.find((l) => l.line === "PTET-CF");
      const hasCfWarn = withPtet.state.warnings.some((w) => w.code === "STATE_PTET_CREDIT_CARRYFORWARD");

      if (rule?.creditRefundability === "refundable") {
        expect(applied + refundable, `${code} refundable conservation`).toBe(ownerCreditCents);
        expect(refundable, `${code} excess refunded`).toBeGreaterThan(0);
        expect(carryforward, `${code} no carryforward`).toBe(0);
        expect(cfLine, `${code} no PTET-CF`).toBeUndefined();
        expect(hasCfWarn, `${code} no carryforward warning`).toBe(false);
      } else if (rule?.creditRefundability === "nonrefundable_carryforward") {
        expect(applied + carryforward, `${code} carryforward conservation`).toBe(ownerCreditCents);
        expect(refundable, `${code} no refundable`).toBe(0);
        expect(carryforward, `${code} excess carried forward`).toBeGreaterThan(0);
        expect(cfLine?.amountCents, `${code} PTET-CF amount`).toBe(carryforward);
        expect(hasCfWarn, `${code} carryforward warning`).toBe(true);
      } else {
        expect(code).toBe("HI");
        expect(applied, "HI applied capped at tax").toBeGreaterThan(0);
        expect(applied, "HI applied strictly less than excess credit").toBeLessThan(ownerCreditCents);
        expect(refundable, "HI no refundable").toBe(0);
        expect(carryforward, "HI no carryforward").toBe(0);
        expect(cfLine, "HI no PTET-CF").toBeUndefined();
        expect(hasCfWarn, "HI no carryforward warning").toBe(false);
      }
    }
  });

  it("applies pass-through income exclusion and zero owner credit across all 8 exclusion states", () => {
    const excludedCents = 3_000_000;

    for (const code of EXCLUSION_STATES) {
      const base = baseSingleDraft(code);
      const withoutPtet = calculateReturn(base);
      const withPtet = calculateReturn({
        ...base,
        ptetNotElectedConfirmed: false,
        k1s: [
          {
            id: "k1",
            entityName: "Exclusion LLC",
            entityType: "P",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [
              { state: code, entityPtetPaidCents: 200_000, ownerCreditCents: 500_000, excludedPassThroughIncomeCents: excludedCents },
            ],
          },
        ],
      });

      expect(withPtet.state.status, `${code} status`).toBe("calculated");
      expect(withPtet.state.taxableIncomeCents, `${code} taxable income reduced`).toBeLessThan(withoutPtet.state.taxableIncomeCents);
      expect(withPtet.state.totalTaxCents, `${code} total tax reduced`).toBeLessThan(withoutPtet.state.totalTaxCents);
      expect(withPtet.state.ptetExclusionCents, `${code} ptetExclusionCents`).toBe(excludedCents);
      expect(withPtet.state.lines.find((l) => l.line === "PTET-EXCL")?.amountCents, `${code} PTET-EXCL line`).toBe(excludedCents);
      expect(withPtet.state.ptetAddbackCents, `${code} no addback`).toBeUndefined();
      expect(withPtet.state.ptetCreditAppliedCents, `${code} no applied credit`).toBeUndefined();
      expect(withPtet.state.ptetCreditRefundableCents, `${code} no refundable credit`).toBeUndefined();
      expect(withPtet.state.ptetCreditCarryforwardCents, `${code} no carryforward`).toBeUndefined();
      expect(
        withPtet.state.lines.find((l) => l.line === "PTET-CR"),
        `${code} no PTET-CR`,
      ).toBeUndefined();
      expect(
        withPtet.state.lines.find((l) => l.line === "PTET-CF"),
        `${code} no PTET-CF`,
      ).toBeUndefined();
      expect(
        withPtet.state.lines.find((l) => l.line === "PTET-ADD"),
        `${code} no PTET-ADD`,
      ).toBeUndefined();
      expect(
        withPtet.state.warnings.some((w) => w.code === "STATE_PTET_CREDIT_CARRYFORWARD"),
        `${code} no CF warning`,
      ).toBe(false);
    }
  });

  it("handles AL, CT, and MA active PTET with no in-state addback and refundable credit", () => {
    for (const code of ["AL", "CT", "MA"] as const) {
      const base = baseSingleDraft(code);
      const withoutPtet = calculateReturn(base);
      const withPtet = calculateReturn({
        ...base,
        ptetNotElectedConfirmed: false,
        k1s: [
          {
            id: "k1",
            entityName: `${code} LP`,
            entityType: "P",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state: code, entityPtetPaidCents: 200_000, ownerCreditCents: 1_500_000 }],
          },
        ],
      });
      expect(withPtet.state.taxableIncomeCents, `${code} taxableIncomeCents`).toBe(withoutPtet.state.taxableIncomeCents);
      expect(withPtet.state.ptetAddbackCents, `${code} ptetAddbackCents`).toBeUndefined();
      expect(
        withPtet.state.lines.find((l) => l.line === "PTET-ADD"),
        `${code} no PTET-ADD`,
      ).toBeUndefined();
      expect((withPtet.state.ptetCreditAppliedCents ?? 0) + (withPtet.state.ptetCreditRefundableCents ?? 0), `${code} credit`).toBe(
        1_500_000,
      );
      expect(withPtet.state.ptetCreditRefundableCents ?? 0, `${code} refundable`).toBeGreaterThan(0);
    }
  });

  it("does not emit a synthetic PTET-ADD line when the state calculator did not apply an add-back", () => {
    const math = makeLineMath("cents");
    const synthetic: StateReturnResult = {
      code: "CO",
      name: "Colorado",
      formName: "DR 0104",
      status: "calculated",
      taxableIncomeCents: 10_000_000,
      totalTaxCents: 440_000,
      withholdingCents: 440_000,
      estimatedPaymentsCents: 0,
      refundCents: 0,
      amountOwedCents: 0,
      lines: [
        { line: "1", label: "Taxable income", amountCents: 10_000_000 },
        { line: "99", label: "CO amount owed", amountCents: 0 },
      ],
      warnings: [],
    };
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CO",
      k1s: [
        {
          id: "k1",
          entityName: "Synthetic LP",
          entityType: "P",
          nonpassiveIncomeCents: 0,
          ptetElections: [{ state: "CO", entityPtetPaidCents: 100_000, ownerCreditCents: 100_000 }],
        },
      ],
    });
    const settled = applyPtetCreditSettlement(synthetic, parsed, math);
    expect(settled.ptetAddbackCents).toBeUndefined();
    expect(settled.lines.find((l) => l.line === "PTET-ADD")).toBeUndefined();
    expect(settled.ptetCreditAppliedCents).toBe(100_000);
  });

  it("excludes CA Behavioral Health Services Tax (Line 62) and early-distribution tax (Line 63) from Form 3804-CR credit cap", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [
        {
          id: "w1",
          employer: "Big Tech",
          owner: "primary",
          state: "CA",
          box1WagesCents: 120_000_000,
          box2FedWithheldCents: 35_000_000,
          box17StateWithheldCents: 10_000_000,
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "Early IRA",
          owner: "primary",
          box1GrossDistributionCents: 2_000_000,
          box2aTaxableAmountCents: 2_000_000,
          box7DistributionCode: "1",
        },
      ],
      k1s: [
        {
          id: "k1",
          entityName: "CA Partners LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [{ state: "CA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 20_000_000 }],
        },
      ],
    });
    const line62 = res.state.lines.find((l) => l.line === "62")?.amountCents ?? 0;
    const line63 = res.state.lines.find((l) => l.line === "63")?.amountCents ?? 0;
    expect(line62).toBeGreaterThan(0);
    expect(line63).toBeGreaterThan(0);
    expect(res.state.totalTaxCents).toBe(line62 + line63);
    expect(res.state.ptetCreditCarryforwardCents ?? 0).toBeGreaterThan(0);
    expect(res.state.lines.find((l) => l.line === "PTET-CF")?.amountCents).toBe(res.state.ptetCreditCarryforwardCents);
  });

  it("posts NY Form IT-653 PTET credit (including NYC election) to Line 71 and Line 76 without reducing Line 62", () => {
    const makeNyDraft = (withStar: boolean, ownerCreditScale = 1): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      nyLocalResidency: { nycFullYearResident: true, yonkersFullYearResident: true },
      ...(withStar ? { nyStarCreditCents: 50_000 } : {}),
      stateUseTaxCents: { NY: 10_000 },
      w2s: [
        {
          id: "w1",
          employer: "Gotham Corp",
          owner: "primary",
          state: "NY",
          box1WagesCents: 15_000_000,
          box2FedWithheldCents: 3_000_000,
          box17StateWithheldCents: 900_000,
        },
      ],
      k1s: [
        {
          id: "k1",
          entityName: "NYC Advisory LP",
          entityType: "P",
          nonpassiveIncomeCents: 5_000_000,
          ptetElections: [
            { state: "NY", entityPtetPaidCents: 300_000, ownerCreditCents: 300_000 * ownerCreditScale },
            { state: "NYC", entityPtetPaidCents: 200_000, ownerCreditCents: 200_000 * ownerCreditScale },
          ],
        },
      ],
    });

    const zeroCreditBaseline = calculateReturn(makeNyDraft(false, 0));
    const zeroCreditLine76 = zeroCreditBaseline.state.lines.find((l) => l.line === "76")?.amountCents ?? 0;
    const noStar = calculateReturn(makeNyDraft(false));
    const noStarLine71 = noStar.state.lines.find((l) => l.line === "71");
    const noStarLine76 = noStar.state.lines.find((l) => l.line === "76")?.amountCents ?? 0;
    expect(noStar.state.ptetAddbackCents).toBe(500_000);
    expect(noStar.state.ptetCreditAppliedCents).toBeUndefined();
    expect(noStar.state.ptetCreditRefundableCents).toBe(500_000);
    expect(noStar.state.totalTaxCents).toBe(zeroCreditBaseline.state.totalTaxCents);
    expect(noStarLine71?.amountCents).toBe(500_000);
    expect(noStarLine76).toBe(zeroCreditLine76 + 500_000);

    const withStar = calculateReturn(makeNyDraft(true));
    const withStarLine71 = withStar.state.lines.find((l) => l.line === "71");
    const withStarLine76 = withStar.state.lines.find((l) => l.line === "76")?.amountCents ?? 0;
    expect(withStarLine71?.amountCents).toBe(550_000);
    expect(withStarLine76).toBe(noStarLine76 + 50_000);
    expect(withStar.state.totalTaxCents).toBe(noStar.state.totalTaxCents);
  });

  it("includes state-sourced PTET add-backs in nonresident sourced income bases for CA, NJ, and NY", () => {
    for (const nrState of ["CA", "NJ", "NY"] as const) {
      const makeDraft = (withPtet: boolean): TaxReturnInputDraft => ({
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        partYearStates: [{ state: nrState, residency: "nonresident", stateSourceIncomeCents: 5_000_000 }],
        w2s: [
          {
            id: "w1",
            employer: "Texas Corp",
            owner: "primary",
            state: "TX",
            box1WagesCents: 15_000_000,
            box2FedWithheldCents: 3_000_000,
            box17StateWithheldCents: 0,
          },
        ],
        k1s: [
          {
            id: "k1",
            entityName: `${nrState} LP`,
            entityType: "P",
            nonpassiveIncomeCents: 5_000_000,
            ...(withPtet ? { ptetElections: [{ state: nrState, entityPtetPaidCents: 500_000, ownerCreditCents: 500_000 }] } : {}),
          },
        ],
        ptetNotElectedConfirmed: !withPtet,
      });

      const withoutPtet = calculateReturn(makeDraft(false));
      const withPtet = calculateReturn(makeDraft(true));
      const nrWithout = withoutPtet.stateReturns?.find((r) => r.code === nrState);
      const nrWith = withPtet.stateReturns?.find((r) => r.code === nrState);
      expect(nrWithout?.status).toBe("calculated");
      expect(nrWith?.status).toBe("calculated");
      expect(nrWith?.ptetAddbackCents).toBe(500_000);
      expect(nrWith?.apportionedTaxBeforeCreditsCents ?? 0).toBeGreaterThan(nrWithout?.apportionedTaxBeforeCreditsCents ?? 0);
    }
  });
});
