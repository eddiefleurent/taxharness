import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { txfManualSteps } from "../../src/ui/shared/return-guide.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const VALID_V042_DIV_CODES = new Set([286, 683, 488, 645, 644, 615, 649, 647, 487]);

interface WireRecord {
  raw: string;
  type: string;
  code: number;
  line: number;
  amounts: string[];
  description: string;
}

function parseWireRecords(txf: string): WireRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const records: WireRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let type = "";
    let code = 0;
    let line = 0;
    let description = "";
    const amounts: string[] = [];
    for (const raw of trimmed.split("\r\n")) {
      if (raw.startsWith("T")) type = raw.slice(1);
      else if (raw.startsWith("N")) code = Number(raw.slice(1));
      else if (raw.startsWith("L")) line = Number(raw.slice(1));
      else if (raw.startsWith("$")) amounts.push(raw.slice(1));
      else if (raw.startsWith("P")) description = raw.slice(1);
    }
    records.push({ raw: trimmed, type, code, line, amounts, description });
  }
  return records;
}

function oracleFormatCents(cents: number): string {
  const abs = BigInt(Math.abs(cents));
  const dollars = abs / 100n;
  const rem = String(abs % 100n).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${dollars}.${rem}`;
}

function oracleUsd(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString("en-US");
  const rem = String(abs % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}$${dollars}.${rem}`;
}

function oracleParseAmount(text: string): number {
  const neg = text.startsWith("-");
  const clean = neg ? text.slice(1) : text;
  const [whole = "0", frac = "00"] = clean.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return neg ? -cents : cents;
}

function mutateFirstRecordAmount(txf: string, targetRaw: string, currentAmount: string): string {
  const shifted = oracleFormatCents(oracleParseAmount(currentAmount) + 1);
  const mutatedRaw = targetRaw.replace(`$${currentAmount}`, `$${shifted}`);
  const next = txf.replace(targetRaw, mutatedRaw);
  expect(next).not.toBe(txf);
  return next;
}

function dropRecord(txf: string, targetRaw: string): string {
  const withTrailing = `${targetRaw}\r\n^\r\n`;
  if (txf.includes(withTrailing)) {
    const next = txf.replace(withTrailing, "");
    expect(next).not.toBe(txf);
    return next;
  }
  const atEnd = `\r\n${targetRaw}\r\n^`;
  const next = txf.replace(atEnd, "");
  expect(next).not.toBe(txf);
  return next;
}

function oracle1099RTaxable(gross: number, box2a: number | undefined, box7: string, rollover: number): number {
  const netGross = Math.max(0, gross - rollover);
  if (box2a !== undefined) return Math.min(box2a, netGross);
  if (box7 === "G" || box7 === "H") return 0;
  return netGross;
}

