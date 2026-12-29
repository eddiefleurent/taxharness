import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

type Rec = Record<string, unknown>;
type Mode = "wholeDollar" | "cents";
type Status = "single" | "mfj" | "hoh";
type StateCode = "PA" | "NC" | "TX";

const FACT_KEYS = [
  "wages",
  "interest",
  "ordDiv",
  "qualDiv",
  "stNet",
  "ltNet",
  "seNet",
  "kids",
  "itemized",
  "ncItemized",
  "withheld",
  "stateWithheld",
] as const;
const LINE_KEYS = [
  "totalIncome",
  "agi",
  "taxableIncome",
  "totalTax",
  "refundOrOwed",
  "stateTaxable",
  "stateTax",
  "stateRefundOrOwed",
] as const;
type Facts = Record<(typeof FACT_KEYS)[number], number>;
type Lines = Record<(typeof LINE_KEYS)[number], number>;

const facts = (given: Partial<Facts>): Facts => ({ ...Object.fromEntries(FACT_KEYS.map((key) => [key, 0])), ...given }) as Facts;
const lines = (...values: number[]): Lines => Object.fromEntries(LINE_KEYS.map((key, index) => [key, values[index]])) as Lines;

interface Household {
  id: string;
  filingStatus: Status;
  state: StateCode;
  primary: string[];
  spouse: string[];
  files: Array<{ name: string; content: string }>;
  documents: Rec[];
  answers: Rec[];
  facts: Facts;
  frozen: Record<Mode, Lines>;
  lots: number;
  schedules: string[];
  absent: string[];
  stateLines?: Array<[string, string, "stateTaxable" | "stateTax" | "stateWithheld"]>;
  advisories?: string[];
}

const RATES = [10, 12, 22, 24, 32, 35, 37];
const CEILINGS: Record<Status, number[]> = {
  single: [11_925_00, 48_475_00, 103_350_00, 197_300_00, 250_525_00, 626_350_00, Infinity],
  mfj: [23_850_00, 96_950_00, 206_700_00, 394_600_00, 501_050_00, 751_600_00, Infinity],
  hoh: [17_000_00, 64_850_00, 103_350_00, 197_300_00, 250_500_00, 626_350_00, Infinity],
};
const STANDARD: Record<Status, number> = { single: 15_750_00, mfj: 31_500_00, hoh: 23_625_00 };
const NC_STANDARD: Record<Status, number> = { single: 12_750_00, mfj: 25_500_00, hoh: 19_125_00 };
const ZERO_RATE_TOP: Record<Status, number> = { single: 48_350_00, mfj: 96_700_00, hoh: 64_750_00 };
const FIFTEEN_RATE_TOP: Record<Status, number> = { single: 533_400_00, mfj: 600_050_00, hoh: 566_700_00 };
const CHILD_CREDIT = 2_200_00;

const unitOf = (mode: Mode): number => (mode === "cents" ? 1 : 100);
const roundDiv = (numerator: number, denominator: number): number => Math.floor((2 * numerator + denominator) / (2 * denominator));
const rate = (mode: Mode, base: number, numerator: number, denominator: number): number =>
  roundDiv(base * numerator, denominator * unitOf(mode)) * unitOf(mode);

function bracketTax(status: Status, income: number, mode: Mode): number {
  let weighted = 0;
  let floor = 0;
  for (const [index, ceiling] of CEILINGS[status].entries()) {
    if (income > floor) weighted += (Math.min(income, ceiling) - floor) * (RATES[index] ?? 37);
    floor = ceiling;
  }
  return roundDiv(weighted, 100 * unitOf(mode)) * unitOf(mode);
}

function scheduleTax(status: Status, income: number, mode: Mode): number {
  if (income <= 0) return 0;
  if (mode === "cents" || income >= 100_000_00) return bracketTax(status, income, mode);
  const width = income < 3_000_00 ? 2_500 : 5_000;
  return bracketTax(status, Math.floor(income / width) * width + width / 2, mode);
}

