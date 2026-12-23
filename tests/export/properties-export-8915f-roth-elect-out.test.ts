import { describe, expect, it } from "vitest";
import { FORM_8915F_FIELDS, mapForm8915FFields } from "../../src/export/federal/f8915f-fields.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { baseDraft, dollars, fillAndReadback, HAS_TEMPLATES, parseUsdCents } from "../helpers/export-8283-8915f-8853-helpers.js";

describe.skipIf(!HAS_TEMPLATES)("2025 Federal PDF fill-and-readback: Form 8915-F Roth IRA line 19 and unified elect-out", () => {
  it("fills Form 8915-F line 19 for Roth IRAs, combines covered Traditional IRAs on line 18, and unifies lines 11 and 22", async () => {
    const F = FORM_8915F_FIELDS;
    const mixedInput = TaxReturnInputSchema.parse(
      baseDraft({
        form1099Rs: [
          {
            id: "r-401k",
            payer: "Employer 401k",
            box1GrossDistributionCents: dollars(12_000),
            box2aTaxableAmountCents: dollars(12_000),
            box7DistributionCode: "1",
            iraSepSimple: false,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
            electOutOfThreeYearDisasterSpread: true,
          },
          {
            id: "r-roth",
            payer: "Vanguard Roth IRA",
            box1GrossDistributionCents: dollars(9_000),
            box2aTaxableAmountCents: dollars(9_000),
            box7DistributionCode: "J",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
            electOutOfThreeYearDisasterSpread: false,
          },
        ],
      }),
    );
    const mixedResult = calculateReturn(mixedInput);
    const mixedMapped = mapForm8915FFields(mixedInput, mixedResult);
    expect(mixedMapped.divergence).toBeUndefined();
    expect(mixedMapped.manualSteps.some((s) => s.code === "FORM_8915F_ROTH_FORM_8606_PART3")).toBe(true);
    const mixedRead = await fillAndReadback("f8915f", mixedMapped);
    expect(mixedRead.checkboxes[F.line8Yes]).toBe(true);
    expect(mixedRead.checkboxes[F.line11ElectOut]).toBe(true);
    expect(mixedRead.checkboxes[F.line16Yes]).toBe(true);
    expect(mixedRead.checkboxes[F.line17Yes]).toBe(true);
    expect(mixedRead.checkboxes[F.line17No]).toBeUndefined();
    expect(mixedRead.checkboxes[F.line22ElectOut]).toBe(true);
    expect(parseUsdCents(mixedRead.text[F.line19Form8606Line25b])).toBe(900_000n);
    expect(mixedRead.text[F.line18Form8606Line15b]).toBeUndefined();
    expect(mixedRead.text[F.line20IraNon8606]).toBeUndefined();
    expect(parseUsdCents(mixedRead.text[F.line21IraTaxable])).toBe(900_000n);
    expect(parseUsdCents(mixedRead.text[F.line15PlanTaxableThisYear])).toBe(1_200_000n);
    expect(parseUsdCents(mixedRead.text[F.line26IraTaxableThisYear])).toBe(900_000n);
    reconcileOfficialPdfFields(mixedInput, mixedResult, { supportingForms: { f8915f: [mixedMapped] } });

    const comboInput = TaxReturnInputSchema.parse(
      baseDraft({
        form8606: { priorBasisCents: dollars(2_000), yearEndTraditionalIraValueCents: dollars(10_000), nondeductibleBasisCents: 0 },
        form1099Rs: [
          {
            id: "r-trad",
            payer: "Fidelity Trad IRA",
            box1GrossDistributionCents: dollars(10_000),
            box2aTaxableAmountCents: dollars(10_000),
            box7DistributionCode: "1",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
          },
          {
            id: "r-roth2",
            payer: "Fidelity Roth IRA",
            box1GrossDistributionCents: dollars(6_000),
            box2aTaxableAmountCents: dollars(6_000),
            box7DistributionCode: "J",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
          },
        ],
      }),
    );
    const comboResult = calculateReturn(comboInput);
    const comboMapped = mapForm8915FFields(comboInput, comboResult);
    expect(comboMapped.divergence).toBeUndefined();
    const comboRead = await fillAndReadback("f8915f", comboMapped);
    expect(comboRead.checkboxes[F.line17Yes]).toBe(true);
    expect(parseUsdCents(comboRead.text[F.line18Form8606Line15b])).toBe(900_000n);
    expect(parseUsdCents(comboRead.text[F.line19Form8606Line25b])).toBe(600_000n);
    expect(comboRead.text[F.line20IraNon8606]).toBeUndefined();
    expect(parseUsdCents(comboRead.text[F.line21IraTaxable])).toBe(1_500_000n);
    reconcileOfficialPdfFields(comboInput, comboResult, { supportingForms: { f8915f: [comboMapped] } });
  });
});

