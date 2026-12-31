import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

interface WireRecord {
  raw: string;
  code: number;
  copy?: number;
  line: number;
  amountCents: number;
  description: string;
}

function parseSummaryRecords(txf: string): WireRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const out: WireRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let type = "";
    let code = 0;
    let copy: number | undefined;
    let line = 0;
    let description = "";
    let amountCents = 0;
    for (const row of trimmed.split("\r\n")) {
      if (row.startsWith("T")) type = row.slice(1);
      else if (row.startsWith("N")) code = Number(row.slice(1));
      else if (row.startsWith("C")) copy = Number(row.slice(1));
      else if (row.startsWith("L")) line = Number(row.slice(1));
      else if (row.startsWith("P")) description = row.slice(1);
      else if (row.startsWith("$")) {
        const text = row.slice(1);
        const neg = text.startsWith("-");
        const clean = neg ? text.slice(1) : text;
        const [whole = "0", frac = "00"] = clean.split(".");
        const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
        amountCents = neg ? -cents : cents;
      }
    }
    if (type === "S") {
      out.push({ raw: trimmed, code, ...(copy !== undefined ? { copy } : {}), line, amountCents, description });
    }
  }
  return out;
}

function sumCode(records: readonly WireRecord[], code: number): number {
  return records.filter((r) => r.code === code).reduce((sum, r) => sum + r.amountCents, 0);
}

function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function replaceRecordAmount(txf: string, record: WireRecord, newCents: number): string {
  const oldAmount = `$${formatCents(record.amountCents)}`;
  const newAmount = `$${formatCents(newCents)}`;
  const next = txf.replace(record.raw, record.raw.replace(oldAmount, newAmount));
  expect(next).not.toBe(txf);
  return next;
}

function dropRecord(txf: string, record: WireRecord): string {
  const mid = `${record.raw}\r\n^\r\n`;
  if (txf.includes(mid)) return txf.replace(mid, "");
  const tail = `\r\n${record.raw}\r\n^`;
  expect(txf.includes(tail)).toBe(true);
  return txf.replace(tail, "");
}

function normalize(draft: TaxReturnInputDraft): TaxReturnInput {
  return TaxReturnInputSchema.parse(draft);
}