function worksheetTax(status: Status, ti: number, facts: Facts, mode: Mode): number {
  const gains = facts.qualDiv + Math.max(0, Math.min(facts.ltNet, facts.stNet + facts.ltNet));
  const ordinary = Math.max(0, ti - gains);
  const zeroBand = Math.min(ti, ZERO_RATE_TOP[status]);
  const zeroPart = zeroBand - Math.min(ordinary, zeroBand);
  const taxedGains = Math.min(ti, gains);
  const room = Math.max(0, Math.min(ti, FIFTEEN_RATE_TOP[status]) - (ordinary + zeroPart));
  const fifteenPart = Math.min(taxedGains - zeroPart, room);
  const twentyPart = taxedGains - zeroPart - fifteenPart;
  const stacked = rate(mode, fifteenPart, 15, 100) + rate(mode, twentyPart, 20, 100) + scheduleTax(status, ordinary, mode);
  return Math.min(stacked, scheduleTax(status, ti, mode));
}

function oracle(facts: Facts, status: Status, state: StateCode, mode: Mode): Lines {
  const netGain = facts.stNet + facts.ltNet;
  const totalIncome = facts.wages + facts.interest + facts.ordDiv + netGain + facts.seNet;
  const seTax = rate(mode, roundDiv(facts.seNet * 9235, 10_000), 153, 1000);
  const seHalf = Math.round(seTax / 2);
  const agi = totalIncome - seHalf;
  const beforeQbi = agi - Math.max(STANDARD[status], facts.itemized);
  const gains = facts.qualDiv + Math.max(0, Math.min(facts.ltNet, netGain));
  const qbi = facts.seNet > 0 ? rate(mode, Math.min(facts.seNet - seHalf, Math.max(0, beforeQbi - gains)), 20, 100) : 0;
  const taxableIncome = Math.max(0, beforeQbi - qbi);
  const incomeTax = worksheetTax(status, taxableIncome, facts, mode);
  const totalTax = incomeTax - Math.min(facts.kids * CHILD_CREDIT, incomeTax) + seTax;
  const paBase = facts.wages + facts.interest + facts.ordDiv + Math.max(0, netGain);
  const ncBase = Math.max(0, agi - Math.max(NC_STANDARD[status], facts.ncItemized));
  const stateTaxable = state === "PA" ? paBase : state === "NC" ? ncBase : 0;
  const stateTax = state === "PA" ? rate(mode, paBase, 307, 10_000) : state === "NC" ? rate(mode, ncBase, 425, 10_000) : 0;
  return {
    totalIncome,
    agi,
    taxableIncome,
    totalTax,
    refundOrOwed: facts.withheld - totalTax,
    stateTaxable,
    stateTax,
    stateRefundOrOwed: state === "TX" ? 0 : facts.stateWithheld - stateTax,
  };
}

const noDependents = { specialSituations: false, dependents: [] };
const FED_ID = { primaryTin: "work_ssn" };

