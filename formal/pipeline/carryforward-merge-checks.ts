import { extractCarryforwardDraft, mergeCarryforwardFields } from "../../src/pipeline/return-merge.js";
import { mergeScheduleAWithSeeding } from "../../src/pipeline/schedule-a-merge.js";
import { Form8606InputSchema, type ScheduleAInput, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary } from "../../src/tax/prior-return-summary.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

export function verifyForm2210AndForm8606Carryforward(): void {
  const summary: PriorYearReturnSummary = {
    source: "carryforward_json",
    filingStatus: "mfj",
    agiCents: 18_500_000,
    totalTaxCents: 999_999,
    shortTermLossCarryforwardCents: 0,
    longTermLossCarryforwardCents: 0,
    qbiLossCarryforwardCents: 0,
    charitableCarryoverCents: 0,
    detectedPayers: [],
    hadBrokerage: false,
    hadBankInterest: false,
    hadSideGig: false,
    hadRetirement: false,
  };
  const partialExisting: TaxReturnInputDraft = { taxYear: 2025, form2210: { priorYearTaxCents: 120_000 } };
  const incomingForm2210: Partial<TaxReturnInputDraft> = {
    form2210: { priorYearTaxCents: 999_999, priorYearAgiCents: 18_500_000, priorYearFilingStatus: "mfj" },
  };
  const mergedPartial = { ...partialExisting, ...mergeCarryforwardFields(partialExisting, incomingForm2210) };
  const appliedPartial = applyPriorReturnSummaryToInput(partialExisting, summary);
  assert(JSON.stringify(mergedPartial.form2210) === JSON.stringify(appliedPartial.form2210), "partial form2210 parity mismatch");
  assert(
    mergedPartial.form2210?.priorYearTaxCents === 120_000 &&
      mergedPartial.form2210?.priorYearAgiCents === 18_500_000 &&
      mergedPartial.form2210?.priorYearFilingStatus === "mfj",
    "mergeCarryforwardFields failed to preserve priorYearTaxCents while filling missing form2210 subfields",
  );
  const withQuarterly = mergeCarryforwardFields(partialExisting, {
    form2210: { priorYearTaxCents: 999_999, priorYearAgiCents: 0, quarterlyEstimatedPaymentsCents: [25_000, 25_000, 25_000, 25_000] },
  });
  assert(
    withQuarterly.form2210?.priorYearTaxCents === 120_000 &&
      withQuarterly.form2210?.priorYearAgiCents === 0 &&
      JSON.stringify(withQuarterly.form2210?.quarterlyEstimatedPaymentsCents) === JSON.stringify([25_000, 25_000, 25_000, 25_000]),
    "mergeCarryforwardFields failed to preserve priorYearTaxCents and adopt 0 AGI + quarterlyEstimatedPaymentsCents",
  );
  const zeroTaxPreserved = mergeCarryforwardFields(
    { taxYear: 2025, form2210: { priorYearTaxCents: 0 } },
    { form2210: { priorYearTaxCents: 500_000, priorYearAgiCents: 18_500_000 } },
  );
  assert(
    zeroTaxPreserved.form2210?.priorYearTaxCents === 0 && zeroTaxPreserved.form2210?.priorYearAgiCents === 18_500_000,
    "mergeCarryforwardFields clobbered explicit 0 priorYearTaxCents",
  );
  const extractedPartial = extractCarryforwardDraft({ form2210: { priorYearTaxCents: 120_000 } });
  assert(
    extractedPartial.form2210?.priorYearTaxCents === 120_000 && extractedPartial.form2210?.priorYearAgiCents === undefined,
    "extractCarryforwardDraft materialized default priorYearAgiCents on partial form2210",
  );
  const extractedNoTax = extractCarryforwardDraft({ form2210: { quarterlyEstimatedPaymentsCents: [25_000, 25_000, 25_000, 25_000] } });
  assert(
    extractedNoTax.form2210?.priorYearTaxCents === undefined &&
      JSON.stringify(extractedNoTax.form2210?.quarterlyEstimatedPaymentsCents) === JSON.stringify([25_000, 25_000, 25_000, 25_000]),
    "extractCarryforwardDraft fabricated priorYearTaxCents or dropped quarterlyEstimatedPaymentsCents",
  );

  for (const key of ["form8606", "spouseForm8606"] as const) {
    const parsedCarryforward = Form8606InputSchema.parse({ priorBasisCents: 200_000 });
    const incomingCurrent = {
      nondeductibleBasisCents: 700_000,
      priorBasisCents: 999_999,
      yearEndTraditionalIraValueCents: 50_000,
      traditionalIraDistributionsCents: 25_000,
      rothConversionCents: 900_000,
    };
    const carrySnap = JSON.stringify(parsedCarryforward);
    const incomingSnap = JSON.stringify(incomingCurrent);
    const mergedUpdate = mergeCarryforwardFields({ [key]: parsedCarryforward }, { [key]: incomingCurrent });
    const mergedForm = mergedUpdate[key];
    assert(
      mergedForm !== undefined &&
        mergedForm !== parsedCarryforward &&
        mergedForm !== incomingCurrent &&
        mergedForm.priorBasisCents === 200_000 &&
        mergedForm.nondeductibleBasisCents === 700_000 &&
        mergedForm.yearEndTraditionalIraValueCents === 50_000 &&
        mergedForm.traditionalIraDistributionsCents === 25_000 &&
        mergedForm.rothConversionCents === 900_000,
      `mergeCarryforwardFields failed five-field merge or clobbered priorBasisCents on ${key}`,
    );
    assert(JSON.stringify(parsedCarryforward) === carrySnap, `mergeCarryforwardFields mutated existing ${key}`);
    assert(JSON.stringify(incomingCurrent) === incomingSnap, `mergeCarryforwardFields mutated incoming ${key}`);
    assert(
      Object.keys(mergeCarryforwardFields({ [key]: mergedForm }, { [key]: incomingCurrent })).length === 0,
      `mergeCarryforwardFields was not idempotent on ${key}`,
    );

    const partialUpdate = mergeCarryforwardFields(
      { [key]: { nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 } },
      { [key]: { priorBasisCents: 200_000, nondeductibleBasisCents: 111_111 } },
    );
    assert(
      partialUpdate[key]?.priorBasisCents === 200_000 &&
        partialUpdate[key]?.nondeductibleBasisCents === 700_000 &&
        partialUpdate[key]?.rothConversionCents === 900_000,
      `reverse partial five-field merge failed on ${key}`,
    );

    const extracted8606 = extractCarryforwardDraft({
      [key]: { nondeductibleBasisCents: 700_000, rothConversionCents: 900_000, priorBasisCents: "bad" },
    });
    assert(
      extracted8606[key]?.nondeductibleBasisCents === 700_000 &&
        extracted8606[key]?.rothConversionCents === 900_000 &&
        extracted8606[key]?.priorBasisCents === undefined,
      `extractCarryforwardDraft failed to preserve valid fields on partially malformed ${key}`,
    );

    const zeroIncoming = { priorBasisCents: 0 };
    const zeroMerged = mergeCarryforwardFields({}, { [key]: zeroIncoming });
    assert(
      zeroMerged[key] !== undefined && zeroMerged[key] !== zeroIncoming && zeroMerged[key]?.priorBasisCents === 0,
      `mergeCarryforwardFields dropped explicit zero ${key} when destination was absent`,
    );
    assert(
      Object.keys(mergeCarryforwardFields(zeroMerged, { [key]: zeroIncoming })).length === 0,
      `mergeCarryforwardFields was not idempotent on explicit zero ${key}`,
    );
  }
}

