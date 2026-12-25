import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { mapNativeScheduleK1s, scheduleK1Details } from "../../src/pipeline/native-pdf/native-schedule-k1.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { attachRecordLifecycles } from "../../src/pipeline/statement-lifecycle.js";
import {
  CapitalLotSchema,
  Form1098ESchema,
  Form1098Schema,
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  Form1099SaSchema,
  FormSSA1099Schema,
  FormW2GSchema,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { Form1099QSchema } from "../../src/tax/core/schemas-forms.js";
import { ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.js";

function draftOf(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "NC", ...overrides });
}

function batchOf(taxInput: TaxReturnInputDraft, fileKeys?: string[]) {
  return {
    taxInput,
    audit: [],
    recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
    importWarnings: [] as Array<{ filename: string; message: string }>,
    uploadCount: 1,
    totalCostUsd: 0,
    pagesNeedingReview: 0,
    telemetry: [],
    disagreements: [],
    ...(fileKeys ? { fileKeys } : {}),
  };
}

function incomingOf(taxInput: TaxReturnInputDraft, fileKeys?: string[]) {
  return { taxInput, ...(fileKeys ? { fileKeys } : {}) };
}

function emptyStructured() {
  return {
    structured1099Ints: [] as TaxReturnInput["form1099Ints"],
    structured1099Divs: [] as TaxReturnInput["form1099Divs"],
    capitalLots: [] as TaxReturnInput["capitalLots"],
    brokerIdentities: new WeakMap<object, string>(),
    accountIds: new WeakMap<object, string>(),
    pdfIncomeIdentities: new WeakMap(),
    tabularIncomeIdentities: new WeakMap(),
    carryforwardTaxInput: {},
    structuredSources: new WeakMap(),
    warnings: [],
    audit: [],
  };
}

interface KindCase {
  label: string;
  make: (amount: number, corrected: boolean, accountLast4?: string) => Partial<TaxReturnInputDraft>;
  readAmount: (d: TaxReturnInputDraft) => number;
  count: (d: TaxReturnInputDraft) => number;
}

