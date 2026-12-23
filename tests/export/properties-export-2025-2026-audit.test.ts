import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it, type TestContext } from "vitest";
import { checkTransferSheet } from "../../formal/export/check-export-reconciliation.js";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule1AFields, SCHEDULE_1A_FIELDS, scheduleOneATriggered } from "../../src/export/federal/f1040s1a-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { FORM_8962_FIELDS, mapForm8962Fields } from "../../src/export/federal/f8962-fields.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema, W2_STATE_POSTAL_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

type FilingStateCode = Exclude<NonNullable<TaxReturnInputDraft["state"]>, "none">;

const REQUIRED_TEMPLATES = ["f1040.pdf", "f1040s1a.pdf", "f1040s2.pdf", "f1040s3.pdf", "f1040sd.pdf", "f8949.pdf", "f8962.pdf"] as const;

let cachedTemplates: OfficialIrsTemplates | null = null;

function loadTemplatesOrSkip(ctx: TestContext): OfficialIrsTemplates {
  if (cachedTemplates) return cachedTemplates;
  const dir = resolve(process.cwd(), "assets/forms/2025");
  if (!REQUIRED_TEMPLATES.every((name) => existsSync(resolve(dir, name)))) {
    if (process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1") {
      throw new Error("Missing assets/forms/2025/*.pdf; run make fetch-forms");
    }
    ctx.skip("Missing assets/forms/2025/*.pdf; run make fetch-forms");
  }
  cachedTemplates = {
    f1040: readFileSync(resolve(dir, "f1040.pdf")),
    f1040s1a: readFileSync(resolve(dir, "f1040s1a.pdf")),
    f1040s2: readFileSync(resolve(dir, "f1040s2.pdf")),
    f1040s3: readFileSync(resolve(dir, "f1040s3.pdf")),
    f1040sd: readFileSync(resolve(dir, "f1040sd.pdf")),
    f8949: readFileSync(resolve(dir, "f8949.pdf")),
    f8962: readFileSync(resolve(dir, "f8962.pdf")),
  };
  return cachedTemplates;
}

function parseDollars(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[$,\s]/g, "");
  const negative = cleaned.startsWith("(") && cleaned.endsWith(")");
  const body = negative ? cleaned.slice(1, -1) : cleaned;
  return Math.round(Number(body) * 100) * (negative ? -1 : 1);
}

