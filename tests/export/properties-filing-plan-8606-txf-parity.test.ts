import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { buildFilingPlanSections } from "../../src/export/filing-plan/filing-plan-sections.js";
import { expandExportInput } from "../../src/export/parse-export-input.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { categorizedTxfRecords, exportTxf } from "../../src/export/txf/txf-export.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;

interface WireRecord {
  type: string;
  code: number;
}

function parseWireRecords(txf: string): WireRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const records: WireRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let type = "";
    let code = 0;
    for (const line of trimmed.split("\r\n")) {
      if (line.startsWith("T")) type = line.slice(1);
      else if (line.startsWith("N")) code = Number(line.slice(1));
    }
    records.push({ type, code });
  }
  return records;
}

function makeForm8606Branch(rng: SeededRng, includeConversion: boolean) {
  const priorBasisCents = rng.cents(100, 15_000);
  const nondeductibleContributionCents = rng.cents(0, 7_000);
  const rothConversionCents = includeConversion ? rng.cents(500, 12_000) : 0;
  const yearEndTraditionalIraValueCents = rng.cents(0, 25_000);
  return { priorBasisCents, nondeductibleContributionCents, rothConversionCents, yearEndTraditionalIraValueCents };
}

function makeRandomTxfParityDraft(rng: SeededRng): TaxReturnInputDraft {
  const taxYear = rng.pick(TAX_YEARS);
  const filingStatus = rng.pick(FILING_STATUSES);
  const draft: TaxReturnInputDraft = { taxYear, filingStatus };

  if (rng.bool(0.45)) {
    const owner = rng.pick(["primary", "spouse"] as const);
    draft.w2s = [
      {
        id: "w2-rand",
        owner,
        employer: "Rand Corp",
        box1WagesCents: rng.bool(0.7) ? rng.cents(1_000, 80_000) : 0,
        box2FedWithheldCents: rng.bool(0.5) ? rng.cents(100, 5_000) : 0,
        box19LocalWithheldCents: rng.bool(0.4) ? rng.cents(50, 1_000) : 0,
        box13: { statutoryEmployee: rng.bool(0.25) },
      },
    ];
  }

  if (rng.bool(0.55)) {
    const owner = rng.pick(["primary", "spouse"] as const);
    draft.capitalLots = [
      {
        id: "lot-rand",
        source: "1099-b",
        broker: "Rand Broker",
        owner,
        description: "ACME",
        dateAcquired: `${taxYear - 1}-02-10`,
        dateSold: `${taxYear}-08-15`,
        proceedsCents: rng.cents(500, 25_000),
        costBasisCents: rng.cents(500, 20_000),
        term: rng.pick(["short", "long"] as const),
        covered: rng.bool(0.7),
        isMarkToMarket: rng.bool(0.25),
      },
    ];
  }

  if (rng.bool(0.6)) {
    const owner = rng.pick(["primary", "spouse"] as const);
    const kind = rng.pick(["interest_only", "dividends_only", "ordinary", "mixed"] as const);
    const ordinaryDividendsCents = kind === "dividends_only" || kind === "mixed" ? rng.cents(200, 8_000) : 0;
    const qualifiedDividendsCents = ordinaryDividendsCents > 0 ? rng.int(0, ordinaryDividendsCents) : 0;
    draft.scheduleK1s = [
      {
        id: "k1-rand",
        form: rng.pick(["1065", "1120S"] as const),
        entityName: "Rand Partners LP",
        owner,
        materialParticipation: rng.bool(0.5),
        ordinaryBusinessCents: kind === "ordinary" || kind === "mixed" ? rng.cents(500, 20_000) : 0,
        interestCents: kind === "interest_only" || kind === "mixed" ? rng.cents(200, 8_000) : 0,
        ordinaryDividendsCents,
        qualifiedDividendsCents,
        qbiReitDividendsCents: ordinaryDividendsCents > 0 && rng.bool(0.3) ? rng.int(0, ordinaryDividendsCents) : 0,
      },
    ];
  }

  if (rng.bool(0.3)) {
    draft.form1099Ints = [
      { id: "int-rand", owner: rng.pick(["primary", "spouse"] as const), payer: "Bank", box1InterestCents: rng.cents(100, 3_000) },
    ];
  }

  if (rng.bool(0.3)) {
    draft.form1099Divs = [
      {
        id: "div-rand",
        owner: rng.pick(["primary", "spouse"] as const),
        payer: "Fund",
        box1aOrdinaryDividendsCents: rng.cents(100, 3_000),
        section199aDividendsCents: rng.bool(0.4) ? rng.cents(50, 500) : 0,
      },
    ];
  }

  if (rng.bool(0.25)) {
    draft.form1099Rs = [
      {
        id: "r-rand",
        owner: rng.pick(["primary", "spouse"] as const),
        payer: "Custodian",
        box1GrossDistributionCents: rng.cents(1_000, 15_000),
        box2aTaxableAmountCents: rng.cents(500, 10_000),
        box7DistributionCode: "7",
      },
    ];
    if (rng.bool(0.5)) {
      draft.form8606 = makeForm8606Branch(rng, true);
    }
  }

  if (rng.bool(0.25)) {
    draft.form1098Es = [
      {
        id: "1098e-rand",
        owner: rng.pick(["primary", "spouse"] as const),
        lenderName: "Loan Co",
        box1StudentLoanInterestCents: rng.cents(100, 2_500),
      },
    ];
  }

  return draft;
}

