import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  FORM_6252_FIELDS,
  FORM_8396_FIELDS,
  FORM_8815_FIELDS,
  FORM_8824_FIELDS,
  FORM_8839_FIELDS,
  fillOfficialIrsForms,
  formatIrsDollarString,
  mapForm6252Fields,
  mapForm8396Fields,
  mapForm8815Fields,
  mapForm8824Fields,
  mapForm8839Fields,
  type OfficialIrsTemplates,
} from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_DIR = resolve("assets/forms/2025");
const KEYS = ["f6252", "f8815", "f8824", "f8396", "f8839"] as const;
const HAS_ALL = KEYS.every((key) => existsSync(resolve(FORM_DIR, `${key}.pdf`))) && existsSync(resolve(FORM_DIR, "f1040.pdf"));

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
}

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 25_000_00, box2FedWithheldCents: 2_000_00 }],
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

const installmentSale = {
  form6252: {
    description: "Example land contract",
    sellingPriceCents: 100_000_00,
    mortgagesAssumedCents: 50_000_00,
    adjustedBasisCents: 30_000_00,
    sellingExpensesCents: 2_000_00,
    depreciationRecaptureCents: 5_000_00,
    paymentsReceivedCurrentYearCents: 10_000_00,
    isYearOfSale: true,
    term: "long" as const,
  },
};

const likeKindExchange = {
  form8824: {
    relinquishedBasisCents: 50_000_00,
    likeKindFmvReceivedCents: 80_000_00,
    cashBootReceivedCents: 10_000_00,
    bootPaidCents: 5_000_00,
    liabilitiesRelievedCents: 20_000_00,
    liabilitiesAssumedCents: 8_000_00,
    exchangeExpensesCents: 2_000_00,
    depreciationRecaptureCents: 3_000_00,
    unrecapturedSection1250GainCents: 4_000_00,
    isRealProperty: true,
  },
};

