import { describe, expect, it } from "vitest";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const SCENARIO_KINDS = ["non_taxable_std", "salt_capped", "partially_taxable", "fully_taxable", "unconfirmed"] as const;
type ScenarioKind = (typeof SCENARIO_KINDS)[number];

interface ParsedTxfRecord {
  raw: string;
  type: string;
  code: number;
  line: number;
  amountCents: number;
  description: string;
}

function parseAmountCents(text: string): number {
  const neg = text.startsWith("-");
  const clean = neg ? text.slice(1) : text;
  const [whole = "0", frac = "00"] = clean.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return neg ? -cents : cents;
}

function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function parseTxfRecords(txf: string): ParsedTxfRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const out: ParsedTxfRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const raw = chunk.replace(/\r\n\^$/, "").trim();
    if (!raw) continue;
    let type = "";
    let code = 0;
    let line = 0;
    let amountCents = 0;
    let description = "";
    for (const row of raw.split("\r\n")) {
      if (row.startsWith("T")) type = row.slice(1);
      else if (row.startsWith("N")) code = Number(row.slice(1));
      else if (row.startsWith("L")) line = Number(row.slice(1));
      else if (row.startsWith("$")) amountCents = parseAmountCents(row.slice(1));
      else if (row.startsWith("P")) description = row.slice(1);
    }
    out.push({ raw, type, code, line, amountCents, description });
  }
  return out;
}

function oracleRoundDollars(cents: number, mode: RoundingMode): number {
  if (mode !== "wholeDollar") return cents;
  return Math.floor((cents + 50) / 100) * 100;
}

function oracleSaltCapFloor(status: FilingStatus): number {
  return status === "mfs" ? 500_000 : 1_000_000;
}

interface GeneratedCase {
  kind: ScenarioKind;
  draft: TaxReturnInputDraft;
  includedBox2Cents: number;
  includedBox1Cents: number;
  includedBox4Cents: number;
  confirmedWorksheet: boolean;
  oracleRawTaxableCents: number;
  oracleTaxableCents: number;
}