describe("2025-2026 export audit properties", () => {
  it("Property A1: OBBBA Schedule 1-A, Form 1040, and Transfer Sheet agree including primaryAge/spouseAge seniors without obbbDeductions", () => {
    runProperty({
      name: "obbba schedule 1a cross-export",
      runs: 40,
      baseSeed: 0xc001_0001,
      generate: (rng) => {
        const omitObbb = rng.bool(0.35);
        return {
          taxYear: rng.pick([2025, 2026] as const),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          primaryAge: rng.bool(0.5) ? rng.int(65, 85) : rng.int(25, 64),
          spouseAge: rng.bool(0.5) ? rng.int(65, 85) : rng.int(25, 64),
          omitObbb,
          tips: rng.cents(0, 30_000),
          overtime: rng.cents(0, 15_000),
          autoLoan: rng.cents(0, 12_000),
          charity: rng.cents(0, 3_000),
          wages: rng.cents(30_000, 200_000),
        };
      },
      check: (g) => {
        const draft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          roundingMode: g.roundingMode,
          state: "none",
          primaryAge: g.primaryAge,
          spouseAge: g.spouseAge,
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: g.wages, box2FedWithheldCents: 0 }],
          ...(g.omitObbb
            ? {}
            : {
                obbbDeductions: {
                  qualifiedTipsCents: g.tips,
                  qualifiedOvertimeCents: g.overtime,
                  qualifiedAutoLoanInterestCents: g.autoLoan,
                  nonItemizerCharitableCashCents: g.charity,
                },
              }),
        };
        const input = TaxReturnInputSchema.parse(draft);
        const res = calculateReturn(draft);
        const { federal } = res;
        expect(scheduleOneATriggered(input, res)).toBe(
          federal.obbbDeductionsCents > (federal.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0),
        );
        if (federal.obbbDeductionsCents === 0) return;

        const s1a = mapSchedule1AFields(input, res);
        expect(s1a.warnings.some((w) => w.includes("not modeled for this tax year"))).toBe(false);
        const engineObbb = federal.obbbDeductions!;
        expect(parseDollars(s1a.text[SCHEDULE_1A_FIELDS.senior.total])).toBe(engineObbb.seniorDeductionCents);
        const partSum = sumSafeCents([
          engineObbb.tipsDeductionCents,
          engineObbb.overtimeDeductionCents,
          engineObbb.autoLoanInterestDeductionCents,
          engineObbb.seniorDeductionCents,
        ]);
        expect(parseDollars(s1a.text[SCHEDULE_1A_FIELDS.line38Total])).toBe(partSum);

        const f1040 = mapForm1040Fields(draft, res);
        expect(parseDollars(f1040.text[FORM_1040_FIELDS.line13bScheduleOneADeductions])).toBe(federal.obbbDeductionsCents);

        const ts = buildFilingTransferSheet(res);
        const ts1040 = ts.filter((l) => l.form === "Form 1040" && /^(12f|13[ab] \(Sch 1-A\))$/.test(l.line));
        expect(sumSafeCents(ts1040.map((l) => l.amountCents))).toBe(federal.obbbDeductionsCents);
        expect(sumSafeCents(ts.filter((l) => l.form === "Schedule 1-A").map((l) => l.amountCents))).toBe(partSum);
      },
    });
  });

  it("Property A1 (AcroForm PDF): Schedule 1-A fills official 2025 IRS PDFs without unknown fields", { timeout: 15_000 }, async (ctx) => {
    const templates = loadTemplatesOrSkip(ctx);
    let pdfChecks = 0;
    await runAsyncProperty({
      name: "obbba schedule 1a acroform pdf",
      runs: 20,
      baseSeed: 0xc001_0002,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        primaryAge: rng.bool(0.5) ? rng.int(65, 85) : rng.int(25, 64),
        spouseAge: rng.bool(0.5) ? rng.int(65, 85) : rng.int(25, 64),
        omitObbb: rng.bool(0.35),
        tips: rng.cents(0, 30_000),
        overtime: rng.cents(0, 15_000),
        autoLoan: rng.cents(0, 12_000),
        wages: rng.cents(30_000, 200_000),
      }),
      check: async (g) => {
        if (pdfChecks >= 5) return;
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: g.filingStatus,
          roundingMode: g.roundingMode,
          state: "none",
          primaryAge: g.primaryAge,
          spouseAge: g.spouseAge,
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: g.wages, box2FedWithheldCents: 0 }],
          ...(g.omitObbb
            ? {}
            : {
                obbbDeductions: {
                  qualifiedTipsCents: g.tips,
                  qualifiedOvertimeCents: g.overtime,
                  qualifiedAutoLoanInterestCents: g.autoLoan,
                  nonItemizerCharitableCashCents: 0,
                },
              }),
        };
        const res = calculateReturn(draft);
        if (res.federal.obbbDeductionsCents === 0) return;
        pdfChecks += 1;
        const filled = await fillOfficialIrsForms(draft, res, templates);
        expect(filled.attachedForms.includes("f1040s1a")).toBe(true);
        expect(filled.warnings.filter((w) => w.includes("unknown field"))).toEqual([]);
      },
    });
  });

  it("Property A2: Form 8962 PTC and excess APTC repayment reconcile across Form 8962, Schedule 2, Schedule 3, Form 1040, and Transfer Sheet", () => {
    runProperty({
      name: "form 8962 cross-export",
      runs: 30,
      baseSeed: 0xc002_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        familySize: rng.int(1, 5),
        region: rng.pick(["contiguous", "alaska", "hawaii"] as const),
        useMonths: rng.bool(),
        wages: rng.cents(20_000, 120_000),
        enrollment: rng.cents(4_000, 18_000),
        slcsp: rng.cents(4_000, 18_000),
        aptc: rng.cents(1_000, 15_000),
        mfsException: rng.bool(0.3),
      }),
      check: (g) => {
        const draft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          roundingMode: "wholeDollar",
          state: "none",
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: g.wages, box2FedWithheldCents: 0 }],
          form8962: {
            familySize: g.familySize,
            region: g.region,
            mfsDomesticAbuseOrAbandonmentException: g.mfsException,
            ...(g.useMonths
              ? {
                  months: Array.from({ length: 12 }, () => ({
                    enrollmentPremiumsCents: Math.round(g.enrollment / 12),
                    slcspCents: Math.round(g.slcsp / 12),
                    aptcCents: Math.round(g.aptc / 12),
                  })),
                }
              : { annual: { enrollmentPremiumsCents: g.enrollment, slcspCents: g.slcsp, aptcCents: g.aptc } }),
          },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const res = calculateReturn(draft);
        const { federal } = res;
        const credit = federal.form8962!;
        const f8962 = mapForm8962Fields(input, res);
        const f1040 = mapForm1040Fields(draft, res);
        const s2 = mapSchedule2Fields(input, res);
        const s3 = mapSchedule3Fields(input, res);
        const ts = buildFilingTransferSheet(res);

        const f8962Key = (f25: string, n26: number) => (g.taxYear >= 2026 ? `topmostSubform[0].Page1[0].f1_${n26}[0]` : f25);
        expect(parseDollars(f8962.text[f8962Key(FORM_8962_FIELDS.line24, 90)])).toBe(credit.totalPtcCents);
        expect(parseDollars(f8962.text[f8962Key(FORM_8962_FIELDS.line25, 91)])).toBe(credit.totalAptcCents);
        if (credit.excessAptcCents > 0) {
          expect(parseDollars(f8962.text[f8962Key(FORM_8962_FIELDS.line29, 93)])).toBe(federal.excessAptcRepaymentCents);
          if (federal.excessAptcRepaymentCents > 0) {
            expect(parseDollars(s2.text[SCHEDULE_2_FIELDS.line1aExcessAptc])).toBe(federal.excessAptcRepaymentCents);
            expect(parseDollars(f1040.text[FORM_1040_FIELDS.line17Schedule2Part1])).toBe(
              sumSafeCents([federal.amtCents, federal.excessAptcRepaymentCents]),
            );
          }
        } else {
          expect(parseDollars(f8962.text[f8962Key(FORM_8962_FIELDS.line26, 92)])).toBe(federal.netPremiumTaxCreditCents);
          if (federal.netPremiumTaxCreditCents > 0) {
            expect(parseDollars(s3.text[SCHEDULE_3_FIELDS.line9NetPremiumTaxCredit])).toBe(federal.netPremiumTaxCreditCents);
            expect(parseDollars(f1040.text[FORM_1040_FIELDS.line31Schedule3Payments])).toBe(
              sumSafeCents([federal.excessSocialSecurityCreditCents, federal.netPremiumTaxCreditCents]),
            );
          }
        }

        expect(ts.find((l) => l.form === "Form 8962" && l.line === "24")?.amountCents).toBe(credit.totalPtcCents);
        expect(ts.find((l) => l.form === "Form 8962" && l.line === "25")?.amountCents).toBe(credit.totalAptcCents);
      },
    });
  });

  it("Property A2 (AcroForm PDF): Form 8962 fills official 2025 IRS PDFs without unknown fields", { timeout: 15_000 }, async (ctx) => {
    const templates = loadTemplatesOrSkip(ctx);
    let pdfChecks = 0;
    await runAsyncProperty({
      name: "form 8962 acroform pdf",
      runs: 15,
      baseSeed: 0xc002_0002,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        familySize: rng.int(1, 5),
        region: rng.pick(["contiguous", "alaska", "hawaii"] as const),
        wages: rng.cents(20_000, 120_000),
        enrollment: rng.cents(4_000, 18_000),
        slcsp: rng.cents(4_000, 18_000),
        aptc: rng.cents(1_000, 15_000),
      }),
      check: async (g) => {
        if (pdfChecks >= 5) return;
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: g.filingStatus,
          roundingMode: "wholeDollar",
          state: "none",
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: g.wages, box2FedWithheldCents: 0 }],
          form8962: {
            familySize: g.familySize,
            region: g.region,
            annual: { enrollmentPremiumsCents: g.enrollment, slcspCents: g.slcsp, aptcCents: g.aptc },
          },
        };
        const res = calculateReturn(draft);
        pdfChecks += 1;
        const filled = await fillOfficialIrsForms(draft, res, templates);
        expect(filled.attachedForms.includes("f8962")).toBe(true);
        expect(filled.warnings.filter((w) => w.includes("unknown field"))).toEqual([]);
      },
    });
  });

  it("Property A3: Form 1099-DA and capital lots conserve amounts and N-codes across TXF, Form 8949, Schedule D, and Form 1040", () => {
    const FORM_8949_BOX_ORACLE = [
      { box: "A", term: "short", covered: true, reportedOn1099B: true, txfCode: "N321" },
      { box: "B", term: "short", covered: false, reportedOn1099B: true, txfCode: "N711" },
      { box: "C", term: "short", covered: false, reportedOn1099B: false, txfCode: "N712" },
      { box: "D", term: "long", covered: true, reportedOn1099B: true, txfCode: "N323" },
      { box: "E", term: "long", covered: false, reportedOn1099B: true, txfCode: "N713" },
      { box: "F", term: "long", covered: false, reportedOn1099B: false, txfCode: "N714" },
    ] as const;

    for (const source of ["1099-b", "crypto"] as const) {
      const explicitDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        capitalLots: FORM_8949_BOX_ORACLE.map((entry) => ({
          id: `${source}-${entry.box}`,
          source,
          broker: "Exchange",
          description: `${source}-${entry.box}`,
          term: entry.term,
          covered: entry.covered,
          reportedOn1099B: entry.reportedOn1099B,
          dateAcquired: "2024-01-15",
          dateSold: "2025-06-15",
          proceedsCents: 10_000_00,
          costBasisCents: 8_000_00,
        })),
      };
      const explicitInput = TaxReturnInputSchema.parse(explicitDraft);
      const explicitTxf = exportTxf(explicitInput, calculateReturn(explicitDraft));
      const explicitCodes = [...explicitTxf.matchAll(/\r\n(N\d+)\r\n/g)].map((m) => m[1]);
      expect(explicitCodes).toEqual(["N321", "N711", "N712", "N323", "N713", "N714"]);
    }

    runProperty({
      name: "1099-da capital lot export",
      runs: 60,
      baseSeed: 0xc003_0001,
      generate: (rng) => ({
        lotSpecs: Array.from({ length: rng.int(1, 5) }, (_, idx) => {
          const spec = rng.pick(FORM_8949_BOX_ORACLE);
          const omitReported = spec.reportedOn1099B && rng.bool(0.4);
          return {
            expectedTxfCode: spec.txfCode,
            lot: {
              id: `lot-${idx}`,
              source: rng.pick(["1099-b", "crypto"] as const),
              broker: "Exchange",
              description: rng.pick(["BTC", "ETH", "SOL", "ACME"]),
              symbol: rng.pick(["BTC", "ETH", "SOL", undefined]),
              term: spec.term,
              covered: spec.covered,
              ...(omitReported ? {} : { reportedOn1099B: spec.reportedOn1099B }),
              dateAcquired: "2024-01-15",
              dateSold: "2025-06-15",
              proceedsCents: rng.cents(100, 50_000),
              costBasisCents: rng.cents(0, 50_000),
              washSaleDisallowedCents: rng.bool(0.25) ? rng.cents(0, 2_000) : 0,
            },
          };
        }),
      }),
      check: ({ lotSpecs }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          capitalLots: lotSpecs.map((s) => s.lot),
        };
        const input = TaxReturnInputSchema.parse(draft);
        const res = calculateReturn(draft);
        const txf = exportTxf(input, res);
        const parsed = parseTxf(txf);
        expect(parsed.warnings).toEqual([]);
        expect(sumSafeCents(parsed.capitalLots.map((l) => l.proceedsCents))).toBe(
          sumSafeCents(input.capitalLots.map((l) => l.proceedsCents)),
        );
        expect(sumSafeCents(parsed.capitalLots.map((l) => l.costBasisCents))).toBe(
          sumSafeCents(input.capitalLots.map((l) => l.costBasisCents)),
        );

        const codes = [...txf.matchAll(/\r\n(N\d+)\r\n/g)].map((m) => m[1]);
        expect(codes).toEqual(lotSpecs.map((s) => s.expectedTxfCode));

        const f1040 = mapForm1040Fields(draft, res);
        const hasCrypto = input.capitalLots.some((l) => l.source === "crypto");
        expect(f1040.checkboxes[FORM_1040_FIELDS.digitalAssetsYes]).toBe(hasCrypto);
        expect(f1040.checkboxes[FORM_1040_FIELDS.digitalAssetsNo]).toBe(!hasCrypto);

        const sd = mapScheduleDFields(draft, res);
        expect(parseDollars(sd.text[SCHEDULE_D_FIELDS.line7NetShortTerm])).toBe(res.federal.scheduleD.netShortTermGainLossCents);
        expect(parseDollars(sd.text[SCHEDULE_D_FIELDS.line15NetLongTerm])).toBe(res.federal.scheduleD.netLongTermGainLossCents);
        const f8949 = mapForm8949Sheets(draft, res);
        expect(f8949.sheets.length).toBeGreaterThan(0);
      },
    });
  });

  it("Property A4: all 42 states part-year/NR and multi-state packets export cleanly with warnings and no PDF errors", async () => {
    const pairs: Array<[FilingStateCode, FilingStateCode]> = [
      ["CA", "NY"],
      ["NJ", "PA"],
      ["WI", "IL"],
      ["MA", "CT"],
      ["VA", "MD"],
    ];
    for (const [primary, secondary] of pairs) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: primary,
        partYearStates: [
          { state: primary, residency: "part_year", apportionmentRatio: 0.6 },
          { state: secondary, residency: "nonresident", apportionmentRatio: 0.4 },
        ],
        w2s: [
          {
            id: "w1",
            employer: "Co",
            owner: "primary",
            box1WagesCents: 120_000_00,
            box2FedWithheldCents: 18_000_00,
            state: primary,
            box16StateWagesCents: 72_000_00,
            box17StateWithheldCents: 3_000_00,
          },
          {
            id: "w2",
            employer: "Co2",
            owner: "primary",
            box1WagesCents: 0,
            box2FedWithheldCents: 0,
            state: secondary,
            box16StateWagesCents: 48_000_00,
            box17StateWithheldCents: 2_000_00,
          },
        ],
      };
      const res = calculateReturn(draft);
      const ts = buildFilingTransferSheet(res);
      const summary = ts.filter((l) => l.form === "Multi-State Summary");
      expect(summary.some((l) => l.line === primary && l.label.includes("Part-Year 0.6000"))).toBe(true);
      expect(summary.some((l) => l.line === secondary && l.label.includes("Nonresident 0.4000"))).toBe(true);
      const { pdf: pdfBytes } = await generateValidatedFilingPacket(res, { input: draft });
      expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe("%PDF-");
      const doc = await PDFDocument.load(pdfBytes, { parseSpeed: ParseSpeeds.Fastest });
      expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
    }

    let calculatedCount = 0;
    for (const rawCode of W2_STATE_POSTAL_CODES) {
      const code = rawCode as FilingStateCode;
      let res: ReturnType<typeof calculateReturn>;
      try {
        res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: code,
          partYearStates: [{ state: code, residency: "part_year", apportionmentRatio: 0.5 }],
          w2s: [
            {
              id: "w1",
              employer: "Co",
              owner: "primary",
              box1WagesCents: 100_000_00,
              box2FedWithheldCents: 10_000_00,
              state: rawCode,
              box16StateWagesCents: 50_000_00,
              box17StateWithheldCents: 2_000_00,
            },
          ],
        });
      } catch {
        continue;
      }
      if (res.state.status !== "calculated") continue;
      calculatedCount += 1;
      const ts = buildFilingTransferSheet(res);
      expect(ts.some((l) => l.form === res.state.formName)).toBe(true);
    }
    expect(calculatedCount).toBe(42);
  });

  it("Property A5: Transfer sheet reconciles Sch 2 L8, HSA Part III, spouseForm8606, and Line 10 / Sch 1 L18 & L24z in cents and wholeDollar modes", () => {
    for (const roundingMode of ["cents", "wholeDollar"] as const) {
      const r = (id: string, owner: "primary" | "spouse", cents: number, code: string, isRothConversion = false) => ({
        id,
        payer: "Custodian",
        owner,
        iraSepSimple: true,
        isRothConversion,
        box1GrossDistributionCents: cents,
        box2aTaxableAmountCents: cents,
        box4FedWithheldCents: 0,
        box7DistributionCode: code,
      });
      const combinedDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode,
        state: "none",
        w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: 110_000_40, box2FedWithheldCents: 15_000_00 }],
        form1099Ints: [
          { id: "i1", payer: "Bank", box1InterestCents: 1_200_35, box2EarlyWithdrawalPenaltyCents: 245_65, box4FedWithheldCents: 0 },
        ],
        adjustmentsToIncomeCents: 310_55,
        form1099Rs: [r("r1", "primary", 1_000_60, "1"), r("r2", "primary", 4_000_45, "2", true), r("r3", "spouse", 3_000_60, "2", true)],
        form8606: { priorBasisCents: 2_000_40, nondeductibleBasisCents: 3_000_30, yearEndTraditionalIraValueCents: 10_000_00 },
        spouseForm8606: { priorBasisCents: 1_500_25, nondeductibleBasisCents: 2_500_35, yearEndTraditionalIraValueCents: 8_000_00 },
        hsa: {
          coverage: "self",
          eligibleMonths: 12,
          directContributionsCents: 5_000_55,
          lastMonthRuleFailureCents: 1_200_45,
          qhfdFailureCents: 300_30,
        },
      };
      const input = TaxReturnInputSchema.parse(combinedDraft);
      const res = calculateReturn(input);
      const f = res.federal;
      const ts = buildFilingTransferSheet(res);
      const amt = (form: string, line: string) => ts.find((row) => row.form === form && row.line === line)?.amountCents;
      const f1040 = mapForm1040Fields(input, res);
      const s1 = mapSchedule1Fields(input, res);
      const s2 = mapSchedule2Fields(input, res);
      const sd = mapScheduleDFields(input, res);

      const hsaExcise = sumSafeCents([
        f.hsa?.primary.excessContributionExciseCents ?? 0,
        f.hsa?.spouse?.excessContributionExciseCents ?? 0,
      ]);
      const expectedF5329Total = sumSafeCents([f.earlyDistributionPenaltyCents, hsaExcise]);
      expect(f.earlyDistributionPenaltyCents).toBeGreaterThan(0);
      expect(hsaExcise).toBeGreaterThan(0);
      expect(amt("Form 1040", "Sch 2 L8")).toBe(expectedF5329Total);
      expect(amt("Form 5329", "Sch 2 L8")).toBe(expectedF5329Total);
      expect(parseDollars(s2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax])).toBe(expectedF5329Total);

      expect(f.hsa?.part3TotalIncomeCents).toBeGreaterThan(0);
      expect(f.hsa?.part3AdditionalTaxCents).toBeGreaterThan(0);
      expect(amt("Form 8889", "20 (Sch 1 L8f)")).toBe(f.hsa?.part3TotalIncomeCents);
      expect(amt("Form 8889", "21 (Sch 2 L17d)")).toBe(f.hsa?.part3AdditionalTaxCents);
      expect(parseDollars(s1.text[SCHEDULE_1_FIELDS.line8fForm8889])).toBe(
        sumSafeCents([amt("Form 8889", "16 (Sch 1 L8f)") ?? 0, amt("Form 8889", "20 (Sch 1 L8f)") ?? 0]),
      );
      expect(parseDollars(s2.text[SCHEDULE_2_FIELDS.line17cHsaDistributionTax])).toBe(amt("Form 8889", "17b (Sch 2 L17c)") ?? 0);
      expect(parseDollars(s2.text[SCHEDULE_2_FIELDS.line17dHsaEligibilityTax])).toBe(amt("Form 8889", "21 (Sch 2 L17d)") ?? 0);

      expect(amt("Form 8606", "14")).toBe(f.form8606?.remainingBasisCarryforwardCents);
      expect(amt("Form 8606", "18")).toBe(f.form8606?.taxableConversionCents);
      expect(amt("Form 8606 (Spouse)", "14")).toBe(f.spouseForm8606?.remainingBasisCarryforwardCents);
      expect(amt("Form 8606 (Spouse)", "18")).toBe(f.spouseForm8606?.taxableConversionCents);

      expect(amt("Form 1040", "Sch 1 L18")).toBe(f.earlyWithdrawalPenaltyCents);
      expect(amt("Form 1040", "Sch 1 L24z")).toBe(f.otherAdjustmentsCents);
      expect(amt("Form 1040", "10")).toBe(f.adjustmentsCents);
      expect(parseDollars(s1.text[SCHEDULE_1_FIELDS.line18EarlyWithdrawalPenalty])).toBe(f.earlyWithdrawalPenaltyCents);
      expect(parseDollars(s1.text[SCHEDULE_1_FIELDS.line24zOtherAdjustments])).toBe(f.otherAdjustmentsCents);
      expect(parseDollars(f1040.text[FORM_1040_FIELDS.line10Adjustments])).toBe(f.adjustmentsCents);
      expect(sumSafeCents([amt("Form 1040", "9")!, -amt("Form 1040", "10")!])).toBe(amt("Form 1040", "11a"));
      expect(
        checkTransferSheet(res, f1040.text, sd.text, `audit-a5-${roundingMode}`, { schedule1Text: s1.text, schedule2Text: s2.text }),
      ).toBeGreaterThan(25);

      const hsaOnlyRes = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: 60_000_00, box2FedWithheldCents: 0 }],
        hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 5_000_00 },
      });
      const hsaOnlySheet = buildFilingTransferSheet(hsaOnlyRes);
      const hsaOnlyExcise = hsaOnlyRes.federal.hsa!.primary.excessContributionExciseCents;
      expect(hsaOnlyRes.federal.earlyDistributionPenaltyCents).toBe(0);
      expect(hsaOnlyExcise).toBeGreaterThan(0);
      expect(hsaOnlySheet.find((row) => row.form === "Form 1040" && row.line === "Sch 2 L8")?.amountCents).toBe(hsaOnlyExcise);
      for (const [form, line] of [
        ["Form 1040", "Sch 1 L18"],
        ["Form 1040", "Sch 1 L24z"],
        ["Form 8889", "20 (Sch 1 L8f)"],
        ["Form 8889", "21 (Sch 2 L17d)"],
      ]) {
        expect(hsaOnlySheet.find((row) => row.form === form && row.line === line)).toBeUndefined();
      }
      const plainSheet = buildFilingTransferSheet(
        calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state: "none",
          w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: 50_000_00, box2FedWithheldCents: 0 }],
        }),
      );
      expect(plainSheet.find((row) => row.form === "Form 1040" && row.line === "10")).toBeUndefined();
      expect(plainSheet.find((row) => row.form === "Form 1040" && row.line === "Sch 2 L8")).toBeUndefined();
    }
  });
});
