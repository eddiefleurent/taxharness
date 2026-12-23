import type { CarryKind, CarryRow } from "./core/index.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "./core/schemas.js";
import type { TaxCalculationResult } from "./results.js";

type Federal = TaxCalculationResult["federal"];
type RecordCarry = (kind: CarryKind, amountCents: number, source?: string, originYear?: number) => void;

function transferInvestmentInterest(f: Federal, seed: TaxReturnInputDraft, record: RecordCarry) {
  const amountCents = f.form4952?.carryforwardOutCents ?? 0;
  if (amountCents <= 0) return;
  record("investmentInterest", amountCents);
  seed.priorYearInvestmentInterestCarryforwardCents = amountCents;
}

function transferMortgageCredit(input: TaxReturnInput, f: Federal, seed: TaxReturnInputDraft, record: RecordCarry) {
  const credit = f.individualBreaks?.form8396;
  if (!input.form8396 || !credit || credit.carryforwardOutCents <= 0) return;
  record("mortgageCredit", credit.carryforwardOutFromTwoYearsAgoCents, undefined, input.taxYear - 2);
  record("mortgageCredit", credit.carryforwardOutFromOneYearAgoCents, undefined, input.taxYear - 1);
  record("mortgageCredit", credit.carryforwardOutFromCurrentYearCents, undefined, input.taxYear);
  seed.form8396 = {
    certificateCreditRatePercent: input.form8396.certificateCreditRatePercent,
    ...(input.form8396.ownershipSharePercent !== undefined && { ownershipSharePercent: input.form8396.ownershipSharePercent }),
    carryforwardFromThreeYearsAgoCents: credit.carryforwardOutFromTwoYearsAgoCents,
    carryforwardFromTwoYearsAgoCents: credit.carryforwardOutFromOneYearAgoCents,
    carryforwardFromOneYearAgoCents: credit.carryforwardOutFromCurrentYearCents,
  };
}

function transferAdoption(f: Federal, seed: TaxReturnInputDraft, record: RecordCarry) {
  const merged = new Map<string, { originYear: number; amountCents: number; fromPriorJointReturn: boolean }>();
  for (const bucket of f.individualBreaks?.adoptionCredit?.carryforwardsOut ?? []) {
    const key = `${bucket.originYear}:${bucket.fromPriorJointReturn}`;
    const amountCents = sumSafeCents([merged.get(key)?.amountCents ?? 0, bucket.amountCents]);
    merged.set(key, { originYear: bucket.originYear, amountCents, fromPriorJointReturn: bucket.fromPriorJointReturn });
  }
  if (!merged.size) return;
  const carryforwards = [...merged.values()];
  for (const bucket of carryforwards) record("adoptionCredit", bucket.amountCents, undefined, bucket.originYear);
  seed.adoptionCredit = { children: [], carryforwards };
}

function transferHomeOffice(input: TaxReturnInput, f: Federal, seed: TaxReturnInputDraft, record: RecordCarry, warnings: Set<string>) {
  const office = input.homeOffice;
  const result = f.individualBreaks?.form8829;
  if (!office || !result) return;
  const regular = result.method === "regular";
  const operating = (regular ? result.operatingCarryoverOutCents : office.priorYearOperatingCarryoverCents) ?? 0;
  const depreciation = (regular ? result.depreciationCarryoverOutCents : office.priorYearDepreciationCarryoverCents) ?? 0;
  if (operating <= 0 && depreciation <= 0) return;
  record("homeOfficeOperating", operating);
  record("homeOfficeDepreciation", depreciation);
  seed.homeOffice = {
    squareFeet: office.squareFeet,
    ...(office.totalHomeSquareFeet !== undefined && { totalHomeSquareFeet: office.totalHomeSquareFeet }),
    ...(office.owner !== undefined && { owner: office.owner }),
    ...(operating > 0 && { priorYearOperatingCarryoverCents: operating }),
    ...(depreciation > 0 && { priorYearDepreciationCarryoverCents: depreciation }),
  };
  warnings.add("Home office carryovers (Form 8829) are usable only in a regular-method year, within that year's business income limit.");
}

function transferCleanEnergy(f: Federal, seed: TaxReturnInputDraft, record: RecordCarry) {
  const amountCents = f.individualBreaks?.form5695?.carryforwardToNextYearCents ?? 0;
  if (amountCents <= 0) return;
  record("cleanEnergyCredit", amountCents);
  seed.form5695 = { priorYearCarryforwardCents: amountCents };
}

function transferForeignHousing(input: TaxReturnInput, f: Federal, seed: TaxReturnInputDraft, record: RecordCarry, warnings: Set<string>) {
  const people: NonNullable<TaxReturnInputDraft["foreignEarnedIncome"]> = [];
  for (const [index, person] of (f.form2555?.people ?? []).entries()) {
    const amountCents = person.housingDeductionCarryforwardOutCents;
    const source = input.foreignEarnedIncome?.find((p) => p.owner === person.owner);
    if (amountCents <= 0 || !source) continue;
    record("form2555HousingDeduction", amountCents, `form2555:${index}`, input.taxYear);
    people.push({
      owner: source.owner,
      qualifyingTest: source.qualifyingTest,
      qualifyingDays: 0,
      ...(source.qualifyingTest === "physical_presence" && { physicalPresenceFullDays: 0 }),
      priorHousingDeductionCarryforwardCents: amountCents,
    });
  }
  if (!people.length) return;
  seed.foreignEarnedIncome = people;
  warnings.add("Enter next year's Form 2555 days, income and housing costs. The housing deduction carryover is usable for one year only.");
}

function transferDepletion(f: Federal, seed: TaxReturnInputDraft, record: RecordCarry, warnings: Set<string>) {
  const properties: NonNullable<NonNullable<TaxReturnInputDraft["oilGasBreaks"]>["properties"]> = [];
  for (const [index, property] of (f.oilGasBreaks?.properties ?? []).entries()) {
    const amountCents = property.depletionCarryforwardOutCents;
    if (amountCents <= 0) continue;
    record("depletion", amountCents, `oilgas:${property.id ?? index}`);
    properties.push({
      ...(property.id !== undefined && { id: property.id }),
      propertyName: property.propertyName,
      isWorkingInterest: property.isWorkingInterest,
      limitedLiability: property.isWorkingInterest && !property.nonpassiveWorkingInterest,
      isIndependentProducer: property.isIndependentProducer,
      priorDepletionCarryforwardCents: amountCents,
    });
  }
  if (!properties.length) return;
  seed.oilGasBreaks = { properties };
  warnings.add(
    "Depletion carryovers are listed as standalone oil and gas properties. Add this year's figures, check ownership and do not enter a property twice.",
  );
}

export function transferDeferredCredits(
  input: TaxReturnInput,
  f: Federal,
  seed: TaxReturnInputDraft,
  entries: CarryRow[],
  warnings: Set<string>,
) {
  const record: RecordCarry = (kind, amountCents, source, originYear) => {
    if (amountCents > 0)
      entries.push({
        kind,
        amountCents,
        provenance: "calculated",
        ...(source !== undefined && { source }),
        ...(originYear !== undefined && { originYear }),
      });
  };
  transferInvestmentInterest(f, seed, record);
  transferMortgageCredit(input, f, seed, record);
  transferAdoption(f, seed, record);
  transferHomeOffice(input, f, seed, record, warnings);
  transferCleanEnergy(f, seed, record);
  transferForeignHousing(input, f, seed, record, warnings);
  transferDepletion(f, seed, record, warnings);
}
