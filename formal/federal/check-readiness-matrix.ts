import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import type { DependentCreditClass, DependentCreditFinding } from "../../src/tax/dependent-credits.js";
import { filingReadiness, markUnresolvedW2Owners, type FilingReadiness } from "../../src/tax/filing-readiness.js";
import {
  WARNING_READINESS_POLICY,
  warningReadinessPolicy,
  type EngineWarningCode,
} from "../../src/tax/core/warning-readiness-policy.js";
import type { FederalDependent, FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear, TimelyTin } from "../../src/tax/core/schemas.js";
import { PROVISIONAL_2026_PARAMS } from "../../src/tax/states/provisional-params.js";
import { SUPPORTING_FORMS } from "../../src/tax/supporting-forms.js";

const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;
const FLAGS = [false, true] as const;
const STATES = ["CA", "NC"] as const;
const MULTI_STATE_MODES = ["one", "two_unapportioned", "two_partial", "two_apportioned"] as const;
const TIN_VALUES: readonly (TimelyTin | undefined)[] = ["work_ssn", "other_timely_tin", "none", undefined];
const OPTIONAL_BOOLS: readonly (boolean | undefined)[] = [true, false, undefined];
const ROSTER_MODES = ["missing_facts", "missing_dependents", "empty_dependents", "with_child"] as const;
const PRECEDENCE_TINS: readonly ("work_ssn" | "none" | undefined)[] = ["work_ssn", "none", undefined];

type MultiStateMode = (typeof MULTI_STATE_MODES)[number];
type MatrixState = (typeof STATES)[number];
type RosterMode = (typeof ROSTER_MODES)[number];

interface MatrixARow {
  filingStatus: FilingStatus;
  taxYear: TaxYear;
  roundingMode: RoundingMode;
  box12V: boolean;
  box12II: boolean;
  state: MatrixState;
  multiState: MultiStateMode;
  ftcOverCap: boolean;
  eicLowIncome: boolean;
  hasDependent: boolean;
}

interface MatrixBRow {
  taxYear: TaxYear;
  filingStatus: "single" | "mfj";
  primaryTin: TimelyTin | undefined;
  spouseTin: TimelyTin | undefined;
  depTin: TimelyTin | undefined;
  depCitizenship: boolean | undefined;
  depUnder17: boolean | undefined;
  includeValidPrecedingChild: boolean;
}

interface PrecedenceRow {
  taxYear: TaxYear;
  rosterMode: RosterMode;
  box12II: boolean;
  specialSituations: boolean | undefined;
  ftcOverCap: boolean;
  primaryTin: "work_ssn" | "none" | undefined;
}

interface ObservedOutcome {
  result: TaxCalculationResult;
  readiness: FilingReadiness;
}

export interface ReadinessMatrixReport {
  matrixARows: number;
  matrixBRows: number;
  precedenceRows: number;
  additionalReasonChecks: number;
  combinations: number;
}

const VALID_CHILD: FederalDependent = {
  tin: "work_ssn",
  meetsCitizenshipRequirement: true,
  qualifyingChildUnder17: true,
};



function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function pickFrom<V>(domain: readonly V[], value: unknown, label: string): V {
  for (const item of domain) {
    if (item === value) return item;
  }
  throw new Error(`invalid ${label}: ${String(value)}`);
}

function pairwise<T extends object>(
  domains: Record<string, readonly unknown[]>,
  seedRows: readonly T[],
  build: (raw: Record<string, unknown>) => T,
): T[] {
  const dims = Object.entries(domains).map(([key, values]) => ({ key, values }));
  const dimAt = (index: number) => required(dims[index], "dim");
  const uncovered = new Set<string>();
  const pairKey = (i: number, vi: unknown, j: number, vj: unknown) =>
    `${i}=${String(vi)}|${j}=${String(vj)}`;
  for (let i = 0; i < dims.length; i++) {
    for (let j = i + 1; j < dims.length; j++) {
      for (const vi of dimAt(i).values) {
        for (const vj of dimAt(j).values) {
          uncovered.add(pairKey(i, vi, j, vj));
        }
      }
    }
  }
  const rows: T[] = [];
  const seen = new Set<string>();
  const recordRow = (row: T) => {
    const key = JSON.stringify(row);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(row);
    const rec: Record<string, unknown> = Object.fromEntries(Object.entries(row));
    for (let i = 0; i < dims.length; i++) {
      const keyI = dimAt(i).key;
      for (let j = i + 1; j < dims.length; j++) {
        uncovered.delete(pairKey(i, rec[keyI], j, rec[dimAt(j).key]));
      }
    }
  };
  for (const seed of seedRows) recordRow(seed);

  while (uncovered.size > 0) {

    const first = required(uncovered.values().next().value, "uncovered pair");
    const [left = "", right = ""] = first.split("|");
    const [liStr = "", lvStr = ""] = left.split("=");
    const [riStr = "", rvStr = ""] = right.split("=");
    const li = Number(liStr);
    const ri = Number(riStr);
    const partial = new Map<number, unknown>();
    partial.set(li, dimAt(li).values.find((v) => String(v) === lvStr));
    partial.set(ri, dimAt(ri).values.find((v) => String(v) === rvStr));

    for (let d = 0; d < dims.length; d++) {
      if (partial.has(d)) continue;
      const valuesD = dimAt(d).values;
      let bestVal = valuesD[0];
      let bestScore = -1;
      for (const candidate of valuesD) {
        let score = 0;
        for (const [od, ov] of partial) {
          const pk = d < od ? pairKey(d, candidate, od, ov) : pairKey(od, ov, d, candidate);
          if (uncovered.has(pk)) score++;
        }
        if (score > bestScore) {
          bestScore = score;
          bestVal = candidate;
        }
      }
      partial.set(d, bestVal);
    }
    const raw: Record<string, unknown> = {};
    for (let d = 0; d < dims.length; d++) {
      raw[dimAt(d).key] = partial.get(d);
    }
    recordRow(build(raw));
  }
  return rows;
}

function matrixARows(): MatrixARow[] {
  const seeds: MatrixARow[] = [

    ...FILING_STATUSES.map((filingStatus, idx): MatrixARow => ({
      filingStatus,
      taxYear: required(TAX_YEARS[idx % TAX_YEARS.length], "tax year"),
      roundingMode: "wholeDollar",
      box12V: false,
      box12II: false,
      state: "NC",
      multiState: "one",
      ftcOverCap: false,
      eicLowIncome: false,
      hasDependent: false,
    })),

    ...FLAGS.flatMap((hasDependent) =>
      FLAGS.flatMap((box12II) =>
        FLAGS.map((ftcOverCap): MatrixARow => ({
          filingStatus: "single",
          taxYear: 2025,
          roundingMode: "wholeDollar",
          box12V: false,
          box12II,
          state: "NC",
          multiState: "one",
          ftcOverCap,
          eicLowIncome: false,
          hasDependent,
        })),
      ),
    ),

    ...(["single", "mfs"] as const).flatMap((filingStatus) =>
      FLAGS.map((hasDependent): MatrixARow => ({
        filingStatus,
        taxYear: 2025,
        roundingMode: "wholeDollar",
        box12V: false,
        box12II: false,
        state: "NC",
        multiState: "one",
        ftcOverCap: false,
        eicLowIncome: true,
        hasDependent,
      })),
    ),
  ];
  return pairwise<MatrixARow>(
    {
      filingStatus: FILING_STATUSES,
      taxYear: TAX_YEARS,
      roundingMode: ROUNDING_MODES,
      box12V: FLAGS,
      box12II: FLAGS,
      state: STATES,
      multiState: MULTI_STATE_MODES,
      ftcOverCap: FLAGS,
      eicLowIncome: FLAGS,
      hasDependent: FLAGS,
    },
    seeds,
    (raw) => ({
      filingStatus: pickFrom(FILING_STATUSES, raw.filingStatus, "filingStatus"),
      taxYear: pickFrom(TAX_YEARS, raw.taxYear, "taxYear"),
      roundingMode: pickFrom(ROUNDING_MODES, raw.roundingMode, "roundingMode"),
      box12V: pickFrom(FLAGS, raw.box12V, "box12V"),
      box12II: pickFrom(FLAGS, raw.box12II, "box12II"),
      state: pickFrom(STATES, raw.state, "state"),
      multiState: pickFrom(MULTI_STATE_MODES, raw.multiState, "multiState"),
      ftcOverCap: pickFrom(FLAGS, raw.ftcOverCap, "ftcOverCap"),
      eicLowIncome: pickFrom(FLAGS, raw.eicLowIncome, "eicLowIncome"),
      hasDependent: pickFrom(FLAGS, raw.hasDependent, "hasDependent"),
    }),
  );
}

function matrixBRows(): MatrixBRow[] {


  const seeds: MatrixBRow[] = [];
  for (const taxYear of [2024, 2025] as const) {
    for (const primaryTin of TIN_VALUES) {
      seeds.push({
        taxYear,
        filingStatus: "single",
        primaryTin,
        spouseTin: undefined,
        depTin: "work_ssn",
        depCitizenship: true,
        depUnder17: true,
        includeValidPrecedingChild: false,
      });
      for (const spouseTin of TIN_VALUES) {
        seeds.push({
          taxYear,
          filingStatus: "mfj",
          primaryTin,
          spouseTin,
          depTin: "work_ssn",
          depCitizenship: true,
          depUnder17: true,
          includeValidPrecedingChild: false,
        });
      }
    }
  }
  for (const depTin of TIN_VALUES) {
    for (const depCitizenship of OPTIONAL_BOOLS) {
      for (const depUnder17 of OPTIONAL_BOOLS) {
        seeds.push({
          taxYear: 2025,
          filingStatus: "single",
          primaryTin: "work_ssn",
          spouseTin: undefined,
          depTin,
          depCitizenship,
          depUnder17,
          includeValidPrecedingChild: depTin === undefined || depCitizenship === undefined || depUnder17 === undefined,
        });
      }
    }
  }
  const matrixBFilingStatuses = ["single", "mfj"] as const;
  return pairwise<MatrixBRow>(
    {
      taxYear: TAX_YEARS,
      filingStatus: matrixBFilingStatuses,
      primaryTin: TIN_VALUES,
      spouseTin: TIN_VALUES,
      depTin: TIN_VALUES,
      depCitizenship: OPTIONAL_BOOLS,
      depUnder17: OPTIONAL_BOOLS,
      includeValidPrecedingChild: FLAGS,
    },
    seeds,
    (raw) => ({
      taxYear: pickFrom(TAX_YEARS, raw.taxYear, "taxYear"),
      filingStatus: pickFrom(matrixBFilingStatuses, raw.filingStatus, "filingStatus"),
      primaryTin: pickFrom(TIN_VALUES, raw.primaryTin, "primaryTin"),
      spouseTin: pickFrom(TIN_VALUES, raw.spouseTin, "spouseTin"),
      depTin: pickFrom(TIN_VALUES, raw.depTin, "depTin"),
      depCitizenship: pickFrom(OPTIONAL_BOOLS, raw.depCitizenship, "depCitizenship"),
      depUnder17: pickFrom(OPTIONAL_BOOLS, raw.depUnder17, "depUnder17"),
      includeValidPrecedingChild: pickFrom(FLAGS, raw.includeValidPrecedingChild, "includeValidPrecedingChild"),
    }),
  );
}

