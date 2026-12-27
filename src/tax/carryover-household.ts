import type { FederalDependent, StateResidency, TaxReturnInput, TaxReturnInputDraft } from "./core/schemas.js";

function ageNextYear(dependent: FederalDependent, nextYear: number): number | undefined {
  if (dependent.age !== undefined) return dependent.age < 130 ? dependent.age + 1 : dependent.age;
  const birthYear = dependent.eicDetails?.birthYear;
  return birthYear === undefined ? undefined : nextYear - birthYear;
}

function dependentNextYear(dependent: FederalDependent, nextYear: number): FederalDependent {
  const { eicDetails, age, tin, isDisabled, meetsCitizenshipRequirement, qualifyingChildUnder17 } = dependent;
  const nextAge = ageNextYear(dependent, nextYear);
  const { firstName, lastName, ssn, birthYear, relationship, disabled } = eicDetails ?? {};
  return {
    ...(age !== undefined && { age: nextAge }),
    ...(nextAge !== undefined &&
      qualifyingChildUnder17 !== undefined && { qualifyingChildUnder17: qualifyingChildUnder17 && nextAge < 17 }),
    ...(meetsCitizenshipRequirement !== undefined && { meetsCitizenshipRequirement }),
    ...(tin !== undefined && { tin }),
    ...(isDisabled !== undefined && { isDisabled }),
    ...(eicDetails && { eicDetails: { firstName, lastName, ssn, birthYear, relationship, disabled } }),
  };
}

function transferDependents(input: TaxReturnInput, seed: TaxReturnInputDraft, warnings: Set<string>): void {
  const prior = input.federalDependentCredits;
  if (!prior?.dependents) return;
  seed.federalDependentCredits = {
    dependents: prior.dependents.map((dependent) => dependentNextYear(dependent, input.taxYear + 1)),
    ...(prior.primaryTin && { primaryTin: prior.primaryTin }),
    ...(prior.spouseTin && { spouseTin: prior.spouseTin }),
  };
  if (prior.dependents.length > 0)
    warnings.add(
      "Dependents were copied and made one year older. Confirm each one still qualifies, add new ones, then answer specialSituations and any earned income credit questions for the new year.",
    );
}

function transferStates(input: TaxReturnInput, seed: TaxReturnInputDraft, warnings: Set<string>): void {
  const entries = input.partYearStates ?? [];
  if (entries.length === 0) return;
  const names = entries.map((entry) => entry.state).join(", ");
  if (entries.some((entry) => entry.residency === "part_year")) {
    warnings.add(
      `Last year's return covered a move between states (${names}), so partYearStates was not copied. Set state to where you live now and add partYearStates again if another state taxes you.`,
    );
    return;
  }
  seed.partYearStates = entries.map(({ state, residency }): Pick<StateResidency, "state" | "residency"> => ({ state, residency }));
  warnings.add(
    `State returns were copied for ${names}. Enter this year's stateSourceIncomeCents for each nonresident state, or remove a state you no longer have income in.`,
  );
}

function isLeapYear(year: number): boolean {
  return new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
}

export function rentalUseNextYear(
  property: NonNullable<TaxReturnInput["scheduleEProperties"]>[number],
  nextYear: number,
  warnings: Set<string>,
): { fairRentalDays?: number; personalUseDays?: number; qjv?: boolean } {
  const { fairRentalDays, personalUseDays, qjv } = property;
  if (fairRentalDays !== undefined || personalUseDays !== undefined)
    warnings.add("Rental and personal use days were copied from last year. Replace them with this year's days before filing.");
  const fullLeapYear = (fairRentalDays ?? 0) + (personalUseDays ?? 0) === 366 && !isLeapYear(nextYear);
  const fits = (days: number, dropsLeapDay: boolean) => ((days === 366 && !isLeapYear(nextYear)) || dropsLeapDay ? days - 1 : days);
  const rentalDropsLeapDay = fullLeapYear && (fairRentalDays ?? 0) > 0;
  return {
    ...(fairRentalDays !== undefined && { fairRentalDays: fits(fairRentalDays, rentalDropsLeapDay) }),
    ...(personalUseDays !== undefined && { personalUseDays: fits(personalUseDays, false) }),
    ...(qjv && { qjv }),
  };
}

export function transferHousehold(input: TaxReturnInput, seed: TaxReturnInputDraft, warnings: Set<string>): void {
  transferDependents(input, seed, warnings);
  transferStates(input, seed, warnings);
}