describe("Form 8915-F Roth IRA line 19, unified elect-out, and runtime reconciliation", () => {
  it("routes Roth IRA to line 19, keeps MFJ spouse elections independent, and reconciles", () => {
    const F = FORM_8915F_FIELDS;
    const input = TaxReturnInputSchema.parse(
      baseDraft({
        filingStatus: "mfj",
        w2s: [
          { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: dollars(90_000), box2FedWithheldCents: dollars(16_000) },
          { id: "w2", owner: "spouse", employer: "Beta", box1WagesCents: dollars(80_000), box2FedWithheldCents: dollars(14_000) },
        ],
        form1099Rs: [
          {
            id: "p-401k",
            owner: "primary",
            payer: "401k",
            box1GrossDistributionCents: dollars(12_000),
            box2aTaxableAmountCents: dollars(12_000),
            box7DistributionCode: "1",
            iraSepSimple: false,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
            electOutOfThreeYearDisasterSpread: true,
          },
          {
            id: "p-roth",
            owner: "primary",
            payer: "Roth",
            box1GrossDistributionCents: dollars(9_000),
            box2aTaxableAmountCents: dollars(9_000),
            box7DistributionCode: "J",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
            electOutOfThreeYearDisasterSpread: false,
          },
          {
            id: "s-roth",
            owner: "spouse",
            payer: "Spouse Roth",
            box1GrossDistributionCents: dollars(9_000),
            box2aTaxableAmountCents: dollars(9_000),
            box7DistributionCode: "J",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
            electOutOfThreeYearDisasterSpread: false,
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const mapped = mapForm8915FFields(input, result);
    const spouse = mapped.extraCopies?.[0]?.values;
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.checkboxes[F.line11ElectOut]).toBe(true);
    expect(mapped.checkboxes[F.line22ElectOut]).toBe(true);
    expect(mapped.checkboxes[F.line17Yes]).toBe(true);
    expect(parseUsdCents(mapped.text[F.line19Form8606Line25b])).toBe(900_000n);
    expect(mapped.text[F.line20IraNon8606]).toBeUndefined();
    expect(mapped.manualSteps.some((s) => s.code === "FORM_8915F_ROTH_FORM_8606_PART3")).toBe(true);
    expect(spouse?.checkboxes[F.line17Yes]).toBe(true);
    expect(spouse?.checkboxes[F.line22ElectOut]).toBeUndefined();
    expect(parseUsdCents(spouse?.text[F.line19Form8606Line25b])).toBe(900_000n);
    expect(parseUsdCents(spouse?.text[F.line22IraCurrentYear])).toBe(300_000n);
    if (!spouse) throw new Error("Expected spouse copy");
    reconcileOfficialPdfFields(input, result, { supportingForms: { f8915f: [mapped, spouse] } });

    const badSum = { ...mapped, text: { ...mapped.text, [F.line19Form8606Line25b]: "8,000" } };
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f8915f: [badSum, spouse] } })).toThrow();

    const badBoxes = { ...mapped, checkboxes: { ...mapped.checkboxes, [F.line22ElectOut]: false } };
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f8915f: [badBoxes, spouse] } })).toThrow();
  });
});
