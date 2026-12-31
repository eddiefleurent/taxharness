import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { AL_FORM40_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { MD_505_FIELDS } from "../../src/export/states/az-md-pynr-field-maps.js";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS } from "../../src/export/states/az-pynr-field-maps.js";
import { CO_DR0104_FIELDS } from "../../src/export/states/co-az-md-in-field-maps.js";
import { MO_MO1040_FIELDS } from "../../src/export/states/mo-field-map.js";
import { MT_FORM2_FIELDS, mtForm2FieldsForYear } from "../../src/export/states/mt-form2-field-map.js";
import { AL_40NR_FIELDS } from "../../src/export/states/pynr-al-la-ok-field-maps.js";
import { MS_80205_FIELDS } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { HI_N15_FIELDS, ID_43_FIELDS } from "../../src/export/states/pynr-hi-id-field-maps.js";
import { MT_FORM2_SCH2_FIELDS } from "../../src/export/states/pynr-mt-ne-field-maps.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "../../src/export/states/pynr-or-field-maps.js";
import { RI_1040NR_FIELDS } from "../../src/export/states/pynr-ri-field-map.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { ptetCreditTotalCentsOf, statePaymentsTotal, wholeDollarDigits } from "../../src/export/states/state-field-map-kit.js";
import { MA_FORM1_NRPY_FIELDS, NJ_1040NR_FIELDS } from "../../src/export/states/state-pynr-field-maps.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import { VA_760PY_FIELDS, VA_763_FIELDS } from "../../src/export/states/va-pynr-field-maps.js";
import type { FilingStatus, RoundingMode, StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/client.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

type FilingStateCode = Exclude<StateCode, "none">;

const ALL_REGISTRY_STATES: readonly FilingStateCode[] = [
  "AL",
  "AR",
  "AZ",
  "CA",
  "CO",
  "DC",
  "DE",
  "GA",
  "HI",
  "IA",
  "ID",
  "IL",
  "IN",
  "KS",
  "KY",
  "LA",
  "MA",
  "MD",
  "ME",
  "MI",
  "MN",
  "MO",
  "MS",
  "MT",
  "NC",
  "ND",
  "NE",
  "NJ",
  "NY",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "UT",
  "VA",
  "VT",
  "WI",
];

const PTET_TARGET_STATES: readonly FilingStateCode[] = [
  "AL",
  "AZ",
  "CO",
  "HI",
  "IA",
  "ID",
  "KS",
  "MA",
  "MD",
  "MO",
  "MS",
  "MT",
  "NE",
  "NJ",
  "OR",
  "RI",
  "UT",
  "VA",
];

const BUNDLED_WARNING_STATES: ReadonlySet<string> = new Set([
  "al_40nr",
  "az_140py",
  "az_140nr",
  "hi_n15",
  "id_43",
  "md_505",
  "nj_1040nr",
  "or_40p",
  "or_40n",
  "ri_1040nr",
  "va_760py",
  "va_763",
]);

function buildPyNrPtetDraft(opts: {
  state: FilingStateCode;
  residency: "part_year" | "nonresident";
  ptetCents: number;
  roundingMode?: RoundingMode;
  filingStatus?: FilingStatus;
  taxYear?: TaxYear;
  wagesCents?: number;
  ratio?: number;
  passthroughCents?: number;
}): TaxReturnInputDraft {
  const {
    state,
    residency,
    ptetCents,
    roundingMode = "wholeDollar",
    filingStatus = "single",
    taxYear = 2025,
    wagesCents = 15_000_000,
    ratio = 0.5,
    passthroughCents = 10_000_000,
  } = opts;
  const stateWages = Math.round(wagesCents * ratio);
  return {
    taxYear,
    filingStatus,
    roundingMode,
    state,
    w2s: [
      {
        id: `w2-${state.toLowerCase()}`,
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.15),
        state,
        box16StateWagesCents: stateWages,
        box17StateWithheldCents: 250_000,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 50_000 },
    partYearStates: [
      {
        state,
        residency,
        ...(residency === "part_year" ? { startDate: `${taxYear}-01-01`, endDate: `${taxYear}-06-30`, residentDays: 181 } : {}),
        apportionmentRatio: ratio,
        stateSourceIncomeCents: stateWages,
      },
    ],
    ...(ptetCents > 0
      ? {
          k1s: [
            {
              entityName: "Synthetic PTE LLC",
              entityType: "P" as const,
              nonpassiveIncomeCents: passthroughCents,
              ptetElections: [{ state, entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }],
            },
          ],
        }
      : { k1s: [{ entityName: "Synthetic PTE LLC", entityType: "P" as const, nonpassiveIncomeCents: passthroughCents }] }),
  };
}

function runAndReconcile(draft: TaxReturnInputDraft, state: FilingStateCode) {
  const result = calculateReturn(draft);
  const plans = planStatePdfExports(draft, result);
  const plan = plans.find((p) => p.code === state);
  if (!plan) throw new Error(`missing export plan for ${state}`);
  const mapped = plan.specs.map((spec) => {
    const values = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    reconcileStateReadback(spec, values, draft, plan.stateReturn, result, plan.residency);
    return { spec, values };
  });
  return { result, plan, mapped };
}

function expectReconcileThrows(fn: () => void, label: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught, `expected ExportReconciliationError for ${label}`).toBeInstanceOf(ExportReconciliationError);
}