function generateCase(rng: SeededRng): GeneratedCase {
  const kind = rng.pick(SCENARIO_KINDS);
  const taxYear = rng.pick(TAX_YEARS);
  const filingStatus = rng.pick(FILING_STATUSES);
  const roundingMode: RoundingMode = rng.bool(0.5) ? "wholeDollar" : "cents";
  const includesSpouse = filingStatus === "mfj";
  const slipCount = rng.int(1, 3);
  const slips = Array.from({ length: slipCount }, (_, idx) => {
    const owner = idx === 0 ? "primary" : rng.bool(0.5) ? "spouse" : "primary";
    const includeUnemployment = rng.bool(0.4);
    const box1UnemploymentCents = includeUnemployment ? rng.cents(100, 6_000) : 0;
    const box4FederalWithholdingCents = includeUnemployment && rng.bool(0.5) ? rng.cents(10, 600) : 0;
    const box2StateLocalRefundCents = rng.cents(50, 4_000);
    return {
      id: `g-${idx + 1}`,
      owner: owner as "primary" | "spouse",
      payerName: `State DOR ${idx + 1}`,
      box1UnemploymentCents,
      box2StateLocalRefundCents,
      box4FederalWithholdingCents,
    };
  });
  if (!includesSpouse && rng.bool(0.6)) {
    slips.push({
      id: "g-spouse-excluded",
      owner: "spouse",
      payerName: "Excluded Spouse DOR",
      box1UnemploymentCents: rng.bool(0.5) ? rng.cents(100, 2_000) : 0,
      box2StateLocalRefundCents: rng.cents(200, 5_000),
      box4FederalWithholdingCents: 0,
    });
  }

  const includedSlips = includesSpouse ? slips : slips.filter((s) => s.owner !== "spouse");
  const includedBox2Cents = includedSlips.reduce((sum, s) => sum + s.box2StateLocalRefundCents, 0);
  const includedBox1Cents = includedSlips.reduce((sum, s) => sum + s.box1UnemploymentCents, 0);
  const includedBox4Cents = includedSlips.reduce((sum, s) => sum + s.box4FederalWithholdingCents, 0);

  const floorCap = oracleSaltCapFloor(filingStatus);
  const baseDraft: TaxReturnInputDraft = {
    taxYear,
    filingStatus,
    roundingMode,
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 8_000_000, box2FedWithheldCents: 1_000_000 }],
    form1099Gs: slips,
  };

  if (kind === "non_taxable_std") {
    return {
      kind,
      draft: { ...baseDraft, priorYearItemizedDeductions: false },
      includedBox2Cents,
      includedBox1Cents,
      includedBox4Cents,
      confirmedWorksheet: true,
      oracleRawTaxableCents: 0,
      oracleTaxableCents: 0,
    };
  }

  if (kind === "unconfirmed") {
    const missing2026Cap = taxYear >= 2026 && rng.bool(0.5);
    const draft: TaxReturnInputDraft = missing2026Cap
      ? {
          ...baseDraft,
          priorYearItemizedDeductions: true,
          priorYearSaltPaidCents: floorCap + 200_000,
          priorYearItemizedExcessOverStandardCents: 600_000,
        }
      : baseDraft;
    return {
      kind,
      draft,
      includedBox2Cents,
      includedBox1Cents,
      includedBox4Cents,
      confirmedWorksheet: false,
      oracleRawTaxableCents: 0,
      oracleTaxableCents: 0,
    };
  }

  if (kind === "salt_capped") {
    const saltCapCents = taxYear >= 2026 ? floorCap : floorCap;
    const saltPaidCents = saltCapCents + includedBox2Cents + rng.cents(0, 5_000);
    return {
      kind,
      draft: {
        ...baseDraft,
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: saltPaidCents,
        ...(taxYear >= 2026 ? { priorYearSaltCapCents: saltCapCents } : {}),
        priorYearItemizedExcessOverStandardCents: includedBox2Cents + 300_000,
      },
      includedBox2Cents,
      includedBox1Cents,
      includedBox4Cents,
      confirmedWorksheet: true,
      oracleRawTaxableCents: 0,
      oracleTaxableCents: 0,
    };
  }

  if (kind === "partially_taxable") {
    const saltCapCents = floorCap;
    const reduction = Math.max(100, Math.min(includedBox2Cents - 100, rng.int(100, Math.max(100, includedBox2Cents - 100))));
    const useSaltExcess = rng.bool(0.5);
    const saltPaidCents = useSaltExcess ? saltCapCents + reduction : Math.max(0, saltCapCents - 100_000);
    const itemizedExcess = useSaltExcess ? includedBox2Cents + 500_000 : includedBox2Cents - reduction;
    const saltExcess = Math.max(0, saltPaidCents - saltCapCents);
    const rawTaxable = Math.min(Math.max(0, includedBox2Cents - saltExcess), itemizedExcess, includedBox2Cents);
    return {
      kind,
      draft: {
        ...baseDraft,
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: saltPaidCents,
        ...(taxYear >= 2026 ? { priorYearSaltCapCents: saltCapCents } : {}),
        priorYearItemizedExcessOverStandardCents: itemizedExcess,
      },
      includedBox2Cents,
      includedBox1Cents,
      includedBox4Cents,
      confirmedWorksheet: true,
      oracleRawTaxableCents: rawTaxable,
      oracleTaxableCents: oracleRoundDollars(rawTaxable, roundingMode),
    };
  }

  const saltPaidCents = Math.max(0, floorCap - 100_000);
  const itemizedExcess = includedBox2Cents + 400_000;
  return {
    kind,
    draft: {
      ...baseDraft,
      priorYearItemizedDeductions: true,
      priorYearSaltPaidCents: saltPaidCents,
      priorYearItemizedExcessOverStandardCents: itemizedExcess,
    },
    includedBox2Cents,
    includedBox1Cents,
    includedBox4Cents,
    confirmedWorksheet: true,
    oracleRawTaxableCents: includedBox2Cents,
    oracleTaxableCents: oracleRoundDollars(includedBox2Cents, roundingMode),
  };
}

function catchReconcileError(fn: () => void): ExportReconciliationError | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof ExportReconciliationError ? err : null;
  }
}

