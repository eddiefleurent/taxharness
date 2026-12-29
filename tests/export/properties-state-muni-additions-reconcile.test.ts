import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { AZ_140_FIELDS } from "../../src/export/states/co-az-md-in-field-maps.js";
import { ID_40_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import { IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "../../src/export/states/ks-k40-fields.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "../../src/export/states/la-ky-or-field-maps.js";
import { ME_1040ME_FIELDS } from "../../src/export/states/me-mo-field-maps.js";
import { MO_MO1040_FIELDS } from "../../src/export/states/mo-field-map.js";
import { MS_80105_FIELDS } from "../../src/export/states/ms-field-map.js";
import { MT_FORM2_FIELDS } from "../../src/export/states/mt-form2-field-map.js";
import { NE_1040N_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { NY_IT201_FIELDS } from "../../src/export/states/ny-field-maps.js";
import { OK_511_FIELDS } from "../../src/export/states/ok-sc-wv-field-maps.js";
import { OR_40_FIELDS } from "../../src/export/states/or-field-map.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { MA_FORM1_FIELDS, VA_760_FIELDS } from "../../src/export/states/state-field-maps.js";
import { UT_TC40_FIELDS } from "../../src/export/states/ut-tc40-fields.js";
import { WI_FORM1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ptetRuleFor } from "../../src/tax/states/ptet-rules.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

const MAPPED_STATES: readonly FilingStateCode[] = [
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

const OUT_OF_STATE_MUNI_CENTS = 732_100;

const EXPECTED_ADDITION_FIELDS: ReadonlyArray<readonly [FilingStateCode, string, string]> = [
  ["AL", AL_FORM40_FIELDS.interestDividendIncome, "7321"],
  ["AZ", AZ_140_FIELDS.otherAdditions, "7321"],
  ["HI", HI_N11_FIELDS.additionsBonds, "7321"],
  ["HI", HI_N11_FIELDS.totalAdditions, "7321"],
  ["ID", ID_40_FIELDS.additions, "7321"],
  ["IL", IL_1040_FIELDS.additions, "7321"],
  ["KS", KS_K40_FIELDS.modifications, "7321"],
  ["KY", KY_740_FIELDS.line6, "7321"],
  ["LA", LA_IT540_FIELDS.schedEOtherAdd1, "7321"],
  ["LA", LA_IT540_FIELDS.federalAgi, "100000"],
  ["ME", ME_1040ME_FIELDS.additions, "7321"],
  ["MI", MI_1040_FIELDS.additions, "7321"],
  ["MO", MO_MO1040_FIELDS.additionsY, "7321"],
  ["MS", MS_80105_FIELDS.totalIncomeTaxpayer, "107321"],
  ["MT", MT_FORM2_FIELDS.additions, "7321"],
  ["NE", NE_1040N_FIELDS.adjustmentsIncreasing, "7321"],
  ["NY", NY_IT201_FIELDS.muniBondInterest, "7321"],
  ["NY", NY_IT201_FIELDS.totalBeforeSubtractions, "107321"],
  ["OH", OH_IT1040_FIELDS.additions, "7321"],
  ["OH", OH_IT1040_FIELDS.schedAMuniAddback, "7321"],
  ["OK", OK_511_FIELDS.additions, "7321"],
  ["OR", OR_40_FIELDS.additions, "7321"],
  ["UT", UT_TC40_FIELDS.additions, "7321"],
  ["VA", VA_760_FIELDS.additions, "7321"],
  ["WI", WI_FORM1_FIELDS.additions, "7321"],
];

function muniDraft(state: FilingStateCode, muniCents: number, muniBondState?: FilingStateCode): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state,
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 1_500_000,
        box17StateWithheldCents: 500_000,
      },
    ],
    ...(muniCents > 0
      ? {
          form1099Ints: [
            {
              id: "i1",
              payer: "Muni Fund",
              box1InterestCents: 0,
              box8TaxExemptInterestCents: muniCents,
              bondIssuerState: muniBondState ?? (state === "NY" ? "CA" : "NY"),
            },
          ],
        }
      : {}),
  });
}

function mapPrimaryStateSpec(draft: TaxReturnInputDraft, state: FilingStateCode) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === state);
  if (!plan || plan.specs.length === 0) throw new Error(`Missing official PDF spec for ${state}`);
  const spec = plan.specs[0];
  if (!spec) throw new Error(`Empty specs for ${state}`);
  const mapped = spec.mapFields(draft, result.state, result, plan.residency);
  return { result, plan, spec, mapped };
}