function w2(name: string, employer: string, wages: number, fedWithheld: number, state: string, stateWithheld: number): Rec {
  const money = (cents: number): string => (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return {
    employeeName: name,
    payerOrEmployerName: employer,
    box1Wages: money(wages),
    box2FedWithheld: money(fedWithheld),
    box3SsWages: money(wages),
    box4SsWithheld: money(Math.round(wages * 0.062)),
    box5MedicareWages: money(wages),
    box6MedicareWithheld: money(Math.round(wages * 0.0145)),
    ...(state ? { states: [{ box15State: state, box16StateWages: money(wages), box17StateWithheld: money(stateWithheld) }] } : {}),
  };
}

const page = (documentId: string, extra: Rec): Rec => ({ documentId, pageNumber: 1, legibility: "clear", ...extra });
const csvHeader =
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered";

const HOUSEHOLDS: Household[] = [
  {
    id: "single-brokerage-pa",
    filingStatus: "single",
    state: "PA",
    primary: ["Avery Sample"],
    spouse: [],
    files: [
      {
        name: "fidelity-2025.csv",
        content: [
          csvHeader,
          'ACCT-1,Vanguard Total Market,VTI,000001000,2022-03-15,2025-06-10,"$9,000.00","$6,500.00",--,Long Term,Yes',
          'ACCT-1,Microsoft Corp,MSFT,000002000,2025-02-03,2025-08-12,"$4,000.00","$4,600.00",--,Short Term,Yes',
          'ACCT-1,Nvidia Corp,NVDA,000003000,2025-03-03,2025-09-12,"$2,400.00","$2,000.00",--,Short Term,Yes',
        ].join("\n"),
      },
    ],
    documents: [
      page("a-w2", { w2s: [w2("Avery Sample", "Acme Co", 40_000_00, 3_100_00, "PA", 1_228_00)] }),
      page("a-int", { form1099Ints: [{ payerOrEmployerName: "First Bank", box1Interest: "1,250.00" }] }),
      page("a-div", {
        form1099Divs: [{ payerOrEmployerName: "Index Fund", box1aOrdinaryDividends: "1,800.00", box1bQualifiedDividends: "1,400.00" }],
      }),
    ],
    answers: [{ op: "set", field: "federalDependentCredits", value: { ...FED_ID, ...noDependents } }],
    facts: facts({
      wages: 40_000_00,
      interest: 1_250_00,
      ordDiv: 1_800_00,
      qualDiv: 1_400_00,
      stNet: -200_00,
      ltNet: 2_500_00,
      withheld: 3_100_00,
      stateWithheld: 1_228_00,
    }),
    frozen: {
      wholeDollar: lines(4_535_000, 4_535_000, 2_960_000, 287_300, 22_700, 4_535_000, 139_200, -16_400),
      cents: lines(4_535_000, 4_535_000, 2_960_000, 286_950, 23_050, 4_535_000, 139_225, -16_425),
    },
    lots: 3,
    schedules: ["W-2 Copy B", "Schedule B", "Schedule D", "Form 8949", "PA-40"],
    absent: ["Schedule A", "Schedule C", "Schedule SE"],
    stateLines: [
      ["PA-40", "12", "stateTax"],
      ["PA-40", "wh", "stateWithheld"],
    ],
    advisories: ["PA_LOCAL_EIT_NOT_INCLUDED"],
  },
  {
    id: "mfj-wash-sale-itemized-nc",
    filingStatus: "mfj",
    state: "NC",
    primary: ["Alex Sample"],
    spouse: ["Blair Sample"],
    files: [
      {
        name: "broker-2025.txf",
        content: txfFile([
          txfRecord(323, ["P100 sh SYN", "D01/10/2023", "D02/15/2025", "$4000.00", "$12500.00"], "D"),
          txfRecord(321, ["PWash lot", "D03/01/2025", "D03/20/2025", "$1000.00", "$800.00", "$50.00"], "D"),
        ]),
      },
    ],
    documents: [
      page("b-w2a", { w2s: [w2("Alex Sample", "Acme Co", 80_000_00, 12_500_00, "NC", 3_000_00)] }),
      page("b-w2b", { w2s: [w2("Blair Sample", "Beta Inc", 60_000_00, 2_000_00, "NC", 2_000_00)] }),
      page("b-int", { form1099Ints: [{ payerOrEmployerName: "First Bank", box1Interest: "1,000.00" }] }),
      page("b-1098", { form1098s: [{ payerOrEmployerName: "Home Lender", box1MortgageInterest: "14,000.00", propertyTax: "6,000.00" }] }),
    ],
    answers: [
      { op: "set", field: "federalDependentCredits", value: { ...FED_ID, spouseTin: "work_ssn", ...noDependents } },
      { op: "merge", field: "scheduleA", value: { charitableCashCents: 8_000_00, stateAndLocalTaxesCents: 5_000_00 } },
    ],
    facts: facts({
      wages: 140_000_00,
      interest: 1_000_00,
      stNet: -150_00,
      ltNet: 8_500_00,
      itemized: 33_000_00,
      ncItemized: 28_000_00,
      withheld: 14_500_00,
      stateWithheld: 5_000_00,
    }),
    frozen: {
      wholeDollar: lines(14_935_000, 14_935_000, 11_635_000, 1_484_100, -34_100, 12_135_000, 515_700, -15_700),
      cents: lines(14_935_000, 14_935_000, 11_635_000, 1_484_050, -34_050, 12_135_000, 515_738, -15_738),
    },
    lots: 2,
    schedules: ["W-2 Copy B", "Schedule A", "Schedule D", "Form 8949", "NC D-400"],
    absent: ["Schedule B", "Schedule C", "Schedule SE"],
    stateLines: [
      ["NC D-400", "14", "stateTaxable"],
      ["NC D-400", "15", "stateTax"],
      ["NC D-400", "20", "stateWithheld"],
    ],
    advisories: ["FORM_1098_MORTGAGE_LIMIT_REVIEW"],
  },
  {
    id: "hoh-schedule-c-dependent-tx",
    filingStatus: "hoh",
    state: "TX",
    primary: ["Casey Sample"],
    spouse: [],
    files: [],
    documents: [
      page("c-w2", { w2s: [w2("Casey Sample", "Gamma LLC", 30_000_00, 6_800_00, "", 0)] }),
      page("c-nec", { form1099Necs: [{ payerOrEmployerName: "Client One", box1NonemployeeComp: "46,000.00" }] }),
    ],
    answers: [
      { op: "set", field: "scheduleCExpensesCents", value: 6_000_00 },
      {
        op: "set",
        field: "federalDependentCredits",
        value: {
          ...FED_ID,
          specialSituations: false,
          dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
      },
    ],
    facts: facts({ wages: 30_000_00, seNet: 40_000_00, kids: 1, withheld: 6_800_00 }),
    frozen: {
      wholeDollar: lines(7_000_000, 6_717_400, 3_611_400, 744_700, -64_700, 0, 0, 0),
      cents: lines(7_000_000, 6_717_409, 3_611_427, 744_553, -64_553, 0, 0, 0),
    },
    lots: 0,
    schedules: ["W-2 Copy B", "Schedule 1", "Schedule 2", "Schedule C", "Schedule SE", "Schedule 8812", "Form 8995"],
    absent: ["Schedule A", "Schedule B", "Schedule D", "Form 8949"],
  },
];

const PA_BASE = HOUSEHOLDS[0] as Household;
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const body = (result: McpToolCallResult): Rec => JSON.parse(result.content[0]?.text ?? "{}") as Rec;
const rows = (value: unknown): Rec[] => (Array.isArray(value) ? (value as Rec[]) : []);
const codesOf = (value: unknown): string[] => rows(value).map((row) => String(row.code));
const tempDir = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  scratch.push(dir);
  return dir;
};

interface Called {
  isError: boolean;
  body: Rec;
}
type Run = Record<"ingest" | "submit" | "calc" | "validate" | "plan", Rec> & Record<"sheet" | "txf", Called>;

async function runHousehold(household: Household, mode: Mode, options: { reverse?: boolean; replay?: boolean } = {}): Promise<Run> {
  const root = tempDir("taxharness-e2e-root-");
  const inputs = tempDir("taxharness-e2e-files-");
  const workspace = "household";
  const arrange = <T>(items: T[]): T[] => (options.reverse ? [...items].reverse() : items);
  const opened = await dispatchWorkspaceTool(
    "taxharness_workspace_open",
    { workspace, taxYear: 2025, filingStatus: household.filingStatus, state: household.state, roundingMode: mode },
    { root },
  );
  expect(opened.isError).toBeUndefined();
  const paths = arrange(household.files).map((file) => {
    const path = join(inputs, file.name);
    writeFileSync(path, file.content);
    return path;
  });
  let ingest: Rec = {};
  let submit: Rec = {};
  for (let pass = 0; pass < (options.replay ? 2 : 1); pass++) {
    if (paths.length > 0) ingest = body(await dispatchLocalIngestFiles({ paths, workspace }, { root }));
    submit = body(
      await dispatchLocalSubmitExtraction(
        { workspace, primaryNames: household.primary, spouseNames: household.spouse, documents: arrange(household.documents) },
        { root },
      ),
    );
  }
  const patched = await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace, operations: household.answers }, { root });
  expect(patched.isError).toBeUndefined();
  const call = async (name: string): Promise<Called> => {
    const resolved = await resolveLocalToolArgs(name, { workspace }, root);
    if (!resolved.ok) throw new Error(resolved.error);
    const result = dispatchToolCall(name, resolved.args);
    return { isError: result.isError === true, body: body(result) };
  };
  return {
    ingest,
    submit,
    calc: (await call("taxharness_calculate")).body,
    validate: (await call("taxharness_validate")).body,
    plan: (await call("taxharness_filing_plan")).body,
    sheet: await call("taxharness_transfer_sheet"),
    txf: await call("taxharness_txf"),
  };
}

