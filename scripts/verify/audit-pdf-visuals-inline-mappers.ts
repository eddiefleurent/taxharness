import type { RadioFieldValue } from "../../src/export/field-format.js";
import { type StateResidency, type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/client.js";

export interface InlineProbeFixture {
  input: TaxReturnInput;
  result: TaxCalculationResult;
}

export interface StateProbeFixture {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  stateReturns: readonly StateReturnResult[];
}

let cachedInlineProbeFixtures: readonly InlineProbeFixture[] | undefined;
let cachedStateProbeFixtures: readonly StateProbeFixture[] | undefined;

const STATE_PROBE_RESIDENCIES: readonly (StateResidency | undefined)[] = [
  undefined,
  { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  { state: "CA", residency: "nonresident", apportionmentRatio: 0.5 },
];

const DE_EITC_PROBES: readonly (readonly [number, number])[] = [
  [0, 0],
  [100_00, 0],
  [100_00, 50_00],
];

export function buildInlineProbeFixtures(): readonly InlineProbeFixture[] {
  if (cachedInlineProbeFixtures) return cachedInlineProbeFixtures;
  const makeChild = (idx: number, studentUnder24: boolean, disabled: boolean) => ({
    qualifyingChildUnder17: false,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
    age: 19,
    eicDetails: {
      firstName: `Child${idx}`,
      lastName: "Sample",
      ssn: `123-45-678${idx}`,
      birthYear: 2006 - idx,
      relationship: "Son",
      monthsInUs: 12,
      youngerChild: false,
      studentUnder24,
      disabled,
      qualifyingForEic: true,
    },
  });
  const drafts = [
    {
      taxYear: 2025,
      filingStatus: "hoh" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 24_000_00, box2FedWithheldCents: 2_000_00 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 3 },
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        spouseTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [makeChild(1, true, false), makeChild(2, false, true), makeChild(3, false, false)],
      },
    },
    {
      taxYear: 2025,
      filingStatus: "hoh" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 24_000_00, box2FedWithheldCents: 2_000_00 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 3 },
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        spouseTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [makeChild(1, false, true), makeChild(2, true, false), makeChild(3, true, false)],
      },
    },
    {
      taxYear: 2025,
      filingStatus: "hoh" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 24_000_00, box2FedWithheldCents: 2_000_00 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 3 },
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        spouseTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [makeChild(1, false, false), makeChild(2, false, false), makeChild(3, false, true)],
      },
    },
  ];
  cachedInlineProbeFixtures = drafts.map((draft) => {
    const input = TaxReturnInputSchema.parse(draft);
    return { input, result: calculateReturn(input) };
  });
  return cachedInlineProbeFixtures;
}

function makeStubStateReturn(itemized: boolean): StateReturnResult {
  const deductionLabel = itemized ? "Itemized deductions" : "Standard deduction";
  return {
    code: "CA",
    name: "California",
    status: "calculated",
    formName: "Sample",
    taxableIncomeCents: 50_000_00,
    totalTaxCents: 2_500_00,
    withholdingCents: 3_000_00,
    estimatedPaymentsCents: 0,
    refundCents: 500_00,
    amountOwedCents: 0,
    refundableCreditsCents: itemized ? 250_00 : 0,
    lines: [
      { line: "2", label: deductionLabel, amountCents: 20_000_00 },
      { line: "3", label: deductionLabel, amountCents: 20_000_00 },
      { line: "20", label: itemized ? "itemized deduction" : "standard deduction", amountCents: 20_000_00 },
      { line: "30", label: "EITC", amountCents: itemized ? 500_00 : 0 },
    ],
    warnings: [],
  };
}

export function buildStateProbeFixtures(): readonly StateProbeFixture[] {
  if (cachedStateProbeFixtures) return cachedStateProbeFixtures;
  const baseW2 = [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 10_000_00 }];
  const drafts = [
    { taxYear: 2025, filingStatus: "single" as const, roundingMode: "wholeDollar" as const, state: "none" as const, w2s: baseW2 },
    {
      taxYear: 2025,
      filingStatus: "mfj" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      primaryAge: 70,
      spouseAge: 70,
      primaryBlind: true,
      spouseBlind: true,
      scheduleA: { mortgageInterestCents: 35_000_00, charitableCashCents: 10_000_00 },
      w2s: baseW2,
    },
    { taxYear: 2025, filingStatus: "mfs" as const, roundingMode: "wholeDollar" as const, state: "none" as const, w2s: baseW2 },
    { taxYear: 2025, filingStatus: "hoh" as const, roundingMode: "wholeDollar" as const, state: "none" as const, w2s: baseW2 },
    {
      taxYear: 2025,
      filingStatus: "mfj" as const,
      qualifyingSurvivingSpouse: true,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      w2s: baseW2,
    },
  ];
  const stateReturns = [makeStubStateReturn(false), makeStubStateReturn(true)];
  cachedStateProbeFixtures = drafts.map((draft) => {
    const input = TaxReturnInputSchema.parse(draft);
    return { input, result: calculateReturn(input), stateReturns };
  });
  return cachedStateProbeFixtures;
}

