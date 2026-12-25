import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { mapAz140Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import { mapOhIt1040Fields } from "../../src/export/states/oh-field-map.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;

interface ParsedTxfRecord {
  code: number;
  amounts: number[];
}

function parseTxfRecords(txf: string): ParsedTxfRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const records: ParsedTxfRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let code = 0;
    const amounts: number[] = [];
    for (const line of trimmed.split("\r\n")) {
      if (line.startsWith("N")) code = Number(line.slice(1));
      else if (line.startsWith("$")) {
        const text = line.slice(1);
        const neg = text.startsWith("-");
        const clean = neg ? text.slice(1) : text;
        const [whole = "0", frac = "00"] = clean.split(".");
        const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
        amounts.push(neg ? -cents : cents);
      }
    }
    records.push({ code, amounts });
  }
  return records;
}

function sumByCode(records: readonly ParsedTxfRecord[], code: number): number {
  return records.filter((r) => r.code === code).reduce((sum, r) => sum + (r.amounts[0] ?? 0), 0);
}

function oracleRoundCents(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const rounded = Math.floor((abs + 50) / 100) * 100;
  return neg && rounded !== 0 ? -rounded : rounded;
}

function oracleFormatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function injectTxfSummaryRecord(txf: string, code: number, cents: number): string {
  const record = ["TS", `N${code}`, "L99", `$${oracleFormatCents(cents)}`, "PW-2 wages", "^"].join("\r\n");
  return `${txf}\r\n${record}`;
}

interface SyntheticW2Spec {
  owner: "primary" | "spouse";
  statutory: boolean;
  box1: number;
  fedWithheld: number;
  ssWithheld: number;
  medWithheld: number;
  stateWithheld: number;
  localWithheld: number;
}

function makeMixedStatutoryReturn(rng: SeededRng): {
  draft: TaxReturnInputDraft;
  w2Specs: SyntheticW2Spec[];
  primaryBizReceipts: number;
  spouseBizReceipts: number;
} {
  const taxYear = rng.pick(TAX_YEARS);
  const filingStatus = rng.pick(FILING_STATUSES);
  const roundingMode = rng.pick(ROUNDING_MODES);
  const hasPrimaryRegular = rng.bool(0.7);
  const hasPrimaryStatutory = rng.bool(0.85);
  const primaryPaired = hasPrimaryStatutory && rng.bool(0.75);
  const hasSpouseRegular = rng.bool(0.6);
  const hasSpouseStatutory = rng.bool(0.75);
  const spousePaired = hasSpouseStatutory && rng.bool(0.75);

  const w2Specs: SyntheticW2Spec[] = [];
  const makeW2 = (owner: "primary" | "spouse", statutory: boolean): SyntheticW2Spec => ({
    owner,
    statutory,
    box1: rng.cents(5_000, 120_000),
    fedWithheld: rng.cents(0, 15_000),
    ssWithheld: rng.cents(0, 7_000),
    medWithheld: rng.cents(0, 2_000),
    stateWithheld: rng.cents(0, 5_000),
    localWithheld: rng.cents(0, 1_000),
  });

  if (hasPrimaryRegular) w2Specs.push(makeW2("primary", false));
  if (hasPrimaryStatutory) w2Specs.push(makeW2("primary", true));
  if (hasSpouseRegular) w2Specs.push(makeW2("spouse", false));
  if (hasSpouseStatutory) w2Specs.push(makeW2("spouse", true));
  if (w2Specs.length === 0) w2Specs.push(makeW2("primary", true));

  const primaryStatTotal = w2Specs.filter((w) => w.owner === "primary" && w.statutory).reduce((s, w) => s + w.box1, 0);
  const spouseStatTotal = w2Specs.filter((w) => w.owner === "spouse" && w.statutory).reduce((s, w) => s + w.box1, 0);
  const primaryBizReceipts = primaryPaired && primaryStatTotal > 0 ? primaryStatTotal + rng.cents(0, 5_000) : 0;
  const spouseBizReceipts = spousePaired && spouseStatTotal > 0 ? spouseStatTotal + rng.cents(0, 5_000) : 0;

  const businesses = [
    ...(primaryBizReceipts > 0
      ? [
          {
            id: "biz-p",
            owner: "primary" as const,
            businessName: "Primary Statutory Sales",
            statutoryEmployee: true,
            grossReceiptsCents: primaryBizReceipts,
            officeExpenseCents: rng.cents(100, 5_000),
          },
        ]
      : []),
    ...(spouseBizReceipts > 0
      ? [
          {
            id: "biz-s",
            owner: "spouse" as const,
            businessName: "Spouse Statutory Sales",
            statutoryEmployee: true,
            grossReceiptsCents: spouseBizReceipts,
            officeExpenseCents: rng.cents(100, 5_000),
          },
        ]
      : []),
  ];

  const draft: TaxReturnInputDraft = {
    taxYear,
    filingStatus,
    roundingMode,
    w2s: w2Specs.map((spec, idx) => ({
      id: `w2-${idx + 1}`,
      owner: spec.owner,
      employer: `Employer ${idx + 1}`,
      box1WagesCents: spec.box1,
      box2FedWithheldCents: spec.fedWithheld,
      socialSecurityTaxWithheldCents: spec.ssWithheld,
      box6MedicareWithheldCents: spec.medWithheld,
      box16StateWagesCents: spec.box1,
      box17StateWithheldCents: spec.stateWithheld,
      box19NycWithheldCents: spec.localWithheld,
      ...(spec.statutory ? { box13: { statutoryEmployee: true } } : {}),
    })),
    ...(businesses.length > 0 ? { scheduleCBusinesses: businesses } : {}),
  };

  return { draft, w2Specs, primaryBizReceipts, spouseBizReceipts };
}