function precedenceRows(): PrecedenceRow[] {


  const seeds: PrecedenceRow[] = [];
  for (const rosterMode of ROSTER_MODES) {
    for (const box12II of FLAGS) {
      for (const specialSituations of OPTIONAL_BOOLS) {
        for (const ftcOverCap of FLAGS) {
          seeds.push({
            taxYear: 2025,
            rosterMode,
            box12II,
            specialSituations,
            ftcOverCap,
            primaryTin: "work_ssn",
          });
        }
      }
    }
  }
  return pairwise<PrecedenceRow>(
    {
      taxYear: TAX_YEARS,
      rosterMode: ROSTER_MODES,
      box12II: FLAGS,
      specialSituations: OPTIONAL_BOOLS,
      ftcOverCap: FLAGS,
      primaryTin: PRECEDENCE_TINS,
    },
    seeds,
    (raw) => ({
      taxYear: pickFrom(TAX_YEARS, raw.taxYear, "taxYear"),
      rosterMode: pickFrom(ROSTER_MODES, raw.rosterMode, "rosterMode"),
      box12II: pickFrom(FLAGS, raw.box12II, "box12II"),
      specialSituations: pickFrom(OPTIONAL_BOOLS, raw.specialSituations, "specialSituations"),
      ftcOverCap: pickFrom(FLAGS, raw.ftcOverCap, "ftcOverCap"),
      primaryTin: pickFrom(PRECEDENCE_TINS, raw.primaryTin, "primaryTin"),
    }),
  );
}

function buildMatrixAInput(row: MatrixARow): TaxReturnInputDraft {
  const totalWagesCents = row.eicLowIncome ? 1_500_000 : 8_000_000;
  const totalFedWithheldCents = row.eicLowIncome ? 0 : 2_000_000;
  const box12 = [
    ...(row.box12V ? [{ code: "V", amountCents: 500_000 }] : []),
    ...(row.box12II ? [{ code: "II", amountCents: 500_000 }] : []),
  ];
  const w2s = row.multiState === "one"
    ? [{
        id: "w1",
        owner: "primary" as const,
        employer: "Synthetic Employer 1",
        box1WagesCents: totalWagesCents,
        box2FedWithheldCents: totalFedWithheldCents,
        state: row.state,
        box16StateWagesCents: totalWagesCents,
        box17StateWithheldCents: 0,
        ...(box12.length > 0 ? { box12 } : {}),
      }]
    : [
        {
          id: "w1",
          owner: "primary" as const,
          employer: "Synthetic Employer 1",
          box1WagesCents: totalWagesCents / 2,
          box2FedWithheldCents: totalFedWithheldCents / 2,
          state: row.state,
          box16StateWagesCents: totalWagesCents / 2,
          box17StateWithheldCents: 0,
          ...(box12.length > 0 ? { box12 } : {}),
        },
        {
          id: "w2",
          owner: "primary" as const,
          employer: "Synthetic Employer 2",
          box1WagesCents: totalWagesCents / 2,
          box2FedWithheldCents: totalFedWithheldCents / 2,
          state: "NY",
          box16StateWagesCents: totalWagesCents / 2,
          box17StateWithheldCents: 0,
        },
      ];
  const partYearStates = row.multiState === "two_apportioned"
    ? [
        { state: row.state, residency: "part_year" as const, apportionmentRatio: 0.5 },
        { state: "NY" as const, residency: "part_year" as const, apportionmentRatio: 0.5 },
      ]
    : row.multiState === "two_partial"
      ? [{ state: row.state, residency: "part_year" as const, apportionmentRatio: 0.5 }]
      : undefined;
  const ftcPaidCents = row.filingStatus === "mfj" ? 60_100 : 30_100;
  return {
    taxYear: row.taxYear,
    filingStatus: row.filingStatus,
    ...(row.filingStatus === "mfs" ? { spouseItemizes: false } : {}),
    roundingMode: row.roundingMode,
    state: row.state,
    ...(partYearStates ? { partYearStates } : {}),
    w2s,
    ...(row.ftcOverCap
      ? {
          form1099Divs: [{
            id: "div1",
            payer: "Synthetic Broker",
            box1aOrdinaryDividendsCents: 100_000,
            box7ForeignTaxPaidCents: ftcPaidCents,
          }],
        }
      : {}),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: row.hasDependent ? [VALID_CHILD] : [],
    },
  };
}

function buildMatrixBInput(row: MatrixBRow): TaxReturnInputDraft {
  const testedDep: FederalDependent = {
    ...(row.depTin !== undefined ? { tin: row.depTin } : {}),
    ...(row.depCitizenship !== undefined ? { meetsCitizenshipRequirement: row.depCitizenship } : {}),
    ...(row.depUnder17 !== undefined ? { qualifyingChildUnder17: row.depUnder17 } : {}),
  };
  return {
    taxYear: row.taxYear,
    filingStatus: row.filingStatus,
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [{
      id: "w1",
      owner: "primary",
      employer: "Synthetic Employer",
      box1WagesCents: 8_000_000,
      box2FedWithheldCents: 2_000_000,
      state: "NC",
      box16StateWagesCents: 8_000_000,
      box17StateWithheldCents: 0,
    }],
    federalDependentCredits: {
      ...(row.primaryTin !== undefined ? { primaryTin: row.primaryTin } : {}),
      ...(row.spouseTin !== undefined ? { spouseTin: row.spouseTin } : {}),
      specialSituations: false,
      dependents: row.includeValidPrecedingChild ? [VALID_CHILD, testedDep] : [testedDep],
    },
  };
}

function buildPrecedenceInput(row: PrecedenceRow): TaxReturnInputDraft {
  const federalDependentCredits = row.rosterMode === "missing_facts"
    ? undefined
    : {
        ...(row.primaryTin !== undefined ? { primaryTin: row.primaryTin } : {}),
        ...(row.specialSituations !== undefined ? { specialSituations: row.specialSituations } : {}),
        ...(row.rosterMode === "empty_dependents"
          ? { dependents: [] }
          : row.rosterMode === "with_child"
            ? { dependents: [VALID_CHILD] }
            : {}),
      };
  return {
    taxYear: row.taxYear,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [{
      id: "w1",
      owner: "primary",
      employer: "Synthetic Employer",
      box1WagesCents: 8_000_000,
      box2FedWithheldCents: 2_000_000,
      state: "NC",
      box16StateWagesCents: 8_000_000,
      box17StateWithheldCents: 0,
      ...(row.box12II ? { box12: [{ code: "II", amountCents: 500_000 }] } : {}),
    }],
    ...(row.ftcOverCap
      ? {
          form1099Divs: [{
            id: "div1",
            payer: "Synthetic Broker",
            box1aOrdinaryDividendsCents: 100_000,
            box7ForeignTaxPaidCents: 30_100,
          }],
        }
      : {}),
    ...(federalDependentCredits !== undefined ? { federalDependentCredits } : {}),
  };
}

function assertNoAdvisoryInvariants(result: TaxCalculationResult): void {
  for (const inv of result.invariants) {
    const policy = warningReadinessPolicy(inv.code);
    assert.notEqual(
      policy?.disposition,
      "advisory",
      `Advisory warning code ${inv.code} must never appear in result.invariants`,
    );
  }
}

function observe(input: TaxReturnInputDraft): ObservedOutcome {
  const result = calculateReturn(input);
  assertNoAdvisoryInvariants(result);
  for (const warning of result.warnings) {
    assert.ok(
      warningReadinessPolicy(warning.code) !== undefined,
      `Emitted warning code ${warning.code} is absent from WARNING_READINESS_POLICY`,
    );
  }
  const readiness = filingReadiness(input, result);
  return { result, readiness };
}

