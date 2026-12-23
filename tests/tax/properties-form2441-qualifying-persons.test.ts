import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import {
  type FederalDependent,
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const AGE_UNCONFIRMED_CODE = "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED";
const NO_PERSONS_CODE = "FORM_2441_NO_QUALIFYING_PERSONS";
const TAXABLE_BENEFITS_CODE = "FORM_2441_TAXABLE_EMPLOYER_BENEFITS";

type DependentKind =
  "under13Age" | "under13BirthYear" | "teen13To16Age" | "teen13To16BirthYear" | "disabledFlag" | "disabledEic" | "unknownAgeNonDisabled";

interface DependentSpec {
  kind: DependentKind;
  ageValue?: number;
}

interface QualifyingPersonCase {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  primaryWagesCents: number;
  spouseWagesCents: number;
  careExpensesCents: number;
  box10BenefitsCents: number;
  spouseIncapableOfSelfCare: boolean;
  explicitQualifyingPersons: number | undefined;
  dependents: DependentSpec[];
}

function buildDependent(spec: DependentSpec, taxYear: TaxYear): FederalDependent {
  switch (spec.kind) {
    case "under13Age":
      return { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: spec.ageValue ?? 8 };
    case "under13BirthYear":
      return {
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn",
        eicDetails: { birthYear: taxYear - (spec.ageValue ?? 9) },
      };
    case "teen13To16Age":
      return { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: spec.ageValue ?? 15 };
    case "teen13To16BirthYear":
      return {
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn",
        eicDetails: { birthYear: taxYear - (spec.ageValue ?? 14) },
      };
    case "disabledFlag":
      return { qualifyingChildUnder17: false, isDisabled: true, age: spec.ageValue };
    case "disabledEic":
      return { qualifyingChildUnder17: false, eicDetails: { disabled: true } };
    case "unknownAgeNonDisabled":
      return { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
  }
}

function generateDependentSpec(rng: SeededRng): DependentSpec {
  const kind = rng.pick<DependentKind>([
    "under13Age",
    "under13BirthYear",
    "teen13To16Age",
    "teen13To16BirthYear",
    "disabledFlag",
    "disabledEic",
    "unknownAgeNonDisabled",
  ]);
  if (kind === "under13Age" || kind === "under13BirthYear") {
    return { kind, ageValue: rng.int(0, 12) };
  }
  if (kind === "teen13To16Age" || kind === "teen13To16BirthYear") {
    return { kind, ageValue: rng.int(13, 16) };
  }
  if (kind === "disabledFlag") {
    return { kind, ageValue: rng.bool(0.5) ? rng.int(13, 40) : undefined };
  }
  return { kind };
}

function independentIrc21Oracle(c: QualifyingPersonCase): {
  qualifyingPersons: number;
  expectsUnconfirmedAge: boolean;
  dollarLimitCents: number;
  excludedEmployerBenefitsCents: number;
  taxableEmployerBenefitsCents: number;
  eligibleExpensesCents: number;
} {
  const round = (cents: number) => (c.roundingMode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents);
  const expenses = round(c.careExpensesCents);
  const employerBenefits = round(c.box10BenefitsCents);
  const primaryEarned = round(c.primaryWagesCents);
  const spouseEarned = c.filingStatus === "mfj" ? round(c.spouseWagesCents) : 0;
  const earnedLimit = c.filingStatus === "mfj" ? Math.min(primaryEarned, spouseEarned) : primaryEarned;

  let qualifyingPersons: number;
  let expectsUnconfirmedAge = false;
  if (c.explicitQualifyingPersons !== undefined) {
    qualifyingPersons = c.explicitQualifyingPersons;
  } else {
    let qualifiedDeps = 0;
    for (const dep of c.dependents) {
      if (dep.kind === "under13Age" || dep.kind === "under13BirthYear" || dep.kind === "disabledFlag" || dep.kind === "disabledEic") {
        qualifiedDeps += 1;
      } else if (dep.kind === "unknownAgeNonDisabled") {
        expectsUnconfirmedAge = true;
      }
    }
    const qualifiedSpouse = c.filingStatus === "mfj" && c.spouseIncapableOfSelfCare ? 1 : 0;
    qualifyingPersons = qualifiedDeps + qualifiedSpouse;
  }

  const dollarLimitCents = qualifyingPersons >= 2 ? 600_000 : qualifyingPersons === 1 ? 300_000 : 0;
  const sec129Cap = c.taxYear >= 2026 ? (c.filingStatus === "mfs" ? 375_000 : 750_000) : c.filingStatus === "mfs" ? 250_000 : 500_000;
  const excludedEmployerBenefitsCents = qualifyingPersons > 0 ? Math.min(employerBenefits, expenses, sec129Cap, earnedLimit) : 0;
  const taxableEmployerBenefitsCents = Math.max(0, employerBenefits - excludedEmployerBenefitsCents);
  const reducedLimit = Math.max(0, dollarLimitCents - excludedEmployerBenefitsCents);
  const eligibleExpensesCents =
    c.filingStatus === "mfs" ? 0 : Math.min(expenses - excludedEmployerBenefitsCents, reducedLimit, earnedLimit);

  return {
    qualifyingPersons,
    expectsUnconfirmedAge,
    dollarLimitCents,
    excludedEmployerBenefitsCents,
    taxableEmployerBenefitsCents,
    eligibleExpensesCents,
  };
}

function toInputDraft(c: QualifyingPersonCase): TaxReturnInputDraft {
  const w2s: NonNullable<TaxReturnInputDraft["w2s"]> = [
    {
      id: "w2-primary",
      owner: "primary",
      employer: "Synthetic Employer",
      box1WagesCents: c.primaryWagesCents,
      box2FedWithheldCents: 0,
      box10DependentCareBenefitsCents: c.box10BenefitsCents,
    },
  ];
  if (c.filingStatus === "mfj") {
    w2s.push({
      id: "w2-spouse",
      owner: "spouse",
      employer: "Spouse Employer",
      box1WagesCents: c.spouseWagesCents,
      box2FedWithheldCents: 0,
    });
  }
  return {
    taxYear: c.taxYear,
    filingStatus: c.filingStatus,
    roundingMode: c.roundingMode,
    state: "none",
    w2s,
    dependentCareExpensesCents: c.careExpensesCents,
    ...(c.explicitQualifyingPersons !== undefined ? { dependentCareQualifyingPersons: c.explicitQualifyingPersons } : {}),
    spouseIncapableOfSelfCare: c.spouseIncapableOfSelfCare,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      ...(c.filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
      dependents: c.dependents.map((d) => buildDependent(d, c.taxYear)),
    },
  };
}

describe("Form 2441 IRC 21(b)(1) qualifying-person fallback", () => {
  it("matches independent IRC 21(b)(1) and IRC 129(e)(1) rules across years, statuses, and rosters", () => {
    runProperty<QualifyingPersonCase>({
      name: "form-2441-irc-21-qualifying-person-fallback",
      runs: 260,
      baseSeed: 0x2441_21b1,
      generate: (rng) => {
        const hasExpenses = rng.bool(0.8);
        const hasBox10 = !hasExpenses || rng.bool(0.55);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(ROUNDING_MODES),
          primaryWagesCents: rng.cents(15_000, 140_000),
          spouseWagesCents: rng.cents(15_000, 120_000),
          careExpensesCents: hasExpenses ? rng.cents(500, 9_000) : 0,
          box10BenefitsCents: hasBox10 ? rng.cents(500, 8_000) : 0,
          spouseIncapableOfSelfCare: rng.bool(0.25),
          explicitQualifyingPersons: rng.bool(0.22) ? rng.int(0, 3) : undefined,
          dependents: Array.from({ length: rng.int(0, 4) }, () => generateDependentSpec(rng)),
        };
      },
      check: (c) => {
        const input = toInputDraft(c);
        const result = calculateReturn(input);
        const form = result.federal.form2441!;
        const oracle = independentIrc21Oracle(c);

        expect(result.invariants).toEqual([]);
        expect(form.qualifyingPersons).toBe(oracle.qualifyingPersons);
        expect(form.dollarLimitCents).toBe(oracle.dollarLimitCents);
        expect(form.excludedEmployerBenefitsCents).toBe(oracle.excludedEmployerBenefitsCents);
        expect(form.taxableEmployerBenefitsCents).toBe(oracle.taxableEmployerBenefitsCents);
        expect(form.eligibleExpensesCents).toBe(oracle.eligibleExpensesCents);
        if (oracle.qualifyingPersons === 0) {
          expect(form.creditCents).toBe(0);
          expect(form.excludedEmployerBenefitsCents).toBe(0);
        }

        const hasUnconfirmedWarning = result.warnings.some((w) => w.code === AGE_UNCONFIRMED_CODE);
        expect(hasUnconfirmedWarning).toBe(oracle.expectsUnconfirmedAge);

        if (oracle.expectsUnconfirmedAge) {
          const plan = buildFilingPlan(input, result);
          expect(plan.readyToFile).toBe(false);
          expect(plan.blockingReasons.some((r) => r.code === AGE_UNCONFIRMED_CODE)).toBe(true);
        }
      },
    });
  });

  it("never grants credit or FSA exclusion for non-disabled children ages 13 through 16", () => {
    runProperty({
      name: "form-2441-teens-13-to-16-ineligible",
      runs: 150,
      baseSeed: 0x2441_1316,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(30_000, 120_000),
        careExpensesCents: rng.cents(1_000, 8_000),
        box10BenefitsCents: rng.bool(0.5) ? rng.cents(500, 7_500) : 0,
        ages: Array.from({ length: rng.int(1, 3) }, () => rng.int(13, 16)),
        useBirthYear: rng.bool(0.5),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, careExpensesCents, box10BenefitsCents, ages, useBirthYear }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box10DependentCareBenefitsCents: box10BenefitsCents,
            },
            ...(filingStatus === "mfj"
              ? [{ id: "w2-2", owner: "spouse" as const, employer: "Spouse Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }]
              : []),
          ],
          dependentCareExpensesCents: careExpensesCents,
          federalDependentCredits: {
            primaryTin: "work_ssn",
            ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
            dependents: ages.map((age) =>
              useBirthYear
                ? {
                    qualifyingChildUnder17: true,
                    meetsCitizenshipRequirement: true,
                    tin: "work_ssn" as const,
                    eicDetails: { birthYear: taxYear - age },
                  }
                : { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, age },
            ),
          },
        };
        const result = calculateReturn(input);
        const form = result.federal.form2441!;
        const expectedBox10 = roundingMode === "wholeDollar" ? roundToWholeDollarsCents(box10BenefitsCents) : box10BenefitsCents;
        expect(result.invariants).toEqual([]);
        expect(form.qualifyingPersons).toBe(0);
        expect(form.creditCents).toBe(0);
        expect(form.excludedEmployerBenefitsCents).toBe(0);
        expect(form.taxableEmployerBenefitsCents).toBe(expectedBox10);
        expect(result.warnings.some((w) => w.code === NO_PERSONS_CODE)).toBe(true);
        expect(result.warnings.some((w) => w.code === AGE_UNCONFIRMED_CODE)).toBe(false);
      },
    });
  });

  it("blocks filing when a verified under-13 child is paired with an age-unknown non-disabled dependent", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
      dependentCareExpensesCents: 600_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 8 },
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
      },
    };
    const result = calculateReturn(input);
    const plan = buildFilingPlan(input, result);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form2441?.qualifyingPersons).toBe(1);
    expect(result.federal.form2441?.dollarLimitCents).toBe(300_000);
    expect(result.warnings.some((w) => w.code === AGE_UNCONFIRMED_CODE)).toBe(true);
    expect(plan.readyToFile).toBe(false);
    expect(plan.blockingReasons.some((r) => r.code === AGE_UNCONFIRMED_CODE)).toBe(true);
  });

  it("excludes turning-13 non-disabled dependent without emitting unconfirmed-age warning", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
      dependentCareExpensesCents: 300_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 13 }],
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form2441?.qualifyingPersons).toBe(0);
    expect(result.federal.form2441?.creditCents).toBe(0);
    expect(result.warnings.some((w) => w.code === AGE_UNCONFIRMED_CODE)).toBe(false);
  });

  it("regression 2026 Single two 15-year-olds: $0.00 credit and $0.00 FSA exclusion", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
      dependentCareExpensesCents: 600_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 15 },
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 15 },
        ],
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form2441).toMatchObject({
      qualifyingPersons: 0,
      dollarLimitCents: 0,
      excludedEmployerBenefitsCents: 0,
      taxableEmployerBenefitsCents: 0,
      eligibleExpensesCents: 0,
      creditCents: 0,
    });
    expect(result.warnings.some((w) => w.code === NO_PERSONS_CODE)).toBe(true);
    expect(result.warnings.some((w) => w.code === AGE_UNCONFIRMED_CODE)).toBe(false);
  });

  it("regression 2026 Single one 15-year-old with $7,500 Box 10 FSA: $0.00 credit, $0.00 exclusion, $7,500.00 taxable", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: 80_000_00,
          box2FedWithheldCents: 10_000_00,
          box10DependentCareBenefitsCents: 750_000,
        },
      ],
      dependentCareExpensesCents: 750_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 15 }],
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form2441).toMatchObject({
      qualifyingPersons: 0,
      dollarLimitCents: 0,
      employerDependentCareBenefitsCents: 750_000,
      excludedEmployerBenefitsCents: 0,
      taxableEmployerBenefitsCents: 750_000,
      eligibleExpensesCents: 0,
      creditCents: 0,
    });
    expect(result.warnings.some((w) => w.code === NO_PERSONS_CODE)).toBe(true);
    expect(result.warnings.some((w) => w.code === TAXABLE_BENEFITS_CODE)).toBe(true);
    expect(result.warnings.some((w) => w.code === AGE_UNCONFIRMED_CODE)).toBe(false);
  });
});
