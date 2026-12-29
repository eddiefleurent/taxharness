import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchFilingToolCall } from "../../src/mcp/core/filing-tools.js";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { StateCode } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const W2_BASE = {
  taxYear: 2025,
  filingStatus: "single" as const,
  state: "CA" as const,
  roundingMode: "wholeDollar" as const,
  federalDependentCredits: { primaryTin: "work_ssn" as const, spouseTin: "work_ssn" as const, specialSituations: false, dependents: [] },
  w2s: [
    {
      id: "w1",
      owner: "primary" as const,
      employer: "Acme",
      box1WagesCents: 8_500_000,
      box2FedWithheldCents: 900_000,
      box3SsWagesCents: 8_500_000,
      state: "CA",
      box16StateWagesCents: 8_500_000,
      box17StateWithheldCents: 400_000,
    },
  ],
  form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
};

const PacketSchema = z.object({
  attachedForms: z.array(z.string()),
  handFillPiiFields: z.array(z.string()),
  warnings: z.array(z.string()).optional(),
  mailingAddress: z.object({ state: z.string(), address: z.string(), note: z.string() }),
});

const PlanSchema = z.object({
  expectedTotals: z.object({
    federal: z.object({
      agiCents: z.number(),
      deductionCents: z.number(),
      obbbDeductionsCents: z.number().optional(),
      qbiDeductionCents: z.number().optional(),
      taxableIncomeCents: z.number(),
      totalTaxCents: z.number(),
      refundOrOwedCents: z.number(),
    }),
  }),
  paperPacket: z.object({
    irsMailingAddress: z.object({ state: z.string(), address: z.string(), mailWithoutPaymentEnclosed: z.string(), note: z.string() }),
  }),
});

const ReconcileSchema = z.object({ matched: z.boolean(), likelyCauses: z.array(z.string()) });

const WashSchema = z.object({
  excludesSpouse: z.boolean(),
  chains: z.array(z.unknown()),
  brokerReportedWashSales: z.object({ lotCount: z.number(), totalDisallowedCents: z.number(), note: z.string() }).optional(),
});

const EquitySchema = z.object({
  lots: z.array(z.object({ lotId: z.string(), status: z.string(), reason: z.string().optional(), message: z.string().optional() })),
});

function parseJson(res: { content: ReadonlyArray<{ text?: string }> }): unknown {
  return JSON.parse(res.content[0]?.text ?? "null");
}

function pdfText(pdf: PDFDocument): string {
  return pdf
    .getPages()
    .flatMap((page) => {
      const contents = page.node.lookup(PDFName.of("Contents"));
      const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
      return refs.flatMap((ref) => {
        const stream = ref instanceof PDFRawStream ? ref : pdf.context.lookup(ref);
        if (!(stream instanceof PDFRawStream)) return [];
        const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
        return [...operators.matchAll(/<([\dA-F]+)> Tj/g)].map((m) => Buffer.from(m[1]!, "hex").toString("latin1"));
      });
    })
    .join(" ");
}

async function runPacket(input: unknown) {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-r1-"));
  dirs.push(outputDir);
  const res = await dispatchLocalFilingPacket({ outputDir, input });
  const raw = parseJson(res);
  if (res.isError) throw new Error(JSON.stringify(raw));
  return { outputDir, payload: PacketSchema.parse(raw) };
}