export function verifyDisjointCarryforwardBatchMerge(): void {
  const disjointBase = {
    taxInput: {
      taxYear: 2025 as const,
      carryoverLedger: {
        version: 1 as const,
        sourceYear: 2024,
        provenance: "calculated" as const,
        entries: [{ kind: "shortTerm" as const, amountCents: 100_000, originYear: 2024, provenance: "calculated" as const }],
        expectedDocuments: [{ form: "brokerage" as const, issuer: "Acme Brokerage" }],
        warnings: [],
      },
      foreignTaxCreditVintages: [{ taxYear: 2023, amountCents: 25_000, basket: "passive" as const }],
    },
    audit: [],
    importWarnings: [],
    totalCostUsd: 0,
  };
  const disjointBatch = {
    taxInput: {
      taxYear: 2025 as const,
      carryoverLedger: {
        version: 1 as const,
        sourceYear: 2024,
        provenance: "calculated" as const,
        entries: [{ kind: "qbi" as const, amountCents: 75_000, originYear: 2024, provenance: "calculated" as const }],
        expectedDocuments: [{ form: "primaryW2" as const, issuer: "Beta Corp" }],
        warnings: [],
      },
      foreignTaxCreditVintages: [{ taxYear: 2024, amountCents: 40_000, basket: "general" as const }],
    },
    files: [new File(["pdf2"], "carryforward-2.pdf", { lastModified: 1_700_000_000_500 })],
  };
  const disjointMerged = mergeIngestBatch(disjointBase, disjointBatch);
  const mergedKinds = disjointMerged.taxInput.carryoverLedger?.entries.map((e) => e.kind) ?? [];
  assert(
    mergedKinds.includes("shortTerm") && mergedKinds.includes("qbi") && mergedKinds.length === 2,
    "mergeIngestBatch dropped distinct incoming carryoverLedger rows",
  );
  assert(
    (disjointMerged.taxInput.carryoverLedger?.expectedDocuments.length ?? 0) === 2,
    "mergeIngestBatch dropped distinct incoming expectedDocuments",
  );
  const mergedVintages = disjointMerged.taxInput.foreignTaxCreditVintages ?? [];
  assert(
    mergedVintages.length === 2 &&
      mergedVintages.some((v) => v.basket === "passive" && v.taxYear === 2023 && v.amountCents === 25_000) &&
      mergedVintages.some((v) => v.basket === "general" && v.taxYear === 2024 && v.amountCents === 40_000),
    "mergeIngestBatch dropped distinct incoming foreignTaxCreditVintages",
  );
  const disjointRemerged = mergeIngestBatch(disjointMerged, disjointBatch);
  assert(disjointRemerged.stats.changed === false, "disjoint carryforward batch re-merge was not idempotent");
}