function makeAllSectionsReturn(rng: SeededRng): TaxReturnInputDraft {
  const taxYear = rng.pick(TAX_YEARS);
  const filingStatus = rng.pick(FILING_STATUSES);
  const c = (lo: number, hi: number) => rng.cents(lo, hi);
  const pensionGross = c(2_000, 30_000);
  const iraGross = c(2_000, 30_000);
  const simpleGross = c(2_000, 20_000);
  return {
    taxYear,
    filingStatus,
    w2s: [
      {
        id: "w2-p",
        owner: "primary",
        employer: "Primary Co",
        box1WagesCents: c(10_000, 90_000),
        box2FedWithheldCents: c(500, 10_000),
        socialSecurityTaxWithheldCents: c(500, 5_000),
        box6MedicareWithheldCents: c(100, 2_000),
        box17StateWithheldCents: c(200, 4_000),
        box19NycWithheldCents: c(50, 1_000),
      },
      {
        id: "w2-s",
        owner: "spouse",
        employer: "Spouse Co",
        box1WagesCents: c(10_000, 80_000),
        box2FedWithheldCents: c(500, 9_000),
        socialSecurityTaxWithheldCents: c(500, 5_000),
        box6MedicareWithheldCents: c(100, 2_000),
        box17StateWithheldCents: c(200, 4_000),
        box19YonkersWithheldCents: c(50, 1_000),
      },
    ],
    form1099Rs: [
      {
        id: "r-pension",
        owner: "primary",
        payer: "Pension Plan",
        box1GrossDistributionCents: pensionGross,
        box2bTaxableAmountNotDetermined: true,
        box4FedWithheldCents: c(100, 2_000),
        stateWithheldCents: c(50, 1_000),
        box7DistributionCode: "7",
        iraSepSimple: false,
      },
      {
        id: "r-ira",
        owner: "primary",
        payer: "IRA Custodian",
        box1GrossDistributionCents: iraGross,
        box2bTaxableAmountNotDetermined: true,
        box4FedWithheldCents: c(100, 2_000),
        stateWithheldCents: c(50, 1_000),
        box7DistributionCode: "7",
        iraSepSimple: true,
      },
      {
        id: "r-simple",
        owner: "spouse",
        payer: "SIMPLE Custodian",
        box1GrossDistributionCents: simpleGross,
        box2bTaxableAmountNotDetermined: true,
        box4FedWithheldCents: c(100, 1_500),
        stateWithheldCents: c(50, 800),
        box7DistributionCode: "S",
        iraSepSimple: true,
      },
    ],
    form1099Necs: [
      {
        id: "nec-p",
        owner: "primary",
        payer: "Client One",
        box1NonemployeeCompensationCents: c(1_000, 20_000),
        box4FedWithheldCents: c(100, 2_000),
      },
    ],
    priorYearItemizedDeductions: true,
    priorYearSaltPaidCents: 400_000,
    priorYearItemizedExcessOverStandardCents: 500_000,
    form1099Gs: [
      {
        id: "g-1",
        owner: "primary",
        payerName: "State Labor",
        box1UnemploymentCents: c(500, 8_000),
        box2StateLocalRefundCents: c(100, 2_000),
        box4FederalWithholdingCents: c(50, 1_000),
      },
    ],
    form1099Miscs: [
      {
        id: "misc-1",
        owner: "primary",
        payer: "Misc Payer",
        box1RentsCents: c(100, 3_000),
        box2RoyaltiesCents: c(100, 3_000),
        box3OtherIncomeCents: c(100, 3_000),
        box5FishingBoatProceedsCents: c(100, 2_000),
        box6MedicalHealthCarePaymentsCents: c(100, 2_000),
        box8SubstitutePaymentsCents: c(100, 2_000),
        box4FedWithheldCents: c(50, 1_000),
        stateWithheldCents: c(50, 1_000),
      },
    ],
    ssa1099s: [
      { recipient: "primary", box5NetBenefitsCents: c(1_000, 20_000), box6FederalTaxWithheldCents: c(100, 2_000) },
      { recipient: "spouse", box5NetBenefitsCents: c(1_000, 20_000), box6FederalTaxWithheldCents: c(100, 2_000) },
    ],
    form1098Es: [{ id: "e-1", owner: "primary", lenderName: "Edu Lender", box1StudentLoanInterestCents: c(100, 2_500) }],
    scheduleA: {
      medicalExpensesCents: c(500, 10_000),
      stateAndLocalTaxesCents: c(500, 8_000),
      realEstateTaxesCents: c(500, 8_000),
      personalPropertyTaxesCents: c(100, 2_000),
      mortgageInterestCents: c(1_000, 15_000),
      charitableCashCents: c(500, 5_000),
      charitableNonCashCents: c(100, 2_000),
    },
    scheduleCNetProfitCents: c(1_000, 15_000),
    scheduleCExpensesCents: c(200, 3_000),
    spouseScheduleCNetProfitCents: c(1_000, 10_000),
    scheduleCBusinesses: [
      {
        id: "biz-1",
        owner: "primary",
        businessName: "Consulting LLC",
        grossReceiptsCents: c(5_000, 30_000),
        returnsAndAllowancesCents: c(100, 1_000),
        costOfGoodsSoldCents: c(200, 2_000),
        otherIncomeCents: c(100, 1_000),
        advertisingCents: c(100, 1_000),
        homeOfficeCents: c(100, 1_000),
      },
    ],
    scheduleEOrdinaryIncomeCents: c(500, 5_000),
    scheduleEProperties: [
      {
        address: "100 Main St",
        rentsReceivedCents: c(5_000, 25_000),
        royaltiesReceivedCents: c(100, 2_000),
        advertisingCents: c(50, 500),
        autoAndTravelCents: c(50, 500),
        cleaningAndMaintenanceCents: c(50, 500),
        commissionsCents: c(50, 500),
        insuranceCents: c(100, 1_000),
        legalAndProfessionalCents: c(50, 500),
        mortgageInterestCents: c(500, 5_000),
        otherInterestCents: c(50, 500),
        repairsCents: c(100, 1_000),
        suppliesCents: c(50, 500),
        taxesCents: c(200, 2_000),
        utilitiesCents: c(100, 1_000),
        depreciationCents: c(500, 4_000),
        otherExpensesCents: c(50, 500),
        managementFeesCents: c(100, 1_000),
      },
    ],
    k1s: [
      { entityName: "Alpha LP", owner: "primary", nonpassiveIncomeCents: c(1_000, 15_000) },
      { entityName: "Spouse LP", owner: "spouse", nonpassiveIncomeCents: c(500, 8_000) },
    ],
  };
}

