import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "../../src/export/states/pynr-or-field-maps.js";
import { CO_DR0104PN_FIELDS } from "../../src/export/states/pynr-pa-co-or-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { apportionmentRatioOf } from "../../src/export/states/state-field-map-kit.js";
import { d } from "../../src/tax/core/index.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type Residency = "part_year" | "nonresident";

function buildDraft(opts: {
  state: "CO" | "OR";
  residency: Residency;
  taxYear?: TaxYear;
  roundingMode?: RoundingMode;
  wagesCents: number;
  ratio?: number;
  stateSourceIncomeCents?: number;
  ptetCents?: number;
  muniCents?: number;
  treasuryCents?: number;
  ssBenefitsCents?: number;
  qsbsGainCents?: number;
  capitalLossCents?: number;
}): TaxReturnInputDraft {
  const {
    state,
    residency,
    taxYear = 2025,
    roundingMode = "wholeDollar",
    wagesCents,
    ratio = 0.5,
    stateSourceIncomeCents,
    ptetCents = 0,
    muniCents = 0,
    treasuryCents = 0,
    ssBenefitsCents = 0,
    qsbsGainCents = 0,
    capitalLossCents = 0,
  } = opts;
  const form1099Ints = [
    ...(muniCents > 0
      ? [
          {
            id: "muni-1",
            payer: "Out-of-State Muni Fund",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: muniCents,
            bondIssuerState: "NY" as const,
          },
        ]
      : []),
    ...(treasuryCents > 0
      ? [{ id: "treasury-1", payer: "U.S. Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }]
      : []),
  ];
  return TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state,
    roundingMode,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.15),
        state,
        box16StateWagesCents: Math.round(wagesCents * Math.min(1, ratio)),
        box17StateWithheldCents: 200_000,
      },
    ],
    partYearStates: [
      {
        state,
        residency,
        ...(residency === "part_year" ? { startDate: `${taxYear}-01-01`, endDate: `${taxYear}-06-30`, residentDays: 181 } : {}),
        ...(stateSourceIncomeCents !== undefined ? { stateSourceIncomeCents } : { apportionmentRatio: ratio }),
      },
    ],
    ...(ptetCents > 0
      ? {
          k1s: [
            {
              entityName: "Synthetic PTE LLC",
              entityType: "P" as const,
              nonpassiveIncomeCents: 0,
              ptetElections: [{ state, entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }],
            },
          ],
        }
      : {}),
    ...(form1099Ints.length > 0 ? { form1099Ints } : {}),
    ...(ssBenefitsCents > 0 ? { ssa1099s: [{ id: "ssa-1", recipient: "primary" as const, box5NetBenefitsCents: ssBenefitsCents }] } : {}),
    ...(qsbsGainCents > 0 || capitalLossCents > 0
      ? {
          capitalLots: [
            ...(qsbsGainCents > 0
              ? [
                  {
                    id: "qsbs-1",
                    source: "1099-b" as const,
                    broker: "Example Broker",
                    owner: "primary" as const,
                    description: "QualCo Founder Shares",
                    term: "long" as const,
                    dateAcquired: "2018-03-01",
                    dateSold: `${taxYear}-06-15`,
                    proceedsCents: d(2_000) + qsbsGainCents,
                    costBasisCents: d(2_000),
                    isQsbs: true,
                    qsbsIssuer: "QualCo",
                    qsbsAcquiredDate: "2018-03-01",
                  },
                ]
              : []),
            ...(capitalLossCents > 0
              ? [
                  {
                    id: "loss-1",
                    source: "1099-b" as const,
                    broker: "Example Broker",
                    owner: "primary" as const,
                    description: "Capital Loss Position",
                    term: "long" as const,
                    dateAcquired: "2020-01-10",
                    dateSold: `${taxYear}-06-15`,
                    proceedsCents: d(1_000),
                    costBasisCents: d(1_000) + capitalLossCents,
                  },
                ]
              : []),
          ],
        }
      : {}),
  });
}

function mapAndReconcile(draft: TaxReturnInputDraft, state: "CO" | "OR", targetKey: "co_dr0104pn" | "or_40p" | "or_40n") {
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === state);
  if (!plan) throw new Error(`missing plan for ${state}`);
  const spec = plan.specs.find((item) => item.key === targetKey);
  if (!spec) throw new Error(`missing spec ${targetKey}`);
  const values = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
  reconcileStateReadback(spec, values, draft, plan.stateReturn, result, plan.residency);
  return { result, plan, spec, values };
}

