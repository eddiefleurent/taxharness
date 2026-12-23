import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

export const TAXSIM_INPUT_COLUMNS = [
  "taxsimid",
  "year",
  "state",
  "mstat",
  "page",
  "sage",
  "depx",
  "idtl",
  "pwages",
  "swages",
  "dividends",
  "otherprop",
  "intrec",
  "stcg",
  "ltcg",
  "psemp",
  "age1",
  "age2",
  "age3",
] as const;

export const TAXSIM_REQUIRED_OUTPUT_COLUMNS = ["taxsimid", "year", "state", "fiitax", "siitax", "v10", "v18"] as const;

export const TAXSIM_LIVE_YEARS = [2022, 2023, 2024] as const;
export const TAXSIM_SUPPORTED_YEARS = TAXSIM_LIVE_YEARS;
export const TAXSIM_EXTENDED_ORACLE_YEARS = [2022, 2023, 2024, 2025, 2026] as const;

export const TAXSIM_MSTAT: Record<string, number> = { single: 1, mfj: 2, mfs: 6 };

export const TAXSIM_STATE_CODES: Record<string, number> = {
  AL: 1,
  AK: 2,
  AZ: 3,
  AR: 4,
  CA: 5,
  CO: 6,
  CT: 7,
  DE: 8,
  DC: 9,
  FL: 10,
  GA: 11,
  HI: 12,
  ID: 13,
  IL: 14,
  IN: 15,
  IA: 16,
  KS: 17,
  KY: 18,
  LA: 19,
  ME: 20,
  MD: 21,
  MA: 22,
  MI: 23,
  MN: 24,
  MS: 25,
  MO: 26,
  MT: 27,
  NE: 28,
  NV: 29,
  NH: 30,
  NJ: 31,
  NM: 32,
  NY: 33,
  NC: 34,
  ND: 35,
  OH: 36,
  OK: 37,
  OR: 38,
  PA: 39,
  RI: 40,
  SC: 41,
  SD: 42,
  TN: 43,
  TX: 44,
  UT: 45,
  VT: 46,
  VA: 47,
  WA: 48,
  WV: 49,
  WI: 50,
  WY: 51,
};

export const TAXSIM_STATE_BY_CODE: Record<number, string> = Object.fromEntries(
  Object.entries(TAXSIM_STATE_CODES).map(([code, id]) => [id, code]),
);

export type TaxsimIneligibleReason =
  | "unsupported_year"
  | "unmapped_state"
  | "part_year_state"
  | "hoh_without_dependents"
  | "dependents"
  | "spouse_schedule_c"
  | "spouse_w2_non_joint"
  | "itemized"
  | "hsa"
  | "lump_adjustments"
  | "foreign_tax_credit"
  | "us_treasury_state_exempt"
  | "qbi_inputs"
  | "passive_loss";

export interface TaxsimRow {
  taxsimid: number;
  year: number;
  state: number;
  mstat: number;
  page: number;
  sage: number;
  depx: number;
  idtl: number;
  pwages: number;
  swages: number;
  dividends: number;
  otherprop: number;
  intrec: number;
  stcg: number;
  ltcg: number;
  psemp: number;
  age1: number;
  age2: number;
  age3: number;
}

export type TaxsimMapping = { eligible: true; row: TaxsimRow } | { eligible: false; reason: TaxsimIneligibleReason };

const sum = (values: readonly (number | undefined)[]): number => sumSafeCents(values.map((value) => value ?? 0));

const QUALIFYING_CHILD_AGE = 10;
const OTHER_DEPENDENT_AGE = 19;