const ALL_SIXTEEN_CASES: KindCase[] = [
  {
    label: "w2s",
    make: (a, c, acct = "1101") => ({
      w2s: [
        W2Schema.parse({
          id: c ? "w2c" : "w2o",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: a,
          box2FedWithheldCents: 0,
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.w2s ?? []).reduce((s, r) => s + r.box1WagesCents, 0),
    count: (d) => d.w2s?.length ?? 0,
  },
  {
    label: "form1099Ints",
    make: (a, c, acct = "1102") => ({
      form1099Ints: [
        Form1099IntSchema.parse({ id: c ? "ic" : "io", payer: "Ally Bank", box1InterestCents: a, corrected: c, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.form1099Ints ?? []).reduce((s, r) => s + r.box1InterestCents, 0),
    count: (d) => d.form1099Ints?.length ?? 0,
  },
  {
    label: "form1099Divs",
    make: (a, c, acct = "1103") => ({
      form1099Divs: [
        Form1099DivSchema.parse({
          id: c ? "dc" : "do",
          payer: "Vanguard",
          box1aOrdinaryDividendsCents: a,
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099Divs ?? []).reduce((s, r) => s + r.box1aOrdinaryDividendsCents, 0),
    count: (d) => d.form1099Divs?.length ?? 0,
  },
  {
    label: "form1099Rs",
    make: (a, c, acct = "1104") => ({
      form1099Rs: [
        Form1099RSchema.parse({
          id: c ? "rc" : "ro",
          payer: "Fidelity",
          box1GrossDistributionCents: a,
          box2aTaxableAmountCents: a,
          box7DistributionCode: "7",
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099Rs ?? []).reduce((s, r) => s + r.box1GrossDistributionCents, 0),
    count: (d) => d.form1099Rs?.length ?? 0,
  },
  {
    label: "form1099Necs",
    make: (a, c, acct = "1105") => ({
      form1099Necs: [
        Form1099NecSchema.parse({
          id: c ? "nc" : "no",
          payer: "Client LLC",
          box1NonemployeeCompensationCents: a,
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099Necs ?? []).reduce((s, r) => s + r.box1NonemployeeCompensationCents, 0),
    count: (d) => d.form1099Necs?.length ?? 0,
  },
  {
    label: "form1099Miscs",
    make: (a, c, acct = "1106") => ({
      form1099Miscs: [
        Form1099MiscSchema.parse({ id: c ? "mc" : "mo", payer: "Publisher Co", box2RoyaltiesCents: a, corrected: c, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.form1099Miscs ?? []).reduce((s, r) => s + (r.box2RoyaltiesCents ?? 0), 0),
    count: (d) => d.form1099Miscs?.length ?? 0,
  },
  {
    label: "capitalLots",
    make: (a, c, acct = "1107") => ({
      capitalLots: [
        CapitalLotSchema.parse({
          id: c ? "lc" : "lo",
          broker: "Schwab",
          description: "10 sh VTI",
          dateAcquired: "2023-01-15",
          dateSold: "2025-05-01",
          proceedsCents: a,
          costBasisCents: 100_000,
          term: "long",
          basisReportedToIrs: true,
          source: "1099-b",
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.capitalLots ?? []).reduce((s, r) => s + r.proceedsCents, 0),
    count: (d) => d.capitalLots?.length ?? 0,
  },
  {
    label: "form1099Gs",
    make: (a, c, acct = "1108") => ({
      form1099Gs: [
        Form1099GSchema.parse({
          id: c ? "gc" : "go",
          payerName: "State Labor",
          box1UnemploymentCents: a,
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099Gs ?? []).reduce((s, r) => s + (r.box1UnemploymentCents ?? 0), 0),
    count: (d) => d.form1099Gs?.length ?? 0,
  },
  {
    label: "form1099Ks",
    make: (a, c, acct = "1109") => ({
      form1099Ks: [
        Form1099KSchema.parse({ id: c ? "kc" : "ko", payerName: "Stripe", box1aGrossAmountCents: a, corrected: c, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.form1099Ks ?? []).reduce((s, r) => s + (r.box1aGrossAmountCents ?? 0), 0),
    count: (d) => d.form1099Ks?.length ?? 0,
  },
  {
    label: "formW2Gs",
    make: (a, c, acct = "1110") => ({
      formW2Gs: [
        FormW2GSchema.parse({ id: c ? "wc" : "wo", payerName: "Casino Inc", box1GrossWinningsCents: a, corrected: c, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.formW2Gs ?? []).reduce((s, r) => s + (r.box1GrossWinningsCents ?? 0), 0),
    count: (d) => d.formW2Gs?.length ?? 0,
  },
  {
    label: "form1098Es",
    make: (a, c, acct = "1111") => ({
      form1098Es: [
        Form1098ESchema.parse({
          id: c ? "ec" : "eo",
          lenderName: "Navient",
          box1StudentLoanInterestCents: a,
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1098Es ?? []).reduce((s, r) => s + (r.box1StudentLoanInterestCents ?? 0), 0),
    count: (d) => d.form1098Es?.length ?? 0,
  },
  {
    label: "form1098s",
    make: (a, c, acct = "1112") => ({
      form1098s: [
        Form1098Schema.parse({
          id: c ? "fc" : "fo",
          lender: "First Mortgage",
          box1MortgageInterestCents: a,
          box2OutstandingPrincipalCents: 40_000_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 200_000,
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1098s ?? []).reduce((s, r) => s + r.box1MortgageInterestCents, 0),
    count: (d) => d.form1098s?.length ?? 0,
  },
  {
    label: "form1099Qs",
    make: (a, c, acct = "1113") => ({
      form1099Qs: [
        Form1099QSchema.parse({
          id: c ? "qc" : "qo",
          payerName: "529 Plan",
          box1GrossDistributionCents: a,
          box2EarningsCents: Math.floor(a / 4),
          box3BasisCents: a - Math.floor(a / 4),
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099Qs ?? []).reduce((s, r) => s + r.box1GrossDistributionCents, 0),
    count: (d) => d.form1099Qs?.length ?? 0,
  },
  {
    label: "form1099SAs",
    make: (a, c, acct = "1114") => ({
      form1099SAs: [
        Form1099SaSchema.parse({
          id: c ? "sc" : "so",
          payerName: "HSA Bank",
          box1GrossDistributionCents: a,
          corrected: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099SAs ?? []).reduce((s, r) => s + r.box1GrossDistributionCents, 0),
    count: (d) => d.form1099SAs?.length ?? 0,
  },
  {
    label: "ssa1099s",
    make: (a, c, acct = "1115") => ({
      ssa1099s: [
        FormSSA1099Schema.parse({ id: c ? "ac" : "ao", recipient: "primary", box5NetBenefitsCents: a, corrected: c, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.ssa1099s ?? []).reduce((s, r) => s + r.box5NetBenefitsCents, 0),
    count: (d) => d.ssa1099s?.length ?? 0,
  },
  {
    label: "scheduleK1s",
    make: (a, c, acct = "1116") => ({
      scheduleK1s: [
        ScheduleK1DetailSchema.parse({
          id: c ? "k1c" : "k1o",
          entityName: "Oak Partners LP",
          form: "1065",
          owner: "primary",
          ein: "12-3456789",
          ordinaryBusinessCents: a,
          corrected: c,
          finalK1: c,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.scheduleK1s ?? []).reduce((s, r) => s + (r.ordinaryBusinessCents ?? 0), 0),
    count: (d) => d.scheduleK1s?.length ?? 0,
  },
];

describe("cross-batch lifecycle reconciliation across all 16 form kinds", () => {
  it.each(ALL_SIXTEEN_CASES)("supersedes original with corrected record in sequential mergeDraftBatch for $label", (spec) => {
    const first = mergeDraftBatch(batchOf(draftOf()), incomingOf(draftOf(spec.make(1_000_000, false)), ["orig.pdf"]));
    expect(spec.count(first.taxInput)).toBe(1);
    expect(spec.readAmount(first.taxInput)).toBe(1_000_000);

    const replayOrig = mergeDraftBatch(
      batchOf(first.taxInput, first.fileKeys),
      incomingOf(draftOf(spec.make(1_000_000, false)), ["orig.pdf"]),
    );
    expect(spec.count(replayOrig.taxInput)).toBe(1);
    expect(spec.readAmount(replayOrig.taxInput)).toBe(1_000_000);
    expect(replayOrig.importWarnings.some((w) => /supersed/i.test(w.message))).toBe(false);

    const second = mergeDraftBatch(
      batchOf(first.taxInput, first.fileKeys),
      incomingOf(draftOf(spec.make(1_150_000, true)), ["corrected.pdf"]),
    );
    expect(spec.count(second.taxInput)).toBe(1);
    expect(spec.readAmount(second.taxInput)).toBe(1_150_000);
    expect(second.importWarnings.some((w) => /supersed/i.test(w.message))).toBe(true);

    const replayCorr = mergeDraftBatch(
      batchOf(second.taxInput, second.fileKeys),
      incomingOf(draftOf(spec.make(1_150_000, true)), ["corrected.pdf"]),
    );
    expect(spec.count(replayCorr.taxInput)).toBe(1);
    expect(spec.readAmount(replayCorr.taxInput)).toBe(1_150_000);
    expect(replayCorr.importWarnings.some((w) => /supersed/i.test(w.message))).toBe(false);
  });

  it("recalculates Schedule A on Form 1098 supersession while preserving user-entered values", () => {
    const orig1098 = Form1098Schema.parse({
      id: "m-1",
      lender: "First Bank",
      box1MortgageInterestCents: 1_000_000,
      box2OutstandingPrincipalCents: 40_000_000,
      box6PointsPaidCents: 150_000,
      box10PropertyTaxesCents: 200_000,
      accountLast4: "4321",
    });
    const batch1 = mergeDraftBatch(
      batchOf(
        draftOf({
          scheduleA: {
            stateAndLocalTaxesCents: 500_000,
            mortgageInterestCents: 50_000,
            charitableCashCents: 300_000,
            charitableNonCashCents: 0,
            medicalExpensesCents: 120_000,
          },
        }),
      ),
      incomingOf(
        draftOf({
          form1098s: [orig1098],
          scheduleA: {
            stateAndLocalTaxesCents: 0,
            realEstateTaxesCents: 200_000,
            mortgageInterestCents: 1_150_000,
            mortgageAverageBalanceCents: 40_000_000,
            charitableCashCents: 0,
            charitableNonCashCents: 0,
            medicalExpensesCents: 0,
          },
        }),
        ["1098-orig.pdf"],
      ),
    );
    expect(batch1.taxInput.scheduleA?.mortgageInterestCents).toBe(1_200_000);
    expect(batch1.taxInput.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);

    const corrected1098 = Form1098Schema.parse({
      id: "m-2",
      lender: "First Bank",
      box1MortgageInterestCents: 1_200_000,
      box2OutstandingPrincipalCents: 40_000_000,
      box6PointsPaidCents: 150_000,
      box10PropertyTaxesCents: 250_000,
      corrected: true,
      accountLast4: "4321",
    });
    const batch2 = mergeDraftBatch(
      batchOf(batch1.taxInput),
      batchOf(
        draftOf({
          form1098s: [corrected1098],
          scheduleA: {
            stateAndLocalTaxesCents: 0,
            realEstateTaxesCents: 250_000,
            mortgageInterestCents: 1_350_000,
            mortgageAverageBalanceCents: 40_000_000,
            charitableCashCents: 0,
            charitableNonCashCents: 0,
            medicalExpensesCents: 0,
          },
        }),
      ),
    );
    expect(batch2.taxInput.form1098s).toHaveLength(1);
    expect(batch2.taxInput.form1098s?.[0]?.corrected).toBe(true);
    expect(batch2.taxInput.scheduleA?.mortgageInterestCents).toBe(1_400_000);
    expect(batch2.taxInput.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
    expect(batch2.taxInput.scheduleA?.realEstateTaxesCents).toBe(250_000);
    expect(batch2.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(500_000);
    expect(batch2.taxInput.scheduleA?.charitableCashCents).toBe(300_000);
    expect(batch2.taxInput.scheduleA?.medicalExpensesCents).toBe(120_000);
    expect(batch2.importWarnings.some((w) => /supersed/i.test(w.message))).toBe(true);

    const sameAmountCorrected = Form1098Schema.parse({ ...orig1098, id: "m-3", corrected: true });
    const sameAmountMerged = mergeDraftBatch(
      batchOf(batch1.taxInput),
      batchOf(
        draftOf({
          form1098s: [sameAmountCorrected],
          scheduleA: {
            stateAndLocalTaxesCents: 0,
            realEstateTaxesCents: 200_000,
            mortgageInterestCents: 1_150_000,
            mortgageAverageBalanceCents: 40_000_000,
            charitableCashCents: 0,
            charitableNonCashCents: 0,
            medicalExpensesCents: 0,
          },
        }),
      ),
    );
    expect(sameAmountMerged.taxInput.form1098s).toHaveLength(1);
    expect(sameAmountMerged.taxInput.scheduleA?.mortgageInterestCents).toBe(1_200_000);
    expect(sameAmountMerged.taxInput.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
  });

  it("preserves corrected and finalK1 flags in scheduleK1Details conversion and warns on ambiguous or unmatched corrections", () => {
    const nativeK1s = mapNativeScheduleK1s(
      normalizePageToCents(
        NativePageExtractionSchema.parse({
          pageKind: "tax_form",
          taxYear: 2025,
          legibility: "clear",
          scheduleK1s: [
            {
              k1Form: "1065",
              payerOrEmployerName: "Oak Partners LP",
              ein: "12-3456789",
              corrected: true,
              k1FinalK1: true,
              k1OrdinaryBusiness: "50,000.00",
            },
          ],
        }),
      ).page,
    );
    const converted = scheduleK1Details(nativeK1s);
    expect(converted.scheduleK1s[0]?.corrected).toBe(true);
    expect(converted.scheduleK1s[0]?.finalK1).toBe(true);

    const twoOriginals = draftOf({
      form1099Divs: [
        Form1099DivSchema.parse({ id: "d1", payer: "Vanguard", box1aOrdinaryDividendsCents: 500_000, accountLast4: "1111" }),
        Form1099DivSchema.parse({ id: "d2", payer: "Vanguard", box1aOrdinaryDividendsCents: 600_000, accountLast4: "2222" }),
      ],
    });
    const ambiguous = mergeDraftBatch(
      batchOf(twoOriginals),
      batchOf(
        draftOf({
          form1099Divs: [Form1099DivSchema.parse({ id: "d3", payer: "Vanguard", box1aOrdinaryDividendsCents: 700_000, corrected: true })],
        }),
      ),
    );
    expect(ambiguous.taxInput.form1099Divs).toHaveLength(3);
    expect(ambiguous.importWarnings.some((w) => /multiple|ambiguous|review/i.test(w.message))).toBe(true);

    const unmatched = mergeDraftBatch(
      batchOf(draftOf()),
      batchOf(
        draftOf({
          form1099Divs: [
            Form1099DivSchema.parse({ id: "d-only", payer: "Fidelity", box1aOrdinaryDividendsCents: 400_000, corrected: true }),
          ],
        }),
      ),
    );
    expect(unmatched.taxInput.form1099Divs).toHaveLength(1);
    expect(unmatched.importWarnings.some((w) => /does not match any original/i.test(w.message))).toBe(true);
  });

  it("lowers auto-seeded Schedule A SALT when a corrected W-2 reduces state withholding", () => {
    const origW2 = W2Schema.parse({
      id: "w2-orig",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 15_000_000,
      box2FedWithheldCents: 2_500_000,
      box17StateWithheldCents: 1_000_000,
      accountLast4: "2025",
    });
    const correctedW2 = W2Schema.parse({ ...origW2, id: "w2-corr", box17StateWithheldCents: 600_000, corrected: true });
    const base = draftOf({
      filingStatus: "single",
      w2s: [origW2],
      scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 1_800_000 },
    });
    const merged = mergeDraftBatch(
      batchOf(base, ["w2-orig.pdf"]),
      incomingOf(draftOf({ filingStatus: "single", w2s: [correctedW2], scheduleA: { stateAndLocalTaxesCents: 600_000 } }), ["w2-corr.pdf"]),
    );
    expect(merged.taxInput.w2s).toHaveLength(1);
    expect(merged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(600_000);
    expect(merged.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);
  });
});

describe("cross-format broker lifecycle reconciliation", () => {
  it("supersedes structured CSV/XLSX/TXF 1099-DIV, 1099-INT, and 1099-B rows when a corrected PDF has changed amounts", async () => {
    const csvDiv = Form1099DivSchema.parse({ id: "csv-div", payer: "Vanguard", box1aOrdinaryDividendsCents: 1_000_000 });
    const pdfDiv = Form1099DivSchema.parse({
      id: "pdf-div",
      payer: "Vanguard",
      box1aOrdinaryDividendsCents: 1_150_000,
      corrected: true,
      accountLast4: "5678",
    });
    const csvInt = Form1099IntSchema.parse({ id: "csv-int", payer: "Vanguard", box1InterestCents: 200_000 });
    const pdfInt = Form1099IntSchema.parse({
      id: "pdf-int",
      payer: "Vanguard",
      box1InterestCents: 240_000,
      corrected: true,
      accountLast4: "5678",
    });
    const csvLot = CapitalLotSchema.parse({
      id: "csv-lot",
      broker: "Vanguard",
      description: "5 sh VTI",
      dateAcquired: "2023-01-10",
      dateSold: "2025-04-01",
      proceedsCents: 120_000,
      costBasisCents: 100_000,
      term: "long",
      basisReportedToIrs: true,
      source: "1099-b",
      accountId: "12345678",
    });
    const pdfLot = CapitalLotSchema.parse({ ...csvLot, id: "pdf-lot", proceedsCents: 135_000, corrected: true, accountLast4: "5678" });

    const structured = emptyStructured();
    structured.structured1099Divs.push(csvDiv);
    structured.structured1099Ints.push(csvInt);
    structured.capitalLots.push(csvLot);
    structured.accountIds.set(csvDiv, "12345678");
    structured.accountIds.set(csvInt, "12345678");
    structured.accountIds.set(csvLot, "12345678");

    const lifecycles = new WeakMap();
    const meta = { lifecycle: "corrected" as const, account: "****5678", uniqueAccount: "****5678", recipient: null, continuation: false };
    attachRecordLifecycles([pdfDiv], lifecycles, meta, "normal", { documentIndex: 2, pageIndex: 0 });
    attachRecordLifecycles([pdfInt], lifecycles, meta, "normal", { documentIndex: 2, pageIndex: 1 });
    attachRecordLifecycles([pdfLot], lifecycles, meta, "normal", { documentIndex: 2, pageIndex: 2 });

    const deduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [pdfInt], form1099Divs: [pdfDiv] });
    const out = await reconcileIngestRecords({ deduped, extractedLots: [pdfLot], structured, lifecycles });
    expect(out.reconciled.supersededCount).toBe(3);
    expect(out.tabularDivs).toHaveLength(0);
    expect(out.tabularInts).toHaveLength(0);
    expect(out.tabularLots).toHaveLength(0);
    expect(out.reconciled.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents)).toEqual([1_150_000]);
    expect(out.reconciled.form1099Ints.map((r) => r.box1InterestCents)).toEqual([240_000]);
    expect(out.reconciled.capitalLots.map((r) => r.proceedsCents)).toEqual([135_000]);
    expect(out.reconciled.warnings.some((w) => /supersed/i.test(w.message))).toBe(true);
  });
});
