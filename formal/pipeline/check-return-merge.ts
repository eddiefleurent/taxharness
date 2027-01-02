import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CARRYFORWARD_FIELD_REGISTRY,
  extractCarryforwardDraft,
  hasNonSaltScheduleA,
  mergeCarryforwardFields,
  mergeScheduleA,
  RECORD_KINDS,
  SCHEDULE_A_MERGE_STRATEGIES,
} from "../../src/pipeline/return-merge.js";
import { mergeScheduleAWithSeeding } from "../../src/pipeline/schedule-a-merge.js";
import {
  Form2210InputSchema,
  type ScheduleAInput,
  ScheduleAInputSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary } from "../../src/tax/prior-return-summary.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { assertSupplementalConservation } from "../conservation/conservation-harness.js";
import { assertConservationRegistryExhaustive } from "../conservation/conservation-registry.js";
import { verifyDisjointCarryforwardBatchMerge } from "./carryforward-merge-checks.js";
import { verifySubmitRecordMerge } from "./submit-record-merge.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

const RETURN_MERGE_ANCHORS = ['from "./return-merge-schedule-a.js";'] as const;

const RETURN_MERGE_SCHEDULE_A_ANCHORS = [
  "export const SCHEDULE_A_MERGE_STRATEGIES: Record<keyof ScheduleAInput, ScheduleAMergeStrategy> = {",
  "function assertScheduleAStrategiesExhaustive(): void {",
  "const schemaKeys = Object.keys(ScheduleAInputSchema.shape).sort();",
  "assertScheduleAStrategiesExhaustive();",
  'function hasIncomingScheduleAUpdate(scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]>): boolean {',
  "export function mergeScheduleA(",
  "if (!hasIncomingScheduleAUpdate(incoming)) return existing;",
  "for (const field of SCHEDULE_A_REQUIRED_CENT_FIELDS) next[field] = sumSafeCents([existing[field] ?? 0, incoming[field] ?? 0]);",
  "for (const field of SCHEDULE_A_OPTIONAL_CENT_FIELDS) {",
  "const investmentInterest = mergeInvestmentInterest(existing.investmentInterest, incoming.investmentInterest);",
  "next.mortgagePreDec2017Grandfathered = Boolean(existing.mortgagePreDec2017Grandfathered || incoming.mortgagePreDec2017Grandfathered);",
  "export const CARRYFORWARD_FIELD_REGISTRY = {",
  'form2210: "form2210_fields",',
  'nolCarryforward: "nol_carryforward",',
  'carryoverLedger: "carryover_ledger",',
  'foreignTaxCreditVintages: "ftc_vintages",',
  "assertForm2210FieldsExhaustive();",
  "function mergeForm2210(",
  "export function mergeCarryforwardFields(",
  "const form2210 = mergeForm2210(existing.form2210, incoming.form2210);",
  'const ledgerMerge = mergeCarryoverLedgers(existing.carryoverLedger, incoming.carryoverLedger, { policy: "keep_existing", reconcileAggregates: true, retainedScalars: effectiveDraft });',
  'const vintageMerge = mergeForeignTaxCreditVintages(existing.foreignTaxCreditVintages, incoming.foreignTaxCreditVintages, { policy: "keep_existing", ...(effectiveTaxYear !== undefined ? { taxYear: effectiveTaxYear } : {}), existingScalars: effectiveDraft });',
  "export function extractCarryforwardDraft(raw: Readonly<Record<string, unknown>>): CarryforwardDraft {",
] as const;

const EXPECTED_CARRYFORWARD_KEYS = [
  "priorShortTermLossCarryforwardCents", "priorLongTermLossCarryforwardCents", "priorQbiLossCarryforwardCents",
  "priorQbiSstbLossCarryforwardCents", "priorYearAmtCreditCents", "form2210", "form8606", "spouseForm8606",
  "nolCarryforward", "carryoverLedger", "foreignTaxCreditVintages",
] as const;

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function compactCode(text: string): string {
  return text
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, "")
    .replace(/,([)\]}])/g, "$1");
}