type Observed = Lines & Record<"wages" | "withheld" | "stateWithheld" | "deduction", number>;

function observe(calc: Rec): Observed {
  const federal = calc.federal as Record<string, number>;
  const state = rows(calc.states)[0] as Record<string, number>;
  return {
    totalIncome: federal.totalIncomeCents ?? -1,
    agi: federal.agiCents ?? -1,
    taxableIncome: federal.taxableIncomeCents ?? -1,
    totalTax: federal.totalTaxCents ?? -1,
    refundOrOwed: federal.refundOrOwedCents ?? -1,
    wages: federal.wagesCents ?? -1,
    withheld: federal.totalWithheldCents ?? -1,
    deduction: federal.deductionCents ?? -1,
    stateTaxable: state?.taxableIncomeCents ?? -1,
    stateTax: state?.totalTaxCents ?? -1,
    stateWithheld: state?.withholdingCents ?? -1,
    stateRefundOrOwed: (state?.refundCents ?? 0) - (state?.amountOwedCents ?? 0),
  };
}

const pick = (value: Lines): Lines => Object.fromEntries(LINE_KEYS.map((key) => [key, value[key]])) as unknown as Lines;

type TxfRecord = { kind: string; code: number; amounts: number[] };

function parseTxf(text: string): TxfRecord[] {
  return text
    .split(/\r?\n\^/)
    .map((chunk) => chunk.split(/\r?\n/).filter(Boolean))
    .filter((lines) => lines[0] === "TS" || lines[0] === "TD")
    .map((lines) => ({
      kind: lines[0] ?? "",
      code: Number((lines.find((line) => /^N\d+$/.test(line)) ?? "N0").slice(1)),
      amounts: lines.filter((line) => /^\$-?\d/.test(line)).map((line) => Math.round(Number(line.slice(1)) * 100)),
    }));
}