describe("statutory employee W-2 export normalization properties", () => {
  it("omits N460 for a $100,000 paired statutory employee W-2, preserves withholdings and N293, and rejects un-normalized N460", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      w2s: [
        {
          id: "w2-stat",
          owner: "primary",
          employer: "Acme Statutory Co",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          socialSecurityTaxWithheldCents: 620_000,
          box6MedicareWithheldCents: 145_000,
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 400_000,
          box19NycWithheldCents: 100_000,
          box13: { statutoryEmployee: true },
        },
      ],
      scheduleCBusinesses: [
        {
          id: "biz-stat",
          owner: "primary",
          businessName: "Statutory Sales",
          statutoryEmployee: true,
          grossReceiptsCents: 10_000_000,
          officeExpenseCents: 1_200_000,
        },
      ],
    };

    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(parsed);
    const txf = exportTxf(parsed, result);
    const records = parseTxfRecords(txf);

    expect(records.filter((r) => r.code === 460)).toHaveLength(0);
    expect(sumByCode(records, 461)).toBe(-1_500_000);
    expect(sumByCode(records, 462)).toBe(-620_000);
    expect(sumByCode(records, 480)).toBe(-145_000);
    expect(sumByCode(records, 464)).toBe(-400_000);
    expect(sumByCode(records, 463)).toBe(-100_000);
    expect(sumByCode(records, 293)).toBe(10_000_000);
    expect(sumByCode(records, 302)).toBe(-1_200_000);
    expect(() => reconcileTxfExport(draft, result, txf)).not.toThrow();

    const unnormalizedTxf = injectTxfSummaryRecord(txf, 460, 10_000_000);
    expect(() => reconcileTxfExport(draft, result, unnormalizedTxf)).toThrow(ExportReconciliationError);
  });

  it("matches an independent oracle for mixed primary and spouse regular and statutory W-2s across rounding modes", () => {
    runProperty({
      name: "mixed-statutory-employee-txf-oracle",
      baseSeed: 0x57a7_0001,
      runs: 45,
      generate: makeMixedStatutoryReturn,
      check: ({ draft, w2Specs, primaryBizReceipts, spouseBizReceipts }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);
        const txf = exportTxf(parsed, result);
        const records = parseTxfRecords(txf);
        const includesSpouse = parsed.filingStatus === "mfj";
        const wholeDollar = parsed.roundingMode === "wholeDollar";

        const primarySpecs = w2Specs.filter((w) => w.owner === "primary");
        const spouseSpecs = includesSpouse ? w2Specs.filter((w) => w.owner === "spouse") : [];
        const primaryStatTotal = primarySpecs.filter((w) => w.statutory).reduce((s, w) => s + w.box1, 0);
        const spouseStatTotal = spouseSpecs.filter((w) => w.statutory).reduce((s, w) => s + w.box1, 0);
        const primaryCovered = primaryStatTotal > 0 && primaryBizReceipts >= primaryStatTotal;
        const spouseCovered = includesSpouse && spouseStatTotal > 0 && spouseBizReceipts >= spouseStatTotal;

        const expectedPrimaryWages = primarySpecs.reduce((s, w) => s + (w.statutory && primaryCovered ? 0 : w.box1), 0);
        const expectedSpouseWages = spouseSpecs.reduce((s, w) => s + (w.statutory && spouseCovered ? 0 : w.box1), 0);

        expect(sumByCode(records, 460)).toBe(expectedPrimaryWages);
        expect(sumByCode(records, 506)).toBe(expectedSpouseWages);
        expect(oracleRoundCents(expectedPrimaryWages + expectedSpouseWages, wholeDollar)).toBe(result.federal.wagesCents);

        const negSum = (n: number) => (n === 0 ? 0 : -n);
        expect(sumByCode(records, 461)).toBe(negSum(primarySpecs.reduce((s, w) => s + w.fedWithheld, 0)));
        expect(sumByCode(records, 462)).toBe(negSum(primarySpecs.reduce((s, w) => s + w.ssWithheld, 0)));
        expect(sumByCode(records, 480)).toBe(negSum(primarySpecs.reduce((s, w) => s + w.medWithheld, 0)));
        expect(sumByCode(records, 464)).toBe(negSum(primarySpecs.reduce((s, w) => s + w.stateWithheld, 0)));
        expect(sumByCode(records, 463)).toBe(negSum(primarySpecs.reduce((s, w) => s + w.localWithheld, 0)));

        expect(sumByCode(records, 507)).toBe(negSum(spouseSpecs.reduce((s, w) => s + w.fedWithheld, 0)));
        expect(sumByCode(records, 508)).toBe(negSum(spouseSpecs.reduce((s, w) => s + w.ssWithheld, 0)));
        expect(sumByCode(records, 510)).toBe(negSum(spouseSpecs.reduce((s, w) => s + w.medWithheld, 0)));
        expect(sumByCode(records, 511)).toBe(negSum(spouseSpecs.reduce((s, w) => s + w.stateWithheld, 0)));
        expect(sumByCode(records, 509)).toBe(negSum(spouseSpecs.reduce((s, w) => s + w.localWithheld, 0)));

        expect(() => reconcileTxfExport(draft, result, txf)).not.toThrow();

        if (primaryCovered) {
          const corrupted = injectTxfSummaryRecord(txf, 460, primaryStatTotal);
          expect(() => reconcileTxfExport(draft, result, corrupted)).toThrow(ExportReconciliationError);
        }
        if (spouseCovered) {
          const corrupted = injectTxfSummaryRecord(txf, 506, spouseStatTotal);
          expect(() => reconcileTxfExport(draft, result, corrupted)).toThrow(ExportReconciliationError);
        }
      },
    });
  });

  it("updates describeTxfCoverage for paired statutory employee W-2s with and without withholding", () => {
    const zeroWithholdingDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      w2s: [
        {
          id: "w2-zero-wh",
          owner: "primary",
          employer: "Zero WH Co",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: 0,
          box6MedicareWithheldCents: 0,
          box16StateWagesCents: 8_000_000,
          box17StateWithheldCents: 0,
          box13: { statutoryEmployee: true },
        },
      ],
      scheduleCBusinesses: [
        { id: "biz-1", owner: "primary", businessName: "Statutory Consulting", statutoryEmployee: true, grossReceiptsCents: 8_000_000 },
      ],
    };

    const zeroWhCoverage = describeTxfCoverage(zeroWithholdingDraft, calculateReturn(zeroWithholdingDraft));
    expect(zeroWhCoverage.categories).not.toContain("w2");
    expect(zeroWhCoverage.categories).toContain("schedule_c");
    expect(zeroWhCoverage.manualEntryNotices.some((n) => /statutory employee/i.test(n) && /checkbox/i.test(n))).toBe(true);

    const withWithholdingDraft: TaxReturnInputDraft = {
      ...zeroWithholdingDraft,
      w2s: [{ ...zeroWithholdingDraft.w2s![0]!, box2FedWithheldCents: 500_000 }],
    };
    const withWhCoverage = describeTxfCoverage(withWithholdingDraft, calculateReturn(withWithholdingDraft));
    expect(withWhCoverage.categories).toContain("w2");
    expect(withWhCoverage.categories).toContain("schedule_c");
    expect(withWhCoverage.manualEntryNotices.some((n) => /statutory employee/i.test(n) && /checkbox/i.test(n))).toBe(true);

    const uncoveredDraft: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", w2s: zeroWithholdingDraft.w2s };
    const uncoveredCoverage = describeTxfCoverage(uncoveredDraft, calculateReturn(uncoveredDraft));
    expect(uncoveredCoverage.categories).toContain("w2");
    expect(uncoveredCoverage.manualEntryNotices.some((n) => /statutory employee/i.test(n))).toBe(false);
  });

  it("keeps state field maps calling parseExportInput clean when statutory employee box16StateWagesCents is zeroed", () => {
    for (const state of ["OH", "AZ"] as const) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state,
        w2s: [
          {
            id: `w2-${state}`,
            owner: "primary",
            employer: "State Statutory Co",
            box1WagesCents: 10_000_000,
            box2FedWithheldCents: 1_200_000,
            socialSecurityTaxWithheldCents: 620_000,
            box6MedicareWithheldCents: 145_000,
            state,
            box16StateWagesCents: 10_000_000,
            box17StateWithheldCents: 300_000,
            box13: { statutoryEmployee: true },
          },
        ],
        scheduleCBusinesses: [
          {
            id: `biz-${state}`,
            owner: "primary",
            businessName: "Statutory Sales",
            statutoryEmployee: true,
            grossReceiptsCents: 10_000_000,
            officeExpenseCents: 1_000_000,
          },
        ],
      };

      const result = calculateReturn(draft);
      const fields = state === "OH" ? mapOhIt1040Fields(draft, result.state, result) : mapAz140Fields(draft, result.state, result);
      expect(Object.keys(fields.text).length).toBeGreaterThan(0);
      for (const value of Object.values(fields.text)) {
        expect(value).not.toContain("NaN");
      }
    }
  });

  it("lists W-2 Copy 2 from reported state wages even when Schedule C coverage keeps them out of TXF wages", () => {
    runProperty({
      name: "statutory-employee-w2-copy2-checklist",
      baseSeed: 0x57a7_0002,
      runs: 40,
      generate: (rng) => ({
        state: rng.pick(["CA", "NY", "OH", "AZ"] as const),
        taxYear: rng.pick(TAX_YEARS),
        wages: rng.cents(5_000, 120_000),
        stateWages: rng.bool(0.75) ? rng.cents(1_000, 120_000) : 0,
        stateWithheld: rng.bool(0.3) ? rng.cents(1, 5_000) : 0,
      }),
      check: ({ state, taxYear, wages, stateWages, stateWithheld }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state,
          w2s: [
            {
              id: "w2-stat",
              owner: "primary",
              employer: "State Statutory Co",
              box1WagesCents: wages,
              box2FedWithheldCents: 0,
              socialSecurityTaxWithheldCents: 0,
              box6MedicareWithheldCents: 0,
              state,
              box16StateWagesCents: stateWages,
              box17StateWithheldCents: stateWithheld,
              box13: { statutoryEmployee: true },
            },
          ],
          scheduleCBusinesses: [
            { id: "biz", owner: "primary", businessName: "Statutory Sales", statutoryEmployee: true, grossReceiptsCents: wages },
          ],
        };
        const result = calculateReturn(draft);
        const parsed = TaxReturnInputSchema.parse(draft);
        const records = parseTxfRecords(exportTxf(parsed, result));
        expect(sumByCode(records, 460)).toBe(0);
        expect(sumByCode(records, 293)).toBe(oracleRoundCents(wages, parsed.roundingMode === "wholeDollar"));

        const line = `${state} state withholding: W-2 Copy 2 (attach to ${state} return)`;
        const attachments = buildFilingPlan(draft, result).paperPacket.requiredAttachments;
        expect(attachments.includes(line)).toBe(stateWages > 0 || stateWithheld > 0);
      },
    });
  });
});