describe("filing packet skips empty Schedule D and Form 8949", () => {
  testWithOfficialForms("omits f1040sd and f8949 when there are no capital lots, distributions, or carryovers", async () => {
    const { outputDir, payload } = await runPacket(W2_BASE);
    expect(payload.attachedForms).not.toContain("f1040sd");
    expect(payload.attachedForms).not.toContain("f8949");
    const warnings = payload.warnings ?? [];
    expect(warnings.some((w) => w.includes("Form 8949: no capital lots"))).toBe(false);
    expect(warnings.some((w) => w.includes("Schedule D"))).toBe(false);
    expect(warnings.some((w) => w.includes("Form 8949"))).toBe(false);
    expect(payload.handFillPiiFields.some((f) => /Schedule D|Form 8949/.test(f))).toBe(false);

    const federal = await PDFDocument.load(readFileSync(join(outputDir, "01-federal-1040-packet.pdf")));
    const fieldNames = federal
      .getForm()
      .getFields()
      .map((field) => field.getName());
    expect(fieldNames.some((name) => name.startsWith("f1040sd."))).toBe(false);
    expect(fieldNames.some((name) => name.startsWith("f8949."))).toBe(false);

    const cover = await PDFDocument.load(readFileSync(join(outputDir, "00-cover-checklist.pdf")));
    const coverText = pdfText(cover);
    expect(coverText).not.toContain("Schedule D");
    expect(coverText).not.toContain("Form 8949");
  });

  testWithOfficialForms("attaches f1040sd (without f8949) for 1099-DIV Box 2a capital gain distributions", async () => {
    const { payload } = await runPacket({
      ...W2_BASE,
      form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 100_000, box2aCapitalGainDistCents: 50_000 }],
    });
    expect(payload.attachedForms).toContain("f1040sd");
    expect(payload.attachedForms).not.toContain("f8949");
  });

  testWithOfficialForms("attaches both f1040sd and f8949 when a capital lot is present", async () => {
    const { payload } = await runPacket({
      ...W2_BASE,
      capitalLots: [
        { id: "l1", source: "1099-b", broker: "Broker", description: "ACME", term: "long", proceedsCents: 100_000, costBasisCents: 80_000 },
      ],
    });
    expect(payload.attachedForms).toContain("f1040sd");
    expect(payload.attachedForms).toContain("f8949");
  });
});

describe("IRS mailing address derives year-end state from partYearStates", () => {
  const STATE_CENTERS: ReadonlyArray<[StateCode, string]> = [
    ["CA", "Ogden, UT"],
    ["NC", "Austin, TX"],
    ["NY", "Kansas City, MO"],
    ["AZ", "Austin, TX"],
  ];

  it("picks the full_year or part_year entry with the latest endDate regardless of order", () => {
    runProperty({
      name: "partYearStates mailing state",
      runs: 24,
      baseSeed: 0x51a7_e001,
      generate: (rng) => {
        const firstIdx = rng.int(0, STATE_CENTERS.length - 1);
        const secondIdx = (firstIdx + rng.int(1, STATE_CENTERS.length - 1)) % STATE_CENTERS.length;
        const [earlyState] = STATE_CENTERS[firstIdx]!;
        const [lateState, lateCenter] = STATE_CENTERS[secondIdx]!;
        const entries = [
          {
            state: earlyState,
            residency: "part_year" as const,
            apportionmentRatio: 0.5,
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            stateSourceIncomeCents: 4_250_000,
          },
          {
            state: lateState,
            residency: "part_year" as const,
            apportionmentRatio: 0.5,
            startDate: "2025-07-01",
            endDate: "2025-12-31",
            stateSourceIncomeCents: 4_250_000,
          },
        ];
        return { lateState, lateCenter, ordered: rng.bool() ? entries : [entries[1]!, entries[0]!] };
      },
      check: ({ lateState, lateCenter, ordered }) => {
        const res = dispatchFilingToolCall("taxharness_filing_plan", { input: { ...W2_BASE, state: "none", partYearStates: ordered } });
        if (!res || res.isError) throw new Error("expected plan result");
        const addr = PlanSchema.parse(parseJson(res)).paperPacket.irsMailingAddress;
        expect(addr.state).toBe(lateState);
        expect(addr.mailWithoutPaymentEnclosed).toContain(lateCenter);
        expect(addr.note).not.toContain("State of residence is not set");
      },
    });
  });

  it("falls back to the last resident entry without endDate and ignores nonresident-only entries", () => {
    const fallbackRes = dispatchFilingToolCall("taxharness_filing_plan", {
      input: {
        ...W2_BASE,
        state: "none",
        partYearStates: [
          { state: "CA", residency: "part_year", apportionmentRatio: 0.5, stateSourceIncomeCents: 4_000_000 },
          { state: "NY", residency: "part_year", apportionmentRatio: 0.5, stateSourceIncomeCents: 4_500_000 },
          { state: "NC", residency: "nonresident", apportionmentRatio: 0.1, stateSourceIncomeCents: 500_000 },
        ],
      },
    });
    if (!fallbackRes || fallbackRes.isError) throw new Error("expected plan result");
    expect(PlanSchema.parse(parseJson(fallbackRes)).paperPacket.irsMailingAddress.state).toBe("NY");

    const nonresRes = dispatchFilingToolCall("taxharness_filing_plan", {
      input: {
        ...W2_BASE,
        state: "none",
        partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.5, stateSourceIncomeCents: 4_000_000 }],
      },
    });
    if (!nonresRes || nonresRes.isError) throw new Error("expected plan result");
    expect(PlanSchema.parse(parseJson(nonresRes)).paperPacket.irsMailingAddress.state).toBe("none");

    const fullYearWinsRes = dispatchFilingToolCall("taxharness_filing_plan", {
      input: {
        ...W2_BASE,
        state: "none",
        partYearStates: [
          { state: "CA", residency: "full_year", apportionmentRatio: 1, stateSourceIncomeCents: 8_500_000 },
          {
            state: "NY",
            residency: "part_year",
            apportionmentRatio: 0.2,
            startDate: "2025-01-01",
            endDate: "2025-03-31",
            stateSourceIncomeCents: 1_500_000,
          },
        ],
      },
    });
    if (!fullYearWinsRes || fullYearWinsRes.isError) throw new Error("expected plan result");
    const fullYearAddr = PlanSchema.parse(parseJson(fullYearWinsRes)).paperPacket.irsMailingAddress;
    expect(fullYearAddr.state).toBe("CA");
    expect(fullYearAddr.mailWithoutPaymentEnclosed).toContain("Ogden, UT");
  });

  testWithOfficialForms("propagates derived partYearStates residence state into filing packet mailingAddress", async () => {
    const { payload } = await runPacket({
      ...W2_BASE,
      state: "none",
      partYearStates: [
        {
          state: "CA",
          residency: "part_year",
          apportionmentRatio: 0.5,
          startDate: "2025-01-01",
          endDate: "2025-05-31",
          stateSourceIncomeCents: 4_250_000,
        },
        {
          state: "NY",
          residency: "part_year",
          apportionmentRatio: 0.5,
          startDate: "2025-06-01",
          endDate: "2025-12-31",
          stateSourceIncomeCents: 4_250_000,
        },
      ],
    });
    expect(payload.mailingAddress.state).toBe("NY");
    expect(payload.mailingAddress.address).toContain("Kansas City, MO");
    expect(payload.mailingAddress.note).not.toContain("State of residence is not set");
  });
});