const sumCode = (records: TxfRecord[], ...codes: number[]): number =>
  records.filter((record) => codes.includes(record.code)).reduce((sum, record) => sum + (record.amounts[0] ?? 0), 0);

function sheetMap(lines: Rec[]): Map<string, number> {
  return new Map(lines.map((line) => [`${String(line.form)}|${String(line.line)}`, Number(line.amountCents)]));
}

function assertHandoff(household: Household, run: Run, observed: Observed): void {
  const { facts } = household;
  const plan = run.plan.expectedTotals as { federal: Record<string, number>; states: Array<Record<string, number>> };
  expect(plan.federal).toMatchObject({
    wagesCents: facts.wages,
    totalIncomeCents: observed.totalIncome,
    agiCents: observed.agi,
    deductionCents: observed.deduction,
    taxableIncomeCents: observed.taxableIncome,
    totalTaxCents: observed.totalTax,
    totalWithheldCents: facts.withheld,
    totalPaymentsCents: facts.withheld,
    refundOrOwedCents: observed.refundOrOwed,
  });
  expect(plan.states[0]).toMatchObject({
    taxableIncomeCents: observed.stateTaxable,
    totalTaxCents: observed.stateTax,
    withholdingCents: facts.stateWithheld,
    refundOrOwedCents: observed.stateRefundOrOwed,
  });

  const lines = sheetMap(rows(run.sheet.body.lines));
  const owed = observed.refundOrOwed < 0;
  expect(Object.fromEntries(["1a", "9", "11a", "15", "24", "25d", "33"].map((line) => [line, lines.get(`Form 1040|${line}`)]))).toEqual({
    "1a": facts.wages,
    "9": observed.totalIncome,
    "11a": observed.agi,
    "15": observed.taxableIncome,
    "24": observed.totalTax,
    "25d": facts.withheld,
    "33": facts.withheld,
  });
  expect(lines.get(owed ? "Form 1040|37" : "Form 1040|34")).toBe(Math.abs(observed.refundOrOwed));
  expect(lines.has(owed ? "Form 1040|34" : "Form 1040|37")).toBe(false);
  expect(lines.get("Form 1040|2b")).toBe(facts.interest);
  expect(lines.get("Form 1040|3b")).toBe(facts.ordDiv);
  expect(lines.get("Form 1040|3a")).toBe(facts.qualDiv);
  expect(lines.get("Schedule D|7")).toBe(facts.stNet);
  expect(lines.get("Schedule D|15")).toBe(facts.ltNet);
  expect(lines.get("Form 1040|7a")).toBe(facts.stNet + facts.ltNet);
  const stateValues = { stateTaxable: observed.stateTaxable, stateTax: observed.stateTax, stateWithheld: facts.stateWithheld };
  for (const [form, line, key] of household.stateLines ?? []) expect(lines.get(`${form}|${line}`)).toBe(stateValues[key]);

  const records = parseTxf(String(run.txf.body.txf));
  expect(sumCode(records, 460, 506)).toBe(facts.wages);
  expect(0 - sumCode(records, 461, 507)).toBe(facts.withheld);
  expect(0 - sumCode(records, 464, 511)).toBe(facts.stateWithheld);
  expect(sumCode(records, 287)).toBe(facts.interest);
  expect(sumCode(records, 286)).toBe(facts.ordDiv);
  expect(sumCode(records, 683)).toBe(facts.qualDiv);
  expect(sumCode(records, 561) + sumCode(records, 302)).toBe(facts.seNet);
  expect(0 - sumCode(records, 275, 276, 283, 280)).toBe(facts.itemized);
  const lots = records.filter((record) => record.kind === "TD");
  expect(lots).toHaveLength(household.lots);
  const lotNet = lots.reduce((sum, { amounts }) => {
    const [cost = 0, proceeds = 0, wash = 0] = amounts;
    return sum + proceeds - cost + wash;
  }, 0);
  expect(lotNet).toBe(facts.stNet + facts.ltNet);
}