export function mapToTaxsim(draft: TaxReturnInputDraft, taxsimid: number): TaxsimMapping {
  const status = draft.filingStatus ?? "mfj";
  const joint = status === "mfj";
  const ineligible = (reason: TaxsimIneligibleReason): TaxsimMapping => ({ eligible: false, reason });
  if (!TAXSIM_SUPPORTED_YEARS.some((year) => year === draft.taxYear)) return ineligible("unsupported_year");
  if ((draft.partYearStates?.length ?? 0) > 0) return ineligible("part_year_state");
  const stateCode = draft.state ?? "NC";
  const state = stateCode === "none" ? 0 : TAXSIM_STATE_CODES[stateCode];
  if (state === undefined) return ineligible("unmapped_state");
  const dependents = draft.federalDependentCredits?.dependents ?? [];
  const depx = dependents.length;
  if (status === "hoh" && depx === 0) return ineligible("hoh_without_dependents");
  if (depx > 0) {
    const validDependents =
      status !== "single" &&
      depx <= 3 &&
      !(draft.federalDependentCredits?.specialSituations ?? false) &&
      (draft.federalDependentCredits?.primaryTin ?? "work_ssn") === "work_ssn" &&
      (!joint || (draft.federalDependentCredits?.spouseTin ?? "work_ssn") === "work_ssn") &&
      dependents.every((dep) => dep.meetsCitizenshipRequirement && dep.tin === "work_ssn");
    if (!validDependents) return ineligible("dependents");
  }
  const depAge = (index: number): number => {
    const dep = dependents[index];
    if (!dep) return 0;
    return dep.qualifyingChildUnder17 ? QUALIFYING_CHILD_AGE : OTHER_DEPENDENT_AGE;
  };
  const mstat = status === "hoh" ? 1 : TAXSIM_MSTAT[status];
  if (mstat === undefined) return ineligible("hoh_without_dependents");
  const w2s = draft.w2s ?? [];
  if (!joint && w2s.some((w2) => w2.owner === "spouse")) return ineligible("spouse_w2_non_joint");
  if ((draft.scheduleCOwner ?? "primary") === "spouse" && (draft.scheduleCNetProfitCents ?? 0) !== 0) {
    return ineligible("spouse_schedule_c");
  }
  if ((draft.itemizedDeductionsCents ?? 0) > 0 || draft.scheduleA !== undefined) return ineligible("itemized");
  if (draft.hsa !== undefined) return ineligible("hsa");
  if ((draft.adjustmentsToIncomeCents ?? 0) > 0) return ineligible("lump_adjustments");
  const ints = draft.form1099Ints ?? [];
  if (ints.some((int) => (int.box2EarlyWithdrawalPenaltyCents ?? 0) > 0)) {
    return ineligible("lump_adjustments");
  }
  const divs = draft.form1099Divs ?? [];
  if (divs.some((div) => (div.box7ForeignTaxPaidCents ?? 0) > 0)) return ineligible("foreign_tax_credit");
  if (
    state > 0 &&
    (ints.some((int) => (int.box3UsTreasuryInterestCents ?? 0) > 0) || divs.some((div) => (div.usTreasuryDividendCents ?? 0) > 0))
  ) {
    return ineligible("us_treasury_state_exempt");
  }
  const qbiUnmapped =
    (draft.qbiIsSstb ?? false) ||
    (draft.qbiW2WagesCents ?? 0) > 0 ||
    (draft.qbiUbiaCents ?? 0) > 0 ||
    (draft.priorQbiLossCarryforwardCents ?? 0) > 0 ||
    (draft.qbiTrades?.length ?? 0) > 0 ||
    divs.some((div) => (div.section199aDividendsCents ?? 0) > 0);
  if (qbiUnmapped || (draft.scheduleCNetProfitCents ?? 0) < 0) {
    return ineligible("qbi_inputs");
  }
  if ((draft.scheduleEOrdinaryIncomeCents ?? 0) < 0) {
    return ineligible("passive_loss");
  }

  const qualified = sum(divs.map((div) => Math.min(div.box1bQualifiedDividendsCents ?? 0, div.box1aOrdinaryDividendsCents)));
  const ordinary = sum(divs.map((div) => div.box1aOrdinaryDividendsCents));
  const lots = draft.capitalLots ?? [];
  const lotGain = (term: "short" | "long"): number =>
    sumSafeCents(
      lots
        .filter((lot) => lot.term === term)
        .map((lot) => {
          const adjustment =
            lot.adjustmentCents ?? Math.min(lot.washSaleDisallowedCents ?? 0, Math.max(0, lot.costBasisCents - lot.proceedsCents));
          return sumSafeCents([lot.proceedsCents, -lot.costBasisCents, adjustment]);
        }),
    );
  const stcg = sumSafeCents([lotGain("short"), draft.k1ShortTermCapitalGainCents ?? 0, -(draft.priorShortTermLossCarryforwardCents ?? 0)]);
  const ltcg = sumSafeCents([
    lotGain("long"),
    Math.max(0, draft.form4797Section1231GainCents ?? 0),
    draft.k1LongTermCapitalGainCents ?? 0,
    sum(divs.map((div) => div.box2aCapitalGainDistCents)),
    -(draft.priorLongTermLossCarryforwardCents ?? 0),
  ]);
  const primaryW2s = w2s.filter((w2) => w2.owner === "primary");
  const spouseW2s = w2s.filter((w2) => w2.owner === "spouse");

  return {
    eligible: true,
    row: {
      taxsimid,
      year: draft.taxYear,
      state,
      mstat,
      page: 40,
      sage: joint ? 40 : 0,
      depx,
      idtl: 2,
      pwages: sum(primaryW2s.map((w2) => w2.box1WagesCents)),
      swages: joint ? sum(spouseW2s.map((w2) => w2.box1WagesCents)) : 0,
      dividends: qualified,
      otherprop: sumSafeCents([
        ordinary,
        -qualified,
        draft.scheduleEOrdinaryIncomeCents ?? 0,
        Math.min(0, draft.form4797Section1231GainCents ?? 0),
      ]),
      intrec: sum(ints.map((int) => sumSafeCents([int.box1InterestCents, int.box3UsTreasuryInterestCents ?? 0]))),
      stcg,
      ltcg,
      psemp: (draft.scheduleCOwner ?? "primary") === "primary" ? (draft.scheduleCNetProfitCents ?? 0) : 0,
      age1: depAge(0),
      age2: depAge(1),
      age3: depAge(2),
    },
  };
}

