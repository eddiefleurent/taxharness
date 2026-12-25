import { expect } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { isBlockingWarningCode } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn, roundToWholeDollarsCents } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "./property-harness.js";

const RECHAR_CODES = ["N", "R"] as const;
const EXCESS_RETURN_CODES = ["8", "P", "18", "81", "1P", "P1", "J8", "JP"] as const;

export function runBox7Form8606PropertyTests(): void {
  for (const code of RECHAR_CODES) {
    const backdoor = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      primaryAge: 35,
      w2s: [{ id: "w-1", owner: "primary", employer: "Acme", box1WagesCents: 200_000_00, box2FedWithheldCents: 35_000_00 }],
      form8606: { nondeductibleBasisCents: 7_000_00, priorBasisCents: 0, yearEndTraditionalIraValueCents: 0 },
      form1099Rs: [
        {
          id: "conv-1",
          payer: "IRA Custodian",
          box1GrossDistributionCents: 7_000_00,
          box7DistributionCode: "2",
          iraSepSimple: true,
          isRothConversion: true,
          recipientUnderAge59Half: true,
        },
        {
          id: `rechar-${code}`,
          payer: "IRA Custodian",
          box1GrossDistributionCents: 7_000_00,
          box7DistributionCode: code,
          iraSepSimple: true,
          recipientUnderAge59Half: true,
        },
      ],
    });
    expect(backdoor.invariants).toEqual([]);
    expect(backdoor.federal.taxableIraAndPensionCents).toBe(0);
    expect(backdoor.federal.earlyDistributionPenaltyCents).toBe(0);
    expect(backdoor.federal.form8606?.traditionalIraDistributionsCents).toBe(0);
    expect(backdoor.federal.form8606?.remainingBasisCarryforwardCents).toBe(0);
    expect(backdoor.federal.totalTaxCents).toBe(37_067_00);
  }

  for (const code of EXCESS_RETURN_CODES) {
    const excess = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      primaryAge: 35,
      form8606: { priorBasisCents: 5_000_00, yearEndTraditionalIraValueCents: 95_000_00 },
      form1099Rs: [
        {
          id: `ex-${code}`,
          payer: "IRA Custodian",
          box1GrossDistributionCents: 7_500_00,
          box2aTaxableAmountCents: 500_00,
          box7DistributionCode: code,
          iraSepSimple: true,
          recipientUnderAge59Half: true,
        },
      ],
    });
    expect(excess.invariants).toEqual([]);
    expect(excess.federal.form8606?.traditionalIraDistributionsCents).toBe(0);
    expect(excess.federal.form8606?.remainingBasisCarryforwardCents).toBe(5_000_00);
    expect(excess.federal.taxableIraAndPensionCents).toBe(500_00);
    expect(excess.federal.earlyDistributionPenaltyCents).toBe(0);
  }

  runProperty({
    name: "box7-recharacterization-and-excess-returns-bypass-form8606",
    runs: 100,
    baseSeed: 0x8606_b070,
    generate: (rng) => {
      const grossCents = rng.cents(500, 12_000);
      const earningsCents = rng.cents(0, Math.floor(grossCents / 100));
      const isRechar = rng.bool(0.35);
      return {
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        code: isRechar ? rng.pick(RECHAR_CODES) : rng.pick(EXCESS_RETURN_CODES),
        isRechar,
        omitBox2a: rng.bool(0.35),
        grossCents,
        earningsCents,
        priorBasisCents: rng.cents(1_000, 15_000),
        yearEndCents: rng.cents(10_000, 100_000),
      };
    },
    check: ({ taxYear, roundingMode, code, isRechar, omitBox2a, grossCents, earningsCents, priorBasisCents, yearEndCents }) => {
      const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
      const draft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        roundingMode,
        state: "none",
        primaryAge: 35,
        form8606: { priorBasisCents, yearEndTraditionalIraValueCents: yearEndCents },
        form1099Rs: [
          {
            id: `f-${code}`,
            payer: "IRA Custodian",
            box1GrossDistributionCents: grossCents,
            ...(omitBox2a ? {} : { box2aTaxableAmountCents: isRechar ? 0 : earningsCents }),
            box7DistributionCode: code,
            iraSepSimple: true,
            recipientUnderAge59Half: true,
          },
        ],
      };
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      expect(result.federal.form8606?.traditionalIraDistributionsCents).toBe(0);
      expect(result.federal.form8606?.remainingBasisCarryforwardCents).toBe(line(priorBasisCents));
      const expectedTaxable = isRechar ? 0 : line(omitBox2a ? grossCents : Math.min(earningsCents, grossCents));
      expect(result.federal.taxableIraAndPensionCents).toBe(expectedTaxable);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
      const missingBox2aWarnings = result.warnings.filter((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A");
      if (!isRechar && omitBox2a) {
        expect(missingBox2aWarnings).toHaveLength(1);
        expect(isBlockingWarningCode("FORM_1099R_EXCESS_RETURN_MISSING_BOX2A")).toBe(false);
      } else {
        expect(missingBox2aWarnings).toHaveLength(0);
      }
      const printed = mapForm1040Fields(TaxReturnInputSchema.parse(draft), result).text;
      expect(printed[FORM_1040_FIELDS.line4bIraTaxable]).toBe(formatIrsDollarString(expectedTaxable, roundingMode));
      if (line(grossCents) > expectedTaxable) {
        expect(printed[FORM_1040_FIELDS.line4aIraDistributions]).toBe(formatIrsDollarString(line(grossCents), roundingMode));
      }
    },
  });
}

