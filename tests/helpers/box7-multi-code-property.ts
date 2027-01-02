import { expect } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { KY_740_FIELDS, mapKy740Fields } from "../../src/export/states/la-ky-or-field-maps.js";
import { mapMs80105Fields } from "../../src/export/states/ms-field-map.js";
import { AR_AR1000F_FIELDS, mapArAr1000fFields } from "../../src/export/states/ut-ar-field-maps.js";
import { parseBox7DistributionCodes } from "../../src/tax/core/form-1099r-helpers.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { isBlockingWarningCode, warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn, roundToWholeDollarsCents } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "./property-harness.js";

const RECHAR_CODES = ["N", "R"] as const;
const EXCESS_RETURN_CODES = ["8", "P", "18", "81", "1P", "P1", "J8", "JP", "B8", "BP"] as const;
const ROTH_EXCESS_CODES = [
  "J8",
  "JP",
  "J, 8",
  "8J",
  "J8 (excess)",
  "JP - prior year",
  "B8",
  "BP",
  "B, 8",
  "8B",
  "B8 (excess)",
  "BP - prior year",
] as const;
const EXCESS_ACCOUNTS = ["plan", "ira", "roth", "roth401k"] as const;
const LABELED_EXEMPT_CODES = [
  "2 (early distribution)",
  "2 - early distribution",
  "2: early distribution",
  "2 — early distribution",
  "G (rollover)",
  "N (recharacterization)",
  "R (recharacterization)",
  "8 (excess contribution)",
  "P (prior year excess)",
  "J8 (excess)",
  "1, 8 (excess)",
  "8/1 (excess contribution)",
] as const;
const NON_TAXABLE_OMITTED_CODES = [
  "G",
  "H",
  "N",
  "R",
  "8",
  "P",
  "G (rollover)",
  "N (recharacterization)",
  "R (recharacterization)",
  "8 (excess)",
] as const;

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
      const expectedTaxable = omitBox2a ? 0 : isRechar ? 0 : line(Math.min(earningsCents, grossCents));
      expect(result.federal.taxableIraAndPensionCents).toBe(expectedTaxable);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
      const missingBox2aWarnings = result.warnings.filter((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A");
      if (!isRechar && omitBox2a) {
        expect(missingBox2aWarnings).toHaveLength(1);
        expect(isBlockingWarningCode("FORM_1099R_EXCESS_RETURN_MISSING_BOX2A")).toBe(false);
        expect(warningReadinessPolicy("FORM_1099R_EXCESS_RETURN_MISSING_BOX2A")?.disposition).toBe("confirmable");
        expect(missingBox2aWarnings[0]?.message).toContain("$0");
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

  runProperty({
    name: "roth-excess-return-emits-missing-box2a-warning-with-unchecked-ira-box",
    runs: 80,
    baseSeed: 0x8606_b071,
    generate: (rng) => {
      const grossCents = rng.cents(500, 12_000);
      return {
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        code: rng.pick(ROTH_EXCESS_CODES),
        omitBox2a: rng.bool(0.6),
        grossCents,
        earningsCents: rng.cents(0, Math.floor(grossCents / 100)),
      };
    },
    check: ({ taxYear, roundingMode, code, omitBox2a, grossCents, earningsCents }) => {
      const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        roundingMode,
        state: "none",
        primaryAge: 32,
        form1099Rs: [
          {
            id: `roth-ex-${code}`,
            payer: "Roth Custodian",
            box1GrossDistributionCents: grossCents,
            ...(omitBox2a ? {} : { box2aTaxableAmountCents: earningsCents }),
            box7DistributionCode: code,
            iraSepSimple: false,
            recipientUnderAge59Half: true,
          },
        ],
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
      expect(result.federal.taxableIraAndPensionCents).toBe(omitBox2a ? 0 : line(Math.min(earningsCents, grossCents)));
      const warnings = result.warnings.filter((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A");
      expect(warnings).toHaveLength(omitBox2a ? 1 : 0);
    },
  });

  runProperty({
    name: "excess-return-omitted-box2a-is-gross-for-employer-plans-and-zero-with-warning-for-ira-or-roth",
    runs: 120,
    baseSeed: 0x8606_b073,
    generate: (rng) => ({
      taxYear: rng.pick(TAX_YEARS),
      roundingMode: rng.pick(ROUNDING_MODES),
      account: rng.pick(EXCESS_ACCOUNTS),
      code: rng.pick(["8", "P"] as const),
      grossCents: rng.cents(500, 12_000),
    }),
    check: ({ taxYear, roundingMode, account, code, grossCents }) => {
      const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
      const draft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        roundingMode,
        state: "none",
        primaryAge: 35,
        form1099Rs: [
          {
            id: `${account}-${code}`,
            payer: "Custodian",
            box1GrossDistributionCents: grossCents,
            box7DistributionCode: account === "roth" ? `J${code}` : account === "roth401k" ? `B${code}` : code,
            iraSepSimple: account === "ira",
            recipientUnderAge59Half: true,
          },
        ],
      };
      const result = calculateReturn(draft);
      const isPlan = account === "plan";
      expect(result.invariants).toEqual([]);
      expect(result.federal.taxableIraAndPensionCents).toBe(isPlan ? line(grossCents) : 0);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
      expect(result.warnings.filter((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A")).toHaveLength(isPlan ? 0 : 1);
      if (isPlan) {
        const printed = mapForm1040Fields(TaxReturnInputSchema.parse(draft), result).text;
        expect(printed[FORM_1040_FIELDS.line5bPensionsTaxable]).toBe(formatIrsDollarString(line(grossCents), roundingMode));
      }
    },
  });

  runProperty({
    name: "state-export-mappers-default-rechar-and-excess-codes-to-zero-without-box2a",
    runs: 40,
    baseSeed: 0x8606_b072,
    generate: (rng) => ({
      code: rng.pick(NON_TAXABLE_OMITTED_CODES),
      grossCents: rng.cents(1_000, 20_000),
      wagesCents: rng.cents(20_000, 80_000),
    }),
    check: ({ code, grossCents, wagesCents }) => {
      const baseDraft = {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        roundingMode: "cents" as const,
        primaryAge: 68,
        w2s: [{ id: "w", owner: "primary" as const, employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 5_000_00 }],
        form1099Rs: [
          {
            id: "r",
            owner: "primary" as const,
            payer: "Cust",
            box1GrossDistributionCents: grossCents,
            box7DistributionCode: code,
            iraSepSimple: true,
          },
        ],
      };
      const kyDraft = { ...baseDraft, state: "KY" as const };
      const kyRes = calculateReturn(kyDraft);
      if (kyRes.state) {
        expect(mapKy740Fields(kyDraft, kyRes.state, kyRes).text[KY_740_FIELDS.line8]).toBe("0");
      }
      const arDraft = { ...baseDraft, state: "AR" as const };
      const arRes = calculateReturn(arDraft);
      if (arRes.state) {
        expect(mapArAr1000fFields(arDraft, arRes.state, arRes).text[AR_AR1000F_FIELDS.personalCredit7aCount]).toBe("3");
      }
      const msDraft = {
        ...baseDraft,
        filingStatus: "mfj" as const,
        state: "MS" as const,
        form1099Rs: [
          {
            id: "r-sp",
            owner: "spouse" as const,
            payer: "Cust",
            box1GrossDistributionCents: grossCents,
            box7DistributionCode: code,
            iraSepSimple: true,
          },
        ],
      };
      const msRes = calculateReturn(msDraft);
      if (msRes.state) {
        expect(mapMs80105Fields(msDraft, msRes.state, msRes).warnings.some((w) => w.startsWith("MS_MFJ_COLUMN_A_BUNDLED:"))).toBe(false);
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
      const omittedTaxable = isRechar || iraSepSimple || code.startsWith("J") || code.startsWith("B") ? 0 : line(grossCents);
      const expectedTaxable = omitBox2a ? omittedTaxable : isRechar ? 0 : line(Math.min(earningsCents, grossCents));
      expect(result.federal.taxableIraAndPensionCents).toBe(expectedTaxable);
    },
  });

  runProperty({
    name: "box7-labeled-exempt-codes-suppress-penalty-and-default-non-taxable",
    runs: 60,
    baseSeed: 0x5329_b071,
    generate: (rng) => {
      const grossCents = rng.cents(500, 15_000);
      return {
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        code: rng.pick(LABELED_EXEMPT_CODES),
        explicitBox2a: rng.bool(0.5),
        grossCents,
        earningsCents: rng.cents(10, Math.floor(grossCents / 100)),
        age: rng.int(22, 58),
      };
    },
    check: ({ taxYear, roundingMode, code, explicitBox2a, grossCents, earningsCents, age }) => {
      const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
      const isCode2 = code.startsWith("2");
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        roundingMode,
        state: "none",
        primaryAge: age,
        form1099Rs: [
          {
            id: `lbl-${code}`,
            payer: "Custodian",
            box1GrossDistributionCents: grossCents,
            ...(explicitBox2a ? { box2aTaxableAmountCents: earningsCents } : {}),
            box7DistributionCode: code,
            iraSepSimple: true,
            recipientUnderAge59Half: true,
          },
        ],
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
      const expectedTaxable = explicitBox2a ? line(Math.min(earningsCents, grossCents)) : isCode2 ? line(grossCents) : 0;
      expect(result.federal.taxableIraAndPensionCents).toBe(expectedTaxable);
    },
  });

  const labeledEarlyPenalty = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    primaryAge: 35,
    form1099Rs: [
      {
        id: "lbl-early-1",
        payer: "Custodian",
        box1GrossDistributionCents: 1_000_00,
        box2aTaxableAmountCents: 1_000_00,
        box7DistributionCode: "1 (early distribution)",
        iraSepSimple: true,
        recipientUnderAge59Half: true,
      },
    ],
  });
  expect(labeledEarlyPenalty.invariants).toEqual([]);
  expect(labeledEarlyPenalty.federal.earlyDistributionPenaltyCents).toBe(100_00);

  for (const invalid of ["PRIVATE CODE", "A-SECRET", "1099R", "ZQABCDEFGH", "ACME_EIN_987654321"]) {
    expect(parseBox7DistributionCodes(invalid)).toEqual([]);
  }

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