describe("filing plan totals and reconcile_external implied deduction causes", () => {
  const SENIOR_QBI_INPUT = {
    taxYear: 2025 as const,
    filingStatus: "single" as const,
    state: "none" as const,
    primaryAge: 70,
    w2s: [],
    ssa1099s: [{ box5NetBenefitsCents: 2_000_000 }],
    form1099Necs: [{ id: "nec1", owner: "primary" as const, payer: "Client", box1NonemployeeCompensationCents: 4_000_000 }],
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
  };

  it("includes obbbDeductionsCents and qbiDeductionCents when > 0 in full and compact filing plan", () => {
    const calc = calculateReturn(SENIOR_QBI_INPUT).federal;
    expect(calc.obbbDeductionsCents).toBeGreaterThan(0);
    expect(calc.qbiDeductionCents).toBeGreaterThan(0);

    for (const compact of [false, true]) {
      const res = dispatchFilingToolCall("taxharness_filing_plan", { input: SENIOR_QBI_INPUT, compact });
      if (!res || res.isError) throw new Error("expected plan result");
      const fed = PlanSchema.parse(parseJson(res)).expectedTotals.federal;
      expect(fed.obbbDeductionsCents).toBe(calc.obbbDeductionsCents);
      expect(fed.qbiDeductionCents).toBe(calc.qbiDeductionCents);
      expect(sumSafeCents([fed.agiCents, -fed.deductionCents, -(fed.obbbDeductionsCents ?? 0), -(fed.qbiDeductionCents ?? 0)])).toBe(
        fed.taxableIncomeCents,
      );
    }

    const baseRes = dispatchFilingToolCall("taxharness_filing_plan", { input: W2_BASE });
    if (!baseRes || baseRes.isError) throw new Error("expected plan result");
    const baseFed = PlanSchema.parse(parseJson(baseRes)).expectedTotals.federal;
    expect(Object.hasOwn(baseFed, "obbbDeductionsCents")).toBe(false);
    expect(Object.hasOwn(baseFed, "qbiDeductionCents")).toBe(false);
  });

  it("flags implied deduction divergence in likelyCauses naming OBBB, Senior 65+, QBI, and standard deduction", () => {
    const calc = calculateReturn(SENIOR_QBI_INPUT).federal;
    const omittedTaxable = sumSafeCents([calc.taxableIncomeCents, calc.obbbDeductionsCents, calc.qbiDeductionCents]);
    const res = dispatchFilingToolCall("taxharness_reconcile_external", {
      input: SENIOR_QBI_INPUT,
      toleranceCents: 0,
      external: {
        federal: {
          agiCents: calc.agiCents,
          taxableIncomeCents: omittedTaxable,
          totalTaxCents: calc.totalTaxCents,
          refundOrOwedCents: sumSafeCents([calc.totalPaymentsCents, -calc.totalTaxCents]),
        },
      },
    });
    if (!res || res.isError) throw new Error("expected reconcile result");
    const out = ReconcileSchema.parse(parseJson(res));
    expect(out.matched).toBe(false);
    const causes = out.likelyCauses.join(" ");
    expect(causes).toContain("obbbDeductionsCents");
    expect(causes).toContain("Schedule 1-A");
    expect(causes).toContain("Senior 65+");
    expect(causes).toContain("qbiDeductionCents");
    expect(causes).toContain("Form 8995");
    expect(causes).toContain("deductionCents");
  });

  it("emits implied deduction cause iff |impliedGap| > toleranceCents", () => {
    const calc = calculateReturn(SENIOR_QBI_INPUT).federal;
    runProperty({
      name: "implied deduction cause tolerance boundary",
      runs: 20,
      baseSeed: 0xded0_0001,
      generate: (rng) => ({ tol: rng.int(0, 100), gap: rng.int(-250, 250) }),
      check: ({ tol, gap }) => {
        const res = dispatchFilingToolCall("taxharness_reconcile_external", {
          input: SENIOR_QBI_INPUT,
          toleranceCents: tol,
          external: {
            federal: {
              agiCents: calc.agiCents,
              taxableIncomeCents: sumSafeCents([calc.taxableIncomeCents, gap]),
              totalTaxCents: calc.totalTaxCents,
              refundOrOwedCents: sumSafeCents([calc.totalPaymentsCents, -calc.totalTaxCents]),
            },
          },
        });
        if (!res || res.isError) throw new Error("expected reconcile result");
        const out = ReconcileSchema.parse(parseJson(res));
        const hasDeductionCause = out.likelyCauses.some((cause) => cause.includes("Implied total deductions"));
        expect(hasDeductionCause).toBe(Math.abs(gap) > tol);
      },
    });
  });

  it("skips implied deduction cause when taxable income is zero on both sides despite an AGI gap", () => {
    const lowIncomeInput = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      state: "none" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 500_000, box2FedWithheldCents: 0 }],
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    };
    const calc = calculateReturn(lowIncomeInput).federal;
    expect(calc.taxableIncomeCents).toBe(0);
    const res = dispatchFilingToolCall("taxharness_reconcile_external", {
      input: lowIncomeInput,
      toleranceCents: 0,
      external: {
        federal: { agiCents: sumSafeCents([calc.agiCents, 100_000]), taxableIncomeCents: 0, totalTaxCents: 0, refundOrOwedCents: 0 },
      },
    });
    if (!res || res.isError) throw new Error("expected reconcile result");
    const out = ReconcileSchema.parse(parseJson(res));
    expect(out.matched).toBe(false);
    expect(out.likelyCauses.some((cause) => cause.includes("Implied total deductions"))).toBe(false);
  });
});