function expectNonNegativeNumericFields(text: Record<string, string>, label: string): void {
  for (const [field, value] of Object.entries(text)) {
    if (/^-?\d+$/.test(value)) expect(Number(value), `${label}:${field}`).toBeGreaterThanOrEqual(0);
  }
}

function expectCoColumnIdentities(text: Record<string, string>): void {
  const F = CO_DR0104PN_FIELDS;
  expect(Math.abs(Number(text[F.agiFederal]) + Number(text[F.additionsFederal]) - Number(text[F.totalFederal28]))).toBeLessThanOrEqual(1);
  expect(
    Math.abs(Math.max(0, Number(text[F.totalFederal28]) - Number(text[F.subtractionsFederal])) - Number(text[F.modifiedFederal])),
  ).toBeLessThanOrEqual(1);
  expect(Math.abs(Number(text[F.agiColorado]) + Number(text[F.additionsColorado]) - Number(text[F.totalColorado29]))).toBeLessThanOrEqual(
    1,
  );
  expect(
    Math.abs(Math.max(0, Number(text[F.totalColorado29]) - Number(text[F.subtractionsColorado])) - Number(text[F.modifiedColorado])),
  ).toBeLessThanOrEqual(1);
}

function expectOrColumnIdentities(text: Record<string, string>, F: typeof OR_40P_FIELDS | typeof OR_40N_FIELDS): void {
  expect(
    Math.abs(
      Number(text[F.incomeAfterAdjustmentsFederal]) + Number(text[F.additionsFederal]) - Number(text[F.incomeAfterAdditionsFederal]),
    ),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      Math.max(
        0,
        Number(text[F.incomeAfterAdditionsFederal]) - Number(text[F.socialSecuritySubtraction]) - Number(text[F.subtractionsFederal]),
      ) - Number(text[F.incomeAfterSubtractionsFederal]),
    ),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(Number(text[F.incomeAfterAdjustmentsOregon]) + Number(text[F.additionsOregon]) - Number(text[F.incomeAfterAdditionsOregon])),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      Math.max(0, Number(text[F.incomeAfterAdditionsOregon]) - Number(text[F.subtractionsOregon])) -
        Number(text[F.incomeAfterSubtractionsOregon]),
    ),
  ).toBeLessThanOrEqual(1);
}

function expectTamperThrows(
  draft: TaxReturnInputDraft,
  state: "CO" | "OR",
  targetKey: "co_dr0104pn" | "or_40p" | "or_40n",
  field: string,
  mutatedValue: string,
): void {
  const { plan, spec, values } = mapAndReconcile(draft, state, targetKey);
  const tampered = { ...values, text: { ...values.text, [field]: mutatedValue } };
  let caught: unknown;
  try {
    reconcileStateReadback(spec, tampered, draft, plan.stateReturn, calculateReturn(draft), plan.residency);
  } catch (err) {
    caught = err;
  }
  expect(caught, `expected ExportReconciliationError for ${targetKey}:${field}`).toBeInstanceOf(ExportReconciliationError);
}