describe("2025 Forms 6252, 8815, 8824, 8396, and 8839 PDF field mappers", () => {
  it.skipIf(!HAS_ALL)("every exported field name exists and is editable in the official 2025 PDFs", async () => {
    const expectations: Array<[string, string[], string[]]> = [
      [
        "f6252",
        Object.values(FORM_6252_FIELDS).filter((name) => !name.includes("c1_")),
        Object.values(FORM_6252_FIELDS).filter((name) => name.includes("c1_")),
      ],
      ["f8815", Object.values(FORM_8815_FIELDS), []],
      [
        "f8824",
        Object.values(FORM_8824_FIELDS).filter((name) => !name.includes("c1_")),
        Object.values(FORM_8824_FIELDS).filter((name) => name.includes("c1_")),
      ],
      ["f8396", Object.values(FORM_8396_FIELDS), []],
      [
        "f8839",
        Object.values(FORM_8839_FIELDS)
          .flatMap((value) => (Array.isArray(value) ? value : [value]))
          .filter((name): name is string => typeof name === "string" && !name.includes("c1_")),
        Object.values(FORM_8839_FIELDS).filter((name): name is string => typeof name === "string" && name.includes("c1_")),
      ],
    ];
    for (const [key, textNames, checkboxNames] of expectations) {
      const doc = await PDFDocument.load(loadTemplate(key), { parseSpeed: ParseSpeeds.Fastest });
      const fields = new Map(
        doc
          .getForm()
          .getFields()
          .map((field) => [field.getName(), field]),
      );
      for (const name of textNames) {
        const field = fields.get(name);
        expect(field, `${key} ${name}`).toBeInstanceOf(PDFTextField);
        expect(field?.isReadOnly(), `${key} ${name}`).toBe(false);
      }
      for (const name of checkboxNames) {
        const field = fields.get(name);
        expect(field, `${key} ${name}`).toBeInstanceOf(PDFCheckBox);
        expect(field?.isReadOnly(), `${key} ${name}`).toBe(false);
      }
    }
  });

  it("maps Form 6252 gross profit, contract price, and installment gain from the tax engine", () => {
    const { input, result } = parseAndCalc(installmentSale);
    const form = result.federal.form6252!;
    const mapped = mapForm6252Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_6252_FIELDS.description]).toBe("Example land contract");
    expect(mapped.checkboxes[FORM_6252_FIELDS.relatedPartyNo]).toBe(true);
    expect(mapped.text[FORM_6252_FIELDS.line5SellingPrice]).toBe(formatIrsDollarString(form.sellingPriceCents, "wholeDollar"));
    expect(mapped.text[FORM_6252_FIELDS.line13InstallmentBasis]).toBe(formatIrsDollarString(form.installmentBasisCents, "wholeDollar"));
    expect(mapped.text[FORM_6252_FIELDS.line16GrossProfit]).toBe(formatIrsDollarString(form.grossProfitCents, "wholeDollar"));
    expect(mapped.text[FORM_6252_FIELDS.line18ContractPrice]).toBe(formatIrsDollarString(form.contractPriceCents, "wholeDollar"));
    expect(mapped.text[FORM_6252_FIELDS.line19GrossProfitRatio]).toBe("1.0000");
    expect(mapped.text[FORM_6252_FIELDS.line22CurrentYearTotalPayments]).toBe(
      formatIrsDollarString(form.currentYearTotalPaymentsCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_6252_FIELDS.line24TotalRecognizedGain]).toBe(
      formatIrsDollarString(form.totalRecognizedGainCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_6252_FIELDS.line25OrdinaryRecapture]).toBe(formatIrsDollarString(form.ordinaryRecaptureCents, "wholeDollar"));
    expect(mapped.text[FORM_6252_FIELDS.line26InstallmentGain]).toBe(
      formatIrsDollarString(form.recognizedInstallmentGainCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_6252_FIELDS.line26InstallmentGain]).toBe(
      formatIrsDollarString(form.recognizedLongTermGainCents, "wholeDollar"),
    );
  });

  it("blocks a related-party installment sale instead of silently omitting Part III", () => {
    const { input, result } = parseAndCalc({ form6252: { ...installmentSale.form6252, relatedParty: true } });
    expect(mapForm6252Fields(input, result).divergence?.code).toBe("FORM_6252_RELATED_PARTY_REQUIRED");
  });

  it("maps Form 8815 exclusion lines and blocks when the exclusion was capped at taxable interest", () => {
    const draft: Partial<TaxReturnInputDraft> = {
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 3_000_00 }],
      form8815: {
        totalProceedsCents: 10_000_00,
        interestRedeemedCents: 1_000_00,
        qualifiedHigherEducationExpensesCents: 12_000_00,
        ownerAge24BeforeIssue: true,
      },
    };
    const { input, result } = parseAndCalc(draft);
    const form = result.federal.form8815!;
    expect(form.appliedExclusionCents).toBeGreaterThan(0);
    const mapped = mapForm8815Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8815_FIELDS.line4NetQualifiedExpenses]).toBe(
      formatIrsDollarString(form.netQualifiedExpensesCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_8815_FIELDS.line13PhaseoutReduction]).toBe(formatIrsDollarString(form.phaseoutReductionCents, "wholeDollar"));
    expect(mapped.text[FORM_8815_FIELDS.line14ExcludableInterest]).toBe(formatIrsDollarString(form.excludableInterestCents, "wholeDollar"));
    expect(mapped.text[FORM_8815_FIELDS.line14ExcludableInterest]).toBe(formatIrsDollarString(form.appliedExclusionCents, "wholeDollar"));

    const capped = parseAndCalc({ form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 100_00 }], form8815: draft.form8815 });
    expect(capped.result.federal.form8815!.excludableInterestCents).toBeGreaterThan(capped.result.federal.form8815!.appliedExclusionCents);
    expect(mapForm8815Fields(capped.input, capped.result).divergence?.code).toBe("FORM_8815_EXCLUSION_CAPPED");
  });

  it("maps Form 8824 realized, recognized, deferred gain and replacement basis", () => {
    const { input, result } = parseAndCalc(likeKindExchange);
    const form = result.federal.form8824!;
    const mapped = mapForm8824Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.checkboxes[FORM_8824_FIELDS.line7RelatedPartyNo]).toBe(true);
    expect(mapped.text[FORM_8824_FIELDS.line15BootReceived]).toBe(formatIrsDollarString(form.netBootReceivedCents, "wholeDollar"));
    expect(mapped.text[FORM_8824_FIELDS.line19RealizedGainOrLoss]).toBe(formatIrsDollarString(form.realizedGainOrLossCents, "wholeDollar"));
    expect(mapped.text[FORM_8824_FIELDS.line21OrdinaryRecapture]).toBe(formatIrsDollarString(form.ordinaryRecaptureCents, "wholeDollar"));
    expect(mapped.text[FORM_8824_FIELDS.line23RecognizedGain]).toBe(formatIrsDollarString(form.recognizedGainCents, "wholeDollar"));
    expect(mapped.text[FORM_8824_FIELDS.line24DeferredGainOrLoss]).toBe(
      formatIrsDollarString(form.deferredGainCents - form.deferredLossCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_8824_FIELDS.line25BasisReceived]).toBe(formatIrsDollarString(form.newBasisCents, "wholeDollar"));
  });

  it("blocks related-party and non-real-property like-kind exchanges", () => {
    const related = parseAndCalc({ form8824: { ...likeKindExchange.form8824, relatedParty: true } });
    expect(mapForm8824Fields(related.input, related.result).divergence?.code).toBe("FORM_8824_RELATED_PARTY_REQUIRED");
    const nonReal = parseAndCalc({ form8824: { ...likeKindExchange.form8824, isRealProperty: false } });
    expect(mapForm8824Fields(nonReal.input, nonReal.result).divergence?.code).toBe("FORM_8824_NON_REAL_PROPERTY_REQUIRED");
  });

  it("maps Form 8396 current-year credit, carryforwards in, and carryforwards out", () => {
    const { input, result } = parseAndCalc({
      form8396: {
        mortgageInterestPaidCents: 10_000_00,
        certificateCreditRatePercent: 20,
        carryforwardFromThreeYearsAgoCents: 1_000_00,
        carryforwardFromTwoYearsAgoCents: 2_000_00,
        carryforwardFromOneYearAgoCents: 3_000_00,
      },
      ...installmentSale,
    });
    const form = result.federal.individualBreaks!.form8396!;
    expect(form.creditCents).toBeLessThan(form.tentativeCreditCents);
    const mapped = mapForm8396Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8396_FIELDS.line2CertificateCreditRatePercent]).toBe("20");
    expect(mapped.text[FORM_8396_FIELDS.line3CurrentYearCredit]).toBe(formatIrsDollarString(form.currentYearCreditCents, "wholeDollar"));
    expect(mapped.text[FORM_8396_FIELDS.line7TentativeCredit]).toBe(formatIrsDollarString(form.tentativeCreditCents, "wholeDollar"));
    expect(mapped.text[FORM_8396_FIELDS.line9Credit]).toBe(formatIrsDollarString(form.creditCents, "wholeDollar"));
    expect(mapped.text[FORM_8396_FIELDS.line14CarryforwardOutOneYearAgo]).toBe(
      formatIrsDollarString(form.carryforwardOutFromOneYearAgoCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_8396_FIELDS.line16CarryforwardOutTwoYearsAgo]).toBe(
      formatIrsDollarString(form.carryforwardOutFromTwoYearsAgoCents, "wholeDollar"),
    );
  });

  it("maps Form 8839 per-child and total adoption credit lines, splits a fourth child onto a second copy, and rejects over-cap children", () => {
    const { input, result } = parseAndCalc({
      adoptionCredit: {
        children: [
          { id: "Kid One", qualifiedExpensesCents: 10_000_00 },
          { id: "Kid Two", specialNeedsFinalized: true, qualifiedExpensesCents: 8_000_00, priorYearExpensesCents: 1_000_00 },
        ],
        carryforwards: [{ originYear: 2023, amountCents: 500_00 }],
      },
    });
    const form = result.federal.individualBreaks!.adoptionCredit!;
    const mapped = mapForm8839Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8839_FIELDS.line2MaxPerChild[0] as string]).toBe(
      formatIrsDollarString(form.children[0]!.maxCreditCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_8839_FIELDS.line3PriorYearAmounts[1] as string]).toBe("1,000");
    expect(mapped.text[FORM_8839_FIELDS.line6SmallerOfLine4OrLine5[1] as string]).toBe(
      formatIrsDollarString(form.children[1]!.tentativeCreditCents, "wholeDollar"),
    );
    expect(mapped.checkboxes[FORM_8839_FIELDS.line3PriorYearNo]).toBeUndefined();
    expect(mapped.checkboxes[FORM_8839_FIELDS.line3PriorYearYes]).toBe(true);
    expect(mapped.text[FORM_8839_FIELDS.line13RefundableCredit]).toBe(formatIrsDollarString(form.refundableCreditCents, "wholeDollar"));
    expect(mapped.text[FORM_8839_FIELDS.line15CarryforwardIn]).toBe(formatIrsDollarString(form.eligibleCarryforwardCents, "wholeDollar"));
    expect(mapped.text[FORM_8839_FIELDS.line18NonrefundableCredit]).toBe(
      formatIrsDollarString(form.nonrefundableCreditCents, "wholeDollar"),
    );

    const phasedOut = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 279_190_00, box2FedWithheldCents: 60_000_00 }],
      adoptionCredit: { children: [{ id: "Kid One", qualifiedExpensesCents: 10_000_00 }] },
    });
    const phasedMapped = mapForm8839Fields(phasedOut.input, phasedOut.result);
    expect(phasedMapped.checkboxes[FORM_8839_FIELDS.line3PriorYearNo]).toBe(true);
    expect(phasedMapped.checkboxes[FORM_8839_FIELDS.line3PriorYearYes]).toBeUndefined();
    expect(phasedMapped.checkboxes[FORM_8839_FIELDS.line8Yes]).toBe(true);
    expect(phasedMapped.text[FORM_8839_FIELDS.line9RatioWhole]).toBe("0");
    expect(phasedMapped.text[FORM_8839_FIELDS.line9RatioDecimal]).toBe("500");

    const fourChildren = parseAndCalc({
      adoptionCredit: { children: [1, 2, 3, 4].map((index) => ({ id: `Kid ${index}`, qualifiedExpensesCents: 5_000_00 })) },
    });
    const fourMapped = mapForm8839Fields(fourChildren.input, fourChildren.result);
    expect(fourMapped.divergence).toBeUndefined();
    expect(fourMapped.extraCopies?.length).toBe(1);

    const overCapResult = structuredClone(result);
    const overCapForm = overCapResult.federal.individualBreaks!.adoptionCredit!;
    overCapForm.children[0]!.refundableCreditCents += 1_000_00;
    overCapForm.children[0]!.nonrefundableCreditCents -= 1_000_00;
    overCapForm.children[1]!.refundableCreditCents -= 1_000_00;
    overCapForm.children[1]!.nonrefundableCreditCents += 1_000_00;
    expect(mapForm8839Fields(input, overCapResult).divergence?.code).toBe("FORM_8839_MISMATCH");

    const totalMismatchResult = structuredClone(result);
    totalMismatchResult.federal.individualBreaks!.adoptionCredit!.children[1]!.refundableCreditCents -= 1_000_00;
    expect(mapForm8839Fields(input, totalMismatchResult).divergence?.code).toBe("FORM_8839_MISMATCH");

    const line14MismatchResult = structuredClone(result);
    const line14Form = line14MismatchResult.federal.individualBreaks!.adoptionCredit!;
    line14Form.children[0]!.nonrefundableCreditCents += 100_00;
    expect(mapForm8839Fields(input, line14MismatchResult).divergence?.code).toBe("FORM_8839_MISMATCH");
  });

  it.skipIf(!HAS_ALL)("fills and round-trips all five supporting PDFs in strict mode", async () => {
    const { input, result } = parseAndCalc({
      ...installmentSale,
      ...likeKindExchange,
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 3_000_00 }],
      form8815: {
        totalProceedsCents: 10_000_00,
        interestRedeemedCents: 1_000_00,
        qualifiedHigherEducationExpensesCents: 12_000_00,
        ownerAge24BeforeIssue: true,
      },
      form8396: {
        mortgageInterestPaidCents: 10_000_00,
        certificateCreditRatePercent: 20,
        carryforwardFromThreeYearsAgoCents: 1_000_00,
        carryforwardFromTwoYearsAgoCents: 2_000_00,
        carryforwardFromOneYearAgoCents: 3_000_00,
      },
      adoptionCredit: { children: [{ id: "Kid One", qualifiedExpensesCents: 10_000_00 }] },
    });
    const templates: OfficialIrsTemplates = {
      f1040: loadTemplate("f1040"),
      f1040sb: loadTemplate("f1040sb"),
      f1040sd: loadTemplate("f1040sd"),
      f8949: loadTemplate("f8949"),
      f1040s1: loadTemplate("f1040s1"),
      f1040s2: loadTemplate("f1040s2"),
      f1040s3: loadTemplate("f1040s3"),
      f6252: loadTemplate("f6252"),
      f8815: loadTemplate("f8815"),
      f8824: loadTemplate("f8824"),
      f8396: loadTemplate("f8396"),
      f8839: loadTemplate("f8839"),
    };
    const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
    expect(filled.diagnostics).toEqual([]);
    for (const key of KEYS) expect(filled.attachedForms, key).toContain(key);

    const readText = async (key: (typeof KEYS)[number], field: string) =>
      (await PDFDocument.load(filled.forms[key]!, { parseSpeed: ParseSpeeds.Fastest })).getForm().getTextField(field).getText();
    expect(await readText("f6252", FORM_6252_FIELDS.line26InstallmentGain)).toBe(
      formatIrsDollarString(result.federal.form6252!.recognizedInstallmentGainCents, "wholeDollar"),
    );
    expect(await readText("f8815", FORM_8815_FIELDS.line14ExcludableInterest)).toBe(
      formatIrsDollarString(result.federal.form8815!.appliedExclusionCents, "wholeDollar"),
    );
    expect(await readText("f8824", FORM_8824_FIELDS.line25BasisReceived)).toBe(
      formatIrsDollarString(result.federal.form8824!.newBasisCents, "wholeDollar"),
    );
    expect(await readText("f8396", FORM_8396_FIELDS.line9Credit)).toBe(
      formatIrsDollarString(result.federal.individualBreaks!.form8396!.creditCents, "wholeDollar"),
    );
    expect(await readText("f8839", FORM_8839_FIELDS.line13RefundableCredit)).toBe(
      formatIrsDollarString(result.federal.individualBreaks!.adoptionCredit!.refundableCreditCents, "wholeDollar"),
    );
  });
});