function negativeNumericEntries(text: Record<string, string>, allowSignedFields: ReadonlySet<string> = new Set()): Array<[string, string]> {
  return Object.entries(text).filter(([field, value]) => !allowSignedFields.has(field) && /^-\d/.test(value.trim()));
}

const SIGNED_NET_ADJUSTMENT_FIELDS: Partial<Record<FilingStateCode, ReadonlySet<string>>> = {
  GA: new Set(["L9", "S1L14"]),
  IA: new Set(["3 Net Iowa modifications from IA 1040 Schedule 1, line 22"]),
  KS: new Set([KS_K40_FIELDS.modifications]),
};

describe("multi-state municipal bond interest PDF additions and strict reconciliation", () => {
  it.each(MAPPED_STATES)("strictly reconciles %s with $7,321 out-of-state muni interest and zero negative fields", (state) => {
    const draft = muniDraft(state, OUT_OF_STATE_MUNI_CENTS);
    const { result, plan, spec, mapped } = mapPrimaryStateSpec(draft, state);
    expect(result.state.status).toBe("calculated");
    reconcileStateReadback(spec, mapped, draft, result.state, result, plan.residency);
    expect(negativeNumericEntries(mapped.text)).toEqual([]);
  });

  it.each(EXPECTED_ADDITION_FIELDS)(
    "maps %s field %s to exact expected value %s for $7,321 out-of-state muni",
    (state, field, expected) => {
      const draft = muniDraft(state, OUT_OF_STATE_MUNI_CENTS);
      const { mapped } = mapPrimaryStateSpec(draft, state);
      expect(mapped.text[field]).toBe(expected);
    },
  );

  it("keeps LA FEDAGI at true federal AGI and emits LA_SCHEDULE_E_BUNDLED warning", () => {
    const draft = muniDraft("LA", OUT_OF_STATE_MUNI_CENTS);
    const { mapped } = mapPrimaryStateSpec(draft, "LA");
    expect(mapped.text[LA_IT540_FIELDS.federalAgi]).toBe("100000");
    expect(mapped.text[LA_IT540_FIELDS.schedEFedAgi]).toBe("100000");
    expect(mapped.text[LA_IT540_FIELDS.schedEOtherAdd1]).toBe("7321");
    expect(mapped.text[LA_IT540_FIELDS.schedETotalIncome]).toBe("107321");
    expect(mapped.checkboxes[LA_IT540_FIELDS.scheduleECheckbox]).toBe(true);
    expect(mapped.warnings.some((w) => w.startsWith("LA_SCHEDULE_E_BUNDLED:"))).toBe(true);
  });

  it("preserves MA taxable income add-back and emits MA_MUNI_ADD_SCHEDULE_B_REQUIRED warning", () => {
    const draftWithMuni = muniDraft("MA", OUT_OF_STATE_MUNI_CENTS);
    const draftZero = muniDraft("MA", 0);
    const withMuni = mapPrimaryStateSpec(draftWithMuni, "MA");
    const withoutMuni = mapPrimaryStateSpec(draftZero, "MA");
    expect(withMuni.mapped.text[MA_FORM1_FIELDS.federalAgi]).toBe("100000");
    expect(
      Number(withMuni.mapped.text[MA_FORM1_FIELDS.taxableIncome]) - Number(withoutMuni.mapped.text[MA_FORM1_FIELDS.taxableIncome]),
    ).toBe(7321);
    expect(withMuni.mapped.warnings.some((w) => w.startsWith("MA_MUNI_ADD_SCHEDULE_B_REQUIRED:"))).toBe(true);
    expect(withoutMuni.mapped.warnings.some((w) => w.startsWith("MA_MUNI_ADD_SCHEDULE_B_REQUIRED:"))).toBe(false);
  });

  it.each(MAPPED_STATES)("preserves strict reconciliation for %s with $0 muni and in-state muni interest", (state) => {
    for (const draft of [muniDraft(state, 0), muniDraft(state, OUT_OF_STATE_MUNI_CENTS, state)]) {
      const { result, plan, spec, mapped } = mapPrimaryStateSpec(draft, state);
      reconcileStateReadback(spec, mapped, draft, result.state, result, plan.residency);
      expect(negativeNumericEntries(mapped.text)).toEqual([]);
    }
  });

  it.each(MAPPED_STATES)("strictly reconciles %s with combined PTET, Treasury, Social Security, and out-of-state muni", (state) => {
    const rule = ptetRuleFor(state);
    const isExclusion = rule?.addbackTreatment === "exclusion";
    const draft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          state,
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 1_800_000,
          box17StateWithheldCents: 400_000,
        },
      ],
      form1099Ints: [
        {
          id: "i1",
          payer: "Treasury + Muni",
          box1InterestCents: 0,
          box3UsTreasuryInterestCents: 200_000,
          box8TaxExemptInterestCents: 500_000,
          bondIssuerState: state === "NY" ? "CA" : "NY",
        },
      ],
      ssa1099s: [{ id: "s1", owner: "primary", box5NetBenefitsCents: 2_400_000 }],
      ...(rule
        ? {
            k1s: [
              {
                entityName: "Alpha Partners LLC",
                entityType: "P",
                nonpassiveIncomeCents: 8_000_000,
                ptetElections: [
                  {
                    state,
                    entityPtetPaidCents: 400_000,
                    ownerCreditCents: isExclusion ? 0 : 400_000,
                    ...(isExclusion ? { excludedPassThroughIncomeCents: 4_000_000 } : {}),
                  },
                ],
              },
            ],
          }
        : {}),
    });
    const { result, plan, spec, mapped } = mapPrimaryStateSpec(draft, state);
    reconcileStateReadback(spec, mapped, draft, result.state, result, plan.residency);
    expect(negativeNumericEntries(mapped.text, SIGNED_NET_ADJUSTMENT_FIELDS[state])).toEqual([]);
  });

  it.each<[FilingStateCode, string, string]>([
    ["AL", AL_FORM40_FIELDS.interestDividendIncome, "0"],
    ["AZ", AZ_140_FIELDS.otherAdditions, "0"],
    ["HI", HI_N11_FIELDS.additionsBonds, "0"],
    ["ID", ID_40_FIELDS.additions, "0"],
    ["IL", IL_1040_FIELDS.additions, "0"],
    ["KS", KS_K40_FIELDS.modifications, "0"],
    ["KY", KY_740_FIELDS.line6, "0"],
    ["LA", LA_IT540_FIELDS.schedEOtherAdd1, "0"],
    ["ME", ME_1040ME_FIELDS.additions, "0"],
    ["MI", MI_1040_FIELDS.additions, "0"],
    ["MO", MO_MO1040_FIELDS.additionsY, "0"],
    ["MS", MS_80105_FIELDS.totalIncomeTaxpayer, "100000"],
    ["MT", MT_FORM2_FIELDS.additions, "0"],
    ["NE", NE_1040N_FIELDS.adjustmentsIncreasing, "0"],
    ["NY", NY_IT201_FIELDS.muniBondInterest, "0"],
    ["OH", OH_IT1040_FIELDS.additions, "0"],
    ["OK", OK_511_FIELDS.additions, "0"],
    ["OR", OR_40_FIELDS.additions, "0"],
    ["UT", UT_TC40_FIELDS.additions, "0"],
    ["VA", VA_760_FIELDS.additions, "0"],
    ["WI", WI_FORM1_FIELDS.additions, "0"],
  ])("fails strict reconciliation when %s omits MUNI-ADD by tampering %s to %s", (state, field, tamperedValue) => {
    const draft = muniDraft(state, OUT_OF_STATE_MUNI_CENTS);
    const { result, plan, spec, mapped } = mapPrimaryStateSpec(draft, state);
    const tampered = { ...mapped, text: { ...mapped.text, [field]: tamperedValue } };
    expect(() => reconcileStateReadback(spec, tampered, draft, result.state, result, plan.residency)).toThrow(ExportReconciliationError);
  });

  it.each<[FilingStateCode, string]>([
    ["AL", AL_FORM40_FIELDS.totalAdjustments],
    ["HI", HI_N11_FIELDS.totalSubtractions],
    ["ME", ME_1040ME_FIELDS.subtractions],
    ["MS", MS_80105_FIELDS.totalAdjustmentsTaxpayer],
  ])("fails strict reconciliation when %s prints a negative subtraction on %s", (state, field) => {
    const draft = muniDraft(state, OUT_OF_STATE_MUNI_CENTS);
    const { result, plan, spec, mapped } = mapPrimaryStateSpec(draft, state);
    const tampered = { ...mapped, text: { ...mapped.text, [field]: "-7321" } };
    expect(() => reconcileStateReadback(spec, tampered, draft, result.state, result, plan.residency)).toThrow(ExportReconciliationError);
  });

  it("fails strict reconciliation when LA FEDAGI is falsified to include muni add-back", () => {
    const draft = muniDraft("LA", OUT_OF_STATE_MUNI_CENTS);
    const { result, plan, spec, mapped } = mapPrimaryStateSpec(draft, "LA");
    const tampered = { ...mapped, text: { ...mapped.text, [LA_IT540_FIELDS.federalAgi]: "107321" } };
    expect(() => reconcileStateReadback(spec, tampered, draft, result.state, result, plan.residency)).toThrow(ExportReconciliationError);
  });
});