describe("Form 8606 Filing Plan parity and TXF coverage derivation properties", () => {
  it("property: Filing Plan retirement Form 8606 items match Transfer Sheet rows for primary and spouse conversions and Line 14 carryforwards", () => {
    runProperty({
      name: "Form 8606 Filing Plan vs Transfer Sheet parity",
      baseSeed: 20260401,
      runs: 80,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const hasPrimary = rng.bool(0.8);
        const hasSpouse = rng.bool(0.8);
        const primaryConv = rng.bool(0.6);
        const spouseConv = rng.bool(0.6);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
          ...(hasPrimary ? { form8606: makeForm8606Branch(rng, primaryConv) } : {}),
          ...(hasSpouse ? { spouseForm8606: makeForm8606Branch(rng, spouseConv) } : {}),
        };
        return { draft, filingStatus, hasPrimary, hasSpouse, primaryConv, spouseConv };
      },
      check: ({ draft, filingStatus, hasPrimary, hasSpouse, primaryConv, spouseConv }) => {
        const result = calculateReturn(draft);
        const sheet = buildFilingTransferSheet(result);
        const sections = buildFilingPlanSections(draft, result);
        const plan = buildFilingPlan(draft, result);
        const retirement = sections.find((s) => s.id === "retirement");
        const planRetirement = plan.sections.find((s) => s.id === "retirement");

        expect(retirement?.items).toEqual(planRetirement?.items);

        const sheet8606Rows = sheet.filter((row) => row.form === "Form 8606" || row.form === "Form 8606 (Spouse)");
        const plan8606Items = (retirement?.items ?? []).filter((item) => item.label.startsWith("Form 8606"));

        const expectedFromSheet = sheet8606Rows.map((row) => ({
          label: row.line === "18" ? `${row.form} Taxable conversion` : `${row.form} Nondeductible IRA basis carryforward`,
          amountCents: row.amountCents,
        }));

        expect(plan8606Items.map((item) => ({ label: item.label, amountCents: item.amountCents }))).toEqual(expectedFromSheet);

        if (filingStatus === "mfj" && hasSpouse) {
          expect(result.federal.spouseForm8606 === undefined).toBe(false);
          expect(plan8606Items.some((item) => item.label === "Form 8606 (Spouse) Nondeductible IRA basis carryforward")).toBe(true);
          expect(plan8606Items.some((item) => item.label === "Form 8606 (Spouse) Taxable conversion")).toBe(spouseConv);
        }
        if (hasPrimary) {
          expect(plan8606Items.some((item) => item.label === "Form 8606 Nondeductible IRA basis carryforward")).toBe(true);
          expect(plan8606Items.some((item) => item.label === "Form 8606 Taxable conversion")).toBe(primaryConv);
        }
        if (sheet8606Rows.length > 0) {
          expect(retirement?.present).toBe(true);
        }
      },
    });
  });

  it("property: scheduleK1s containing only interest or dividends report hasRecords true and match exportTxf categories", () => {
    runProperty({
      name: "K-1-only interest and dividend TXF coverage parity",
      baseSeed: 20260402,
      runs: 60,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const mode = rng.pick(["interest", "dividends", "both"] as const);
        const interestCents = mode === "interest" || mode === "both" ? rng.cents(100, 10_000) : 0;
        const dividendCents = mode === "dividends" || mode === "both" ? rng.cents(100, 10_000) : 0;
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          scheduleK1s: [
            {
              id: "k1-int-div",
              form: rng.pick(["1065", "1120S"] as const),
              entityName: "Income Fund LP",
              owner: "primary",
              interestCents,
              ordinaryDividendsCents: dividendCents,
            },
          ],
        };
        return { draft, interestCents, dividendCents };
      },
      check: ({ draft, interestCents, dividendCents }) => {
        const result = calculateReturn(draft);
        const parsed = TaxReturnInputSchema.parse(draft);
        const wire = parseWireRecords(exportTxf(parsed, result));
        const coverage = describeTxfCoverage(draft, result);
        const plan = buildFilingPlan(draft, result);
        const txfOption = plan.options.find((opt) => opt.id === "txf");

        expect(wire.length).toBeGreaterThan(0);
        expect(coverage.hasRecords).toBe(true);
        expect(txfOption?.eligible).toBe(true);
        expect(coverage.categories.includes("form_1099_int")).toBe(interestCents > 0);
        expect(coverage.categories.includes("form_1099_div")).toBe(dividendCents > 0);
        expect(wire.some((rec) => rec.code === 287)).toBe(interestCents > 0);
        expect(wire.some((rec) => rec.code === 286)).toBe(dividendCents > 0);
      },
    });
  });

  it("property: MFS return with spouse-only capitalLots reports hasRecords false and excludes form_8949 matching exportTxf", () => {
    runProperty({
      name: "MFS spouse-only capitalLots TXF coverage parity",
      baseSeed: 20260403,
      runs: 50,
      generate: (rng): TaxReturnInputDraft => {
        const taxYear = rng.pick(TAX_YEARS);
        return {
          taxYear,
          filingStatus: "mfs",
          capitalLots: [
            {
              id: "spouse-lot",
              source: "1099-b",
              broker: "Spouse Broker",
              owner: "spouse",
              description: "Spouse Stock",
              dateAcquired: `${taxYear - 1}-03-01`,
              dateSold: `${taxYear}-06-15`,
              proceedsCents: rng.cents(1_000, 30_000),
              costBasisCents: rng.cents(500, 20_000),
              term: rng.pick(["short", "long"] as const),
              covered: rng.bool(0.5),
            },
          ],
        };
      },
      check: (draft) => {
        const result = calculateReturn(draft);
        const parsed = TaxReturnInputSchema.parse(draft);
        const wire = parseWireRecords(exportTxf(parsed, result));
        const coverage = describeTxfCoverage(draft, result);
        const plan = buildFilingPlan(draft, result);
        const txfOption = plan.options.find((opt) => opt.id === "txf");

        expect(wire).toEqual([]);
        expect(coverage.hasRecords).toBe(false);
        expect(coverage.categories).toEqual([]);
        expect(coverage.categories.includes("form_8949")).toBe(false);
        expect(txfOption?.eligible).toBe(false);
      },
    });
  });

  it("property: describeTxfCoverage matches exportTxf wire record presence across randomized MFS, MFJ, K-1, and capital-lot inputs", () => {
    runProperty({
      name: "describeTxfCoverage vs exportTxf wire record parity",
      baseSeed: 20260404,
      runs: 120,
      generate: (rng) => makeRandomTxfParityDraft(rng),
      check: (draft) => {
        const result = calculateReturn(draft);
        const parsed = TaxReturnInputSchema.parse(draft);
        const expanded = expandExportInput(parsed);
        const txf = exportTxf(parsed, result);
        const wire = parseWireRecords(txf);
        const categorized = categorizedTxfRecords(parsed, result);

        const coverage = describeTxfCoverage(draft, result);
        const coverageWithPreParsed = describeTxfCoverage(draft, result, expanded);
        const plan = buildFilingPlan(draft, result);
        const txfOption = plan.options.find((opt) => opt.id === "txf");

        const totalCategorizedRecords = Object.values(categorized.recordsByCategory).reduce((sum, list) => sum + list.length, 0);
        expect(totalCategorizedRecords).toBe(wire.length);
        expect(coverage.hasRecords).toBe(wire.length > 0);
        expect(coverageWithPreParsed).toEqual(coverage);
        expect(txfOption?.eligible).toBe(wire.length > 0);

        for (const [category, records] of Object.entries(categorized.recordsByCategory)) {
          expect(coverage.categories.includes(category as (typeof coverage.categories)[number])).toBe(records.length > 0);
        }
      },
    });
  });

  it("handles partial drafts with invalid items safely without throwing in describeTxfCoverage", () => {
    const partialDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      w2s: [{ id: "bad-w2", owner: "primary" }],
      form1099Ints: [{ id: "ok-int", owner: "primary", payer: "Ally", box1InterestCents: 45_000 }],
      capitalLots: [
        {
          id: "spouse-only",
          owner: "spouse",
          description: "AAPL",
          dateAcquired: "2024-01-10",
          dateSold: "2025-05-10",
          proceedsCents: 500_000,
          costBasisCents: 400_000,
          term: "long",
          covered: true,
        },
      ],
    } as unknown as TaxReturnInputDraft;

    const coverage = describeTxfCoverage(partialDraft);
    expect(coverage.hasRecords).toBe(true);
    expect(coverage.categories).toEqual(["form_1099_int"]);
  });
});
