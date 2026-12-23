import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import {
  type FederalDependent,
  FILING_STATUSES,
  type FilingStatus,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scheduleTwoPartTwoTaxCents } from "../../src/tax/family-filing-readiness.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);

const centsFromText = (text: string | undefined): number => {
  if (text === undefined || text.length === 0) return 0;
  return Math.round(Number(text.replace(/,/g, "")) * 100);
};

const roundWholeDollarsIndependent = (cents: number): number => {
  const whole = Math.floor(cents / 100);
  const remainder = cents - whole * 100;
  return (remainder >= 50 ? whole + 1 : whole) * 100;
};

const includesSpouseBox12 = (status: FilingStatus, qualifyingSurvivingSpouse: boolean): boolean =>
  status === "mfj" && !qualifyingSurvivingSpouse;

const primaryW2 = (wagesCents: number) =>
  ({ id: "w2-primary", owner: "primary", employer: "Synthetic Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }) as const;

describe("W-2 Box 12 uncollected Social Security and Medicare tax", () => {
  it("adds codes A, B, M, and N to Schedule 2 line 13, Schedule 2 line 21, Form 1040 line 23, and total tax", () => {
    runProperty({
      name: "W-2 Box 12 uncollected FICA property",
      runs: 180,
      baseSeed: 0xb012_f1ca,
      generate: (rng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus,
          qualifyingSurvivingSpouse: filingStatus === "mfj" ? rng.bool(0.25) : false,
          roundingMode: rng.pick(ROUNDING_MODES),
          owner: rng.pick(["primary", "spouse"] as const),
          wagesCents: rng.pick([d(1_500), d(25_000), d(90_000)]) + rng.int(0, 99),
          aCents: rng.int(0, d(700)),
          bCents: rng.int(0, d(650)),
          mCents: rng.int(0, d(700)),
          nCents: rng.int(0, d(650)),
          electiveDeferralCents: rng.int(0, d(500)),
        };
      },
      check: ({
        taxYear,
        filingStatus,
        qualifyingSurvivingSpouse,
        roundingMode,
        owner,
        wagesCents,
        aCents,
        bCents,
        mCents,
        nCents,
        electiveDeferralCents,
      }) => {
        const entries = [
          { code: "A", amountCents: aCents },
          { code: "B", amountCents: bCents },
          { code: "M", amountCents: mCents },
          { code: "N", amountCents: nCents },
          ...(electiveDeferralCents > 0 ? [{ code: "D", amountCents: electiveDeferralCents }] : []),
        ];
        const baseW2 = primaryW2(wagesCents);
        const baseDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          ...(qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          roundingMode,
          state: "none",
          w2s: [baseW2],
        };
        const box12Draft: TaxReturnInputDraft =
          owner === "primary"
            ? { ...baseDraft, w2s: [{ ...baseW2, box12: entries }] }
            : {
                ...baseDraft,
                w2s: [
                  baseW2,
                  {
                    id: "w2-spouse",
                    owner: "spouse",
                    employer: "Synthetic Spouse Employer",
                    box1WagesCents: 0,
                    box2FedWithheldCents: 0,
                    box12: entries,
                  },
                ],
              };
        const baseline = calculateReturn(baseDraft);
        const result = calculateReturn(box12Draft);
        const rawExpected =
          owner === "primary" || includesSpouseBox12(filingStatus, qualifyingSurvivingSpouse) ? aCents + bCents + mCents + nCents : 0;
        const expected = roundingMode === "wholeDollar" ? roundWholeDollarsIndependent(rawExpected) : rawExpected;

        expect(result.invariants).toEqual([]);
        expect(result.federal.uncollectedFicaTaxCents).toBe(expected);
        expect(result.federal.otherTaxesCents - baseline.federal.otherTaxesCents).toBe(expected);
        expect(scheduleTwoPartTwoTaxCents(result.federal) - scheduleTwoPartTwoTaxCents(baseline.federal)).toBe(expected);
        expect(result.federal.totalTaxCents - baseline.federal.totalTaxCents).toBe(expected);

        const parsed = TaxReturnInputSchema.parse(box12Draft);
        const schedule2 = mapSchedule2Fields(parsed, result);
        const form1040 = mapForm1040Fields(parsed, result);
        expect(centsFromText(schedule2.text[SCHEDULE_2_FIELDS.line13UncollectedFicaTax])).toBe(expected);
        expect(centsFromText(schedule2.text[SCHEDULE_2_FIELDS.line21TotalOtherTaxes])).toBe(scheduleTwoPartTwoTaxCents(result.federal));
        expect(schedule2.divergence).toBeUndefined();
        expect(centsFromText(form1040.text[FORM_1040_FIELDS.line23OtherTaxes])).toBe(scheduleTwoPartTwoTaxCents(result.federal));
      },
    });
  });

  it("adds $1,850 of W-2 Box 12 codes M and N across every filing status and tax year", () => {
    const rows: ReadonlyArray<readonly [TaxYear, FilingStatus]> = TAX_YEARS.flatMap((taxYear) =>
      FILING_STATUSES.map((filingStatus) => [taxYear, filingStatus] as const),
    );
    for (const [taxYear, filingStatus] of rows) {
      const baseInput: TaxReturnInputDraft = { taxYear, filingStatus, roundingMode: "cents", state: "none", w2s: [primaryW2(d(50_000))] };
      const input: TaxReturnInputDraft = {
        ...baseInput,
        w2s: [
          {
            ...primaryW2(d(50_000)),
            box12: [
              { code: "M", amountCents: d(1_200) },
              { code: "N", amountCents: d(650) },
            ],
          },
        ],
      };
      const baseline = calculateReturn(baseInput);
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.uncollectedFicaTaxCents).toBe(d(1_850));
      expect(scheduleTwoPartTwoTaxCents(result.federal) - scheduleTwoPartTwoTaxCents(baseline.federal)).toBe(d(1_850));
      expect(result.federal.otherTaxesCents - baseline.federal.otherTaxesCents).toBe(d(1_850));
      expect(result.federal.totalTaxCents - baseline.federal.totalTaxCents).toBe(d(1_850));

      const parsed = TaxReturnInputSchema.parse(input);
      const schedule2 = mapSchedule2Fields(parsed, result);
      expect(centsFromText(schedule2.text[SCHEDULE_2_FIELDS.line13UncollectedFicaTax])).toBe(d(1_850));
      expect(centsFromText(schedule2.text[SCHEDULE_2_FIELDS.line21TotalOtherTaxes])).toBe(scheduleTwoPartTwoTaxCents(result.federal));
      expect(centsFromText(mapForm1040Fields(parsed, result).text[FORM_1040_FIELDS.line23OtherTaxes])).toBe(
        scheduleTwoPartTwoTaxCents(result.federal),
      );
    }
  });

  it("counts uncollected FICA once when Schedule 8812 line 22 also includes W-2 Box 12 codes M and N", () => {
    const child: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [
        {
          id: "w2-uncollected",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: d(4_000),
          box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: d(248),
          box6MedicareWithheldCents: d(58),
          box12: [
            { code: "M", amountCents: d(1_200) },
            { code: "N", amountCents: d(650) },
          ],
        },
      ],
      federalDependentCredits: { dependents: [child, child, child], primaryTin: "work_ssn", specialSituations: false },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.dependentCredits.schedule8812?.lines[22]).toBe(d(1_850));
    expect(result.federal.uncollectedFicaTaxCents).toBe(d(1_850));
    expect(result.federal.otherTaxesCents).toBe(d(1_850));
    expect(scheduleTwoPartTwoTaxCents(result.federal)).toBe(d(1_850));
    expect(result.federal.totalTaxCents).toBe(d(1_850));
    expect(mapSchedule2Fields(TaxReturnInputSchema.parse(input), result).divergence).toBeUndefined();
  });
});