export function runBox7Form5329PropertyTests(): void {
  const allExemptCodes = [...RECHAR_CODES, ...EXCESS_RETURN_CODES] as const;
  runProperty({
    name: "box7-multi-code-penalty-exemption-and-noncode-fallback",
    runs: 100,
    baseSeed: 0x5329_b070,
    generate: (rng) => {
      const grossCents = rng.cents(500, 15_000);
      const earningsCents = rng.cents(10, Math.floor(grossCents / 100));
      return {
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        code: rng.pick(allExemptCodes),
        iraSepSimple: rng.bool(0.8),
        omitBox2a: rng.bool(0.35),
        grossCents,
        earningsCents,
        age: rng.int(22, 58),
      };
    },
    check: ({ taxYear, roundingMode, code, iraSepSimple, omitBox2a, grossCents, earningsCents, age }) => {
      const isRechar = code === "N" || code === "R";
      const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        roundingMode,
        state: "none",
        primaryAge: age,
        form1099Rs: [
          {
            id: `p5329-${code}`,
            payer: "Custodian",
            box1GrossDistributionCents: grossCents,
            ...(omitBox2a ? {} : { box2aTaxableAmountCents: isRechar ? 0 : earningsCents }),
            box7DistributionCode: code,
            iraSepSimple,
            recipientUnderAge59Half: true,
          },
        ],
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
      expect(result.federal.form5329?.primary.partOne.line1EarlyDistributionsCents ?? 0).toBe(0);
      expect(result.federal.form5329?.primary.partOne.line4AdditionalTaxCents ?? 0).toBe(0);
      const expectedTaxable = isRechar ? 0 : line(omitBox2a ? grossCents : Math.min(earningsCents, grossCents));
      expect(result.federal.taxableIraAndPensionCents).toBe(expectedTaxable);
    },
  });

  const nonCodeResult = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    primaryAge: 35,
    form1099Rs: [
      {
        id: "non-code",
        payer: "Custodian",
        box1GrossDistributionCents: 1_000_00,
        box2aTaxableAmountCents: 1_000_00,
        box7DistributionCode: "PRIVATE CODE",
        iraSepSimple: true,
        recipientUnderAge59Half: true,
      },
    ],
  });
  expect(nonCodeResult.invariants).toEqual([]);
  expect(nonCodeResult.federal.earlyDistributionPenaltyCents).toBe(100_00);
}