function expectedMatrixACodes(row: MatrixARow): string[] {
  const codes: string[] = [];
  if (row.roundingMode === "cents") {
    codes.push("CENTS_ESTIMATE");
  }
  let depFindingCode: DependentCreditFinding["code"] | undefined;
  if (row.hasDependent) {
    if (row.box12II) depFindingCode = "medicaid_waiver";
    else if (row.ftcOverCap) depFindingCode = "special_situations";
  }
  if (depFindingCode) {
    codes.push(`DEPENDENT_CREDIT_${depFindingCode.toUpperCase()}`);
  }
  if (row.box12II && depFindingCode !== "medicaid_waiver") {
    codes.push("MEDICAID_WAIVER_REVIEW");
  }
  if (row.eicLowIncome && (row.filingStatus !== "mfs" || row.hasDependent)) {
    codes.push("EARNED_INCOME_CREDIT_REVIEW");
  }
  if (row.filingStatus === "mfs" && row.state === "CA") {
    codes.push("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
  }
  if (row.multiState === "two_unapportioned" || row.multiState === "two_partial") {
    codes.push("MULTI_STATE_APPORTIONMENT_UNSUPPORTED");
  }
  if (row.filingStatus === "mfs" && row.state === "CA") {
    codes.push("STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED");
  }
  if (row.multiState === "two_unapportioned") {
    codes.push("STATE_W2_STATE_MISMATCH");
  }
  if (row.ftcOverCap) {
    codes.push("FTC_FORM_1116_REQUIRED");
  }
  return codes;
}

function assertMatrixA(row: MatrixARow, observed: ObservedOutcome): void {
  const expectedCodes = expectedMatrixACodes(row);
  const actualCodes = observed.readiness.reasons.map((r) => r.code);
  assert.deepEqual(actualCodes, expectedCodes, "Exact readiness reason codes");
  assert.equal(new Set(actualCodes).size, actualCodes.length, "No duplicate readiness reason codes");
  assert.equal(
    observed.readiness.status,
    expectedCodes.length === 0 ? "ready" : "draft",
    "Readiness status matches expected codes",
  );

  const hasDepWaiver = actualCodes.includes("DEPENDENT_CREDIT_MEDICAID_WAIVER");
  const hasReviewWaiver = actualCodes.includes("MEDICAID_WAIVER_REVIEW");
  assert.ok(!(hasDepWaiver && hasReviewWaiver), "Medicaid waiver findings must be mutually exclusive");
  if (row.box12II) {
    assert.ok(hasDepWaiver !== hasReviewWaiver, "Box 12 II must emit exactly one Medicaid waiver finding");
    assert.equal(observed.readiness.status, "draft", "Box 12 II forces draft");
  }

  if (row.box12V) {
    assert.ok(!actualCodes.includes("AMT_FORM_6251_UNSUPPORTED"), "Box 12 V NSO spread is wages, not an AMT fence");
  }
  if (row.filingStatus === "mfs" && row.state === "CA") {
    assert.equal(observed.readiness.status, "draft", "MFS in CA forces draft");
    assert.ok(actualCodes.includes("COMMUNITY_PROPERTY_FORM_8958_REQUIRED"));
  }
  if (row.roundingMode === "cents") {
    assert.equal(observed.readiness.status, "draft", "cents mode forces draft");
    assert.ok(actualCodes.includes("CENTS_ESTIMATE"));
  }
  if (row.ftcOverCap) {
    assert.equal(observed.readiness.status, "draft", "FTC over cap forces draft");
    assert.ok(actualCodes.includes("FTC_FORM_1116_REQUIRED"));
    assert.deepEqual(
      observed.result.invariants.map((i) => i.code),
      ["FTC_FORM_1116_REQUIRED"],
    );
  } else {
    assert.deepEqual(observed.result.invariants, [], "No unexpected engine invariants");
  }
  if (row.eicLowIncome && (row.filingStatus !== "mfs" || row.hasDependent)) {
    assert.equal(observed.readiness.status, "draft", "EIC-eligible low-income 2025 return forces draft");
    assert.ok(actualCodes.includes("EARNED_INCOME_CREDIT_REVIEW"));
  }

  if (row.multiState === "two_unapportioned" || row.multiState === "two_partial") {
    assert.equal(observed.readiness.status, "draft", "Unapportioned/partial multi-state W-2 forces draft");
    assert.ok(actualCodes.includes("MULTI_STATE_APPORTIONMENT_UNSUPPORTED"));
  } else if (row.multiState === "two_apportioned") {
    assert.ok(!actualCodes.includes("MULTI_STATE_APPORTIONMENT_UNSUPPORTED"), "Valid partYearStates lifts multi-state fence");
    assert.equal(observed.result.stateReturns?.length, 2, "Two state returns calculated");
  }
}

function expectedDependentClass(
  tin: TimelyTin | undefined,
  citizenship: boolean | undefined,
  under17: boolean | undefined,
  filerHasWorkSsn: boolean,
): DependentCreditClass | undefined {
  if (tin === "none" || citizenship === false) return "none";
  if (tin === undefined || citizenship === undefined) return undefined;
  if (tin !== "work_ssn" || !filerHasWorkSsn) return "odc";
  if (under17 === undefined) return undefined;
  return under17 ? "ctc" : "odc";
}

function assertMatrixB(row: MatrixBRow, observed: ObservedOutcome): void {
  const dc = observed.result.federal.dependentCredits;
  const codes = observed.readiness.reasons.map((r) => r.code);
  const joint = row.filingStatus === "mfj";
  const filerWorkSsnRequired = row.taxYear >= 2025;
  const filerHasWorkSsn = !filerWorkSsnRequired || row.primaryTin === "work_ssn" || (joint && row.spouseTin === "work_ssn");
  const filerIneligible = row.primaryTin === "none" || (joint && row.spouseTin === "none");
  const filerMissingTin = !filerIneligible && (row.primaryTin === undefined || (joint && row.spouseTin === undefined));
  const testedClass = expectedDependentClass(row.depTin, row.depCitizenship, row.depUnder17, filerHasWorkSsn);

  if (filerIneligible) {
    assert.equal(dc.finding, undefined);
    assert.deepEqual(dc.dependentClasses, []);
    assert.equal(dc.childTaxCreditAndOdcCents, 0);
    assert.equal(dc.additionalChildTaxCreditCents, 0);
    assert.equal(dc.schedule8812, undefined);
    assert.equal(observed.readiness.status, "ready");
    assert.deepEqual(codes, []);
    return;
  }

  if (filerMissingTin) {
    assert.equal(dc.finding?.code, "taxpayer_tin");
    assert.deepEqual(dc.dependentClasses, []);
    assert.equal(dc.childTaxCreditAndOdcCents, 0);
    assert.equal(dc.additionalChildTaxCreditCents, 0);
    assert.equal(dc.schedule8812, undefined);
    assert.equal(observed.readiness.status, "draft");
    assert.deepEqual(codes, ["DEPENDENT_CREDIT_TAXPAYER_TIN"]);
    return;
  }

  if (testedClass === undefined) {
    assert.equal(dc.finding?.code, "dependent_facts");
    assert.deepEqual(dc.dependentClasses, [], "Must not leak partial dependentClasses on missing facts");
    assert.equal(dc.childTaxCreditAndOdcCents, 0, "Must not leak partial credits on missing facts");
    assert.equal(dc.additionalChildTaxCreditCents, 0, "Must not leak ACTC on missing facts");
    assert.equal(dc.schedule8812, undefined, "Must not emit Schedule 8812 on missing facts");
    assert.equal(observed.readiness.status, "draft");
    assert.deepEqual(codes, ["DEPENDENT_CREDIT_DEPENDENT_FACTS"]);
    return;
  }

  const expectedClasses: DependentCreditClass[] = row.includeValidPrecedingChild
    ? [filerHasWorkSsn ? "ctc" : "odc", testedClass]
    : [testedClass];
  assert.equal(dc.finding, undefined);
  assert.deepEqual(dc.dependentClasses, expectedClasses);

  if (expectedClasses.includes("ctc")) {
    if (filerWorkSsnRequired) {
      assert.ok(filerHasWorkSsn, "CTC requires valid work_ssn on required filer");
    }
    if (!row.includeValidPrecedingChild || testedClass === "ctc") {
      assert.equal(row.depTin, "work_ssn", "CTC requires dependent work_ssn");
      assert.equal(row.depCitizenship, true, "CTC requires dependent citizenship");
      assert.equal(row.depUnder17, true, "CTC requires dependent under 17");
    }
  }

  const ctcCount = expectedClasses.filter((c) => c === "ctc").length;
  const odcCount = expectedClasses.filter((c) => c === "odc").length;
  const childCreditCents = row.taxYear <= 2024 ? 200_000 : 220_000;
  assert.equal(dc.childTaxCreditAndOdcCents, ctcCount * childCreditCents + odcCount * 50_000);
  assert.equal(dc.additionalChildTaxCreditCents, 0);
  if (ctcCount + odcCount > 0) {
    assert.ok(dc.schedule8812 !== undefined);
  } else {
    assert.equal(dc.schedule8812, undefined);
  }
  assert.equal(observed.readiness.status, "ready");
  assert.deepEqual(codes, []);
}

function expectedPrecedenceFinding(row: PrecedenceRow): DependentCreditFinding["code"] | undefined {
  if (row.rosterMode === "empty_dependents") return undefined;
  if (row.rosterMode === "missing_facts" || row.rosterMode === "missing_dependents") return "dependent_roster";
  if (row.box12II) return "medicaid_waiver";
  if (row.ftcOverCap) return "special_situations";
  if (row.specialSituations === true || row.specialSituations === undefined) return "special_situations";
  if (row.primaryTin === "none") return undefined;
  if (row.primaryTin === undefined) return "taxpayer_tin";
  return undefined;
}

function assertPrecedence(row: PrecedenceRow, observed: ObservedOutcome): void {
  const dc = observed.result.federal.dependentCredits;
  const expectedFinding = expectedPrecedenceFinding(row);
  assert.equal(dc.finding?.code, expectedFinding, "Dependent credit finding precedence");
  if (expectedFinding !== undefined) {
    assert.deepEqual(dc.dependentClasses, []);
    assert.equal(dc.childTaxCreditAndOdcCents, 0);
    assert.equal(dc.additionalChildTaxCreditCents, 0);
    assert.equal(dc.schedule8812, undefined);
  }

  const expectedCodes: string[] = [];
  if (expectedFinding !== undefined) {
    expectedCodes.push(`DEPENDENT_CREDIT_${expectedFinding.toUpperCase()}`);
  }
  if (row.box12II && expectedFinding !== "medicaid_waiver") {
    expectedCodes.push("MEDICAID_WAIVER_REVIEW");
  }
  if (row.ftcOverCap) {
    expectedCodes.push("FTC_FORM_1116_REQUIRED");
  }
  const actualCodes = observed.readiness.reasons.map((r) => r.code);
  assert.deepEqual(actualCodes, expectedCodes, "Precedence readiness reason codes");
  assert.ok(
    !(actualCodes.includes("DEPENDENT_CREDIT_MEDICAID_WAIVER") && actualCodes.includes("MEDICAID_WAIVER_REVIEW")),
    "Medicaid waiver findings must remain mutually exclusive",
  );
  assert.equal(observed.readiness.status, expectedCodes.length === 0 ? "ready" : "draft");
}

function verifyAdditionalReadinessCodes(): number {
  let checks = 0;
  const cleanBase = (): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [{
      id: "w1",
      owner: "primary",
      employer: "Synthetic Employer",
      box1WagesCents: 6_000_000,
      box2FedWithheldCents: 2_000_000,
      state: "NC",
      box16StateWagesCents: 6_000_000,
      box17StateWithheldCents: 200_000,
    }],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [],
    },
  });

  const completeStudent = {
    name: "Sample Student",
    ssn: "111-22-3333",
    institution: "Sample College",
    address: "1 College Road",
    ein: "12-3456789",
    noSecondInstitution: true,
    received1098T: true,
    prior1098TBox7: false,
    fourPriorYears: false,
    halfTime: true,
    completedFourYears: false,
    felony: false,
  };
  const completeEicChild = {
    firstName: "Sample",
    lastName: "Child",
    ssn: "111-22-3333",
    birthYear: 2015,
    relationship: "daughter",
    monthsInUs: 12,
    youngerChild: true,
    qualifyingForEic: true,
  };
  const lowWageW2 = [{
    id: "w1",
    owner: "primary" as const,
    employer: "Synthetic Employer",
    box1WagesCents: 1_500_000,
    box2FedWithheldCents: 0,
    state: "NC",
    box16StateWagesCents: 1_500_000,
    box17StateWithheldCents: 0,
  }];
  const creditDraftCases: Array<{ label: string; expectedCode: string; draft: TaxReturnInputDraft }> = [
    {
      label: "form8863 incomplete",
      expectedCode: "FORM_8863_DETAILS_INCOMPLETE",
      draft: {
        ...cleanBase(),
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 400_000, meetsAotcEligibility: true }] },
      },
    },
    {
      label: "form8962 missing period",
      expectedCode: "FORM_8962_DETAILS_INCOMPLETE",
      draft: {
        ...cleanBase(),
        form8962: { familySize: 1, region: "contiguous" },
      },
    },
    {
      label: "form8962 part IV/V allocation",
      expectedCode: "FORM_8962_PART_IV_V_UNSUPPORTED",
      draft: {
        ...cleanBase(),
        form8962: {
          familySize: 1,
          region: "contiguous",
          sharedPolicyAllocation: true,
          annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 200_000 },
        },
      },
    },
    {
      label: "earnedIncomeCredit with child missing details",
      expectedCode: "SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE",
      draft: {
        ...cleanBase(),
        w2s: lowWageW2,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
      },
    },
  ];
  for (const { label, expectedCode, draft } of creditDraftCases) {
    const { readiness } = observe(draft);
    const codes = readiness.reasons.map((r) => r.code);
    assert.equal(readiness.status, "draft", `${label}: ${expectedCode} must force draft`);
    assert.ok(codes.includes(expectedCode), `${label}: missing ${expectedCode}`);
    checks++;
  }
  const creditReadyCases: Array<{ label: string; draft: TaxReturnInputDraft }> = [
    {
      label: "form8863 complete multi-student",
      draft: {
        ...cleanBase(),
        form8863: {
          students: [
            { id: "s1", creditType: "aotc", qualifiedExpensesCents: 400_000, meetsAotcEligibility: true, details: completeStudent },
            { id: "s2", creditType: "llc", qualifiedExpensesCents: 500_000, details: { ...completeStudent, name: "Second Student", ssn: "222-33-4444", fourPriorYears: true } },
          ],
        },
      },
    },
    {
      label: "form8962 standard single-policy",
      draft: {
        ...cleanBase(),
        form8962: { familySize: 1, region: "contiguous", annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 200_000 } },
      },
    },
    {
      label: "earnedIncomeCredit childless",
      draft: {
        ...cleanBase(),
        w2s: lowWageW2,
        earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
      },
    },
    {
      label: "earnedIncomeCredit complete child details",
      draft: {
        ...cleanBase(),
        w2s: lowWageW2,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, eicDetails: completeEicChild }],
        },
      },
    },
  ];
  for (const { label, draft } of creditReadyCases) {
    const { readiness } = observe(draft);
    assert.equal(readiness.status, "ready", `${label}: complete credit return must stay ready`);
    assert.deepEqual(readiness.reasons, [], `${label}: unexpected reasons`);
    checks++;
  }


  for (const badState of [undefined, "", "XX"]) {
    const draft = cleanBase();
    const w2s = draft.w2s;
    const w2 = w2s?.[0];
    if (w2s === undefined || w2 === undefined) throw new Error("missing W-2");
    w2s[0] = { ...w2, state: badState, box17StateWithheldCents: 150_000 };
    const { readiness } = observe(draft);
    const codes = readiness.reasons.map((r) => r.code);
    assert.equal(readiness.status, "draft", `W2_STATE_MISSING (${String(badState)}) must force draft`);
    assert.ok(codes.includes("W2_STATE_MISSING"), `W2_STATE_MISSING (${String(badState)}) missing code`);
    checks++;
  }
  {
    const clean = observe(cleanBase());
    assert.equal(clean.readiness.status, "ready", "Valid W-2 state must remain ready");
    assert.ok(!clean.readiness.reasons.some((r) => r.code === "W2_STATE_MISSING"));
    checks++;
  }


  {
    const draft = cleanBase();
    const w2s = draft.w2s;
    const w2 = w2s?.[0];
    if (w2s === undefined || w2 === undefined) throw new Error("missing W-2");
    w2s[0] = { ...w2, ownerUncertain: true };
    const { readiness } = observe(draft);
    assert.equal(readiness.status, "draft", "ownerUncertain must force draft");
    assert.ok(readiness.reasons.some((r) => r.code === "W2_OWNER_UNCONFIRMED"), "ownerUncertain missing W2_OWNER_UNCONFIRMED");
    checks++;
  }
  {
    const draft = markUnresolvedW2Owners(cleanBase());
    const { readiness } = observe(draft);
    assert.equal(readiness.status, "draft", "markUnresolvedW2Owners must force draft");
    assert.ok(readiness.reasons.some((r) => r.code === "W2_OWNER_UNCONFIRMED"), "markUnresolvedW2Owners missing W2_OWNER_UNCONFIRMED");
    checks++;
  }


  for (const reason of ["unverified_read", "http_status", "schema_validation"] as const) {
    const draft: TaxReturnInputDraft = {
      ...cleanBase(),
      unreadPages: [{ document: 1, page: 2, reason }],
    };
    const { result, readiness } = observe(draft);
    assert.ok(result.warnings.some((w) => w.code === "EXTRACTION_FAILED"), `engine must emit EXTRACTION_FAILED for ${reason}`);
    assert.equal(readiness.status, "draft", `EXTRACTION_FAILED (${reason}) must force draft`);
    assert.ok(readiness.reasons.some((r) => r.code === "EXTRACTION_FAILED"), `missing EXTRACTION_FAILED for ${reason}`);
    checks++;
  }


  for (const taxYear of [2022, 2023, 2025] as const) {
    const withoutForeignQdcg: TaxReturnInputDraft = {
      ...cleanBase(),
      taxYear,
      form1099Divs: [{
        id: "d1",
        payer: "Foreign Fund",
        box1aOrdinaryDividendsCents: 2_500_000,
        box1bQualifiedDividendsCents: 2_200_000,
        box7ForeignTaxPaidCents: 50_000,
        foreignPassiveIncomeCents: 2_500_000,
      }],
    };
    const draftOut = observe(withoutForeignQdcg);
    assert.ok(
      draftOut.result.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT"),
      `engine must emit FTC_FORM_1116_QDCG_ADJUSTMENT for ${taxYear}`,
    );
    assert.equal(draftOut.readiness.status, "draft", `FTC_FORM_1116_QDCG_ADJUSTMENT (${taxYear}) must force draft`);
    assert.ok(
      draftOut.readiness.reasons.some((r) => r.code === "FTC_FORM_1116_QDCG_ADJUSTMENT"),
      `missing FTC_FORM_1116_QDCG_ADJUSTMENT readiness reason for ${taxYear}`,
    );
    checks++;

    const withForeignQdcg: TaxReturnInputDraft = {
      ...cleanBase(),
      taxYear,
      form1099Divs: [{
        id: "d1",
        payer: "Foreign Fund",
        box1aOrdinaryDividendsCents: 2_500_000,
        box1bQualifiedDividendsCents: 2_200_000,
        box7ForeignTaxPaidCents: 50_000,
        foreignPassiveIncomeCents: 2_500_000,
        foreignQualifiedDividendsAndLtcgCents: 2_200_000,
      }],
    };
    const readyOut = observe(withForeignQdcg);
    assert.ok(
      !readyOut.result.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT"),
      `supplied foreign QDCG must clear FTC_FORM_1116_QDCG_ADJUSTMENT warning for ${taxYear}`,
    );
    assert.ok(
      !readyOut.readiness.reasons.some((r) => r.code === "FTC_FORM_1116_QDCG_ADJUSTMENT"),
      `supplied foreign QDCG must clear FTC_FORM_1116_QDCG_ADJUSTMENT reason for ${taxYear}`,
    );
    assert.equal(readyOut.readiness.status, "ready", `supplied foreign QDCG must stay ready for ${taxYear}`);
    checks++;

    const withinException: TaxReturnInputDraft = {
      ...cleanBase(),
      taxYear,
      form1099Divs: [{
        id: "d1",
        payer: "Foreign Fund",
        box1aOrdinaryDividendsCents: 1_000_000,
        box1bQualifiedDividendsCents: 600_000,
        box7ForeignTaxPaidCents: 50_000,
        foreignPassiveIncomeCents: 1_000_000,
      }],
    };
    const exceptionOut = observe(withinException);
    assert.ok(
      !exceptionOut.result.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT"),
      `guaranteed $20k exception must clear FTC_FORM_1116_QDCG_ADJUSTMENT warning for ${taxYear}`,
    );
    assert.equal(exceptionOut.readiness.status, "ready", `guaranteed $20k exception must stay ready for ${taxYear}`);
    checks++;
  }

  const form8615DraftCases: Array<{ label: string; expectedCode: string; draft: TaxReturnInputDraft }> = [
    {
      label: "form8615 parent info missing",
      expectedCode: "FORM_8615_PARENT_INFO_MISSING",
      draft: {
        taxYear: 2025,
        filingStatus: "single",
        primaryClaimable: true,
        roundingMode: "wholeDollar",
        state: "none",
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 2_000_000 }],
        form8615: { childSubjectToKiddieTax: true },
      },
    },
    {
      label: "form8615 parent rate gain review",
      expectedCode: "FORM_8615_RATE_GAIN_REVIEW",
      draft: {
        taxYear: 2025,
        filingStatus: "single",
        primaryClaimable: true,
        roundingMode: "wholeDollar",
        state: "none",
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 2_000_000 }],
        form8615: {
          childSubjectToKiddieTax: true,
          parentFilingStatus: "mfj",
          parentTaxableIncomeCents: 10_000_000,
          parentQualifiedDividendsAndLtcgCents: 2_000_000,
          parentRate28GainCents: 500_000,
        },
      },
    },
    {
      label: "form8615 sibling preferential review",
      expectedCode: "FORM_8615_SIBLING_PREFERENTIAL_REVIEW",
      draft: {
        taxYear: 2025,
        filingStatus: "single",
        primaryClaimable: true,
        roundingMode: "wholeDollar",
        state: "none",
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 2_000_000 }],
        form8615: {
          childSubjectToKiddieTax: true,
          parentFilingStatus: "mfj",
          parentTaxableIncomeCents: 10_000_000,
          otherChildrenNetUnearnedIncomeCents: 1_230_000,
        },
      },
    },
  ];
  for (const { label, expectedCode, draft } of form8615DraftCases) {
    const { result, readiness } = observe(draft);
    assert.ok(result.warnings.some((w) => w.code === expectedCode), `${label}: warning must emit in warnings`);
    assert.deepEqual(result.invariants, [], `${label}: warning must never enter invariants`);
    assert.equal(readiness.status, "draft", `${label}: ${expectedCode} must force draft`);
    assert.ok(readiness.reasons.some((r) => r.code === expectedCode), `${label}: missing readiness reason ${expectedCode}`);
    checks++;
  }

  const householdEducationReadyCases: Array<{ label: string; draft: TaxReturnInputDraft; absentWarnings: readonly string[] }> = [
    {
      label: "schedule H complete",
      draft: {
        ...cleanBase(),
        scheduleH: { cashWagesCents: 1_000_000, futaApplies: true, federalIncomeTaxWithheldCents: 10_000 },
      },
      absentWarnings: [],
    },
    {
      label: "form 1099-Q complete qualified",
      draft: {
        ...cleanBase(),
        form1099Qs: [{ box1GrossDistributionCents: 1_000_000, box2EarningsCents: 400_000, qualifiedEducationExpensesCents: 1_000_000 }],
      },
      absentWarnings: ["FORM_1099Q_ROTH_ROLLOVER_CAPPED"],
    },
    {
      label: "form 8615 complete parent",
      draft: {
        ...cleanBase(),
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 2_000_000 }],
        form8615: {
          childSubjectToKiddieTax: true,
          parentFilingStatus: "mfj",
          parentTaxableIncomeCents: 10_000_000,
        },
      },
      absentWarnings: ["FORM_8615_PARENT_INFO_MISSING", "FORM_8615_RATE_GAIN_REVIEW", "FORM_8615_SIBLING_PREFERENTIAL_REVIEW"],
    },
    {
      label: "form 8615 siblings with explicit zero preferential income",
      draft: {
        ...cleanBase(),
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 2_000_000 }],
        form8615: {
          childSubjectToKiddieTax: true,
          parentFilingStatus: "mfj",
          parentTaxableIncomeCents: 10_000_000,
          otherChildrenNetUnearnedIncomeCents: 1_230_000,
          otherChildrenPreferentialIncome: {
            qualifiedDividendsCents: 0,
            netCapitalGainCents: 0,
            rate28GainCents: 0,
            unrecapturedSection1250GainCents: 0,
          },
        },
      },
      absentWarnings: ["FORM_8615_SIBLING_PREFERENTIAL_REVIEW"],
    },
  ];
  for (const { label, draft, absentWarnings } of householdEducationReadyCases) {
    const { result, readiness } = observe(draft);
    assert.equal(readiness.status, "ready", `${label}: complete return must stay ready`);
    assert.deepEqual(readiness.reasons, [], `${label}: unexpected readiness reasons`);
    assert.deepEqual(result.invariants, [], `${label}: invariants must be empty`);
    for (const absent of absentWarnings) {
      assert.ok(!result.warnings.some((w) => w.code === absent), `${label}: ${absent} must not emit`);
    }
    checks++;
  }

  const nonFtcInvariantCases: Array<{
    label: string;
    expectedCode: string;
    expectedInvariantCount: number;
    expectedMessageTokens?: readonly string[];
    draft: TaxReturnInputDraft;
  }> = [
    {
      label: "qualified dividends exceed ordinary",
      expectedCode: "DIV_QUALIFIED_EXCEEDS_ORDINARY",
      expectedInvariantCount: 1,
      draft: {
        ...cleanBase(),
        form1099Divs: [{ id: "div-q", payer: "Broker", box1aOrdinaryDividendsCents: 100_00, box1bQualifiedDividendsCents: 150_00 }],
      },
    },
    {
      label: "treasury dividends exceed ordinary",
      expectedCode: "DIV_TREASURY_EXCEEDS_ORDINARY",
      expectedInvariantCount: 1,
      draft: {
        ...cleanBase(),
        form1099Divs: [{ id: "div-t", payer: "Broker", box1aOrdinaryDividendsCents: 100_00, usTreasuryDividendCents: 150_00 }],
      },
    },
    {
      label: "section 199a dividends exceed ordinary",
      expectedCode: "DIV_SECTION_199A_EXCEEDS_ORDINARY",
      expectedInvariantCount: 1,
      draft: {
        ...cleanBase(),
        form1099Divs: [{ id: "div-199a", payer: "Broker", box1aOrdinaryDividendsCents: 100_00, section199aDividendsCents: 150_00 }],
      },
    },
    {
      label: "w2 federal withholding exceeds wages",
      expectedCode: "W2_FED_WITHHOLDING_EXCEEDS_WAGES",
      expectedInvariantCount: 1,
      draft: {
        ...cleanBase(),
        w2s: [{ id: "w-over", owner: "primary", employer: "Synthetic", box1WagesCents: 50_000_00, box2FedWithheldCents: 60_000_00 }],
      },
    },
    {
      label: "wash sale exceeds realized loss",
      expectedCode: "WASH_SALE_EXCEEDS_LOSS",
      expectedInvariantCount: 1,
      draft: {
        ...cleanBase(),
        capitalLots: [
          {
            id: "lot-wash",
            source: "1099-b",
            broker: "Broker",
            description: "WASH LOT",
            term: "short",
            proceedsCents: 1_000_00,
            costBasisCents: 1_200_00,
            washSaleDisallowedCents: 300_00,
          },
        ],
      },
    },
    {
      label: "duplicate w2 federal withholding invariants group into one unique reason",
      expectedCode: "W2_FED_WITHHOLDING_EXCEEDS_WAGES",
      expectedInvariantCount: 2,
      expectedMessageTokens: ["w-dup-1", "w-dup-2"],
      draft: {
        ...cleanBase(),
        w2s: [
          { id: "w-dup-1", owner: "primary", employer: "Employer A", box1WagesCents: 40_000_00, box2FedWithheldCents: 50_000_00 },
          { id: "w-dup-2", owner: "primary", employer: "Employer B", box1WagesCents: 30_000_00, box2FedWithheldCents: 35_000_00 },
        ],
      },
    },
  ];
  for (const { label, expectedCode, expectedInvariantCount, expectedMessageTokens, draft } of nonFtcInvariantCases) {
    const { result, readiness } = observe(draft);
    const matchingInvariants = result.invariants.filter((item) => item.code === expectedCode);
    assert.equal(matchingInvariants.length, expectedInvariantCount, `${label}: unexpected invariant count for ${expectedCode}`);
    assert.equal(readiness.status, "draft", `${label}: ${expectedCode} must force draft`);
    const actualCodes = readiness.reasons.map((r) => r.code);
    assert.equal(new Set(actualCodes).size, actualCodes.length, `${label}: readiness reason codes must be unique`);
    const matchingReason = readiness.reasons.find((r) => r.code === expectedCode);
    assert.ok(matchingReason !== undefined, `${label}: missing readiness reason ${expectedCode}`);
    for (const token of expectedMessageTokens ?? []) {
      assert.ok(matchingReason.message.includes(token), `${label}: grouped reason message missing ${token}`);
    }
    checks++;
  }


  const baseW2 = (overrides: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {}) => ({
    id: "w1",
    owner: "primary" as const,
    employer: "Synthetic Employer",
    box1WagesCents: 6_000_000,
    box2FedWithheldCents: 800_000,
    state: "NC",
    box16StateWagesCents: 6_000_000,
    box17StateWithheldCents: 200_000,
    ...overrides,
  });
  const stateFenceDraftCases: Array<{ label: string; expectedCode: string; draft: TaxReturnInputDraft }> = [
    {
      label: "IL pre-2023 expanded EITC unsupported",
      expectedCode: "IL_CREDITS_YEAR_UNSUPPORTED",
      draft: {
        ...cleanBase(),
        taxYear: 2022,
        state: "IL",
        w2s: [baseW2({ state: "IL" })],
        ilCredits: { childlessAgeException: true },
      },
    },
    {
      label: "NY MCTMT zone review required",
      expectedCode: "NY_MCTMT_ZONE_REVIEW",
      draft: {
        ...cleanBase(),
        state: "NY",
        w2s: [baseW2({ state: "NY" })],
        scheduleCNetProfitCents: 8_000_000,
      },
    },
    {
      label: "MD local income tax missing with positive taxable income",
      expectedCode: "MD_LOCAL_INCOME_TAX_NOT_INCLUDED",
      draft: {
        ...cleanBase(),
        state: "MD",
        w2s: [baseW2({ state: "MD" })],
      },
    },
    {
      label: "IN county income tax missing with positive taxable income",
      expectedCode: "IN_COUNTY_INCOME_TAX_NOT_INCLUDED",
      draft: {
        ...cleanBase(),
        state: "IN",
        w2s: [baseW2({ state: "IN" })],
      },
    },
    {
      label: "WA capital gains excise tax unconfirmed",
      expectedCode: "WA_CAPITAL_GAINS_EXCISE_TAX",
      draft: {
        ...cleanBase(),
        state: "WA",
        w2s: [baseW2({ state: "WA", box17StateWithheldCents: 0 })],
        capitalLots: [
          {
            id: "wa-ltcg",
            description: "Stock",
            source: "1099-b",
            broker: "Broker",
            term: "long",
            proceedsCents: 60_000_000,
            costBasisCents: 0,
          },
        ],
      },
    },
  ];
  for (const { label, expectedCode, draft } of stateFenceDraftCases) {
    const { result, readiness } = observe(draft);
    const gate = evaluateExportGate(draft, result);
    assert.deepEqual(result.invariants, [], `${label}: blocking warning must never enter invariants`);
    assert.equal(readiness.status, "draft", `${label}: ${expectedCode} must force draft`);
    assert.ok(readiness.reasons.some((r) => r.code === expectedCode), `${label}: missing reason ${expectedCode}`);
    assert.ok(readiness.manualSteps.some((s) => s.code === expectedCode), `${label}: missing manualStep ${expectedCode}`);
    assert.equal(gate.ok, false, `${label}: export gate must block`);
    checks++;
  }
  for (const state of ["MD", "IN", "OR"] as const) {
    const zeroTaxableDraft: TaxReturnInputDraft = {
      ...cleanBase(),
      state,
      w2s: [baseW2({ state, box1WagesCents: 100_000, box2FedWithheldCents: 0, box16StateWagesCents: 100_000, box17StateWithheldCents: 0 })],
    };
    const { result, readiness } = observe(zeroTaxableDraft);
    assert.equal(result.state.taxableIncomeCents, 0, `${state} zero taxable income setup`);
    assert.ok(
      !readiness.reasons.some(
        (r) =>
          r.code === "MD_LOCAL_INCOME_TAX_NOT_INCLUDED" ||
          r.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED" ||
          r.code === "OR_LOCAL_TAX_NOT_INCLUDED",
      ),
      `${state} zero taxable income must not trigger local tax block`,
    );
    checks++;
  }
  {
    const nhDraft: TaxReturnInputDraft = {
      ...cleanBase(),
      taxYear: 2024,
      state: "NH",
      w2s: [baseW2({ state: "NH", box17StateWithheldCents: 0 })],
      form1099Ints: [{ id: "nh-int", payer: "Bank", box1InterestCents: 5_000_000, box8TaxExemptInterestCents: 500_000 }],
    };
    const { result: nhResult, readiness: nhReadiness } = observe(nhDraft);
    const nhGate = evaluateExportGate(nhDraft, nhResult);
    assert.ok(
      nhResult.warnings.some((w) => w.code === "NH_INTEREST_DIVIDENDS_TAX"),
      "calculateReturn must emit NH_INTEREST_DIVIDENDS_TAX in result.warnings",
    );
    assert.ok(
      nhResult.state.warnings.some((w) => w.code === "NH_INTEREST_DIVIDENDS_TAX"),
      "calculateReturn must emit NH_INTEREST_DIVIDENDS_TAX in result.state.warnings",
    );
    assert.equal(nhReadiness.status, "draft", "NH_INTEREST_DIVIDENDS_TAX must force draft");
    assert.ok(nhReadiness.reasons.some((r) => r.code === "NH_INTEREST_DIVIDENDS_TAX"), "missing NH_INTEREST_DIVIDENDS_TAX reason");
    assert.ok(nhReadiness.manualSteps.some((s) => s.code === "NH_INTEREST_DIVIDENDS_TAX"), "missing NH_INTEREST_DIVIDENDS_TAX manualStep");
    assert.equal(nhGate.ok, false, "NH_INTEREST_DIVIDENDS_TAX must block export");
    checks++;
  }


  const previouslyOmittedFederalCases: Array<{ label: string; expectedCode: string; draft: TaxReturnInputDraft }> = [
    {
      label: "NY local withholding without local residency",
      expectedCode: "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
      draft: {
        ...cleanBase(),
        state: "NY",
        w2s: [baseW2({ state: "NY", box19NycWithheldCents: 100_000 })],
      },
    },
    {
      label: "disability pension review on Form 1099-R code 3",
      expectedCode: "DISABILITY_PENSION_REVIEW",
      draft: {
        ...cleanBase(),
        form1099Rs: [{ id: "r-dis", payer: "Plan", box1GrossDistributionCents: 1_000_000, box2aTaxableAmountCents: 1_000_000, box7DistributionCode: "3" }],
      },
    },
    {
      label: "Schedule D rate gain review on unconfirmed K-1 long-term gain",
      expectedCode: "SCHEDULE_D_RATE_GAIN_REVIEW",
      draft: {
        ...cleanBase(),
        k1LongTermCapitalGainCents: 500_000,
      },
    },
    {
      label: "community property Form 8958 unbalanced allocation",
      expectedCode: "COMMUNITY_PROPERTY_FORM_8958_UNBALANCED",
      draft: {
        ...cleanBase(),
        filingStatus: "mfs",
        spouseItemizes: false,
        state: "CA",
        w2s: [baseW2({ state: "CA" })],
        form8958: {
          spouseAllocationConfirmed: true,
          wages: { totalCents: 6_000_000, taxpayerCents: 3_000_000, spouseCents: 2_000_000 },
        },
      },
    },
    {
      label: "Form 2210 unresolved estimated-tax penalty",
      expectedCode: "FORM_2210_PENALTY_UNRESOLVED",
      draft: {
        ...cleanBase(),
        w2s: [baseW2({ box2FedWithheldCents: 0 })],
        form2210: { priorYearTaxCents: 5_000_000, priorYearAgiCents: 20_000_000 },
      },
    },
    {
      label: "unreviewed carryover ledger",
      expectedCode: "CARRYOVER_REVIEW",
      draft: {
        ...cleanBase(),
        carryoverLedger: {
          version: 1,
          sourceYear: 2024,
          provenance: "calculated",
          reviewed: false,
          entries: [],
          expectedDocuments: [],
          warnings: [],
        },
      },
    },
    {
      label: "MFS standard deduction without spouseItemizes confirmation",
      expectedCode: "MFS_SPOUSE_ITEMIZING_CHECK",
      draft: {
        ...cleanBase(),
        filingStatus: "mfs",
      },
    },
  ];
  for (const { label, expectedCode, draft } of previouslyOmittedFederalCases) {
    const { result, readiness } = observe(draft);
    const gate = evaluateExportGate(draft, result);
    assert.deepEqual(result.invariants, [], `${label}: readiness code must never enter invariants`);
    assert.equal(readiness.status, "draft", `${label}: ${expectedCode} must force draft`);
    assert.ok(readiness.reasons.some((r) => r.code === expectedCode), `${label}: missing reason ${expectedCode}`);
    assert.equal(gate.ok, false, `${label}: export gate must block`);
    checks++;
  }
  {
    const supportingDraft: TaxReturnInputDraft = {
      ...cleanBase(),
      scheduleCNetProfitCents: 4_000_000,
    };
    const { result: supportingResult } = observe(supportingDraft);
    const unmappedScheduleC = SUPPORTING_FORMS.map((form) => (form.formCode === "C" ? { ...form, hasPdfFieldMap: false } : form));
    const expectedCode = "SUPPORTING_FORM_EXPORT_INCOMPLETE:C";
    const supportingReadiness = filingReadiness(supportingDraft, supportingResult, [], { supportingForms: unmappedScheduleC });
    const supportingGate = evaluateExportGate(supportingDraft, supportingResult, [], { supportingForms: unmappedScheduleC });
    assert.deepEqual(supportingResult.invariants, [], "Supporting form fence must never enter invariants");
    assert.equal(supportingReadiness.status, "draft", `${expectedCode} must force draft`);
    assert.ok(supportingReadiness.reasons.some((r) => r.code === expectedCode), `missing reason ${expectedCode}`);
    assert.ok(supportingReadiness.manualSteps.some((s) => s.code === expectedCode), `missing manualStep ${expectedCode}`);
    assert.equal(supportingGate.ok, false, `${expectedCode} must block export`);
    checks++;
  }


  const newlyBlockingCases: Array<{ label: string; expectedCode: EngineWarningCode; draft: TaxReturnInputDraft }> = [
    {
      label: "Form 1099-DA missing cost basis",
      expectedCode: "FORM_1099_DA_MISSING_BASIS",
      draft: {
        ...cleanBase(),
        capitalLots: [
          {
            id: "da-1",
            source: "crypto",
            broker: "Coinbase",
            description: "0.5 BTC",
            symbol: "BTC",
            term: "short",
            reportedOn1099B: true,
            covered: false,
            proceedsCents: 4_000_000,
            costBasisCents: 0,
            dateSold: "2025-05-01",
          },
        ],
      },
    },
    {
      label: "Form 1099-DA duplicate disposal",
      expectedCode: "FORM_1099_DA_DUPLICATE_DISPOSAL",
      draft: {
        ...cleanBase(),
        capitalLots: [
          {
            id: "da-dup-1",
            source: "crypto",
            broker: "Coinbase",
            description: "1 ETH",
            symbol: "ETH",
            term: "short",
            reportedOn1099B: true,
            covered: true,
            proceedsCents: 300_000,
            costBasisCents: 200_000,
            dateAcquired: "2025-01-10",
            dateSold: "2025-06-15",
          },
          {
            id: "csv-dup-1",
            source: "crypto",
            broker: "Wallet",
            description: "1 ETH",
            symbol: "ETH",
            term: "short",
            reportedOn1099B: false,
            covered: false,
            proceedsCents: 300_000,
            costBasisCents: 200_000,
            dateAcquired: "2025-01-10",
            dateSold: "2025-06-15",
          },
        ],
      },
    },
    {
      label: "Form 1099-DA proceeds mismatch",
      expectedCode: "FORM_1099_DA_PROCEEDS_MISMATCH",
      draft: {
        ...cleanBase(),
        capitalLots: [
          {
            id: "da-mis-1",
            source: "crypto",
            broker: "Coinbase",
            description: "1 ETH",
            symbol: "ETH",
            term: "short",
            reportedOn1099B: true,
            covered: true,
            proceedsCents: 310_000,
            costBasisCents: 200_000,
            dateAcquired: "2025-01-10",
            dateSold: "2025-06-15",
          },
          {
            id: "csv-mis-1",
            source: "crypto",
            broker: "Wallet",
            description: "1 ETH",
            symbol: "ETH",
            term: "short",
            reportedOn1099B: false,
            covered: false,
            proceedsCents: 300_000,
            costBasisCents: 200_000,
            dateAcquired: "2025-01-10",
            dateSold: "2025-06-15",
          },
        ],
      },
    },
    {
      label: "capital lot invalid date",
      expectedCode: "CAPITAL_LOT_INVALID_DATE",
      draft: {
        ...cleanBase(),
        capitalLots: [
          {
            id: "lot-bad-date",
            source: "1099-b",
            broker: "Broker",
            description: "AAPL",
            term: "short",
            proceedsCents: 200_000,
            costBasisCents: 100_000,
            dateAcquired: "2025-99-99",
            dateSold: "2025-06-01",
          },
        ],
      },
    },
    {
      label: "capital lot acquired after sold",
      expectedCode: "CAPITAL_LOT_DATE_ORDER",
      draft: {
        ...cleanBase(),
        capitalLots: [
          {
            id: "lot-date-order",
            source: "1099-b",
            broker: "Broker",
            description: "AAPL",
            term: "short",
            proceedsCents: 200_000,
            costBasisCents: 100_000,
            dateAcquired: "2025-09-01",
            dateSold: "2025-06-01",
          },
        ],
      },
    },
    {
      label: "Form 8824 non-real-property ineligible",
      expectedCode: "FORM_8824_NON_REAL_PROPERTY_INELIGIBLE",
      draft: {
        ...cleanBase(),
        form8824: {
          relinquishedBasisCents: 10_000_000,
          likeKindFmvReceivedCents: 20_000_000,
          cashBootReceivedCents: 1_000_000,
          isRealProperty: false,
        },
      },
    },
    {
      label: "Form 6252 installment sale loss ineligible",
      expectedCode: "FORM_6252_INSTALLMENT_LOSS_INELIGIBLE",
      draft: {
        ...cleanBase(),
        form6252: {
          isYearOfSale: true,
          sellingPriceCents: 10_000_000,
          adjustedBasisCents: 15_000_000,
          paymentsReceivedCurrentYearCents: 2_000_000,
        },
      },
    },
    {
      label: "Form 1099 state withholding missing state code",
      expectedCode: "FORM_1099_STATE_MISSING",
      draft: {
        ...cleanBase(),
        form1099Ints: [{ id: "int-state", payer: "Bank", box1InterestCents: 50_000, box17StateWithholdingCents: 5_000 }],
      },
    },
    {
      label: "Form 8606 missing balance for same-year nondeductible IRA basis",
      expectedCode: "FORM_8606_MISSING_BALANCE_FOR_SAME_YEAR_BASIS",
      draft: {
        ...cleanBase(),
        w2s: [baseW2({ box1WagesCents: 20_000_000 })],
        iraDeduction: { primary: { traditionalContributionCents: 700_000, coveredByWorkplacePlan: true } },
        form1099Rs: [{ id: "r-ira", payer: "Custodian", box1GrossDistributionCents: 500_000, box2aTaxableAmountCents: 500_000, iraSepSimple: true }],
      },
    },
    {
      label: "cross-state W-2 state mismatch",
      expectedCode: "STATE_W2_STATE_MISMATCH",
      draft: {
        ...cleanBase(),
        state: "NC",
        w2s: [baseW2({ state: "NY" })],
      },
    },
    {
      label: "2026 AR low-income provisional table",
      expectedCode: "AR_LOW_INCOME_TABLE_2026_ESTIMATE",
      draft: {
        ...cleanBase(),
        taxYear: 2026,
        state: "AR",
        w2s: [baseW2({ state: "AR", box1WagesCents: 1_500_000, box16StateWagesCents: 1_500_000 })],
      },
    },
    {
      label: "2026 ID zero-tax threshold provisional table",
      expectedCode: "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE",
      draft: {
        ...cleanBase(),
        taxYear: 2026,
        state: "ID",
        w2s: [baseW2({ state: "ID" })],
      },
    },
    {
      label: "2026 OR provisional tax tables",
      expectedCode: "OR_TAX_TABLES_2026_ESTIMATE",
      draft: {
        ...cleanBase(),
        taxYear: 2026,
        state: "OR",
        w2s: [baseW2({ state: "OR" })],
      },
    },
    {
      label: "Form 1099-SA Archer MSA requires Form 8853",
      expectedCode: "FORM_1099SA_MSA_FORM_8853_REVIEW",
      draft: {
        ...cleanBase(),
        form1099SAs: [{ id: "sa-msa", payerName: "MSA Bank", owner: "primary", accountType: "archerMsa", box1GrossDistributionCents: 100_000, distributionCode: "1" }],
      },
    },
    {
      label: "Form 1099-SA death distribution review",
      expectedCode: "FORM_1099SA_DEATH_DISTRIBUTION_REVIEW",
      draft: {
        ...cleanBase(),
        form1099SAs: [{ id: "sa-death", payerName: "HSA Bank", owner: "primary", accountType: "hsa", box1GrossDistributionCents: 200_000, distributionCode: "6" }],
      },
    },
    {
      label: "elective deferral age unconfirmed",
      expectedCode: "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED",
      draft: {
        ...cleanBase(),
        w2s: [baseW2({ box12: [{ code: "D", amountCents: 2_500_000 }] })],
      },
    },
    {
      label: "spouse W-2 income on non-joint return",
      expectedCode: "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
      draft: {
        ...cleanBase(),
        w2s: [baseW2(), baseW2({ id: "w2-spouse", owner: "spouse", box1WagesCents: 2_000_000, box16StateWagesCents: 2_000_000 })],
      },
    },
    {
      label: "spouse Form 1099-R on non-joint return",
      expectedCode: "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN",
      draft: {
        ...cleanBase(),
        form1099Rs: [{ id: "r-spouse", payer: "Custodian", owner: "spouse", box1GrossDistributionCents: 500_000, box2aTaxableAmountCents: 500_000 }],
      },
    },
    {
      label: "spouse Form 5329 on non-joint return",
      expectedCode: "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN",
      draft: {
        ...cleanBase(),
        form5329: { spouseRmd: { requiredMinimumDistributionCents: 400_000, actualDistributionCents: 100_000 } },
      },
    },
    {
      label: "spouse Form 8606 on non-joint return",
      expectedCode: "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN",
      draft: {
        ...cleanBase(),
        spouseForm8606: { priorBasisCents: 500_000 },
      },
    },
    {
      label: "SE health insurance and Form 8962 PTC oscillating across the 2026 400% FPL cliff",
      expectedCode: "SE_HEALTH_INSURANCE_PTC_CIRCULAR_REVIEW",
      draft: {
        ...cleanBase(),
        taxYear: 2026,
        scheduleCNetProfitCents: 1_200_000,
        seHealthInsurance: { premiumsPaidCents: 1_100_000 },
        form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 1_100_000, slcspCents: 1_100_000, aptcCents: 0 } },
      },
    },
    {
      label: "Form 982 IRC 108(b) attribute reduction review",
      expectedCode: "FORM_982_ATTRIBUTE_REDUCTION_REVIEW",
      draft: {
        ...cleanBase(),
        form982: { canceledDebtCents: 2_000_000, liabilitiesBeforeDischargeCents: 10_000_000, assetsFmvBeforeDischargeCents: 7_000_000, insolvency: true },
      },
    },
    {
      label: "Form 4562 40% bonus election applied to only some assets",
      expectedCode: "FORM_4562_BONUS_40_PERCENT_ELECTION_INCONSISTENT",
      draft: {
        ...cleanBase(),
        scheduleCNetProfitCents: 5_000_000,
        form4562: {
          assets: [
            {
              activity: "scheduleC",
              costBasisCents: 2_000_000,
              placedInServiceDate: "2025-03-15",
              acquisitionDate: "2025-02-01",
              bonusElection: "40_percent",
              recoveryPeriodYears: 5,
              bonusEligible: true,
            },
            {
              activity: "scheduleC",
              costBasisCents: 1_000_000,
              placedInServiceDate: "2025-03-15",
              acquisitionDate: "2025-02-01",
              recoveryPeriodYears: 5,
              bonusEligible: true,
            },
          ],
        },
      },
    },
    {
      label: "Form 4562 bonus depreciation missing acquisitionDate",
      expectedCode: "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED",
      draft: {
        ...cleanBase(),
        scheduleCNetProfitCents: 5_000_000,
        form4562: {
          assets: [
            {
              activity: "scheduleC",
              costBasisCents: 2_000_000,
              placedInServiceDate: "2025-03-15",
              recoveryPeriodYears: 5,
              bonusEligible: true,
            },
          ],
        },
      },
    },
    {
      label: "Form 4562 Schedule E unlinked depreciation",
      expectedCode: "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION",
      draft: {
        ...cleanBase(),
        scheduleEProperties: [
          { name: "Rental A", rentsReceivedCents: 2_000_000 },
          { name: "Rental B", rentsReceivedCents: 3_000_000 },
        ],
        form4562: { assets: [{ activity: "scheduleE", costBasisCents: 27_500_000, placedInServiceDate: "2025-01-15", recoveryPeriodYears: 27.5 }] },
      },
    },
    {
      label: "QBI aggregation ignored for missing trade ID",
      expectedCode: "QBI_AGGREGATION_IGNORED",
      draft: {
        ...cleanBase(),
        qbiTrades: [{ id: "t1", qbiCents: 5_000_000, w2WagesCents: 2_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true }],
        qbiAggregations: [{ id: "agg-bad", tradeIds: ["t1", "missing-trade"] }],
      },
    },
    {
      label: "QBI aggregation rejected for SSTB",
      expectedCode: "QBI_AGGREGATION_SSTB_REJECTED",
      draft: {
        ...cleanBase(),
        qbiTrades: [
          { id: "t1", qbiCents: 5_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: true, materialParticipation: true },
          { id: "t2", qbiCents: 5_000_000, w2WagesCents: 5_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
        ],
        qbiAggregations: [{ id: "agg-sstb", tradeIds: ["t1", "t2"] }],
      },
    },
    {
      label: "QBI aggregation rejected for duplicate trade",
      expectedCode: "QBI_AGGREGATION_DUPLICATE_TRADE",
      draft: {
        ...cleanBase(),
        qbiTrades: [
          { id: "t1", qbiCents: 4_000_000, w2WagesCents: 2_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
          { id: "t2", qbiCents: 4_000_000, w2WagesCents: 2_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
          { id: "t3", qbiCents: 4_000_000, w2WagesCents: 2_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
        ],
        qbiAggregations: [
          { id: "agg-1", tradeIds: ["t1", "t2"] },
          { id: "agg-2", tradeIds: ["t2", "t3"] },
        ],
      },
    },
    {
      label: "mortgage balance split ambiguous review",
      expectedCode: "MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW",
      draft: {
        ...cleanBase(),
        scheduleA: {
          mortgageInterestCents: 3_000_000,
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: 60_000_000,
          mortgagePostDec2017AverageBalanceCents: 40_000_000,
        },
      },
    },
    {
      label: "Form 1099-SA qualified expenses unconfirmed",
      expectedCode: "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
      draft: {
        ...cleanBase(),
        form1099SAs: [{ id: "sa-unconf", payerName: "HSA Bank", owner: "primary", accountType: "hsa", box1GrossDistributionCents: 150_000, distributionCode: "1" }],
      },
    },
    {
      label: "Schedule C 1099-NEC and net profit combined",
      expectedCode: "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED",
      draft: {
        ...cleanBase(),
        form1099Necs: [{ id: "nec-1", payer: "Client LLC", owner: "primary", box1NonemployeeCompensationCents: 1_000_000 }],
        scheduleCNetProfitCents: 2_000_000,
      },
    },
    {
      label: "Schedule C itemized businesses and scalar combined",
      expectedCode: "SCHEDULE_C_BUSINESSES_AND_SCALAR_COMBINED",
      draft: {
        ...cleanBase(),
        scheduleCBusinesses: [{ id: "biz-1", businessName: "Studio", owner: "primary", grossReceiptsCents: 1_500_000 }],
        scheduleCNetProfitCents: 500_000,
      },
    },
    {
      label: "equity comp basis mismatch",
      expectedCode: "EQUITY_COMP_BASIS_MISMATCH",
      draft: {
        ...cleanBase(),
        w2s: [baseW2({ box12: [{ code: "V", amountCents: 40_000 }] })],
        capitalLots: [
          {
            id: "nso-mismatch",
            source: "1099-b",
            broker: "Broker",
            description: "ACME",
            quantity: 5,
            term: "short",
            covered: true,
            dateAcquired: "2025-02-01",
            dateSold: "2025-05-01",
            proceedsCents: 60_000,
            costBasisCents: 10_000,
            washSaleDisallowedCents: 0,
          },
        ],
        equityCompFacts: [{ id: "eq-1", lotId: "nso-mismatch", plan: "nso", quantity: 5, actualCostCents: 10_000, acquisitionFmvCents: 50_000 }],
      },
    },
    {
      label: "equity comp W-2 income unconfirmed",
      expectedCode: "EQUITY_COMP_W2_INCOME_UNCONFIRMED",
      draft: {
        ...cleanBase(),
        capitalLots: [
          {
            id: "nso-unconf",
            source: "1099-b",
            broker: "Broker",
            description: "ACME",
            quantity: 5,
            term: "short",
            covered: true,
            dateAcquired: "2025-02-01",
            dateSold: "2025-05-01",
            proceedsCents: 60_000,
            costBasisCents: 50_000,
            washSaleDisallowedCents: 0,
          },
        ],
        equityCompFacts: [{ id: "eq-2", lotId: "nso-unconf", plan: "nso", quantity: 5, actualCostCents: 10_000, acquisitionFmvCents: 50_000 }],
      },
    },
    {
      label: "mortgage mixed grandfathered debt review",
      expectedCode: "MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW",
      draft: {
        ...cleanBase(),
        scheduleA: {
          mortgageInterestCents: 3_500_000,
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: 90_000_000,
        },
      },
    },
  ];
  for (const { label, expectedCode, draft } of newlyBlockingCases) {
    const { result, readiness } = observe(draft);
    const gate = evaluateExportGate(draft, result);
    assert.ok(result.warnings.some((w) => w.code === expectedCode), `${label}: engine must emit ${expectedCode}`);
    assert.deepEqual(result.invariants, [], `${label}: warning must never enter invariants`);
    assert.equal(readiness.status, "draft", `${label}: ${expectedCode} must force draft`);
    assert.ok(readiness.reasons.some((r) => r.code === expectedCode), `${label}: missing readiness reason ${expectedCode}`);
    assert.equal(gate.ok, false, `${label}: export gate must block`);
    if (expectedCode === "FORM_8824_NON_REAL_PROPERTY_INELIGIBLE") {
      assert.equal(result.federal.form8824?.deferredGainCents, 0, "Form 8824 non-real-property must not defer gain");
    }
    const policy = warningReadinessPolicy(expectedCode);
    const reviewedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: [expectedCode] };
    const reviewedReadiness = filingReadiness(reviewedDraft, result);
    const reviewedGate = evaluateExportGate(reviewedDraft, result);
    if (policy?.disposition === "confirmable") {
      assert.ok(
        !reviewedReadiness.reasons.some((r) => r.code === expectedCode),
        `${label}: reviewedWarnings must clear confirmable reason ${expectedCode}`,
      );
      assert.equal(reviewedReadiness.status, "ready", `${label}: confirmed ${expectedCode} must allow ready status`);
      assert.equal(reviewedGate.ok, true, `${label}: confirmed ${expectedCode} must pass export gate`);
    } else if (policy?.disposition === "blocking") {
      assert.equal(reviewedReadiness.status, "draft", `${label}: reviewedWarnings must never bypass blocking ${expectedCode}`);
      assert.ok(
        reviewedReadiness.reasons.some((r) => r.code === expectedCode),
        `${label}: blocking reason ${expectedCode} must remain active when passed in reviewedWarnings`,
      );
      assert.equal(reviewedGate.ok, false, `${label}: export gate must still block ${expectedCode}`);
    }
    checks++;
  }

  return checks;
}

const NON_WARNING_TAX_FILES = new Set([
  "src/tax/invariants.ts",
  "src/tax/scope-fences.ts",
  "src/tax/family-filing-readiness.ts",
  "src/tax/individual-break-steps.ts",
  "src/tax/pass-through-filing-steps.ts",
  "src/tax/international-filing-steps.ts",
  "src/tax/filing-readiness.ts",
  "src/tax/state-scope-fences.ts",
  "src/tax/core/warning-readiness-policy.ts",
  "src/tax/core/warning-readiness-policy-state.ts",
  "src/tax/core/warning-readiness-policy-federal.ts",
]);

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function collectEmittedWarningCodesFromSource(repoRoot: string): string[] {
  const codes = new Set<string>();
  for (const file of walkTsFiles(join(repoRoot, "src", "tax"))) {
    const rel = relative(repoRoot, file).split(sep).join("/");
    if (NON_WARNING_TAX_FILES.has(rel)) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/code:\s*"([A-Z][A-Z0-9_]{3,})"/g)) {
      if (match[1]) codes.add(match[1]);
    }
    for (const match of text.matchAll(/code:\s*[^?\n]+\?\s*"([A-Z][A-Z0-9_]{3,})"\s*:\s*"([A-Z][A-Z0-9_]{3,})"/g)) {
      if (match[1]) codes.add(match[1]);
      if (match[2]) codes.add(match[2]);
    }
  }
  return [...codes].sort((a, b) => a.localeCompare(b));
}