describe("CO DR 0104PN and OR-40-P/N explicit additions and column reconciliation", () => {
  it("reconciles the TY2025 $2,000 PTET addback scenario on CO DR 0104PN, OR-40-P, and OR-40-N", () => {
    const coDraft = buildDraft({ state: "CO", residency: "part_year", wagesCents: d(120_000), ptetCents: d(2_000), ratio: 0.5 });
    const co = mapAndReconcile(coDraft, "CO", "co_dr0104pn");
    expect(co.values.text[CO_DR0104PN_FIELDS.agiFederal]).toBe("120000");
    expect(co.values.text[CO_DR0104PN_FIELDS.additionsFederal]).toBe("2000");
    expect(co.values.text[CO_DR0104PN_FIELDS.totalFederal28]).toBe("122000");
    expect(co.values.text[CO_DR0104PN_FIELDS.subtractionsFederal]).toBe("0");
    expect(co.values.text[CO_DR0104PN_FIELDS.modifiedFederal]).toBe("122000");
    expect(co.values.text[CO_DR0104PN_FIELDS.agiColorado]).toBe("60000");
    expect(co.values.text[CO_DR0104PN_FIELDS.additionsColorado]).toBe("1000");
    expect(co.values.text[CO_DR0104PN_FIELDS.totalColorado29]).toBe("61000");
    expect(co.values.text[CO_DR0104PN_FIELDS.subtractionsColorado]).toBe("0");
    expect(co.values.text[CO_DR0104PN_FIELDS.modifiedColorado]).toBe("61000");
    expect(co.values.warnings.some((w) => w.includes("CO_DR0104PN_ADDITIONS_PRORATED"))).toBe(true);
    expectCoColumnIdentities(co.values.text);

    for (const [residency, key, F, warnCode] of [
      ["part_year", "or_40p", OR_40P_FIELDS, "OR_40P_ADDITIONS_PRORATED"],
      ["nonresident", "or_40n", OR_40N_FIELDS, "OR_40N_ADDITIONS_PRORATED"],
    ] as const) {
      const orDraft = buildDraft({ state: "OR", residency, wagesCents: d(120_000), ptetCents: d(2_000), ratio: 0.5 });
      const or = mapAndReconcile(orDraft, "OR", key);
      expect(or.values.text[F.incomeAfterAdjustmentsFederal]).toBe("120000");
      expect(or.values.text[F.additionsFederal]).toBe("2000");
      expect(or.values.text[F.incomeAfterAdditionsFederal]).toBe("122000");
      expect(or.values.text[F.socialSecuritySubtraction]).toBe("0");
      expect(or.values.text[F.subtractionsFederal]).toBe("0");
      expect(or.values.text[F.incomeAfterSubtractionsFederal]).toBe("122000");
      expect(or.values.text[F.incomeAfterAdjustmentsOregon]).toBe("60000");
      expect(or.values.text[F.additionsOregon]).toBe("1000");
      expect(or.values.text[F.incomeAfterAdditionsOregon]).toBe("61000");
      expect(or.values.text[F.subtractionsOregon]).toBe("0");
      expect(or.values.text[F.incomeAfterSubtractionsOregon]).toBe("61000");
      expect(or.values.warnings.some((w) => w.includes(warnCode))).toBe(true);
      expectOrColumnIdentities(or.values.text, F);
    }
  });

  it("displays gross additions and gross subtractions separately without silent netting", () => {
    const coDraft = buildDraft({
      state: "CO",
      residency: "part_year",
      wagesCents: d(100_000),
      ptetCents: d(2_000),
      muniCents: d(1_500),
      treasuryCents: d(4_000),
      ratio: 0.5,
    });
    const co = mapAndReconcile(coDraft, "CO", "co_dr0104pn");
    expect(co.values.text[CO_DR0104PN_FIELDS.additionsFederal]).toBe("3500");
    expect(co.values.text[CO_DR0104PN_FIELDS.subtractionsFederal]).toBe("4000");
    expect(co.values.text[CO_DR0104PN_FIELDS.totalFederal28]).toBe("107500");
    expect(co.values.text[CO_DR0104PN_FIELDS.modifiedFederal]).toBe("103500");
    expectCoColumnIdentities(co.values.text);

    for (const [residency, key, F] of [
      ["part_year", "or_40p", OR_40P_FIELDS],
      ["nonresident", "or_40n", OR_40N_FIELDS],
    ] as const) {
      const orDraft = buildDraft({
        state: "OR",
        residency,
        wagesCents: d(100_000),
        ptetCents: d(2_000),
        muniCents: d(1_500),
        treasuryCents: d(4_000),
        ssBenefitsCents: d(10_000),
        ratio: 0.5,
      });
      const or = mapAndReconcile(orDraft, "OR", key);
      expect(or.values.text[F.additionsFederal]).toBe("3500");
      expect(Number(or.values.text[F.socialSecuritySubtraction])).toBeGreaterThan(0);
      expect(or.values.text[F.subtractionsFederal]).toBe("4000");
      expect(Number(or.values.text[F.additionsOregon])).toBe(1750);
      expect(Number(or.values.text[F.subtractionsOregon])).toBeGreaterThan(2000);
      expectOrColumnIdentities(or.values.text, F);
    }
  });

  it("emits 2026 OR QSBS excluded gain additions on OR-40-P and OR-40-N", () => {
    for (const [residency, key, F] of [
      ["part_year", "or_40p", OR_40P_FIELDS],
      ["nonresident", "or_40n", OR_40N_FIELDS],
    ] as const) {
      const draft = buildDraft({ state: "OR", residency, taxYear: 2026, wagesCents: d(90_000), qsbsGainCents: d(15_000), ratio: 0.4 });
      const or = mapAndReconcile(draft, "OR", key);
      expect(or.values.text[F.additionsFederal]).toBe("15000");
      expect(or.values.text[F.additionsOregon]).toBe("6000");
      expect(or.values.text[F.incomeAfterAdditionsFederal]).toBe("105000");
      expect(or.values.text[F.incomeAfterSubtractionsFederal]).toBe("105000");
      expectOrColumnIdentities(or.values.text, F);
    }
  });

  it("handles zero-floor clamping and CO apportionment ratios above 1.0 without negative fields", () => {
    const coClampedDraft = buildDraft({
      state: "CO",
      residency: "part_year",
      wagesCents: d(1_000),
      muniCents: d(1_000),
      treasuryCents: d(5_000),
      capitalLossCents: d(3_000),
      ratio: 0.5,
    });
    const coClamped = mapAndReconcile(coClampedDraft, "CO", "co_dr0104pn");
    expect(Number(coClamped.values.text[CO_DR0104PN_FIELDS.additionsFederal])).toBe(1000);
    expect(Number(coClamped.values.text[CO_DR0104PN_FIELDS.subtractionsFederal])).toBe(5000);
    expect(coClamped.values.text[CO_DR0104PN_FIELDS.modifiedFederal]).toBe("0");
    expect(coClamped.values.text[CO_DR0104PN_FIELDS.modifiedColorado]).toBe("0");
    expectNonNegativeNumericFields(coClamped.values.text, "co_clamped");
    expectCoColumnIdentities(coClamped.values.text);

    const coAboveOneDraft = buildDraft({
      state: "CO",
      residency: "nonresident",
      wagesCents: d(100_000),
      ptetCents: d(2_000),
      treasuryCents: d(3_000),
      stateSourceIncomeCents: d(140_000),
    });
    const coAboveOne = mapAndReconcile(coAboveOneDraft, "CO", "co_dr0104pn");
    expect(apportionmentRatioOf(coAboveOne.plan.stateReturn, coAboveOne.plan.residency)).toBeGreaterThan(1);
    expect(Number(coAboveOne.values.text[CO_DR0104PN_FIELDS.modifiedColorado])).toBe(142_000);
    expectNonNegativeNumericFields(coAboveOne.values.text, "co_above_one");
    expectCoColumnIdentities(coAboveOne.values.text);

    for (const [residency, key, F] of [
      ["part_year", "or_40p", OR_40P_FIELDS],
      ["nonresident", "or_40n", OR_40N_FIELDS],
    ] as const) {
      const orClampedDraft = buildDraft({
        state: "OR",
        residency,
        wagesCents: d(1_000),
        muniCents: d(1_000),
        treasuryCents: d(5_000),
        capitalLossCents: d(3_000),
        ratio: 0.5,
      });
      const orClamped = mapAndReconcile(orClampedDraft, "OR", key);
      expect(orClamped.values.text[F.additionsFederal]).toBe("1000");
      expect(orClamped.values.text[F.subtractionsFederal]).toBe("5000");
      expect(orClamped.values.text[F.incomeAfterSubtractionsFederal]).toBe("0");
      expect(orClamped.values.text[F.incomeAfterSubtractionsOregon]).toBe("0");
      expectNonNegativeNumericFields(orClamped.values.text, key);
      expectOrColumnIdentities(orClamped.values.text, F);
    }
  });

  it("throws ExportReconciliationError when CO DR 0104PN, OR-40-P, or OR-40-N income/addition/subtraction fields are tampered", () => {
    const coDraft = buildDraft({
      state: "CO",
      residency: "part_year",
      wagesCents: d(120_000),
      ptetCents: d(2_000),
      treasuryCents: d(3_000),
      ratio: 0.5,
    });
    expectTamperThrows(coDraft, "CO", "co_dr0104pn", CO_DR0104PN_FIELDS.additionsFederal, "0");
    expectTamperThrows(coDraft, "CO", "co_dr0104pn", CO_DR0104PN_FIELDS.additionsColorado, "0");
    expectTamperThrows(coDraft, "CO", "co_dr0104pn", CO_DR0104PN_FIELDS.totalFederal28, "120000");
    expectTamperThrows(coDraft, "CO", "co_dr0104pn", CO_DR0104PN_FIELDS.subtractionsFederal, "0");

    for (const [residency, key, F] of [
      ["part_year", "or_40p", OR_40P_FIELDS],
      ["nonresident", "or_40n", OR_40N_FIELDS],
    ] as const) {
      const orDraft = buildDraft({
        state: "OR",
        residency,
        wagesCents: d(120_000),
        ptetCents: d(2_000),
        treasuryCents: d(3_000),
        ratio: 0.5,
      });
      expectTamperThrows(orDraft, "OR", key, F.additionsFederal, "0");
      expectTamperThrows(orDraft, "OR", key, F.additionsOregon, "0");
      expectTamperThrows(orDraft, "OR", key, F.incomeAfterAdditionsFederal, "120000");
      expectTamperThrows(orDraft, "OR", key, F.subtractionsFederal, "0");
    }
  });

  it("property: CO DR 0104PN, OR-40-P, and OR-40-N satisfy column identities and strict reconciliation across randomized inputs", () => {
    runProperty({
      name: "CO and OR PY/NR column identities and strict reconciliation",
      runs: 60,
      baseSeed: 0xc0_04_2025,
      generate: (rng) => ({
        state: rng.pick(["CO", "OR"] as const),
        residency: rng.pick(["part_year", "nonresident"] as const),
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(["wholeDollar", "cents"] as const),
        wagesCents: rng.int(100_000, 20_000_000),
        ratio: rng.int(5, 100) / 100,
        ptetCents: rng.pick([0, rng.int(50_000, 500_000)]),
        muniCents: rng.pick([0, rng.int(10_000, 300_000)]),
        treasuryCents: rng.pick([0, rng.int(10_000, 400_000)]),
        ssBenefitsCents: rng.pick([0, rng.int(50_000, 2_000_000)]),
        qsbsGainCents: rng.pick([0, rng.int(50_000, 500_000)]),
      }),
      check: (sample) => {
        const draft = buildDraft({ ...sample, qsbsGainCents: sample.state === "OR" && sample.taxYear === 2026 ? sample.qsbsGainCents : 0 });
        const targetKey = sample.state === "CO" ? "co_dr0104pn" : sample.residency === "part_year" ? "or_40p" : "or_40n";
        const { values } = mapAndReconcile(draft, sample.state, targetKey);
        expectNonNegativeNumericFields(values.text, targetKey);
        if (sample.state === "CO") {
          expectCoColumnIdentities(values.text);
        } else {
          expectOrColumnIdentities(values.text, targetKey === "or_40p" ? OR_40P_FIELDS : OR_40N_FIELDS);
        }
      },
    });
  });

  it("property: CO DR 0104PN Lines 27 and 31 prorate above 100% and reconcile", () => {
    const F = CO_DR0104PN_FIELDS;
    const halfUp = (num: bigint, den: bigint): bigint => (2n * num + den) / (2n * den);
    runProperty({
      name: "CO DR 0104PN uncapped additions and subtractions proration",
      runs: 40,
      baseSeed: 0xc0_14_2025,
      generate: (rng) => {
        const wages = rng.int(50_000, 150_000);
        return {
          wages,
          source: wages + rng.int(20_000, 200_000),
          ptet: rng.int(1_000, 5_000),
          treasury: rng.int(1_000, 5_000),
          taxYear: rng.pick([2025, 2026] as const),
        };
      },
      check: ({ wages, source, ptet, treasury, taxYear }) => {
        const draft = buildDraft({
          state: "CO",
          residency: "nonresident",
          taxYear,
          wagesCents: d(wages),
          ptetCents: d(ptet),
          treasuryCents: d(treasury),
          stateSourceIncomeCents: d(source),
        });
        const { values } = mapAndReconcile(draft, "CO", "co_dr0104pn");
        const millionths = halfUp(BigInt(source + ptet) * 1_000_000n, BigInt(wages + ptet));
        const proratedCents = (dollars: number): bigint => halfUp(BigInt(dollars) * 100n * millionths, 1_000_000n);
        const additionsCents = proratedCents(ptet);
        const subtractionsCents = proratedCents(treasury);
        const totalCents = BigInt(source + ptet) * 100n + subtractionsCents;
        expect(values.text[F.additionsColorado]).toBe(String(halfUp(additionsCents, 100n)));
        expect(values.text[F.subtractionsColorado]).toBe(String(halfUp(subtractionsCents, 100n)));
        expect(values.text[F.totalColorado29]).toBe(String(halfUp(totalCents, 100n)));
        expect(values.text[F.agiColorado]).toBe(String(halfUp(totalCents - additionsCents, 100n)));
        expect(values.text[F.modifiedColorado]).toBe(String(source + ptet));
        expectCoColumnIdentities(values.text);
        expectTamperThrows(draft, "CO", "co_dr0104pn", F.additionsColorado, String(ptet));
        expectTamperThrows(draft, "CO", "co_dr0104pn", F.subtractionsColorado, String(treasury));
      },
    });
  });
});