describe("investor tool clarity for broker wash sales and missing equity lot quantity", () => {
  it("reports brokerReportedWashSales summary even when chains is empty and respects MFS spouse exclusion", () => {
    runProperty({
      name: "broker reported wash sales summary",
      runs: 20,
      baseSeed: 0xba5e_0009,
      generate: (rng) => {
        const count = rng.int(1, 4);
        const amounts = Array.from({ length: count }, () => rng.int(1, 50) * 100);
        const spouseAmount = rng.int(1, 20) * 100;
        return { count, amounts, spouseAmount };
      },
      check: ({ count, amounts, spouseAmount }) => {
        const lots = [
          ...amounts.map((washSaleDisallowedCents, idx) => ({
            id: `w-${idx}`,
            owner: "primary" as const,
            source: "1099-b" as const,
            broker: "Broker",
            description: `SYM${idx}`,
            symbol: `SYM${idx}`,
            term: "short" as const,
            dateAcquired: "2025-01-10",
            dateSold: "2025-02-10",
            proceedsCents: 100_000,
            costBasisCents: 100_000 + washSaleDisallowedCents,
            washSaleDisallowedCents,
            adjustmentCode: "W",
          })),
          {
            id: "w-spouse",
            owner: "spouse" as const,
            source: "1099-b" as const,
            broker: "Broker",
            description: "SPOUSESYM",
            symbol: "SPOUSESYM",
            term: "short" as const,
            dateAcquired: "2025-01-10",
            dateSold: "2025-02-10",
            proceedsCents: 100_000,
            costBasisCents: 100_000 + spouseAmount,
            washSaleDisallowedCents: spouseAmount,
            adjustmentCode: "W",
          },
        ];
        const mfsOut = WashSchema.parse(
          parseJson(
            dispatchInvestorTool("taxharness_inspect_wash_sales", { input: { ...W2_BASE, filingStatus: "mfs", capitalLots: lots } }),
          ),
        );
        expect(mfsOut.excludesSpouse).toBe(true);
        expect(mfsOut.chains).toEqual([]);
        expect(mfsOut.brokerReportedWashSales).toEqual({
          lotCount: count,
          totalDisallowedCents: sumSafeCents(amounts),
          note: expect.stringContaining("Schedule D / Form 8949"),
        });

        const mfjOut = WashSchema.parse(
          parseJson(
            dispatchInvestorTool("taxharness_inspect_wash_sales", { input: { ...W2_BASE, filingStatus: "mfj", capitalLots: lots } }),
          ),
        );
        expect(mfjOut.brokerReportedWashSales?.lotCount).toBe(count + 1);
        expect(mfjOut.brokerReportedWashSales?.totalDisallowedCents).toBe(sumSafeCents([...amounts, spouseAmount]));
      },
    });

    const cleanOut = WashSchema.parse(parseJson(dispatchInvestorTool("taxharness_inspect_wash_sales", { input: W2_BASE })));
    expect(Object.hasOwn(cleanOut, "brokerReportedWashSales")).toBe(false);
  });

  it("adds an actionable message when an equity comp lot is missing quantity while fact has quantity", () => {
    const out = EquitySchema.parse(
      parseJson(
        dispatchInvestorTool("taxharness_reconcile_equity_comp", {
          input: {
            ...W2_BASE,
            capitalLots: [
              {
                id: "rsu-lot-42",
                source: "1099-b",
                broker: "Broker",
                description: "ACME RSU",
                term: "short",
                dateAcquired: "2025-01-15",
                dateSold: "2025-03-01",
                proceedsCents: 2_000_000,
                costBasisCents: 0,
              },
            ],
            equityCompFacts: [
              {
                id: "fact-42",
                lotId: "rsu-lot-42",
                plan: "rsu",
                quantity: 100,
                acquiredDate: "2025-01-15",
                actualCostCents: 0,
                acquisitionFmvCents: 1_800_000,
              },
            ],
          },
        }),
      ),
    );
    expect(out.lots).toHaveLength(1);
    expect(out.lots[0]).toMatchObject({
      lotId: "rsu-lot-42",
      status: "skipped",
      reason: "missing_quantity",
      message: "Lot rsu-lot-42 is missing quantity; set capitalLots[].quantity to match equityCompFacts[].quantity",
    });
  });
});