describe("TXF Form 4562 and Form 8829 deduction hydration", () => {
  it("hydrates repro Schedule E N340 ($9,583.33) and Schedule C N302 (+$1,600.00 -> $11,600.00) and rejects omissions", () => {
    const input = normalize({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: 50_000_00,
      scheduleCExpensesCents: 10_000_00,
      homeOffice: { method: "simplified", owner: "primary", squareFeet: 200 },
      scheduleEProperties: [{ address: "100 Rental Way", propertyType: "1", rentsReceivedCents: 24_000_00, depreciationCents: 0 }],
      form4562: {
        assets: [
          {
            description: "Rental House",
            activity: "scheduleE",
            activityIndex: 0,
            owner: "primary",
            costBasisCents: 275_000_00,
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            placedInServiceDate: "2025-01-15",
            recoveryPeriodYears: 27.5,
            convention: "MM",
            method: "SL",
            bonusEligible: false,
          },
          {
            description: "Work Laptop",
            activity: "scheduleC",
            owner: "primary",
            costBasisCents: 3_000_00,
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            recoveryPeriodYears: 5,
            convention: "HY",
            method: "200DB",
            bonusEligible: false,
          },
        ],
      },
    });
    const result = calculateReturn(input);
    expect(result.federal.form4562?.scheduleEDepreciationCents).toBe(9_583_33);
    expect(result.federal.form4562?.primaryScheduleCDepreciationCents).toBe(600_00);
    expect(result.federal.individualBreaks?.form8829?.deductionCents).toBe(1_000_00);

    const txf = exportTxf(input, result);
    const records = parseSummaryRecords(txf);
    expect(sumCode(records, 340)).toBe(-9_583_33);
    expect(sumCode(records, 302)).toBe(-11_600_00);
    expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

    const n340 = records.find((r) => r.code === 340);
    const n302 = records.find((r) => r.code === 302);
    expect(n340?.amountCents).toBe(-9_583_33);
    expect(n302?.amountCents).toBe(-11_600_00);
    if (!n340 || !n302) return;

    expect(() => reconcileTxfExport(input, result, dropRecord(txf, n340))).toThrow(ExportReconciliationError);
    expect(() => reconcileTxfExport(input, result, replaceRecordAmount(txf, n302, -11_000_00))).toThrow(ExportReconciliationError);
    expect(() => reconcileTxfExport(input, result, replaceRecordAmount(txf, n302, -10_600_00))).toThrow(ExportReconciliationError);
    expect(() => reconcileTxfExport(input, result, replaceRecordAmount(txf, n302, -10_000_00))).toThrow(ExportReconciliationError);
  });

  it("Property: hydrates Schedule E N340 with max(manual, form4562) per property and reconciles across years and modes", () => {
    runProperty({
      name: "txf schedule E form4562 depreciation",
      runs: 60,
      baseSeed: 0x4562_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const satisfies readonly TaxYear[]),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        manualDep0: rng.pick([0, rng.cents(100, 12_000)]),
        manualDep1: rng.pick([0, rng.cents(100, 12_000)]),
        cost0: rng.cents(50_000, 300_000),
        cost1: rng.cents(50_000, 300_000),
        linkSecond: rng.bool(),
      }),
      check: ({ taxYear, roundingMode, manualDep0, manualDep1, cost0, cost1, linkSecond }) => {
        const input = normalize({
          taxYear,
          filingStatus: "single",
          roundingMode,
          scheduleEProperties: [
            { address: "1 Oak St", propertyType: "1", rentsReceivedCents: 30_000_00, depreciationCents: manualDep0 },
            { address: "2 Pine St", propertyType: "1", rentsReceivedCents: 25_000_00, depreciationCents: manualDep1 },
          ],
          form4562: {
            assets: [
              {
                description: "Rental A",
                activity: "scheduleE",
                activityIndex: 0,
                owner: "primary",
                costBasisCents: cost0,
                businessUsePercent: 100,
                placedInServiceYear: taxYear,
                placedInServiceDate: `${taxYear}-06-15`,
                recoveryPeriodYears: 27.5,
                convention: "MM",
                method: "SL",
                bonusEligible: false,
              },
              ...(linkSecond
                ? [
                    {
                      description: "Rental B",
                      activity: "scheduleE" as const,
                      activityIndex: 1,
                      owner: "primary" as const,
                      costBasisCents: cost1,
                      businessUsePercent: 100,
                      placedInServiceYear: taxYear,
                      placedInServiceDate: `${taxYear}-03-15`,
                      recoveryPeriodYears: 27.5 as const,
                      convention: "MM" as const,
                      method: "SL" as const,
                      bonusEligible: false,
                    },
                  ]
                : []),
            ],
          },
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseSummaryRecords(txf);
        const asset0 = result.federal.form4562?.assets[0]?.totalDepreciationCents ?? 0;
        const asset1 = result.federal.form4562?.assets[1]?.totalDepreciationCents ?? 0;
        const round = (c: number) => (roundingMode === "wholeDollar" ? Math.round(c / 100) * 100 : c);
        const expected0 = round(Math.max(manualDep0, asset0));
        const expected1 = round(Math.max(manualDep1, asset1));
        expect(sumCode(records, 340)).toBe(-(expected0 + expected1));
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
      },
    });
  });

  it("Property: allocates Schedule C Form 4562 and Form 8829 by owner, respects filing status, and avoids double-counting business homeOfficeCents", () => {
    runProperty({
      name: "txf schedule C owner allocation and non-double-counting",
      runs: 80,
      baseSeed: 0x4562_0002,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
        mode: rng.pick(["scalar", "business", "nec_only"] as const),
        homeOfficeOwner: rng.pick(["primary", "spouse"] as const),
        primaryAssetCost: rng.cents(1_000, 10_000),
        spouseAssetCost: rng.cents(1_000, 10_000),
        squareFeet: rng.int(50, 300),
        bizHomeOfficeCents: rng.cents(100, 1_500),
        rawExpenseCents: rng.cents(500, 5_000),
      }),
      check: ({
        filingStatus,
        mode,
        homeOfficeOwner,
        primaryAssetCost,
        spouseAssetCost,
        squareFeet,
        bizHomeOfficeCents,
        rawExpenseCents,
      }) => {
        const isJoint = filingStatus === "mfj";
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus,
          roundingMode: "cents",
          homeOffice: { method: "simplified", owner: homeOfficeOwner, squareFeet },
          form4562: {
            assets: [
              {
                description: "Primary Gear",
                activity: "scheduleC",
                owner: "primary",
                costBasisCents: primaryAssetCost,
                businessUsePercent: 100,
                placedInServiceYear: 2025,
                recoveryPeriodYears: 5,
                convention: "HY",
                method: "200DB",
                bonusEligible: false,
              },
              {
                description: "Spouse Gear",
                activity: "scheduleC",
                owner: "spouse",
                costBasisCents: spouseAssetCost,
                businessUsePercent: 100,
                placedInServiceYear: 2025,
                recoveryPeriodYears: 5,
                convention: "HY",
                method: "200DB",
                bonusEligible: false,
              },
            ],
          },
          ...(mode === "scalar"
            ? { scheduleCNetProfitCents: 40_000_00, scheduleCExpensesCents: rawExpenseCents, spouseScheduleCNetProfitCents: 35_000_00 }
            : mode === "business"
              ? {
                  scheduleCBusinesses: [
                    {
                      id: "biz-p",
                      owner: "primary",
                      businessName: "Primary Studio",
                      grossReceiptsCents: 40_000_00,
                      suppliesCents: rawExpenseCents,
                      homeOfficeCents: bizHomeOfficeCents,
                    },
                    {
                      id: "biz-s",
                      owner: "spouse",
                      businessName: "Spouse Studio",
                      grossReceiptsCents: 35_000_00,
                      suppliesCents: rawExpenseCents,
                      homeOfficeCents: bizHomeOfficeCents,
                    },
                  ],
                }
              : {
                  form1099Necs: [
                    { id: "nec-p", owner: "primary", payer: "Client P", box1NonemployeeCompensationCents: 40_000_00 },
                    { id: "nec-s", owner: "spouse", payer: "Client S", box1NonemployeeCompensationCents: 35_000_00 },
                  ],
                }),
        };
        const input = normalize(draft);
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseSummaryRecords(txf);
        const n302Records = records.filter((r) => r.code === 302);

        const primaryDep = result.federal.form4562?.primaryScheduleCDepreciationCents ?? 0;
        const spouseDep = isJoint ? (result.federal.form4562?.spouseScheduleCDepreciationCents ?? 0) : 0;
        const office = result.federal.individualBreaks?.form8829;
        const primaryHo = office?.owner === "primary" ? office.deductionCents : 0;
        const spouseHo = isJoint && office?.owner === "spouse" ? office.deductionCents : 0;

        const rawPrimary = mode === "scalar" ? rawExpenseCents : mode === "business" ? rawExpenseCents + bizHomeOfficeCents : 0;
        const rawSpouse = isJoint && mode === "business" ? rawExpenseCents + bizHomeOfficeCents : 0;
        const expectedTotal302 = -(rawPrimary + rawSpouse + primaryDep + spouseDep + primaryHo + spouseHo);
        expect(sumCode(records, 302)).toBe(expectedTotal302);

        const spouse302 = n302Records.filter((r) => r.description.includes("spouse")).reduce((s, r) => s + r.amountCents, 0);
        if (isJoint) {
          expect(spouse302).toBe(-(rawSpouse + spouseDep + spouseHo));
        } else {
          expect(spouse302).toBe(0);
        }

        const primary302 = n302Records.filter((r) => !r.description.includes("spouse")).reduce((s, r) => s + r.amountCents, 0);
        expect(primary302).toBe(-(rawPrimary + primaryDep + primaryHo));
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
      },
    });
  });

  it("reports schedule_c/schedule_e coverage and manualEntryNotices for unlinked rental depreciation and Form 4562/8829 desktop attachment", () => {
    const unlinkedInput = normalize({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 80_000_00, box2FedWithheldCents: 0 }],
      form4562: {
        assets: [
          {
            description: "Unlinked Rental Building",
            activity: "scheduleE",
            owner: "primary",
            costBasisCents: 275_000_00,
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            placedInServiceDate: "2025-01-15",
            recoveryPeriodYears: 27.5,
            convention: "MM",
            method: "SL",
            bonusEligible: false,
          },
        ],
      },
    });
    const unlinkedResult = calculateReturn(unlinkedInput);
    const unlinkedCoverage = describeTxfCoverage(unlinkedInput, unlinkedResult);
    expect(unlinkedCoverage.categories).not.toContain("schedule_e");
    expect(unlinkedCoverage.coveredFormStepKeys).not.toContain("schedule-e");
    expect(unlinkedCoverage.manualEntryNotices.some((n) => n.includes("$9,583.33") && n.includes("Form 4562"))).toBe(true);

    const attachedSchedEInput = normalize({
      taxYear: 2025,
      filingStatus: "single",
      scheduleEProperties: [{ address: "100 Rental Way", propertyType: "1", rentsReceivedCents: 0, depreciationCents: 0 }],
      form4562: {
        assets: [
          {
            description: "Rental Building",
            activity: "scheduleE",
            activityIndex: 0,
            owner: "primary",
            costBasisCents: 275_000_00,
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            placedInServiceDate: "2025-01-15",
            recoveryPeriodYears: 27.5,
            convention: "MM",
            method: "SL",
            bonusEligible: false,
          },
        ],
      },
    });
    const attachedSchedEResult = calculateReturn(attachedSchedEInput);
    const attachedSchedECoverage = describeTxfCoverage(attachedSchedEInput, attachedSchedEResult);
    expect(attachedSchedECoverage.categories).toContain("schedule_e");
    expect(attachedSchedECoverage.manualEntryNotices.some((n) => n.includes("Form 4562"))).toBe(true);

    const necOnlySchedCInput = normalize({
      taxYear: 2025,
      filingStatus: "single",
      form1099Necs: [{ id: "n1", owner: "primary", payer: "Client", box1NonemployeeCompensationCents: 20_000_00 }],
      homeOffice: { method: "simplified", owner: "primary", squareFeet: 150 },
      form4562: {
        assets: [
          {
            description: "Camera",
            activity: "scheduleC",
            owner: "primary",
            costBasisCents: 2_500_00,
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            recoveryPeriodYears: 5,
            convention: "HY",
            method: "200DB",
            bonusEligible: false,
          },
        ],
      },
    });
    const necOnlyResult = calculateReturn(necOnlySchedCInput);
    const necOnlyCoverage = describeTxfCoverage(necOnlySchedCInput, necOnlyResult);
    expect(necOnlyCoverage.categories).toContain("schedule_c");
    expect(
      necOnlyCoverage.manualEntryNotices.some(
        (n) => n.includes("Form 4562") && n.includes("Form 8829") && n.includes("Line 13") && n.includes("Line 30"),
      ),
    ).toBe(true);
  });

  it("keeps exportTxf(input, result) byte-identical to exportTxf(input) when form4562 and homeOffice are absent", () => {
    const input = normalize({
      taxYear: 2025,
      filingStatus: "mfj",
      scheduleCNetProfitCents: 30_000_00,
      scheduleCExpensesCents: 4_000_00,
      spouseScheduleCNetProfitCents: 15_000_00,
      scheduleEProperties: [{ address: "100 Main St", propertyType: "1", rentsReceivedCents: 18_000_00, depreciationCents: 3_000_00 }],
    });
    expect(exportTxf(input, calculateReturn(input))).toBe(exportTxf(input));
  });

  it("rejects non-safe-integer Form 4562 Schedule C depreciation when exporting TXF", () => {
    const input = normalize({
      taxYear: 2025,
      filingStatus: "mfj",
      scheduleCBusinesses: [
        { id: "biz-p", owner: "primary", businessName: "Primary Studio", grossReceiptsCents: 40_000_00, suppliesCents: 1_000_00 },
        { id: "biz-s", owner: "spouse", businessName: "Spouse Studio", grossReceiptsCents: 35_000_00, suppliesCents: 1_000_00 },
      ],
      form4562: {
        assets: [
          {
            description: "Primary Gear",
            activity: "scheduleC",
            owner: "primary",
            costBasisCents: 5_000_00,
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            recoveryPeriodYears: 5,
            convention: "HY",
            method: "200DB",
            bonusEligible: false,
          },
        ],
      },
    });
    const base = calculateReturn(input);
    const base4562 = base.federal.form4562;
    expect(base4562?.primaryScheduleCDepreciationCents).toBeGreaterThan(0);
    if (!base4562) return;

    const nonIntegerResult = {
      ...base,
      federal: {
        ...base.federal,
        form4562: { ...base4562, primaryScheduleCDepreciationCents: 1.5, spouseScheduleCDepreciationCents: 1.5 },
      },
    };
    expect(() => exportTxf(input, nonIntegerResult)).toThrow();

    const overflowResult = {
      ...base,
      federal: {
        ...base.federal,
        form4562: { ...base4562, primaryScheduleCDepreciationCents: Number.MAX_SAFE_INTEGER, spouseScheduleCDepreciationCents: 0 },
      },
    };
    expect(() => exportTxf(input, overflowResult)).toThrow();
  });

  it("handles Form 1095-A with empty form8962 placeholder and Form 4562 rental depreciation in describeTxfCoverage and buildFilingPlan", () => {
    const draft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      form1095As: [{ id: "policy-1", months: [{ month: 1, enrollmentPremiumsCents: 50_000, slcspCents: 55_000, aptcCents: 20_000 }] }],
      form8962: { months: [] },
      scheduleEProperties: [{ address: "100 Rental Way", propertyType: "1", rentsReceivedCents: 24_000_00, depreciationCents: 0 }],
      form4562: {
        assets: [
          {
            description: "Rental House",
            activity: "scheduleE",
            activityIndex: 0,
            owner: "primary",
            costBasisCents: 275_000_00,
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            placedInServiceDate: "2025-01-15",
            recoveryPeriodYears: 27.5,
            convention: "MM",
            method: "SL",
            bonusEligible: false,
          },
        ],
      },
    } as unknown as TaxReturnInputDraft;
    const result = calculateReturn(draft);
    expect(result.federal.form4562?.scheduleEDepreciationCents).toBeGreaterThan(0);

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.categories).toContain("schedule_e");
    expect(coverage.coveredFormStepKeys).toContain("schedule-e");

    const plan = buildFilingPlan(draft, result);
    expect(plan.options.length).toBeGreaterThan(0);
  });
});
