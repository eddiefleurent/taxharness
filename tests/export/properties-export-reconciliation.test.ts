import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { miscOwner } from "../../src/tax/core/params.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { makeRandomReturn, ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const F = FORM_1040_FIELDS;
const STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const R_CODES = ["7", "1", "2", "G", "H", "4", "Q"] as const;

function amount(text: Record<string, string>, name: string): bigint {
  const raw = text[name];
  if (raw === undefined) return 0n;
  const negative = raw.startsWith("-");
  const [whole, frac = ""] = raw.replace(/^-/, "").replace(/,/g, "").split(".");
  const cents = BigInt(whole!) * 100n + BigInt(frac.padEnd(2, "0"));
  return negative ? -cents : cents;
}

function printed(cents: number, mode: RoundingMode): bigint {
  return amount({ v: formatIrsDollarString(cents, mode) }, "v");
}

function max0(value: bigint): bigint {
  return value > 0n ? value : 0n;
}

function makeBFormsReturn(rng: SeededRng): TaxReturnInputDraft {
  const base = makeRandomReturn(rng);
  const filingStatus = rng.pick(STATUSES);
  const withheld = () => (rng.bool(0.4) ? rng.cents(0, 3_000) : 0);
  const form1099Rs = Array.from({ length: rng.int(0, 4) }, (_, index) => {
    const gross = rng.cents(0, 60_000);
    return {
      id: `r-${index}`,
      payer: "Synthetic Custodian",
      box1GrossDistributionCents: gross,
      ...(rng.bool(0.4) && { box2aTaxableAmountCents: rng.int(0, gross + 5_000) }),
      box4FedWithheldCents: withheld(),
      box7DistributionCode: rng.pick(R_CODES),
      iraSepSimple: rng.bool(0.5),
      isRothConversion: rng.bool(0.2),
      earlyDistributionException: rng.bool(0.2),
      ...(rng.bool(0.7) && { recipientUnderAge59Half: rng.bool() }),
    };
  });
  return {
    ...base,
    taxYear: rng.pick([2025, 2025, 2025, base.taxYear!]),
    filingStatus,
    roundingMode: rng.pick(ROUNDING_MODES),
    form1099Rs,
    ...(rng.bool(0.4) && {
      form8606: {
        nondeductibleBasisCents: rng.cents(0, 20_000),
        priorBasisCents: rng.cents(0, 20_000),
        yearEndTraditionalIraValueCents: rng.cents(0, 200_000),
        traditionalIraDistributionsCents: rng.bool() ? rng.cents(0, 30_000) : 0,
        rothConversionCents: rng.bool() ? rng.cents(0, 30_000) : 0,
      },
    }),
    form1099Necs: Array.from({ length: rng.int(0, 3) }, (_, index) => ({
      id: `nec-${index}`,
      payer: "Synthetic Client",
      owner: rng.pick(["primary", "spouse"] as const),
      box1NonemployeeCompensationCents: rng.cents(0, 80_000),
      box4FedWithheldCents: withheld(),
    })),
    form1099Miscs: Array.from({ length: rng.int(0, 3) }, (_, index) => ({
      id: `misc-${index}`,
      payer: "Synthetic Payer",
      box1RentsCents: rng.bool(0.4) ? rng.cents(0, 20_000) : 0,
      box2RoyaltiesCents: rng.bool(0.3) ? rng.cents(0, 10_000) : 0,
      box3OtherIncomeCents: rng.bool(0.5) ? rng.cents(0, 15_000) : 0,
      box4FedWithheldCents: withheld(),
      box8SubstitutePaymentsCents: rng.bool(0.2) ? rng.cents(0, 5_000) : 0,
      subjectToSeTax: rng.bool(0.3),
    })),
    isoBargainElementCents: rng.bool(0.35) ? rng.cents(0, 600_000) : 0,
    priorYearAmtCreditCents: rng.bool(0.35) ? rng.cents(0, 40_000) : 0,
    dependentCareExpensesCents: rng.bool(0.4) ? rng.cents(0, 9_000) : 0,
    dependentCareQualifyingPersons: rng.int(0, 3),
    employerDependentCareBenefitsCents: rng.bool(0.2) ? rng.cents(0, 6_000) : 0,
    dependentCareMfsException: rng.bool(0.3),
    ...(rng.bool(0.5) && {
      obbbDeductions: {
        qualifiedTipsCents: rng.bool() ? rng.cents(0, 30_000) : 0,
        qualifiedOvertimeCents: rng.bool() ? rng.cents(0, 15_000) : 0,
        primaryAge65OrOlder: rng.bool(0.3),
        spouseAge65OrOlder: rng.bool(0.3),
        qualifiedAutoLoanInterestCents: rng.bool() ? rng.cents(0, 12_000) : 0,
        nonItemizerCharitableCashCents: rng.bool() ? rng.cents(0, 3_000) : 0,
      },
    }),
    federalDependentCredits: {
      dependents: Array.from({ length: rng.int(0, 3) }, () => ({
        qualifyingChildUnder17: rng.bool(0.7),
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
  };
}

function assertForm1040Identities(draft: TaxReturnInputDraft): TaxCalculationResult {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const { federal } = result;
  const mode = federal.roundingMode;
  const { text } = mapForm1040Fields(input, result);
  const a = (name: string) => amount(text, name);
  const engine = (cents: number) => printed(cents, mode);

  expect(a(F.line4bIraTaxable) + a(F.line5bPensionsTaxable)).toBe(engine(federal.taxableIraAndPensionCents));
  expect(a(F.line4bIraTaxable)).toBeGreaterThanOrEqual(0n);
  if (text[F.line4aIraDistributions] !== undefined) expect(a(F.line4aIraDistributions)).toBeGreaterThan(a(F.line4bIraTaxable));
  if (text[F.line5aPensionsAnnuities] !== undefined) expect(a(F.line5aPensionsAnnuities)).toBeGreaterThan(a(F.line5bPensionsTaxable));
  const line9 = [
    F.line1zTotalWages,
    F.line2bTaxableInterest,
    F.line3bOrdinaryDividends,
    F.line4bIraTaxable,
    F.line5bPensionsTaxable,
    F.line7aCapitalGainLoss,
    F.line8OtherIncome,
  ].reduce((sum, name) => sum + a(name), 0n);
  expect(a(F.line9TotalIncome)).toBe(line9);
  expect(a(F.line9TotalIncome)).toBe(engine(federal.totalIncomeCents));
  expect(a(F.line11aAgi)).toBe(a(F.line9TotalIncome) - a(F.line10Adjustments));
  expect(a(F.line11bAgiPage2)).toBe(a(F.line11aAgi));
  expect(a(F.line13bScheduleOneADeductions)).toBe(engine(federal.obbbDeductionsCents));
  expect(a(F.line14TotalDeductions)).toBe(a(F.line12eDeduction) + a(F.line13aQbiDeduction) + a(F.line13bScheduleOneADeductions));
  expect(a(F.line15TaxableIncome)).toBe(max0(a(F.line11bAgiPage2) - a(F.line14TotalDeductions)));
  expect(a(F.line17Schedule2Part1)).toBe(engine(federal.amtCents));
  expect(a(F.line18TaxPlusSch2)).toBe(a(F.line16Tax) + a(F.line17Schedule2Part1));
  expect(a(F.line20Schedule3Credits)).toBe(
    engine(federal.foreignTaxCreditCents) + engine(federal.childAndDependentCareCreditCents) + engine(federal.priorYearAmtCreditUsedCents),
  );
  expect(a(F.line21TotalCredits)).toBe(a(F.line19ChildTaxCredit) + a(F.line20Schedule3Credits));
  expect(a(F.line22TaxAfterCredits)).toBe(max0(a(F.line18TaxPlusSch2) - a(F.line21TotalCredits)));
  expect(a(F.line23OtherTaxes)).toBe(
    engine(federal.seTaxCents) +
      engine(federal.niitCents) +
      engine(federal.additionalMedicareTaxCents) +
      engine(federal.earlyDistributionPenaltyCents),
  );
  expect(a(F.line24TotalTax)).toBe(a(F.line22TaxAfterCredits) + a(F.line23OtherTaxes));
  expect(a(F.line24TotalTax)).toBe(engine(federal.totalTaxCents));

  const includesSpouse = input.filingStatus === "mfj";
  const withheld1099 = [
    ...input.form1099Ints.filter((form) => includesSpouse || form.owner !== "spouse"),
    ...input.form1099Divs.filter((form) => includesSpouse || form.owner !== "spouse"),
    ...input.form1099Rs.filter((form) => includesSpouse || form.owner !== "spouse"),
    ...input.form1099Miscs.filter((form) => includesSpouse || miscOwner(form, input) !== "spouse"),
    ...input.form1099Necs.filter((form) => includesSpouse || form.owner !== "spouse"),
    ...input.ssa1099s
      .filter((form) => includesSpouse || form.recipient !== "spouse")
      .map((form) => ({ box4FedWithheldCents: form.box6FederalTaxWithheldCents })),
  ].reduce((sum, form) => sum + form.box4FedWithheldCents, 0);
  expect(a(F.line25bForm1099Withholding)).toBe(engine(withheld1099));
  expect(a(F.line25aW2Withholding)).toBeGreaterThanOrEqual(0n);
  expect(a(F.line25dTotalWithholding)).toBe(a(F.line25aW2Withholding) + a(F.line25bForm1099Withholding) + a(F.line25cOtherWithholding));
  expect(a(F.line33TotalPayments)).toBe(a(F.line25dTotalWithholding) + a(F.line26EstimatedPayments) + a(F.line32OtherPayments));
  const balance = a(F.line33TotalPayments) - a(F.line24TotalTax);
  expect(a(F.line34Overpayment)).toBe(max0(balance));
  expect(a(F.line35aRefunded)).toBe(max0(max0(balance) - a(F.line38EstimatedTaxPenalty)));
  expect(a(F.line37AmountOwed)).toBe(max0(a(F.line38EstimatedTaxPenalty) - balance));
  return result;
}

describe("Form 1040 PDF line identities across B1/B2/B4 forms", () => {
  it("reconcile every printed line in cents and whole-dollar modes", () => {
    const hits = { amt: 0, amtCredit: 0, care: 0, obbb: 0, penalty: 0, ira: 0, pension: 0, other: 0, wholeDollar: 0 };
    runProperty({
      name: "Form 1040 identities with 1099-R/8606/5329, NEC/MISC, 6251/8801, 2441 and Schedule 1-A",
      runs: 600,
      baseSeed: 104_025,
      generate: makeBFormsReturn,
      check: (draft) => {
        const { federal } = assertForm1040Identities(draft);
        const text = mapForm1040Fields(draft, calculateReturn(draft)).text;
        hits.amt += Number(federal.amtCents > 0);
        hits.amtCredit += Number(federal.priorYearAmtCreditUsedCents > 0);
        hits.care += Number(federal.childAndDependentCareCreditCents > 0);
        hits.obbb += Number(federal.obbbDeductionsCents > 0);
        hits.penalty += Number(federal.earlyDistributionPenaltyCents > 0);
        hits.ira += Number(amount(text, F.line4bIraTaxable) > 0n);
        hits.pension += Number(amount(text, F.line5bPensionsTaxable) > 0n);
        hits.other += Number(federal.otherIncomeCents > 0);
        hits.wholeDollar += Number(federal.roundingMode === "wholeDollar");
      },
    });
    for (const [path, count] of Object.entries(hits)) expect([path, count >= 20]).toEqual([path, true]);
  }, 15_000);

  it("keeps each B-form amount out of neighboring lines", () => {
    for (const roundingMode of ROUNDING_MODES) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 12_000_000, box2FedWithheldCents: 4_000_000 }],
        form1099Rs: [
          {
            id: "ira",
            payer: "Synthetic",
            box1GrossDistributionCents: 1_000_050,
            box4FedWithheldCents: 100_000,
            box7DistributionCode: "1",
            iraSepSimple: true,
          },
          {
            id: "pen",
            payer: "Synthetic",
            box1GrossDistributionCents: 2_000_000,
            box2aTaxableAmountCents: 1_500_049,
            box4FedWithheldCents: 200_000,
            box7DistributionCode: "7",
          },
        ],
        form1099Necs: [{ id: "nec", payer: "Synthetic", box1NonemployeeCompensationCents: 500_000, box4FedWithheldCents: 50_000 }],
        form1099Miscs: [{ id: "misc", payer: "Synthetic", box3OtherIncomeCents: 300_000, box4FedWithheldCents: 30_000 }],
        isoBargainElementCents: 40_000_000,
        dependentCareExpensesCents: 600_000,
        dependentCareQualifyingPersons: 2,
        obbbDeductions: { qualifiedTipsCents: 500_000, primaryAge65OrOlder: true },
      };
      assertForm1040Identities(draft);
      const input = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(input);
      const { text, warnings } = mapForm1040Fields(input, result);
      const fmt = (cents: number) => formatIrsDollarString(cents, roundingMode);
      expect(result.federal.amtCents).toBeGreaterThan(0);
      expect(result.federal.obbbDeductionsCents).toBeGreaterThan(0);
      expect(result.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
      expect(text[F.line25bForm1099Withholding]).toBe(fmt(380_000));
      expect(text[F.line25aW2Withholding]).toBe(fmt(4_000_000));
      expect(text[F.line4bIraTaxable]).toBe(fmt(1_000_050));
      expect(text[F.line5aPensionsAnnuities]).toBe(fmt(2_000_000));
      expect(text[F.line5bPensionsTaxable]).toBe(fmt(1_500_049));
      expect(text[F.line4aIraDistributions]).toBeUndefined();
      expect(warnings.join("\n")).toMatch(/Schedule 1-A.*line 13b/);
      expect(warnings.join("\n")).toMatch(/Form 6251 and Schedule 2, Part I.*line 17/);
      expect(warnings.join("\n")).toMatch(/Schedule SE.*Form 5329.*line 23/);
      expect(warnings.join("\n")).toMatch(/Schedule 3 for Form 2441.*line 20/);
    }
  });

  it("exports line 12a/12d claimable, blind, and age-65 checkboxes from the calculation inputs", () => {
    runProperty({
      name: "Form1040_standard_deduction_checkboxes",
      runs: 12,
      baseSeed: 0x1040_1204,
      generate: (rng) => rng.int(0, 63),
      check: (bits) => {
        const primaryBlind = (bits & 1) !== 0;
        const spouseBlind = (bits & 2) !== 0;
        const primaryClaimable = (bits & 4) !== 0;
        const spouseClaimable = (bits & 8) !== 0;
        const primaryAge = (bits & 16) !== 0 ? 70 : 40;
        const spouseAge = (bits & 32) !== 0 ? 70 : 40;
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
          primaryBlind,
          spouseBlind,
          primaryClaimable,
          spouseClaimable,
          primaryAge,
          spouseAge,
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const { checkboxes } = mapForm1040Fields(input, result);
        expect(checkboxes[F.line12aPrimaryClaimable]).toBe(primaryClaimable);
        expect(checkboxes[F.line12aSpouseClaimable]).toBe(spouseClaimable);
        expect(checkboxes[F.line12dPrimaryBlind]).toBe(primaryBlind);
        expect(checkboxes[F.line12dSpouseBlind]).toBe(spouseBlind);
        expect(checkboxes[F.line12dPrimaryBorn65]).toBe(primaryAge >= 65);
        expect(checkboxes[F.line12dSpouseBorn65]).toBe(spouseAge >= 65);
        expect(result.invariants).toEqual([]);
      },
    });
    const plain = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
    });
    const plainBoxes = mapForm1040Fields(plain, calculateReturn(plain)).checkboxes;
    expect(plainBoxes[F.line12aPrimaryClaimable]).toBe(false);
    expect(plainBoxes[F.line12dPrimaryBlind]).toBe(false);
    expect(plainBoxes[F.line12dPrimaryBorn65]).toBe(false);
  });

  it("keeps the age-65 checkbox unchecked when explicit age contradicts the age-65 flag", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      primaryAge: 64,
      spouseAge: 64,
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
    };
    const contradictory: TaxReturnInputDraft = { ...base, obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true } };
    const input = TaxReturnInputSchema.parse(contradictory);
    const result = calculateReturn(input);
    const fields = mapForm1040Fields(input, result);
    expect(fields.checkboxes[F.line12dPrimaryBorn65]).toBe(false);
    expect(fields.checkboxes[F.line12dSpouseBorn65]).toBe(false);
    const plain = calculateReturn(TaxReturnInputSchema.parse(base));
    expect(result.federal.deductionCents).toBe(plain.federal.deductionCents);
    expect(result.federal.obbbDeductionsCents).toBe(plain.federal.obbbDeductionsCents);
    reconcileOfficialPdfFields(contradictory, result, { form1040: fields });
    expect(result.invariants).toEqual([]);
  });

  it("exports QSS instead of MFJ and line 12b spouse-itemizes, and reconciliation rejects swapped boxes", () => {
    const wages = { id: "w", owner: "primary" as const, employer: "Synthetic", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 };
    const qssDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      state: "none",
      spouseBlind: true,
      spouseAge: 70,
      spouseClaimable: true,
      w2s: [wages],
    };
    const qssInput = TaxReturnInputSchema.parse(qssDraft);
    const qssResult = calculateReturn(qssInput);
    const qssFields = mapForm1040Fields(qssInput, qssResult);
    expect(qssFields.checkboxes[F.filingStatusQss]).toBe(true);
    expect(qssFields.checkboxes[F.filingStatusMfj]).toBe(false);
    expect(qssFields.checkboxes[F.line12dSpouseBlind]).toBe(false);
    expect(qssFields.checkboxes[F.line12dSpouseBorn65]).toBe(false);
    expect(qssFields.checkboxes[F.line12aSpouseClaimable]).toBe(false);
    expect(qssFields.checkboxes[F.line12bSpouseItemizes]).toBe(false);
    reconcileOfficialPdfFields(qssDraft, qssResult, { form1040: qssFields });
    const swapped = structuredClone(qssFields);
    swapped.checkboxes[F.filingStatusQss] = false;
    swapped.checkboxes[F.filingStatusMfj] = true;
    expect(() => reconcileOfficialPdfFields(qssDraft, qssResult, { form1040: swapped })).toThrow();

    for (const [spouseItemizes, expected] of [
      [true, true],
      [false, false],
    ] as const) {
      const mfsDraft: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "mfs", spouseItemizes, state: "none", w2s: [wages] };
      const mfsInput = TaxReturnInputSchema.parse(mfsDraft);
      const mfsResult = calculateReturn(mfsInput);
      const mfsFields = mapForm1040Fields(mfsInput, mfsResult);
      expect(mfsFields.checkboxes[F.line12bSpouseItemizes]).toBe(expected);
      expect(mfsFields.checkboxes[F.filingStatusMfs]).toBe(true);
      expect(mfsFields.checkboxes[F.filingStatusQss]).toBe(false);
      reconcileOfficialPdfFields(mfsDraft, mfsResult, { form1040: mfsFields });
    }
    const mfjSpo = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", spouseItemizes: true, state: "none", w2s: [wages] });
    expect(mapForm1040Fields(mfjSpo, calculateReturn(mfjSpo)).checkboxes[F.line12bSpouseItemizes]).toBe(false);
  });
});
