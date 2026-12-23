import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/engine.js";
import { calculateRetirementDistributions } from "../../src/tax/form-8606.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

function iraOwner(rng: SeededRng, owner?: "primary" | "spouse") {
  const id = owner ?? "legacy";
  return {
    form: {
      nondeductibleBasisCents: rng.cents(500, 7000),
      priorBasisCents: rng.cents(0, 5000),
      yearEndTraditionalIraValueCents: rng.cents(0, 15000),
    },
    rows: [
      {
        id: `${id}-conversion`,
        payer: "IRA custodian",
        ...(owner && { owner }),
        box1GrossDistributionCents: rng.cents(2000, 12000),
        iraSepSimple: true,
        isRothConversion: true,
      },
      {
        id: `${id}-distribution`,
        payer: "IRA custodian",
        ...(owner && { owner }),
        box1GrossDistributionCents: rng.cents(50, 5000),
        iraSepSimple: true,
        box7DistributionCode: rng.pick(["1", "7", "S"]),
      },
    ] as const,
  };
}

describe("Joint Form 8606 owner separation", () => {
  it("matches two standalone owner calculations and isolates changes in either Dec 31 balance", () => {
    runProperty({
      name: "MFJ Form 8606 matches independently filed owners across tax years and rounding modes",
      runs: 120,
      baseSeed: 0x8606_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        primary: iraOwner(rng, rng.bool() ? "primary" : undefined),
        spouse: iraOwner(rng, "spouse"),
        balanceIncrease: rng.cents(20000, 200000),
      }),
      check: ({ taxYear, roundingMode, primary, spouse, balanceIncrease }) => {
        const base = { taxYear, roundingMode, state: "none" } as const;
        const primaryOnly = calculateReturn({ ...base, filingStatus: "single", form8606: primary.form, form1099Rs: [...primary.rows] });
        const spouseOnly = calculateReturn({
          ...base,
          filingStatus: "single",
          form8606: spouse.form,
          form1099Rs: spouse.rows.map((row) => ({ ...row, owner: "primary" })),
        });
        const jointInput: TaxReturnInputDraft = {
          ...base,
          filingStatus: "mfj",
          form8606: primary.form,
          spouseForm8606: spouse.form,
          form1099Rs: [spouse.rows[0], primary.rows[0], spouse.rows[1], primary.rows[1]],
        };
        const joint = calculateReturn(jointInput);
        expect(joint.federal.form8606).toEqual(primaryOnly.federal.form8606);
        expect(joint.federal.spouseForm8606).toEqual(spouseOnly.federal.form8606);
        expect(joint.federal.taxableIraAndPensionCents).toBe(
          sumSafeCents([primaryOnly.federal.taxableIraAndPensionCents, spouseOnly.federal.taxableIraAndPensionCents]),
        );
        const gross = sumSafeCents(
          [primaryOnly, spouseOnly].flatMap(({ federal }) => [
            federal.form8606!.traditionalIraDistributionsCents,
            federal.form8606!.rothConversionCents,
          ]),
        );
        const printed = mapForm1040Fields(TaxReturnInputSchema.parse(jointInput), joint).text;
        expect(printed[FORM_1040_FIELDS.line4aIraDistributions]).toBe(formatIrsDollarString(gross, roundingMode));
        expect(joint.invariants).toEqual([]);

        for (const [changed, unaffected, form] of [
          ["form8606", "spouseForm8606", primary.form],
          ["spouseForm8606", "form8606", spouse.form],
        ] as const) {
          const updated = calculateReturn({
            ...jointInput,
            [changed]: { ...form, yearEndTraditionalIraValueCents: sumSafeCents([form.yearEndTraditionalIraValueCents, balanceIncrease]) },
          });
          expect(updated.federal[unaffected]).toEqual(joint.federal[unaffected]);
          expect(updated.federal[changed]?.taxableConversionCents).toBeGreaterThan(joint.federal[changed]!.taxableConversionCents);
          expect(updated.federal[changed]?.remainingBasisCarryforwardCents).toBeGreaterThan(
            joint.federal[changed]!.remainingBasisCarryforwardCents,
          );
          expect(updated.invariants).toEqual([]);
        }
      },
    });
  });

  it("calculates an implicit spouse form from spouse 1099-Rs with zero basis", () => {
    runProperty({
      name: "A spouse conversion 1099-R triggers an independent Form 8606 without manual inputs",
      runs: 60,
      baseSeed: 0x8606_0002,
      generate: (rng) => ({ spouse: iraOwner(rng, "spouse"), roundingMode: rng.pick(ROUNDING_MODES) }),
      check: ({ spouse, roundingMode }) => {
        const [conversion, distribution] = spouse.rows;
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          roundingMode,
          form1099Rs: [
            { ...conversion, box2aTaxableAmountCents: 0 },
            { ...distribution, box2aTaxableAmountCents: 0 },
          ],
        });
        const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (value: number) => value;
        const conversionCents = line(conversion.box1GrossDistributionCents);
        const distributionCents = line(distribution.box1GrossDistributionCents);
        expect(result.federal.form8606).toBeUndefined();
        expect(result.federal.spouseForm8606).toMatchObject({
          taxableConversionCents: conversionCents,
          taxableTraditionalIraDistributionsCents: distributionCents,
          remainingBasisCarryforwardCents: 0,
        });
        expect(result.federal.taxableIraAndPensionCents).toBe(sumSafeCents([conversionCents, distributionCents]));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("excludes spouse Form 8606 and spouse 1099-Rs from all non-joint returns and emits advisories", () => {
    runProperty({
      name: "Non-joint spouse retirement forms are advisory only",
      runs: 60,
      baseSeed: 0x8606_0003,
      generate: (rng) => ({
        filingStatus: rng.pick<FilingStatus>(["single", "mfs", "hoh"]),
        roundingMode: rng.pick(ROUNDING_MODES),
        primary: iraOwner(rng),
        spouse: { ...iraOwner(rng, "spouse").form, rothConversionCents: rng.cents(2000, 12000) },
        spouseRows: iraOwner(rng, "spouse").rows.map((row) => ({
          ...row,
          box7DistributionCode: rng.pick(["1", "S"]),
          box4FedWithheldCents: rng.cents(50, 250),
        })),
      }),
      check: ({ filingStatus, roundingMode, primary, spouse, spouseRows }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus,
          roundingMode,
          state: "none",
          form8606: primary.form,
          form1099Rs: [...primary.rows],
        };
        const withoutSpouse = calculateReturn(base);
        const withSpouse = calculateReturn({ ...base, spouseForm8606: spouse });
        expect(withSpouse.federal).toEqual(withoutSpouse.federal);
        const advisory = "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN";
        expect(withSpouse.warnings.filter(({ code }) => code === advisory)).toHaveLength(1);
        expect(withSpouse.warnings.filter(({ code }) => code !== advisory)).toEqual(withoutSpouse.warnings);
        expect(withSpouse.invariants).toEqual([]);

        const withSpouseRows = { ...base, form1099Rs: [...primary.rows, ...spouseRows] };
        const result = calculateReturn(withSpouseRows);
        const spouseRecordsAdvisory = "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN";
        expect(result.federal).toEqual(withoutSpouse.federal);
        expect(result.warnings.filter(({ code }) => code === spouseRecordsAdvisory)).toHaveLength(1);
        expect(result.invariants).toEqual([]);
        const retirement = (draft: TaxReturnInputDraft) => {
          const parsed = TaxReturnInputSchema.parse(draft);
          return calculateRetirementDistributions(parsed.form1099Rs, parsed.form8606, makeLineMath(roundingMode));
        };
        const { warnings: _baseWarnings, ...baseTotals } = retirement(base);
        const { warnings: _spouseWarnings, ...totals } = retirement(withSpouseRows);
        expect(totals).toEqual(baseTotals);
      },
    });
  });

  it("includes a manual spouse conversion and keeps both pro-rata advisories distinct", () => {
    const form = { priorBasisCents: 600_000, rothConversionCents: 600_000, yearEndTraditionalIraValueCents: 600_000 };
    const result = calculateReturn({ taxYear: 2025, filingStatus: "mfj", state: "none", form8606: form, spouseForm8606: form });
    expect(result.federal.taxableIraAndPensionCents).toBe(600_000);
    expect(result.warnings.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["FORM_8606_PRO_RATA_TAXABLE_CONVERSION", "SPOUSE_FORM_8606_PRO_RATA_TAXABLE_CONVERSION"]),
    );
    expect(result.invariants).toEqual([]);
  });
});