function verifyWarningPolicyExhaustiveness(): number {
  const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
  const emittedCodes = collectEmittedWarningCodesFromSource(repoRoot);
  assert.ok(emittedCodes.length > 0, "Expected to discover emitted warning codes in src/tax/");

  const missingCodes = emittedCodes.filter((code) => warningReadinessPolicy(code) === undefined);
  assert.deepEqual(missingCodes, [], `Unclassified warning codes absent from WARNING_READINESS_POLICY: ${missingCodes.join(", ")}`);

  const cleanDraft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 800_000,
        state: "NC",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: 200_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  };
  const cleanResult = calculateReturn(cleanDraft);
  let checks = 0;

  for (const [code, policy] of Object.entries(WARNING_READINESS_POLICY)) {
    assert.ok(
      policy.disposition === "advisory" || policy.disposition === "blocking" || policy.disposition === "confirmable",
      `Invalid disposition for ${code}`,
    );
    const syntheticWarning = { code, message: `Synthetic ${code}` };
    const withReviewed: TaxReturnInputDraft = { ...cleanDraft, reviewedWarnings: [code] };
    if (policy.disposition === "blocking") {
      if ("requiresTaxableIncome" in policy && policy.requiresTaxableIncome) {
        const withTaxable: TaxCalculationResult = {
          ...cleanResult,
          warnings: [syntheticWarning],
          state: { ...cleanResult.state, taxableIncomeCents: 100_000, warnings: [syntheticWarning] },
        };
        const blocked = filingReadiness(cleanDraft, withTaxable);
        assert.equal(blocked.status, "draft", `Blocking warning ${code} with taxable income must force draft`);
        assert.ok(blocked.reasons.some((r) => r.code === code), `Blocking warning ${code} missing from reasons`);
        assert.equal(evaluateExportGate(cleanDraft, withTaxable).ok, false, `Blocking warning ${code} must block export`);

        const stillBlocked = filingReadiness(withReviewed, withTaxable);
        assert.equal(stillBlocked.status, "draft", `Blocking warning ${code} must not be bypassed by reviewedWarnings`);
        assert.ok(stillBlocked.reasons.some((r) => r.code === code), `Blocking warning ${code} must remain in reasons`);

        const zeroTaxable: TaxCalculationResult = {
          ...cleanResult,
          warnings: [syntheticWarning],
          state: { ...cleanResult.state, taxableIncomeCents: 0, warnings: [syntheticWarning] },
        };
        const unblocked = filingReadiness(cleanDraft, zeroTaxable);
        assert.ok(
          !unblocked.reasons.some((r) => r.code === code),
          `Conditional blocking warning ${code} must not block when taxableIncomeCents === 0`,
        );
      } else {
        const withWarning: TaxCalculationResult = {
          ...cleanResult,
          warnings: [syntheticWarning],
          state: { ...cleanResult.state, warnings: [syntheticWarning] },
        };
        const blocked = filingReadiness(cleanDraft, withWarning);
        assert.equal(blocked.status, "draft", `Blocking warning ${code} must force draft`);
        assert.ok(blocked.reasons.some((r) => r.code === code), `Blocking warning ${code} missing from reasons`);
        assert.equal(evaluateExportGate(cleanDraft, withWarning).ok, false, `Blocking warning ${code} must block export`);

        const stillBlocked = filingReadiness(withReviewed, withWarning);
        assert.equal(stillBlocked.status, "draft", `Blocking warning ${code} must not be bypassed by reviewedWarnings`);
        assert.ok(stillBlocked.reasons.some((r) => r.code === code), `Blocking warning ${code} must remain in reasons`);
        assert.equal(evaluateExportGate(withReviewed, withWarning).ok, false, `Blocking warning ${code} must remain blocked`);
      }
    } else if (policy.disposition === "confirmable") {
      const withWarning: TaxCalculationResult = {
        ...cleanResult,
        warnings: [syntheticWarning],
        state: { ...cleanResult.state, warnings: [syntheticWarning] },
      };
      const blocked = filingReadiness(cleanDraft, withWarning);
      assert.equal(blocked.status, "draft", `Confirmable warning ${code} must force draft by default`);
      assert.ok(blocked.reasons.some((r) => r.code === code), `Confirmable warning ${code} missing from reasons`);
      assert.equal(evaluateExportGate(cleanDraft, withWarning).ok, false, `Confirmable warning ${code} must block export by default`);

      const confirmed = filingReadiness(withReviewed, withWarning);
      assert.equal(confirmed.status, "ready", `Confirmable warning ${code} must clear when included in reviewedWarnings`);
      assert.deepEqual(confirmed.reasons, [], `Confirmable warning ${code} must not leave reasons when confirmed`);
      assert.equal(evaluateExportGate(withReviewed, withWarning).ok, true, `Confirmable warning ${code} must pass export gate when confirmed`);
    } else {
      const withAdvisory: TaxCalculationResult = {
        ...cleanResult,
        warnings: [syntheticWarning],
        state: { ...cleanResult.state, warnings: [syntheticWarning] },
      };
      const ready = filingReadiness(cleanDraft, withAdvisory);
      assert.equal(ready.status, "ready", `Advisory warning ${code} must not force draft`);
      assert.deepEqual(ready.reasons, [], `Advisory warning ${code} must not add readiness reasons`);
    }
    checks++;
  }

  for (const entry of Object.values(PROVISIONAL_2026_PARAMS)) {
    const policy = warningReadinessPolicy(entry.code);
    assert.ok(policy !== undefined, `Provisional 2026 parameter ${entry.code} is absent from WARNING_READINESS_POLICY`);
    if (entry.status !== "confirmed") {
      assert.equal(
        policy.disposition,
        "blocking",
        `Non-confirmed provisional 2026 parameter ${entry.code} (status: ${entry.status}) must resolve to blocking, not ${policy.disposition}`,
      );
    }
    checks++;
  }

  return checks;
}