describe("frozen document-to-handoff household benchmark", () => {
  describe.each(HOUSEHOLDS)("$id", (household) => {
    it("keeps the frozen corpus consistent with the independent statutory oracle", () => {
      for (const mode of ["wholeDollar", "cents"] as const) {
        expect(oracle(household.facts, household.filingStatus, household.state, mode)).toEqual(household.frozen[mode]);
      }
    });

    it("whole-dollar: every pipeline stage, line total, readiness verdict and handoff artifact agrees", async () => {
      const run = await runHousehold(household, "wholeDollar");
      expect(run.submit.needs_review).toEqual([]);
      expect(run.submit.error).toBeUndefined();
      if (household.files.length > 0) {
        expect(((run.ingest.counts ?? {}) as Record<string, number>).capitalLots).toBe(household.lots);
        expect(run.ingest.duplicatesDropped).toBe(0);
      }
      expect(run.submit.appliedCount).toBe(household.documents.length);

      const observed = observe(run.calc);
      expect(pick(observed)).toEqual(household.frozen.wholeDollar);
      expect(observed.wages).toBe(household.facts.wages);
      expect(observed.withheld).toBe(household.facts.withheld);
      expect(observed.stateWithheld).toBe(household.facts.stateWithheld);

      expect(run.calc.invariants).toEqual([]);
      expect(run.calc.filingReadiness).toBe("ready");
      expect(run.calc.blockingReasons).toEqual([]);
      expect(run.validate.issues).toEqual([]);
      expect(run.validate.filingReadiness).toBe("ready");
      expect(run.validate.blockingReasons).toEqual([]);
      expect(run.plan.readyToFile).toBe(true);
      expect(run.plan.blockingReasons).toEqual([]);
      expect(codesOf(run.calc.warnings).sort()).toEqual([...(household.advisories ?? [])].sort());
      expect(run.sheet.isError).toBe(false);
      expect(run.txf.isError).toBe(false);

      const attachments = ((run.plan.paperPacket as Rec).requiredAttachments as string[]).join("\n");
      for (const schedule of household.schedules) expect(attachments).toContain(schedule);
      for (const schedule of household.absent) expect(attachments).not.toContain(schedule);
      assertHandoff(household, run, observed);
    });

    it("cents: matches the cent-precision oracle and is never reported filing-ready", async () => {
      const run = await runHousehold(household, "cents");
      expect(pick(observe(run.calc))).toEqual(household.frozen.cents);
      expect(run.calc.invariants).toEqual([]);
      for (const reasons of [
        run.calc.blockingReasons,
        run.validate.blockingReasons,
        run.plan.blockingReasons,
        run.sheet.body.reasons,
        run.txf.body.reasons,
      ]) {
        expect(codesOf(reasons)).toEqual(["CENTS_ESTIMATE"]);
      }
      expect(run.plan.readyToFile).toBe(false);
      expect(run.sheet.isError).toBe(true);
      expect(run.txf.isError).toBe(true);
    });

    it("is invariant to document order and survives a full replay without double counting", async () => {
      const forward = await runHousehold(household, "wholeDollar");
      for (const options of [{ reverse: true }, { replay: true }, { reverse: true, replay: true }]) {
        const run = await runHousehold(household, "wholeDollar", options);
        expect(pick(observe(run.calc))).toEqual(household.frozen.wholeDollar);
        expect(run.plan.expectedTotals).toEqual(forward.plan.expectedTotals);
        expect(run.plan.readyToFile).toBe(true);
        expect(run.sheet.isError).toBe(false);
        if (options.replay) {
          expect(run.submit.appliedCount).toBe(0);
          expect(run.submit.deduplicatedCount).toBeGreaterThan(0);
        }
      }
    });
  });

  it("property: random single-document households match the oracle in both rounding modes", async () => {
    await runAsyncProperty({
      name: "random PA households agree with the statutory oracle",
      runs: 40,
      baseSeed: 0x4e2e,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "hoh"] as const),
        wages: rng.int(25, 120) * 1_000_00,
        interest: rng.int(0, 5) * 100_00,
        ordDiv: rng.int(0, 8) * 100_00,
        qualShare: rng.int(0, 4),
        lt: rng.int(0, 30) * 100_00,
      }),
      check: async ({ status, wages, interest, ordDiv, qualShare, lt }) => {
        const qualDiv = Math.floor((ordDiv * qualShare) / 4 / 100_00) * 100_00;
        const given = facts({
          wages,
          interest,
          ordDiv,
          qualDiv,
          ltNet: lt,
          withheld: Math.round(wages * 0.1),
          stateWithheld: Math.round((wages * 0.0307) / 100) * 100,
        });
        const cents = (value: number): string => (value / 100).toFixed(2);
        const lotRow = `ACCT-9,Fund,FND,000009000,2020-01-02,2025-07-08,${cents(lt + 5_000_00)},${cents(5_000_00)},--,Long Term,Yes`;
        const forms: Array<[string, Rec, number]> = [
          ["form1099Ints", { payerOrEmployerName: "Bank", box1Interest: cents(interest) }, interest],
          [
            "form1099Divs",
            { payerOrEmployerName: "Fund", box1aOrdinaryDividends: cents(ordDiv), box1bQualifiedDividends: cents(qualDiv) },
            ordDiv,
          ],
        ];
        const spouseTin = status === "mfj" ? { spouseTin: "work_ssn" } : {};
        const household: Household = {
          ...PA_BASE,
          filingStatus: status,
          files: lt > 0 ? [{ name: "lots.csv", content: [csvHeader, lotRow].join("\n") }] : [],
          documents: [
            page("p-w2", { w2s: [w2("Avery Sample", "Acme Co", wages, given.withheld, "PA", given.stateWithheld)] }),
            ...forms.filter(([, , amount]) => amount > 0).map(([key, row]) => page(`p-${key}`, { [key]: [row] })),
          ],
          answers: [{ op: "set", field: "federalDependentCredits", value: { ...FED_ID, ...spouseTin, ...noDependents } }],
          facts: given,
        };
        for (const mode of ["wholeDollar", "cents"] as const) {
          const run = await runHousehold(household, mode);
          expect(pick(observe(run.calc))).toEqual(oracle(given, status, "PA", mode));
          expect(run.calc.invariants).toEqual([]);
        }
      },
    });
  });
});