function oracleRoundCents(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const neg = cents < 0;
  const rounded = Math.floor((Math.abs(cents) + 50) / 100) * 100;
  return neg && rounded !== 0 ? -rounded : rounded;
}

describe("TXF 1099-R undetermined Box 2a, Section 199A disclosure, and full-section reconciliation", () => {
  it("property: emits 1099-R taxable code matching federal oracle across cents/wholeDollar, implicit SIMPLE/Roth IRA, and G/H rollovers", () => {
    runProperty({
      name: "TXF 1099-R taxable amount resolution for undetermined Box 2a and rollovers",
      runs: 100,
      baseSeed: 0x1099_002a,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(["cents", "wholeDollar"] as const);
        const kind = rng.pick(["pension", "ira", "simple", "simple-implicit", "roth-conversion"] as const);
        const isRollover = kind !== "roth-conversion" && rng.bool(0.35);
        const box7 = isRollover
          ? rng.pick(["G", "H"] as const)
          : kind === "simple" || kind === "simple-implicit"
            ? "S"
            : rng.pick(["7", "1", "2", "4"] as const);
        const gross = rng.cents(100, 80_000);
        const rollover = !isRollover && kind !== "roth-conversion" && rng.bool(0.25) ? rng.int(0, gross) : 0;
        const box2a = rng.bool(0.25) ? rng.int(0, gross) : undefined;
        return { taxYear, filingStatus, roundingMode, kind, box7, gross, rollover, box2a };
      },
      check: ({ taxYear, filingStatus, roundingMode, kind, box7, gross, rollover, box2a }) => {
        const iraSepSimple = kind === "ira" || kind === "simple";
        const isRothConversion = kind === "roth-conversion";
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          roundingMode,
          form1099Rs: [
            {
              id: "r-1",
              payer: "Custodian",
              box1GrossDistributionCents: gross,
              ...(box2a !== undefined ? { box2aTaxableAmountCents: box2a } : {}),
              box2bTaxableAmountNotDetermined: box2a === undefined,
              box7DistributionCode: box7,
              iraSepSimple,
              isRothConversion,
              ...(rollover > 0 ? { rolloverCents: rollover } : {}),
            },
          ],
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseWireRecords(txf);

        const isSimple = box7.toUpperCase().startsWith("S");
        const isIra = iraSepSimple || isRothConversion || isSimple;
        const grossCode = isSimple ? 623 : isIra ? 477 : 475;
        const taxableCode = isSimple ? 624 : isIra ? 478 : 476;
        const expectedTaxable = oracle1099RTaxable(gross, box2a, box7, rollover);

        expect(records.filter((r) => r.code === grossCode)).toMatchObject([
          { type: "S", code: grossCode, amounts: [oracleFormatCents(gross)] },
        ]);
        const taxableRecs = records.filter((r) => r.code === taxableCode);
        if (expectedTaxable === 0) {
          expect(taxableRecs).toEqual([]);
        } else {
          expect(taxableRecs).toMatchObject([{ type: "S", code: taxableCode, amounts: [oracleFormatCents(expectedTaxable)] }]);
        }
        expect(result.federal.taxableIraAndPensionCents).toBe(oracleRoundCents(expectedTaxable, roundingMode === "wholeDollar"));
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
      },
    });
  });

  it("property: keeps 1099-DIV/K-1 TXF strictly V042 and surfaces 199A, K-1 QBI, QSS, and primary/spouse Form 8606 notices", () => {
    runProperty({
      name: "TXF Section 199A V042 compliance and manual-entry notices",
      runs: 80,
      baseSeed: 0x199a_0042,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const qualifyingSurvivingSpouse = filingStatus === "mfj" && rng.bool(0.3);
        const primaryOrd = rng.cents(100, 40_000);
        const primary199a = rng.bool(0.6) ? rng.int(1, primaryOrd) : 0;
        const spouseOrd = rng.cents(100, 40_000);
        const spouse199a = rng.bool(0.5) ? rng.int(1, spouseOrd) : 0;
        const primaryK1Reit = rng.bool(0.4) ? rng.cents(100, 5_000) : 0;
        const spouseK1Reit = rng.bool(0.4) ? rng.cents(100, 5_000) : 0;
        const primaryK1Qbi = rng.bool(0.4) ? rng.cents(500, 12_000) : 0;
        const spouseK1Qbi = rng.bool(0.4) ? rng.cents(500, 12_000) : 0;
        const form8606Mode = rng.pick(["none", "primary", "spouse"] as const);
        const iraDist = form8606Mode !== "none" ? rng.cents(1_000, 20_000) : 0;
        return {
          taxYear,
          filingStatus,
          qualifyingSurvivingSpouse,
          primaryOrd,
          primary199a,
          spouseOrd,
          spouse199a,
          primaryK1Reit,
          spouseK1Reit,
          primaryK1Qbi,
          spouseK1Qbi,
          form8606Mode,
          iraDist,
        };
      },
      check: ({
        taxYear,
        filingStatus,
        qualifyingSurvivingSpouse,
        primaryOrd,
        primary199a,
        spouseOrd,
        spouse199a,
        primaryK1Reit,
        spouseK1Reit,
        primaryK1Qbi,
        spouseK1Qbi,
        form8606Mode,
        iraDist,
      }) => {
        const makeK1 = (owner: "primary" | "spouse", reit: number, qbi: number) =>
          reit > 0 || qbi > 0
            ? [
                {
                  id: `sk1-${owner[0]}`,
                  entityName: `${owner} Fund LP`,
                  form: "1065" as const,
                  owner,
                  ordinaryBusinessCents: qbi,
                  ordinaryDividendsCents: reit,
                  qbiReitDividendsCents: reit,
                  qbiIncomeCents: qbi,
                },
              ]
            : [];
        const scheduleK1s = [...makeK1("primary", primaryK1Reit, primaryK1Qbi), ...makeK1("spouse", spouseK1Reit, spouseK1Qbi)];
        const form8606Body = {
          nondeductibleBasisCents: 300_00,
          priorBasisCents: 200_00,
          yearEndTraditionalIraValueCents: 50_000_00,
          traditionalIraDistributionsCents: iraDist,
          rothConversionCents: 0,
        };
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          qualifyingSurvivingSpouse,
          form1099Divs: [
            {
              id: "div-p",
              owner: "primary",
              payer: "REIT Primary",
              box1aOrdinaryDividendsCents: primaryOrd,
              section199aDividendsCents: primary199a,
            },
            {
              id: "div-s",
              owner: "spouse",
              payer: "REIT Spouse",
              box1aOrdinaryDividendsCents: spouseOrd,
              section199aDividendsCents: spouse199a,
            },
          ],
          ...(scheduleK1s.length > 0 ? { scheduleK1s } : {}),
          ...(form8606Mode !== "none"
            ? {
                form1099Rs: [
                  {
                    id: "r-ira",
                    owner: form8606Mode,
                    payer: "IRA Bank",
                    box1GrossDistributionCents: iraDist,
                    box2bTaxableAmountNotDetermined: true,
                    box7DistributionCode: "7",
                    iraSepSimple: true,
                  },
                ],
                ...(form8606Mode === "primary" ? { form8606: form8606Body } : { spouseForm8606: form8606Body }),
              }
            : {}),
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseWireRecords(txf);

        const divRecords = records.filter((r) => r.description.startsWith("REIT"));
        for (const rec of divRecords) {
          expect(VALID_V042_DIV_CODES.has(rec.code)).toBe(true);
        }

        const parsed = parseTxf(txf, { exportVerification: true });
        expect(parsed.warnings).toEqual([]);
        for (const parsedDiv of parsed.form1099Divs) {
          expect(parsedDiv.section199aDividendsCents).toBe(0);
        }

        const includeSpouse = filingStatus === "mfj" && !qualifyingSurvivingSpouse;
        const expectedDiv199aCents = primary199a + (includeSpouse ? spouse199a : 0);
        const expectedK1ReitCents = primaryK1Reit + (includeSpouse ? spouseK1Reit : 0);
        const expectedK1Qbi = primaryK1Qbi > 0 || (includeSpouse && spouseK1Qbi > 0);
        const expected8606Notice = form8606Mode === "primary" || (form8606Mode === "spouse" && includeSpouse);
        const coverage = describeTxfCoverage(input, result);
        const plan = buildFilingPlan(input, result);
        const txfCons = plan.options.find((o) => o.id === "txf")?.cons ?? [];
        const manualSteps = txfManualSteps(input, result, coverage);

        const hasDiv199aNotice = coverage.manualEntryNotices.some(
          (notice) => notice.includes("1099-DIV Box 5") && notice.includes(oracleUsd(expectedDiv199aCents)),
        );
        expect(hasDiv199aNotice).toBe(expectedDiv199aCents > 0);
        expect(txfCons.some((con) => con.includes("1099-DIV Box 5"))).toBe(expectedDiv199aCents > 0);
        expect(manualSteps.some((step) => step.key === "form-1099-div-199a")).toBe(expectedDiv199aCents > 0);

        const hasK1ReitNotice = coverage.manualEntryNotices.some(
          (notice) =>
            notice.includes("Schedule K-1 Section 199A qualified REIT dividends") && notice.includes(oracleUsd(expectedK1ReitCents)),
        );
        expect(hasK1ReitNotice).toBe(expectedK1ReitCents > 0);
        expect(txfCons.some((con) => con.includes("Schedule K-1 Section 199A qualified REIT dividends"))).toBe(expectedK1ReitCents > 0);
        expect(manualSteps.some((step) => step.key === "k1-reit-199a")).toBe(expectedK1ReitCents > 0);
        if (expectedDiv199aCents === 0 && expectedK1ReitCents > 0) {
          expect(coverage.manualEntryNotices.some((notice) => notice.includes("1099-DIV") || notice.includes("Box 5"))).toBe(false);
          expect(manualSteps.some((step) => step.title.includes("1099-DIV") || step.body.includes("Box 5"))).toBe(false);
        }

        const hasK1QbiNotice = coverage.manualEntryNotices.some((notice) => notice.includes("Schedule K-1 Section 199A QBI"));
        expect(hasK1QbiNotice).toBe(expectedK1Qbi);
        expect(manualSteps.some((step) => step.key === "k1-qbi-199a")).toBe(expectedK1Qbi);

        const has8606Notice = coverage.manualEntryNotices.some((notice) => notice.includes("8606"));
        expect(has8606Notice).toBe(expected8606Notice);
        expect(txfCons.some((con) => con.includes("8606"))).toBe(expected8606Notice);
        if (expected8606Notice) {
          expect(coverage.coveredFormStepKeys.includes("form-1099-r")).toBe(false);
          expect(manualSteps.some((step) => step.key === "form-8606")).toBe(true);
        }
      },
    });
  });

  it("directs Schedule K-1-only Section 199A REIT dividends to Schedule K-1 / Form 8995 instead of Form 1099-DIV Box 5", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [
        {
          id: "sk1-reit-only",
          entityName: "REIT Partnership LP",
          form: "1065",
          owner: "primary",
          ordinaryDividendsCents: 50_00,
          qbiReitDividendsCents: 50_00,
        },
      ],
    });
    const result = calculateReturn(input);
    const coverage = describeTxfCoverage(input, result);
    const plan = buildFilingPlan(input, result);
    const txfCons = plan.options.find((o) => o.id === "txf")?.cons ?? [];
    const manualSteps = txfManualSteps(input, result, coverage);

    expect(coverage.manualEntryNotices).toEqual([
      "Schedule K-1 Section 199A qualified REIT dividends ($50.00) are not supported by TXF V042; enter them manually from Schedule K-1 on Form 8995 / 8995-A in desktop tax software.",
    ]);
    expect(txfCons.some((con) => con.includes("Schedule K-1 Section 199A qualified REIT dividends ($50.00)"))).toBe(true);
    expect(txfCons.some((con) => con.includes("1099-DIV") || con.includes("Box 5"))).toBe(false);
    expect(manualSteps.filter((step) => step.key === "k1-reit-199a")).toHaveLength(1);
    expect(manualSteps.find((step) => step.key === "k1-reit-199a")?.body).toContain("$50.00");
    expect(manualSteps.some((step) => step.key === "form-1099-div-199a")).toBe(false);
    expect(manualSteps.some((step) => step.title.includes("1099-DIV") || step.body.includes("Box 5"))).toBe(false);
  });

  it("property: reconcileTxfExport validates all 11 non-investment sections and rejects mutations, drops, unknown codes, and bad summary records", () => {
    const testedCodes = new Set<number>();
    runProperty({
      name: "TXF full-section reconciliation catches 1-cent mutations and dropped records",
      runs: 20,
      baseSeed: 0x5ec7_1000,
      generate: makeAllSectionsReturn,
      check: (draft) => {
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

        const withUnknownCode = `${txf}\r\nTS\r\nN700\r\nL1\r\n$10.00\r\nPUnexpected\r\n^`;
        let unknownCodeErr: ExportReconciliationError | null = null;
        try {
          reconcileTxfExport(input, result, withUnknownCode);
        } catch (err) {
          if (err instanceof ExportReconciliationError) unknownCodeErr = err;
        }
        expect(unknownCodeErr?.issues.some((i) => i.code === "unexpected_txf_code" && i.field === "N700")).toBe(true);

        const withDoubleAmount = `${txf}\r\nTS\r\nN460\r\nL99\r\n$1.00\r\n$2.00\r\nPMalformed\r\n^`;
        let malformedErr: ExportReconciliationError | null = null;
        try {
          reconcileTxfExport(input, result, withDoubleAmount);
        } catch (err) {
          if (err instanceof ExportReconciliationError) malformedErr = err;
        }
        expect(malformedErr?.issues.some((i) => i.code === "invalid_summary_record" && i.field === "N460")).toBe(true);

        const records = parseWireRecords(txf);
        const seenInRun = new Set<number>();
        for (const rec of records) {
          if (rec.type !== "S" || rec.amounts.length !== 1) continue;
          if (seenInRun.has(rec.code)) continue;
          seenInRun.add(rec.code);
          testedCodes.add(rec.code);

          const mutated = mutateFirstRecordAmount(txf, rec.raw, rec.amounts[0]!);
          expect(() => reconcileTxfExport(input, result, mutated), `mutate N${rec.code}`).toThrow(ExportReconciliationError);

          const dropped = dropRecord(txf, rec.raw);
          expect(() => reconcileTxfExport(input, result, dropped), `drop N${rec.code}`).toThrow(ExportReconciliationError);
        }
      },
    });

    const expectedSectionCodes = [
      460, 461, 462, 463, 464, 480, 506, 507, 508, 509, 510, 511, 475, 476, 529, 530, 477, 478, 532, 533, 623, 624, 625, 626, 561, 558, 479,
      260, 606, 555, 556, 557, 559, 560, 674, 563, 266, 611, 483, 612, 636, 273, 275, 276, 535, 283, 280, 485, 293, 295, 296, 302, 303, 325,
      326, 327, 328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 502, 448,
    ];
    for (const code of expectedSectionCodes) {
      expect(testedCodes.has(code), `expected N${code} to be exercised`).toBe(true);
    }
  });
});