function checkOrderedAnchors(relPath: string, source: string, snippets: readonly string[]): void {
  const compacted = compactCode(source);
  let cursor = -1;
  for (const snippet of snippets) {
    const needle = compactCode(snippet).replace(/,$/, "");
    assert(needle.length > 0, `drift: ${relPath} has an empty anchor`);
    const found = compacted.indexOf(needle, cursor + 1);
    assert(found >= 0, `drift: ${relPath} is missing ordered anchor \`${snippet}\``);
    cursor = found;
  }
}

function extractObjectKeys(source: string, marker: string, label: string): string[] {
  const start = source.indexOf(marker);
  assert(start >= 0, `drift: could not locate ${label}`);
  const openBrace = source.indexOf("{", start);
  let depth = 0;
  let end = -1;
  const keys: string[] = [];
  let lineStart = openBrace + 1;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    } else if (ch === "\n" && depth === 1) {
      const line = source.slice(lineStart, i).trim();
      const match = /^([A-Za-z0-9_]+)\s*:/.exec(line);
      if (match?.[1]) keys.push(match[1]);
      lineStart = i + 1;
    }
  }
  assert(end > openBrace, `drift: unterminated ${label}`);
  return keys;
}

function extractScheduleASchemaKeys(schemaSource: string, healthGivingSchemaSource: string): string[] {
  const baseKeys = extractObjectKeys(
    schemaSource,
    "export const ScheduleAInputSchema = z.object({",
    "ScheduleAInputSchema in src/tax/core/schemas-forms.ts",
  );
  const extraKeys = schemaSource.includes("...SCHEDULE_A_HEALTH_GIVING_FIELDS")
    ? extractObjectKeys(
        healthGivingSchemaSource,
        "export const SCHEDULE_A_HEALTH_GIVING_FIELDS = {",
        "SCHEDULE_A_HEALTH_GIVING_FIELDS in src/tax/core/schemas-health-giving.ts",
      )
    : [];
  return [...baseKeys, ...extraKeys].sort();
}

function verifyExhaustiveness(schemaSource: string, healthGivingSchemaSource: string, form2210SchemaSource: string): void {
  const runtimeKeys = Object.keys(ScheduleAInputSchema.shape).sort((a, b) => a.localeCompare(b));
  const strategyKeys = Object.keys(SCHEDULE_A_MERGE_STRATEGIES).sort((a, b) => a.localeCompare(b));
  const sourceKeys = extractScheduleASchemaKeys(schemaSource, healthGivingSchemaSource);
  assert(JSON.stringify(runtimeKeys) === JSON.stringify(strategyKeys), `exhaustiveness: runtime ScheduleA keys != strategies`);
  assert(JSON.stringify(sourceKeys) === JSON.stringify(strategyKeys), `exhaustiveness: source ScheduleA keys != strategies`);
  const carryKeys = Object.keys(CARRYFORWARD_FIELD_REGISTRY).sort((a, b) => a.localeCompare(b));
  const expectedCarryKeys = [...EXPECTED_CARRYFORWARD_KEYS].sort((a, b) => a.localeCompare(b));
  assert(JSON.stringify(carryKeys) === JSON.stringify(expectedCarryKeys), `exhaustiveness: CARRYFORWARD_FIELD_REGISTRY mismatch`);
  const form2210RuntimeKeys = Object.keys(Form2210InputSchema.shape).sort((a, b) => a.localeCompare(b));
  const form2210SourceKeys = extractObjectKeys(
    form2210SchemaSource,
    "const Form2210InputBaseSchema = z.object({",
    "Form2210InputSchema in src/tax/core/schemas-form-2210.ts",
  ).sort((a, b) => a.localeCompare(b));
  assert(JSON.stringify(form2210RuntimeKeys) === JSON.stringify(form2210SourceKeys), `exhaustiveness: Form2210InputSchema keys mismatch`);
  assertConservationRegistryExhaustive();
}