function recordRadioOption(radioOptions: Map<string, Set<RadioFieldValue>> | undefined, fieldName: string, value: unknown): void {
  if (!radioOptions) return;
  if (typeof value !== "string" && typeof value !== "number") return;
  const set = radioOptions.get(fieldName) ?? new Set<RadioFieldValue>();
  set.add(value);
  radioOptions.set(fieldName, set);
}

function collectOutputSections(
  output: unknown,
  exportName: string,
  seen: Set<string>,
  leaves: { logicalKey: string; fieldName: string }[],
  radioOptions?: Map<string, Set<RadioFieldValue>>,
  sections: readonly ("text" | "checkboxes" | "radios")[] = ["text", "checkboxes", "radios"],
): void {
  if (!output || typeof output !== "object") return;
  for (const [section, bag] of Object.entries(output)) {
    if (section !== "text" && section !== "checkboxes" && section !== "radios") continue;
    if (!sections.includes(section)) continue;
    if (!bag || typeof bag !== "object" || Array.isArray(bag)) continue;
    for (const [fieldName, value] of Object.entries(bag)) {
      const trimmed = fieldName.trim();
      if (trimmed === "" || trimmed === "[object Object]") continue;
      if (section === "radios") recordRadioOption(radioOptions, trimmed, value);
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      leaves.push({ logicalKey: `${exportName}.${section}.${trimmed}`, fieldName: trimmed });
    }
  }
}

export function probeInlineMapperFunction(
  fn: (...args: unknown[]) => unknown,
  exportName: string,
  fixtures: readonly InlineProbeFixture[],
  arity = fn.length,
  radioOptions?: Map<string, Set<RadioFieldValue>>,
): { logicalKey: string; fieldName: string }[] {
  const seen = new Set<string>();
  const leaves: { logicalKey: string; fieldName: string }[] = [];
  for (const fixture of fixtures) {
    let output: unknown;
    try {
      output = arity === 1 ? fn(fixture.result) : fn(fixture.input, fixture.result);
    } catch {
      continue;
    }
    collectOutputSections(output, exportName, seen, leaves, radioOptions);
  }
  return leaves;
}

export function probeStateFieldMapperFunction(
  fn: (...args: unknown[]) => unknown,
  exportName: string,
  fixtures: readonly StateProbeFixture[],
  arity = fn.length,
  radioOptions?: Map<string, Set<RadioFieldValue>>,
): { logicalKey: string; fieldName: string }[] {
  const seen = new Set<string>();
  const leaves: { logicalKey: string; fieldName: string }[] = [];
  for (const fixture of fixtures) {
    for (const stateReturn of fixture.stateReturns) {
      const residencies = arity >= 4 ? STATE_PROBE_RESIDENCIES : [undefined];
      for (const residency of residencies) {
        let output: unknown;
        try {
          output = arity >= 4 ? fn(fixture.input, stateReturn, fixture.result, residency) : fn(fixture.input, stateReturn, fixture.result);
        } catch {
          continue;
        }
        collectOutputSections(output, exportName, seen, leaves, radioOptions, ["checkboxes", "radios"]);
      }
    }
  }
  return leaves;
}

export function probeSelectionHelperFunction(
  fn: (...args: unknown[]) => unknown,
  exportName: string,
  fixtures: readonly StateProbeFixture[],
  arity = fn.length,
  radioOptions?: Map<string, Set<RadioFieldValue>>,
): { logicalKey: string; fieldName: string }[] {
  const isRadioHelper = /Radios$/i.test(exportName);
  const section = isRadioHelper ? "radios" : "checkboxes";
  const seen = new Set<string>();
  const leaves: { logicalKey: string; fieldName: string }[] = [];
  const callGroups: unknown[][] = [];
  if (arity === 1) {
    for (const fixture of fixtures) callGroups.push([fixture.input]);
    callGroups.push([false], [true]);
  } else if (arity === 2) {
    for (const fixture of fixtures) {
      for (const residency of STATE_PROBE_RESIDENCIES) callGroups.push([fixture.input, residency]);
      callGroups.push([fixture.input, false], [fixture.input, true]);
    }
  } else if (arity === 3) {
    for (const fixture of fixtures) {
      for (const itemized of [false, true]) {
        for (const residency of STATE_PROBE_RESIDENCIES) callGroups.push([fixture.input, itemized, residency]);
      }
    }
  } else if (arity === 4) {
    for (const fixture of fixtures) {
      for (const itemized of [false, true]) {
        for (const [eitc, refundable] of DE_EITC_PROBES) callGroups.push([fixture.input, itemized, eitc, refundable]);
      }
    }
  }
  for (const args of callGroups) {
    let output: unknown;
    try {
      output = fn(...args);
    } catch {
      continue;
    }
    if (!output || typeof output !== "object" || Array.isArray(output)) continue;
    for (const [fieldName, value] of Object.entries(output)) {
      const trimmed = fieldName.trim();
      if (trimmed === "" || trimmed === "[object Object]") continue;
      if (isRadioHelper) recordRadioOption(radioOptions, trimmed, value);
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      leaves.push({ logicalKey: `${exportName}.${section}.${trimmed}`, fieldName: trimmed });
    }
  }
  return leaves;
}