describe("PY/NR PTET export kit and strict reconciliation", () => {
  it("reconciles all 38 registry states in part_year and nonresident modes across wholeDollar and cents with partial and excess PTET", () => {
    const residencies: readonly ("part_year" | "nonresident")[] = ["part_year", "nonresident"];
    const roundings: readonly RoundingMode[] = ["wholeDollar", "cents"];
    const ptetAmounts = [0, 200_000, 2_000_000] as const;

    for (const state of ALL_REGISTRY_STATES) {
      for (const residency of residencies) {
        for (const roundingMode of roundings) {
          for (const ptetCents of ptetAmounts) {
            const draft = buildPyNrPtetDraft({ state, residency, ptetCents, roundingMode });
            const { mapped } = runAndReconcile(draft, state);
            expect(mapped.length).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("preserves differential PTET tax/payment balance and advisory warnings across all 18 target states", () => {
    const residencies: readonly ("part_year" | "nonresident")[] = ["part_year", "nonresident"];
    for (const state of PTET_TARGET_STATES) {
      for (const residency of residencies) {
        const zeroDraft = buildPyNrPtetDraft({ state, residency, ptetCents: 0 });
        const ptetDraft = buildPyNrPtetDraft({ state, residency, ptetCents: 200_000 });
        const zeroRun = runAndReconcile(zeroDraft, state);
        const ptetRun = runAndReconcile(ptetDraft, state);

        const s0 = zeroRun.plan.stateReturn;
        const s1 = ptetRun.plan.stateReturn;
        expect(ptetCreditTotalCentsOf(s1)).toBe(200_000);
        const net0 = s0.refundCents - s0.amountOwedCents;
        const net1 = s1.refundCents - s1.amountOwedCents;
        expect(net1 - net0, `${state}:${residency} gain exceeds the PTET credit`).toBeLessThanOrEqual(200_000);
        expect(net1 - net0, `${state}:${residency} addback tax exceeds 10% of the PTET credit`).toBeGreaterThanOrEqual(180_000);

        for (const { spec, values } of ptetRun.mapped) {
          if (BUNDLED_WARNING_STATES.has(spec.key)) {
            expect(
              values.warnings.some((w) => w.includes("PTET")),
              `expected PTET warning on ${spec.key}`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it("maps MT Form 2 PY/NR Lines 8, 10, 11, and 21 to pre-PTET tax and payments for both 2025 and 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const F = mtForm2FieldsForYear(taxYear);
      for (const residency of ["part_year", "nonresident"] as const) {
        const opts = { state: "MT", residency, taxYear } as const;
        const ptet = runAndReconcile(buildPyNrPtetDraft({ ...opts, ptetCents: 200_000 }), "MT");
        const addedBack = runAndReconcile(buildPyNrPtetDraft({ ...opts, ptetCents: 0, passthroughCents: 10_200_000 }), "MT");
        const text = ptet.mapped.find((m) => m.spec.key === "mt_form2")?.values.text;
        const oracle = addedBack.mapped.find((m) => m.spec.key === "mt_form2")?.values.text;
        if (!text || !oracle) throw new Error("missing mt_form2 spec");
        const tax = oracle[F.taxAfterCredits];
        expect(Number(tax)).toBeGreaterThan(0);
        expect(text[F.taxBeforeCredits]).toBe(tax);
        expect(text[F.taxAfterCredits]).toBe(tax);
        expect(text[MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25]).toBe(tax);
        expect(text[F.totalPayments]).toBe("5000");
      }
    }
  });

  it("counts Montana part-year prorated EITC in Form 2 payments when it exceeds tax, with and without Schedule II", () => {
    for (const [taxYear, percent] of [
      [2025, 10],
      [2026, 20],
    ] as const) {
      for (const stateSourceLongTermCapitalGainCents of [undefined, 0]) {
        const draft = buildPyNrPtetDraft({
          state: "MT",
          residency: "part_year",
          taxYear,
          ptetCents: 0,
          passthroughCents: 0,
          wagesCents: 800_000,
          roundingMode: "cents",
        });
        const entry = draft.partYearStates?.[0];
        const { result, mapped } = runAndReconcile(
          {
            ...draft,
            k1s: [],
            earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
            ...(entry && stateSourceLongTermCapitalGainCents !== undefined
              ? { partYearStates: [{ ...entry, stateSourceLongTermCapitalGainCents }] }
              : {}),
          },
          "MT",
        );
        const F = mtForm2FieldsForYear(taxYear);
        const text = mapped.find((m) => m.spec.key === "mt_form2")?.values.text;
        if (!text) throw new Error("missing mt_form2 spec");
        const eitcDollars = ((result.federal.earnedIncomeCreditCents ?? 0) * percent) / 100 / 2 / 100;
        expect(eitcDollars).toBeGreaterThan(1);
        expect(Number(text[F.taxAfterCredits])).toBe(0);
        expect(Math.abs(Number(text[F.earnedIncomeCredit]) - eitcDollars)).toBeLessThanOrEqual(1);
        expect(Math.abs(Number(text[F.totalPayments]) - (3000 + eitcDollars))).toBeLessThanOrEqual(1);
        expect(text[F.refund]).toBe(text[F.totalPayments]);
      }
    }
  });

  it("quotes the printed pre-PTET Line 18 tax in the Alabama part-year Schedule CR warning", () => {
    const draft = buildPyNrPtetDraft({ state: "AL", residency: "part_year", ptetCents: 200_000 });
    const { mapped } = runAndReconcile(
      {
        ...draft,
        partYearStates: [
          ...(draft.partYearStates ?? []),
          {
            state: "GA",
            residency: "nonresident",
            stateSourceIncomeCents: 3_000_000,
            doubleTaxedIncomeCents: 3_000_000,
            actualOtherStateTaxPaidCents: 100_000,
          },
        ],
      },
      "AL",
    );
    const values = mapped.find((m) => m.spec.key === "al_40")?.values;
    const warning = values?.warnings.find((w) => w.startsWith("AL_SCHEDULE_CR_OC_REQUIRED:"));
    const printed = values?.text[AL_FORM40_FIELDS.netTaxDue];
    expect(Number(printed)).toBeGreaterThan(0);
    expect(warning).toContain(`to Line 18 net tax ($${printed})`);
  });

  it("throws ExportReconciliationError when PTET is omitted from any of the 14 separate PY/NR mappers", () => {
    const cases: ReadonlyArray<{
      state: FilingStateCode;
      residency: "part_year" | "nonresident";
      specKey: string;
      tamper: (text: Record<string, string>, s: StateReturnResult) => void;
    }> = [
      {
        state: "AL",
        residency: "nonresident",
        specKey: "al_40nr",
        tamper: (text, s) => {
          text[AL_40NR_FIELDS.netTaxDue20] = wholeDollarDigits(s.totalTaxCents);
          text[AL_40NR_FIELDS.adjustedTotalPayments28] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "AZ",
        residency: "part_year",
        specKey: "az_140py",
        tamper: (text) => {
          text[AZ_140PY_FIELDS.dependentCredit59] = "0";
        },
      },
      {
        state: "AZ",
        residency: "nonresident",
        specKey: "az_140nr",
        tamper: (text) => {
          text[AZ_140NR_FIELDS.dependentCredit59] = "0";
        },
      },
      {
        state: "CO",
        residency: "part_year",
        specKey: "co_dr0104",
        tamper: (text, s) => {
          text[CO_DR0104_FIELDS.netTaxAndRepayment] = wholeDollarDigits(s.totalTaxCents);
          text[CO_DR0104_FIELDS.totalPayments] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "HI",
        residency: "nonresident",
        specKey: "hi_n15",
        tamper: (text) => {
          text[HI_N15_FIELDS.nonrefundableCredits52] = "0";
        },
      },
      {
        state: "ID",
        residency: "nonresident",
        specKey: "id_43",
        tamper: (text, s) => {
          text[ID_43_FIELDS.totalPayments70] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "MA",
        residency: "nonresident",
        specKey: "ma_form1_nrpy",
        tamper: (text, s) => {
          text[MA_FORM1_NRPY_FIELDS.totalTaxLine41] = wholeDollarDigits(s.totalTaxCents);
          text[MA_FORM1_NRPY_FIELDS.totalPayments] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "MD",
        residency: "nonresident",
        specKey: "md_505",
        tamper: (text, s) => {
          text[MD_505_FIELDS.totalTaxContributions43] = wholeDollarDigits(s.totalTaxCents);
          text[MD_505_FIELDS.totalPaymentsDollars49] = wholeDollarDigits(statePaymentsTotal(s));
          text[MD_505_FIELDS.totalPaymentsCents49] = "00";
        },
      },
      {
        state: "MO",
        residency: "part_year",
        specKey: "mo_1040",
        tamper: (text, s) => {
          text[MO_MO1040_FIELDS.totalTax] = wholeDollarDigits(s.totalTaxCents);
          text[MO_MO1040_FIELDS.miscCredits] = "0";
        },
      },
      {
        state: "MS",
        residency: "nonresident",
        specKey: "ms_80205",
        tamper: (text, s) => {
          text[MS_80205_FIELDS.totalTaxDue25] = wholeDollarDigits(s.totalTaxCents);
          text[MS_80205_FIELDS.totalPayments30] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "MT",
        residency: "nonresident",
        specKey: "mt_form2",
        tamper: (text, s) => {
          text[MT_FORM2_FIELDS.taxAfterCredits] = wholeDollarDigits(s.totalTaxCents);
          text[MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25] = wholeDollarDigits(s.totalTaxCents);
        },
      },
      {
        state: "NJ",
        residency: "nonresident",
        specKey: "nj_1040nr",
        tamper: (text, s) => {
          text[NJ_1040NR_FIELDS.totalTaxDueDollars] = wholeDollarDigits(s.totalTaxCents);
          text[NJ_1040NR_FIELDS.totalPaymentsDollars] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "OR",
        residency: "part_year",
        specKey: "or_40p",
        tamper: (text, s) => {
          text[OR_40P_FIELDS.taxAfterCredits] = wholeDollarDigits(s.totalTaxCents);
          text[OR_40P_FIELDS.totalPayments] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "OR",
        residency: "nonresident",
        specKey: "or_40n",
        tamper: (text, s) => {
          text[OR_40N_FIELDS.taxAfterCredits] = wholeDollarDigits(s.totalTaxCents);
          text[OR_40N_FIELDS.totalPayments] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "RI",
        residency: "nonresident",
        specKey: "ri_1040nr",
        tamper: (text) => {
          text[RI_1040NR_FIELDS.otherPayments17e] = "0";
        },
      },
      {
        state: "VA",
        residency: "part_year",
        specKey: "va_760py",
        tamper: (text, s) => {
          text[VA_760PY_FIELDS.totalPayments] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
      {
        state: "VA",
        residency: "nonresident",
        specKey: "va_763",
        tamper: (text, s) => {
          text[VA_763_FIELDS.totalPayments] = wholeDollarDigits(statePaymentsTotal(s));
        },
      },
    ];

    for (const c of cases) {
      const draft = buildPyNrPtetDraft({ state: c.state, residency: c.residency, ptetCents: 200_000 });
      const { result, plan, mapped } = runAndReconcile(draft, c.state);
      const entry = mapped.find((m) => m.spec.key === c.specKey);
      if (!entry) throw new Error(`missing spec ${c.specKey}`);
      const tampered = { ...entry.values, text: { ...entry.values.text } };
      c.tamper(tampered.text, plan.stateReturn);
      expectReconcileThrows(
        () => reconcileStateReadback(entry.spec, tampered, draft, plan.stateReturn, result, plan.residency),
        `${c.state}:${c.residency}:${c.specKey}`,
      );
    }
  });

  it("holds under randomized PY/NR PTET inputs across target states, filing statuses, ratios, and rounding modes", () => {
    const statuses: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
    const residencies: readonly ("part_year" | "nonresident")[] = ["part_year", "nonresident"];
    const roundings: readonly RoundingMode[] = ["wholeDollar", "cents"];

    runProperty({
      name: "pynr-ptet-random",
      baseSeed: 20250917,
      runs: 80,
      generate: (rng: SeededRng) => {
        const state = rng.pick(PTET_TARGET_STATES);
        const filingStatus = rng.pick(statuses);
        const residency = rng.pick(residencies);
        const roundingMode = rng.pick(roundings);
        const wagesCents = rng.int(40_000, 250_000) * 100;
        const ratio = rng.int(20, 80) / 100;
        const ptetCents = rng.int(0, 15_000) * 100;
        return { state, draft: buildPyNrPtetDraft({ state, residency, ptetCents, roundingMode, filingStatus, wagesCents, ratio }) };
      },
      check: ({ state, draft }) => {
        runAndReconcile(draft, state);
      },
    });
  });
});