function fullScheduleA(seed: number, grandfathered: boolean): ScheduleAInput {
  return {
    stateAndLocalTaxesCents: 100_00 + seed,
    niitAllocableStateTaxCents: 20_00 + seed,
    stateAndLocalGeneralSalesTaxCents: 30_00 + seed,
    personalPropertyTaxesCents: 40_00 + seed,
    realEstateTaxesCents: 50_00 + seed,
    investmentInterest: {
      expensesCents: 60_00 + seed,
      carryforwardCents: 70_00 + seed,
      electionCents: 80_00 + seed,
      investmentExpensesCents: 90_00 + seed,
    },
    mortgageInterestCents: 110_00 + seed,
    mortgageInsurancePremiumsCents: 120_00 + seed,
    mortgageAverageBalanceCents: 130_00 + seed,
    mortgagePreDec2017AverageBalanceCents: 140_00 + seed,
    mortgagePostDec2017AverageBalanceCents: 150_00 + seed,
    mortgagePreDec2017Grandfathered: grandfathered,
    secondHomeBoatOrRv: {
      interestCents: 115_00 + seed,
      averageBalanceCents: 125_00 + seed,
      preDec2017Grandfathered: grandfathered,
      hasSleepingSpace: true,
      hasCookingFacilities: true,
      hasToiletFacilities: true,
      rentedDuringYear: false,
      personalUseDays: 30,
      rentalDays: 0,
    },
    charitableCashCents: 160_00 + seed,
    charitableNonCashCents: 170_00 + seed,
    medicalExpensesCents: 180_00 + seed,
    gamblingLossesCents: 190_00 + seed,
    otherItemizedCents: 200_00 + seed,
    otherTaxesCents: 210_00 + seed,
    foreignEarnedIncomeExclusionCents: 220_00 + seed,
    foreignHousingExclusionCents: 230_00 + seed,
    foreignHousingDeductionCents: 240_00 + seed,
    possessionIncomeExclusionCents: 250_00 + seed,
    charitableVolunteerMiles: 100 + seed,
    longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: 260_00 + seed, insuredAge: 55, qualifiedContract: true }],
    medicalHomeImprovements: [
      { description: "Ramp", costCents: 270_00 + seed, homeValueIncreaseCents: 50_00, disabilityAccessibility: true },
    ],
    conservationEasement: { fairMarketValueCents: 280_00 + seed, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
    charitableGiftAnnuity: {
      propertyType: "cash",
      transferFmvCents: 290_00 + seed,
      adjustedBasisCents: 290_00 + seed,
      annuityPresentValueCents: 100_00,
      longTermCapitalGainProperty: true,
    },
    residenceRemainder: {
      certifiedRemainderValueCents: 300_00 + seed,
      propertyFmvCents: 500_00 + seed,
      adjustedBasisCents: 200_00,
      heldLongTerm: true,
      qualifiedAppraisalObtained: true,
    },
    museumArtGift: { fairMarketValueCents: 310_00 + seed, adjustedBasisCents: 100_00, relatedUseCertified: true, heldLongTerm: true },
    lifeInsuranceGift: { fairMarketValueCents: 320_00 + seed, costBasisCents: 150_00, charityIsOwnerAndBeneficiary: true },
  };
}

function minimalZeroScheduleA(): ScheduleAInput {
  return {
    stateAndLocalTaxesCents: 0,
    mortgageInterestCents: 0,
    charitableCashCents: 0,
    charitableNonCashCents: 0,
    medicalExpensesCents: 0,
    otherItemizedCents: 0,
  };
}