export function formatTaxsimDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

const DOLLAR_COLUMNS: ReadonlySet<string> = new Set(["pwages", "swages", "dividends", "otherprop", "intrec", "stcg", "ltcg", "psemp"]);

export function formatTaxsimCsv(rows: readonly TaxsimRow[]): string {
  const lines = [TAXSIM_INPUT_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(
      TAXSIM_INPUT_COLUMNS.map((column) => (DOLLAR_COLUMNS.has(column) ? formatTaxsimDollars(row[column]) : String(row[column]))).join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

export function validateTaxsimCsv(csv: string, expectedRows: number): string[] {
  const errors: string[] = [];
  const lines = csv.split("\n").filter((line) => line.length > 0);
  const header = lines[0]?.split(",") ?? [];
  if (header.join(",") !== TAXSIM_INPUT_COLUMNS.join(",")) errors.push(`header mismatch: ${header.join(",")}`);
  const dataLines = lines.slice(1);
  if (dataLines.length !== expectedRows) errors.push(`row count ${dataLines.length} != expected ${expectedRows}`);
  dataLines.forEach((line, index) => {
    const fields = line.split(",");
    if (fields.length !== TAXSIM_INPUT_COLUMNS.length) {
      errors.push(`row ${index + 1} has ${fields.length} fields, expected ${TAXSIM_INPUT_COLUMNS.length}`);
      return;
    }
    const byName = Object.fromEntries(TAXSIM_INPUT_COLUMNS.map((name, i) => [name, fields[i] ?? ""]));
    if (!/^\d+$/.test(byName.taxsimid ?? "")) errors.push(`row ${index + 1} taxsimid not an integer`);
    const stateNum = Number(byName.state);
    if (!Number.isInteger(stateNum) || stateNum < 0 || stateNum > 51) errors.push(`row ${index + 1} state ${byName.state} out of range`);
    if (!["1", "2", "6"].includes(byName.mstat ?? "")) errors.push(`row ${index + 1} mstat ${byName.mstat} out of range`);
    if (byName.mstat !== "2" && byName.sage !== "0") errors.push(`row ${index + 1} sage=${byName.sage} non-zero on non-joint return`);
    const depx = Number(byName.depx);
    if (!Number.isInteger(depx) || depx < 0 || depx > 3) errors.push(`row ${index + 1} depx=${byName.depx} out of range`);
    for (const ageCol of ["age1", "age2", "age3"] as const) {
      const age = Number(byName[ageCol]);
      if (!Number.isInteger(age) || age < 0 || age > 99) errors.push(`row ${index + 1} ${ageCol}=${byName[ageCol]} out of range`);
    }
    if (byName.idtl !== "2") errors.push(`row ${index + 1} idtl=${byName.idtl} expected 2`);
    if (!TAXSIM_SUPPORTED_YEARS.map(String).includes(byName.year ?? "")) errors.push(`row ${index + 1} year ${byName.year} unsupported`);
    for (const name of ["pwages", "swages", "dividends", "otherprop", "intrec", "stcg", "ltcg", "psemp"]) {
      if (!/^-?\d+\.\d{2}$/.test(byName[name] ?? ""))
        errors.push(`row ${index + 1} ${name}=${byName[name]} is not a 2-decimal dollar amount`);
    }
  });
  return errors;
}