export function verifySaltSeedingConservation(minimalZeroScheduleA: () => ScheduleAInput): void {
  const seed = (
    base: TaxReturnInputDraft["scheduleA"],
    incoming: TaxReturnInputDraft["scheduleA"],
    baseWithheldCents: number,
    incomingWithheldCents: number,
    mergedWithheldCents: number,
    skippedWithheldCents = 0,
  ) =>
    mergeScheduleAWithSeeding({ base, incoming, baseWithheldCents, incomingWithheldCents, mergedWithheldCents, skippedWithheldCents });
  const autoBase = { ...minimalZeroScheduleA(), stateAndLocalTaxesCents: 500_000, mortgageInterestCents: 1_500_000 };
  assert(
    seed(autoBase, { stateAndLocalTaxesCents: 400_000 }, 500_000, 200_000, 200_000)?.stateAndLocalTaxesCents === 400_000,
    "salt seeding: superseded base withholding leaked into explicit incoming SALT",
  );
  assert(
    seed({ ...autoBase, stateAndLocalTaxesCents: 800_000 }, { stateAndLocalTaxesCents: 400_000 }, 800_000, 200_000, 500_000)
      ?.stateAndLocalTaxesCents === 700_000,
    "salt seeding: partial supersession did not preserve surviving base withholding",
  );
  assert(
    seed(autoBase, { stateAndLocalTaxesCents: 700_000 }, 500_000, 500_000, 500_000, 500_000)?.stateAndLocalTaxesCents === 700_000,
    "salt seeding: duplicate-skip withholding was double-counted or dropped",
  );
  const explicitBase = { ...minimalZeroScheduleA(), stateAndLocalTaxesCents: 400_000, mortgageInterestCents: 1_500_000 };
  assert(
    seed(explicitBase, undefined, 0, 200_000, 200_000) === explicitBase,
    "salt seeding: new withholding mutated explicit base SALT for undefined incoming",
  );
  assert(
    seed(explicitBase, { stateAndLocalTaxesCents: 200_000 }, 0, 200_000, 200_000)?.stateAndLocalTaxesCents === 400_000,
    "salt seeding: auto-seeded incoming mutated explicit base SALT",
  );
  assert(
    seed(explicitBase, undefined, 500_000, 200_000, 200_000) === explicitBase,
    "salt seeding: downward correction mutated explicit base SALT or lost reference equality",
  );
  assert(
    seed(autoBase, { mortgageInterestCents: 300_000 }, 500_000, 220_000, 220_000)?.stateAndLocalTaxesCents === 220_000,
    "salt seeding: omitted incoming SALT wiped out replacement withholding",
  );
}