function verifyScheduleAInvariants(): void {
  const existing = fullScheduleA(10, false);
  const incoming = fullScheduleA(25, true);
  const existingSnapshot = JSON.stringify(existing);
  const incomingSnapshot = JSON.stringify(incoming);

  const merged = mergeScheduleA(existing, incoming);
  assert(merged !== undefined, "mergeScheduleA returned undefined for two full inputs");
  assert(JSON.stringify(existing) === existingSnapshot, "mergeScheduleA mutated existing input");
  assert(JSON.stringify(incoming) === incomingSnapshot, "mergeScheduleA mutated incoming input");
  assert(
    Object.keys(merged).sort().join(",") === Object.keys(ScheduleAInputSchema.shape).sort().join(","),
    "mergeScheduleA dropped or added keys on full 31-field merge",
  );
  assert(merged.niitAllocableStateTaxCents === 40_35, "niitAllocableStateTaxCents did not sum");
  assert(merged.mortgagePreDec2017AverageBalanceCents === 280_35, "mortgagePreDec2017AverageBalanceCents did not sum");
  assert(merged.mortgagePostDec2017AverageBalanceCents === 300_35, "mortgagePostDec2017AverageBalanceCents did not sum");
  assert(merged.mortgagePreDec2017Grandfathered === true, "mortgagePreDec2017Grandfathered did not OR");
  assert(merged.secondHomeBoatOrRv?.interestCents === 115_10, "secondHomeBoatOrRv did not preserve existing value on adopt_optional");
  assert(merged.investmentInterest?.expensesCents === 120_35, "investmentInterest.expensesCents did not sum");
  assert(merged.investmentInterest?.carryforwardCents === 140_35, "investmentInterest.carryforwardCents did not sum");
  assert(merged.investmentInterest?.electionCents === 160_35, "investmentInterest.electionCents did not sum");
  assert(merged.investmentInterest?.investmentExpensesCents === 180_35, "investmentInterest.investmentExpensesCents did not sum");
  assert(merged.charitableVolunteerMiles === 235, "charitableVolunteerMiles did not sum");
  assert(merged.longTermCarePremiums?.length === 2, "longTermCarePremiums did not concat");
  assert(merged.medicalHomeImprovements?.length === 2, "medicalHomeImprovements did not concat");
  assert(merged.conservationEasement?.fairMarketValueCents === 280_10, "conservationEasement did not preserve existing");
  assert(merged.charitableGiftAnnuity?.transferFmvCents === 290_10, "charitableGiftAnnuity did not preserve existing");
  assert(merged.residenceRemainder?.certifiedRemainderValueCents === 300_10, "residenceRemainder did not preserve existing");
  assert(merged.museumArtGift?.fairMarketValueCents === 310_10, "museumArtGift did not preserve existing");
  assert(merged.lifeInsuranceGift?.fairMarketValueCents === 320_10, "lifeInsuranceGift did not preserve existing");

  const kept = mergeScheduleA(existing, minimalZeroScheduleA());
  assert(JSON.stringify(kept) === existingSnapshot, "mergeScheduleA lost existing fields on zero incoming");

  const minA = { ...minimalZeroScheduleA(), mortgageInterestCents: 100 };
  const minB = { ...minimalZeroScheduleA(), mortgageInterestCents: 200 };
  const mergedMin = mergeScheduleA(minA, minB);
  assert(mergedMin !== undefined, "mergeScheduleA returned undefined for minimal inputs");
  assert(Object.keys(mergedMin).length === 6, `optionality violated: materialized ${Object.keys(mergedMin).length} keys`);

  const sample = fullScheduleA(0, false);
  const singleFieldSamples: Record<keyof ScheduleAInput, Partial<ScheduleAInput>> = {
    stateAndLocalTaxesCents: { stateAndLocalTaxesCents: 500 },
    niitAllocableStateTaxCents: { niitAllocableStateTaxCents: 500 },
    stateAndLocalGeneralSalesTaxCents: { stateAndLocalGeneralSalesTaxCents: 500 },
    personalPropertyTaxesCents: { personalPropertyTaxesCents: 500 },
    realEstateTaxesCents: { realEstateTaxesCents: 500 },
    investmentInterest: { investmentInterest: sample.investmentInterest },
    mortgageInterestCents: { mortgageInterestCents: 500 },
    mortgageInsurancePremiumsCents: { mortgageInsurancePremiumsCents: 500 },
    mortgageAverageBalanceCents: { mortgageAverageBalanceCents: 500 },
    mortgagePreDec2017AverageBalanceCents: { mortgagePreDec2017AverageBalanceCents: 500 },
    mortgagePostDec2017AverageBalanceCents: { mortgagePostDec2017AverageBalanceCents: 500 },
    mortgagePreDec2017Grandfathered: { mortgagePreDec2017Grandfathered: true },
    secondHomeBoatOrRv: { secondHomeBoatOrRv: sample.secondHomeBoatOrRv },
    charitableCashCents: { charitableCashCents: 500 },
    charitableNonCashCents: { charitableNonCashCents: 500 },
    medicalExpensesCents: { medicalExpensesCents: 500 },
    gamblingLossesCents: { gamblingLossesCents: 500 },
    otherItemizedCents: { otherItemizedCents: 500 },
    otherTaxesCents: { otherTaxesCents: 500 },
    foreignEarnedIncomeExclusionCents: { foreignEarnedIncomeExclusionCents: 500 },
    foreignHousingExclusionCents: { foreignHousingExclusionCents: 500 },
    foreignHousingDeductionCents: { foreignHousingDeductionCents: 500 },
    possessionIncomeExclusionCents: { possessionIncomeExclusionCents: 500 },
    charitableVolunteerMiles: { charitableVolunteerMiles: 50 },
    longTermCarePremiums: { longTermCarePremiums: sample.longTermCarePremiums },
    medicalHomeImprovements: { medicalHomeImprovements: sample.medicalHomeImprovements },
    conservationEasement: { conservationEasement: sample.conservationEasement },
    charitableGiftAnnuity: { charitableGiftAnnuity: sample.charitableGiftAnnuity },
    residenceRemainder: { residenceRemainder: sample.residenceRemainder },
    museumArtGift: { museumArtGift: sample.museumArtGift },
    lifeInsuranceGift: { lifeInsuranceGift: sample.lifeInsuranceGift },
  };
  for (const [key, patch] of Object.entries(singleFieldSamples)) {
    const base = minimalZeroScheduleA();
    const updated = mergeScheduleA(base, patch);
    assert(updated !== base, `incoming-only update dropped for Schedule A field ${key}`);
    if (key !== "stateAndLocalTaxesCents") {
      assert(hasNonSaltScheduleA(patch), `hasNonSaltScheduleA returned false for ${key}`);
    }
  }
}