export function verifyReadinessMatrix(): ReadinessMatrixReport {
  const seenA = new Set<string>();
  for (const row of matrixARows()) {
    const key = JSON.stringify(row);
    try {
      assert.ok(!seenA.has(key), "Duplicate Matrix A row");
      assertMatrixA(row, observe(buildMatrixAInput(row)));
      seenA.add(key);
    } catch (error) {
      throw new Error(`Matrix A counterexample ${key}\n${String(error)}`, { cause: error });
    }
  }

  const seenB = new Set<string>();
  for (const row of matrixBRows()) {
    const key = JSON.stringify(row);
    try {
      assert.ok(!seenB.has(key), "Duplicate Matrix B row");
      assertMatrixB(row, observe(buildMatrixBInput(row)));
      seenB.add(key);
    } catch (error) {
      throw new Error(`Matrix B counterexample ${key}\n${String(error)}`, { cause: error });
    }
  }

  const seenPrecedence = new Set<string>();
  for (const row of precedenceRows()) {
    const key = JSON.stringify(row);
    try {
      assert.ok(!seenPrecedence.has(key), "Duplicate Precedence row");
      assertPrecedence(row, observe(buildPrecedenceInput(row)));
      seenPrecedence.add(key);
    } catch (error) {
      throw new Error(`Precedence counterexample ${key}\n${String(error)}`, { cause: error });
    }
  }

  const additionalReasonChecks = verifyAdditionalReadinessCodes();
  const policyChecks = verifyWarningPolicyExhaustiveness();

  return {
    matrixARows: seenA.size,
    matrixBRows: seenB.size,
    precedenceRows: seenPrecedence.size,
    additionalReasonChecks: additionalReasonChecks + policyChecks,
    combinations: seenA.size + seenB.size + seenPrecedence.size + additionalReasonChecks + policyChecks,
  };
}

if ("main" in import.meta && import.meta.main === true) {
  const report = verifyReadinessMatrix();
  console.log(
    `Checked ${report.combinations} readiness-matrix combinations (Matrix A: ${report.matrixARows}, Matrix B: ${report.matrixBRows}, Precedence: ${report.precedenceRows}, Additional reasons: ${report.additionalReasonChecks})`,
  );
  console.log("RESULT ok");
}