describe("TXF N260 computed taxable state refund properties", () => {
  it("matches acceptance cases for a 2025 single filer with a $3,500 Box 2 refund", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
      form1099Gs: [{ id: "g1", owner: "primary", payerName: "State DOR", box2StateLocalRefundCents: 350_000 }],
    };

    const cases: Array<{ name: string; draft: TaxReturnInputDraft; expectedCents: number; noticeFragment: string }> = [
      {
        name: "prior-year standard deduction",
        draft: { ...base, priorYearItemizedDeductions: false },
        expectedCents: 0,
        noticeFragment: "non-taxable",
      },
      {
        name: "SALT-capped itemized",
        draft: {
          ...base,
          priorYearItemizedDeductions: true,
          priorYearSaltPaidCents: 1_500_000,
          priorYearItemizedExcessOverStandardCents: 600_000,
        },
        expectedCents: 0,
        noticeFragment: "non-taxable",
      },
      { name: "unconfirmed worksheet", draft: base, expectedCents: 0, noticeFragment: "worksheet confirmation" },
      {
        name: "partial taxable with $1,000 SALT excess",
        draft: {
          ...base,
          priorYearItemizedDeductions: true,
          priorYearSaltPaidCents: 1_100_000,
          priorYearItemizedExcessOverStandardCents: 400_000,
        },
        expectedCents: 250_000,
        noticeFragment: "reduced to $2,500.00",
      },
    ];

    for (const c of cases) {
      const input = TaxReturnInputSchema.parse(c.draft);
      const result = calculateReturn(input);
      const txfWithResult = exportTxf(input, result);
      const txfWithoutResult = exportTxf(input);
      expect(txfWithoutResult, c.name).toBe(txfWithResult);

      const n260s = parseTxfRecords(txfWithResult).filter((r) => r.code === 260);
      const coverage = describeTxfCoverage(c.draft, result);
      if (c.expectedCents === 0) {
        expect(n260s, c.name).toHaveLength(0);
        expect(coverage.categories.includes("form_1099_g"), c.name).toBe(false);
      } else {
        expect(n260s, c.name).toHaveLength(1);
        expect(n260s[0]!.amountCents, c.name).toBe(c.expectedCents);
        expect(n260s[0]!.description, c.name).toBe("1099-G state tax refund");
        expect(txfWithResult, c.name).toContain("$2500.00\r\nP1099-G state tax refund");
        expect(coverage.categories.includes("form_1099_g"), c.name).toBe(true);
      }
      expect(
        coverage.manualEntryNotices.some((notice) => notice.includes("1099-G Box 2") && notice.includes(c.noticeFragment)),
        c.name,
      ).toBe(true);
    }
  });

  it("distinguishes whole-dollar rounding from tax-benefit exclusion in TXF notices", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
      priorYearItemizedDeductions: true,
      priorYearSaltPaidCents: 900_000,
      priorYearItemizedExcessOverStandardCents: 500_000,
    };

    const subDollarDraft: TaxReturnInputDraft = {
      ...base,
      form1099Gs: [{ id: "g1", owner: "primary", payerName: "State DOR", box2StateLocalRefundCents: 40 }],
    };
    const subDollarInput = TaxReturnInputSchema.parse(subDollarDraft);
    const subDollarResult = calculateReturn(subDollarInput);
    const subDollarTxf = exportTxf(subDollarInput, subDollarResult);
    expect(exportTxf(subDollarInput)).toBe(subDollarTxf);
    expect(parseTxfRecords(subDollarTxf).filter((r) => r.code === 260)).toHaveLength(0);
    const subDollarCoverage = describeTxfCoverage(subDollarDraft, subDollarResult);
    expect(describeTxfCoverage(subDollarDraft)).toEqual(subDollarCoverage);
    const subDollarNotices = subDollarCoverage.manualEntryNotices.filter((n) => n.includes("1099-G Box 2"));
    expect(subDollarNotices).toHaveLength(1);
    const subDollarNotice = subDollarNotices[0]!;
    expect(subDollarNotice).toContain("rounded to $0.00");
    expect(subDollarNotice).not.toContain("non-taxable");
    expect(subDollarNotice).not.toContain("tax-benefit rule");

    const roundedDownDraft: TaxReturnInputDraft = {
      ...base,
      form1099Gs: [{ id: "g1", owner: "primary", payerName: "State DOR", box2StateLocalRefundCents: 300_049 }],
    };
    const roundedDownInput = TaxReturnInputSchema.parse(roundedDownDraft);
    const roundedDownResult = calculateReturn(roundedDownInput);
    const roundedDownTxf = exportTxf(roundedDownInput, roundedDownResult);
    expect(exportTxf(roundedDownInput)).toBe(roundedDownTxf);
    const roundedDownN260s = parseTxfRecords(roundedDownTxf).filter((r) => r.code === 260);
    expect(roundedDownN260s).toHaveLength(1);
    expect(roundedDownN260s[0]!.amountCents).toBe(300_000);
    const roundedDownCoverage = describeTxfCoverage(roundedDownDraft, roundedDownResult);
    expect(describeTxfCoverage(roundedDownDraft)).toEqual(roundedDownCoverage);
    const roundedDownNotices = roundedDownCoverage.manualEntryNotices.filter((n) => n.includes("1099-G Box 2"));
    expect(roundedDownNotices).toHaveLength(1);
    const roundedDownNotice = roundedDownNotices[0]!;
    expect(roundedDownNotice).toContain("rounded to $3,000.00");
    expect(roundedDownNotice).not.toContain("reduced to");
    expect(roundedDownNotice).not.toContain("tax-benefit rule");
  });

  it("aligns TXF N260, resultless fallback, reconciliation, and filing-plan coverage across tax-benefit regimes", () => {
    const seenKinds = new Set<ScenarioKind>();
    runProperty({
      name: "txf N260 independent oracle",
      runs: 80,
      baseSeed: 0x260_1099,
      generate: generateCase,
      check: (tc) => {
        seenKinds.add(tc.kind);
        const input = TaxReturnInputSchema.parse(tc.draft);
        const result = calculateReturn(input);
        const txfWithResult = exportTxf(input, result);
        const txfWithoutResult = exportTxf(input);
        expect(txfWithoutResult).toBe(txfWithResult);

        const records = parseTxfRecords(txfWithResult);
        const n260s = records.filter((r) => r.code === 260);
        const n479s = records.filter((r) => r.code === 479);
        const n606s = records.filter((r) => r.code === 606);

        expect(result.federal.taxableStateTaxRefundCents ?? 0).toBe(tc.oracleTaxableCents);
        expect(n479s.reduce((sum, r) => sum + r.amountCents, 0)).toBe(tc.includedBox1Cents);
        expect(n606s.reduce((sum, r) => sum + r.amountCents, 0)).toBe(tc.includedBox4Cents === 0 ? 0 : -tc.includedBox4Cents);
        for (const rec of [...n479s, ...n606s]) {
          expect(rec.description).toBe("1099-G unemployment compensation");
        }

        if (tc.oracleTaxableCents > 0) {
          expect(n260s).toHaveLength(1);
          expect(n260s[0]!.amountCents).toBe(tc.oracleTaxableCents);
          expect(n260s[0]!.description).toBe("1099-G state tax refund");
        } else {
          expect(n260s).toHaveLength(0);
        }

        expect(() => reconcileTxfExport(input, result, txfWithResult)).not.toThrow();

        if (tc.oracleTaxableCents > 0) {
          const target = n260s[0]!;
          const mutated = txfWithResult.replace(
            target.raw,
            target.raw.replace(`$${formatCents(target.amountCents)}`, `$${formatCents(target.amountCents + 1)}`),
          );
          const mutErr = catchReconcileError(() => reconcileTxfExport(input, result, mutated));
          expect(mutErr?.issues.some((i) => i.code === "f1099g_state_refund_mismatch")).toBe(true);

          const dropped = txfWithResult.includes(`${target.raw}\r\n^\r\n`)
            ? txfWithResult.replace(`${target.raw}\r\n^\r\n`, "")
            : txfWithResult.replace(`\r\n${target.raw}\r\n^`, "");
          const dropErr = catchReconcileError(() => reconcileTxfExport(input, result, dropped));
          expect(dropErr?.issues.some((i) => i.code === "f1099g_state_refund_mismatch")).toBe(true);
        } else {
          const injected = `${txfWithResult}\r\nTS\r\nN260\r\nL1\r\n$10.00\r\nP1099-G state tax refund\r\n^`;
          const injErr = catchReconcileError(() => reconcileTxfExport(input, result, injected));
          expect(injErr?.issues.some((i) => i.code === "f1099g_state_refund_mismatch")).toBe(true);
        }

        const coverageWithResult = describeTxfCoverage(tc.draft, result);
        const coverageWithoutResult = describeTxfCoverage(tc.draft);
        expect(coverageWithoutResult).toEqual(coverageWithResult);

        const expectedHas1099G = tc.includedBox1Cents > 0 || tc.includedBox4Cents > 0 || tc.oracleTaxableCents > 0;
        expect(coverageWithResult.categories.includes("form_1099_g")).toBe(expectedHas1099G);

        const box2Notices = coverageWithResult.manualEntryNotices.filter((n) => n.includes("1099-G Box 2"));
        if (tc.includedBox2Cents > 0 && tc.oracleTaxableCents !== tc.includedBox2Cents) {
          expect(box2Notices).toHaveLength(1);
          if (tc.oracleTaxableCents === 0 && tc.oracleRawTaxableCents === 0) {
            expect(box2Notices[0]!).toContain(tc.confirmedWorksheet ? "non-taxable" : "worksheet confirmation");
          } else if (tc.oracleTaxableCents === 0) {
            expect(box2Notices[0]!).toContain("rounded to $0.00");
          } else if (tc.oracleRawTaxableCents < tc.includedBox2Cents) {
            expect(box2Notices[0]!).toContain("reduced to");
          } else {
            expect(box2Notices[0]!).toContain("rounded to");
          }
        } else {
          expect(box2Notices).toHaveLength(0);
        }
      },
    });
    for (const kind of SCENARIO_KINDS) {
      expect(seenKinds.has(kind), kind).toBe(true);
    }
  });
});