function fullCarryforward(seed: number): Partial<TaxReturnInputDraft> {
  return {
    priorShortTermLossCarryforwardCents: 1000 + seed,
    priorLongTermLossCarryforwardCents: 2000 + seed,
    priorQbiLossCarryforwardCents: 3000 + seed,
    priorQbiSstbLossCarryforwardCents: 4000 + seed,
    priorYearAmtCreditCents: 5000 + seed,
    form2210: { priorYearTaxCents: 6000 + seed },
    form8606: { priorBasisCents: 7000 + seed },
    spouseForm8606: { priorBasisCents: 8000 + seed },
    nolCarryforward: { post2017CarryforwardCents: 9000 + seed, pre2018CarryforwardCents: 10000 + seed },
    carryoverLedger: {
      version: 1,
      sourceYear: 2024,
      provenance: "calculated",
      entries: [{ kind: "shortTerm", amountCents: 1000 + seed, originYear: 2024, provenance: "calculated" }],
      expectedDocuments: [],
      warnings: [],
    },
    foreignTaxCreditVintages: [{ taxYear: 2024, amountCents: 11000 + seed, basket: "passive" }],
  };
}

function verifyCarryforwardAndIdempotency(): void {
  const existing = fullCarryforward(10);
  const incoming = fullCarryforward(99);
  assert(Object.keys(mergeCarryforwardFields(existing, incoming)).length === 0, "mergeCarryforwardFields overwrote non-empty existing values");

  const adopted = mergeCarryforwardFields({}, incoming);
  for (const key of EXPECTED_CARRYFORWARD_KEYS) {
    assert(adopted[key] !== undefined, `mergeCarryforwardFields failed to adopt ${key}`);
    const extracted = extractCarryforwardDraft({ [key]: incoming[key] });
    assert(extracted[key] !== undefined, `extractCarryforwardDraft failed to extract ${key}`);
  }
  assert(
    Object.keys(mergeCarryforwardFields(adopted, incoming)).length === 0,
    "mergeCarryforwardFields is not idempotent on repeated merge",
  );

  const batchFile = new File(["pdf"], "1098.pdf", { lastModified: 1_700_000_000_000 });
  const batch = {
    taxInput: { taxYear: 2025 as const, scheduleA: fullScheduleA(5, true), ...incoming },
    files: [batchFile],
    audit: [
      {
        source: { uploadIndex: 0, physicalPage: 1 },
        filename: "1098.pdf",
        pageIndex: 0,
        recordsExtracted: 1,
        totalCostUsd: 0,
        modelUsed: null,
        escalated: false,
        skippedAsNoise: false,
        triage: { formType: "1098", formTypeConfidence: 1, route: "native", model: "none", costUsd: null },
      },
    ],
  };
  const base = {
    taxInput: { taxYear: 2025 as const, scheduleA: fullScheduleA(1, false), ...existing },
    audit: [],
    importWarnings: [],
    totalCostUsd: 0,
  };
  const once = mergeIngestBatch(base, batch);
  const twice = mergeIngestBatch(once, batch);
  assert(twice.stats.changed === false, "mergeIngestBatch re-ingest with 31 Schedule A + 11 carryforward fields was not idempotent");
  assert(twice.taxInput === once.taxInput, "mergeIngestBatch re-ingest did not preserve taxInput reference");
  assert(
    once.importWarnings.some((w) => w.filename === "Carryover Ledger") &&
      once.importWarnings.some((w) => w.filename === "Foreign Tax Credit"),
    "mergeIngestBatch did not surface advisory warnings for conflicting carryoverLedger and foreignTaxCreditVintages",
  );
  verifyDisjointCarryforwardBatchMerge();

  const summary: PriorYearReturnSummary = {
    source: "carryforward_json", filingStatus: "mfj", agiCents: 18_500_000, totalTaxCents: 999_999,
    shortTermLossCarryforwardCents: 0, longTermLossCarryforwardCents: 0, qbiLossCarryforwardCents: 0,
    charitableCarryoverCents: 0, detectedPayers: [], hadBrokerage: false, hadBankInterest: false, hadSideGig: false, hadRetirement: false,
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
}

function assertThrows(fn: () => void, message: string): void {
  let caught = false;
  try {
    fn();
  } catch {
    caught = true;
  }
  assert(caught, message);
}

function runSelfTests(
  returnMergeScheduleASource: string,
  schemaSource: string,
  healthGivingSchemaSource: string,
  form2210SchemaSource: string,
): void {
  assertThrows(
    () =>
      checkOrderedAnchors(
        "src/pipeline/return-merge-schedule-a.ts",
        returnMergeScheduleASource.replace("assertScheduleAStrategiesExhaustive();", ""),
        RETURN_MERGE_SCHEDULE_A_ANCHORS,
      ),
    "self-test: anchor drift check failed to reject deleted anchor",
  );
  assertThrows(
    () =>
      verifyExhaustiveness(
        schemaSource.replace(
          "possessionIncomeExclusionCents: NonNegativeCentsSchema.optional(),",
          "possessionIncomeExclusionCents: NonNegativeCentsSchema.optional(),\n  syntheticUnmappedFieldCents: NonNegativeCentsSchema.optional(),",
        ),
        healthGivingSchemaSource,
        form2210SchemaSource,
      ),
    "self-test: exhaustiveness check failed to reject synthetic unmapped Schedule A field",
  );
  assertThrows(
    () => assertConservationRegistryExhaustive({ recordKinds: [...RECORD_KINDS, "form1099Zs"] }),
    "self-test: conservation registry failed to reject unmapped RECORD_KINDS entry",
  );
  assertThrows(
    () => assertConservationRegistryExhaustive({ schemaShape: { ...TaxReturnInputSchema.shape, form1099Zs: true } }),
    "self-test: conservation registry failed to reject unmapped TaxReturnInputSchema form field",
  );
  assertThrows(
    () =>
      checkOrderedAnchors(
        "src/pipeline/return-merge-schedule-a.ts",
        returnMergeScheduleASource.replace(
          "const form2210 = mergeForm2210(existing.form2210, incoming.form2210);",
          "if (incoming.form2210 && existing.form2210 === undefined) next.form2210 = incoming.form2210;",
        ),
        RETURN_MERGE_SCHEDULE_A_ANCHORS,
      ),
    "self-test: anchor check failed to reject legacy form2210 overwrite reversion",
  );
  assertThrows(
    () =>
      verifyExhaustiveness(
        schemaSource,
        healthGivingSchemaSource,
        form2210SchemaSource.replace(
          "letIrsCalculatePenalty: z.boolean().optional(),",
          "letIrsCalculatePenalty: z.boolean().optional(),\n  syntheticForm2210Field: z.boolean().optional(),",
        ),
      ),
    "self-test: exhaustiveness check failed to reject synthetic unmapped Form2210 field",
  );
  const full1098 = {
    isoBargainElementCents: 0,
    scheduleA: {
      mortgageInterestCents: 1_200_000,
      mortgageAverageBalanceCents: 45_000_000,
      mortgageInsurancePremiumsCents: 120_000,
      realEstateTaxesCents: 360_000,
    },
  };
  assertThrows(
    () =>
      assertSupplementalConservation(
        "self-test-1098-balance",
        {
          taxYear: 2025,
          scheduleA: { mortgageInterestCents: 1_200_000, realEstateTaxesCents: 360_000, mortgageInsurancePremiumsCents: 120_000 },
        },
        full1098,
      ),
    "self-test: Form 1098 conservation check failed to reject dropped mortgageAverageBalanceCents",
  );
  assertThrows(
    () =>
      assertSupplementalConservation(
        "self-test-1098-pmi",
        { taxYear: 2025, scheduleA: { ...full1098.scheduleA, mortgageInsurancePremiumsCents: 240_000 } },
        full1098,
      ),
    "self-test: Form 1098 conservation check failed to reject double-counted mortgageInsurancePremiumsCents",
  );
}

function verifySaltSeedingConservation(): void {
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

function main(): void {
  const returnMergeSource = readFileSync(path.join(ROOT, "src/pipeline/return-merge.ts"), "utf8");
  const returnMergeScheduleASource = readFileSync(path.join(ROOT, "src/pipeline/return-merge-schedule-a.ts"), "utf8");
  const schemaSource = readFileSync(path.join(ROOT, "src/tax/core/schemas-forms.ts"), "utf8");
  const healthGivingSchemaSource = readFileSync(path.join(ROOT, "src/tax/core/schemas-health-giving.ts"), "utf8");
  const form2210SchemaSource = readFileSync(path.join(ROOT, "src/tax/core/schemas-form-2210.ts"), "utf8");
  checkOrderedAnchors("src/pipeline/return-merge.ts", returnMergeSource, RETURN_MERGE_ANCHORS);
  checkOrderedAnchors("src/pipeline/return-merge-schedule-a.ts", returnMergeScheduleASource, RETURN_MERGE_SCHEDULE_A_ANCHORS);
  verifyExhaustiveness(schemaSource, healthGivingSchemaSource, form2210SchemaSource);
  verifyScheduleAInvariants();
  verifySaltSeedingConservation();
  verifyCarryforwardAndIdempotency();
  const submitKinds = verifySubmitRecordMerge();
  runSelfTests(returnMergeScheduleASource, schemaSource, healthGivingSchemaSource, form2210SchemaSource);
  console.log(`return-merge formal check: ok (${submitKinds} submitted record kinds, 31 Schedule A fields, 12 Form 2210 fields, 11 carryforward fields, 23 conservation form families, 24 ordered anchors)`);
  console.log("RESULT ok");
}

main();
