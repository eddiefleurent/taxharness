import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { buildFilingPlan, describeTxfCoverage, exportTxf } from "../../src/export/index.js";
import { unitSanityHints } from "../../src/mcp/core/input-diagnostics.js";
import { EXTRACTION_RECORDS_GUIDE_URI, readMcpResource } from "../../src/mcp/core/resources.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dedupeExtractedRecords, form1099MiscDedupKey } from "../../src/pipeline/dedupe.js";
import { collectNativePageWarnings } from "../../src/pipeline/native-pdf/native-page-warnings.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { Form1099MiscSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance, filingReadiness } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const OASDI_WAGE_BASE_CENTS: Record<2024 | 2025 | 2026, number> = { 2024: 16_860_000, 2025: 17_610_000, 2026: 18_450_000 };

function halfUpRatioCents(cents: number, num: bigint, den: bigint): number {
  const raw = BigInt(cents) * num;
  return Number((2n * raw + den) / (2n * den));
}

function oracleSeTax(profitCents: number, taxYear: 2024 | 2025 | 2026): { seNetCents: number; seTaxCents: number; halfSeCents: number } {
  const rawNet = profitCents > 0 ? halfUpRatioCents(profitCents, 9235n, 10000n) : 0;
  if (rawNet < 400_00) return { seNetCents: 0, seTaxCents: 0, halfSeCents: 0 };
  const oasdiBase = Math.min(rawNet, OASDI_WAGE_BASE_CENTS[taxYear]);
  const seTaxCents = halfUpRatioCents(oasdiBase, 124n, 1000n) + halfUpRatioCents(rawNet, 29n, 1000n);
  return { seNetCents: rawNet, seTaxCents, halfSeCents: halfUpRatioCents(seTaxCents, 1n, 2n) };
}

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const calc = (extra: Record<string, unknown>) => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    roundingMode: "cents",
    state: "none",
    filingStatus: "single",
    ...extra,
  } as TaxReturnInputDraft);
  return { input, result: calculateReturn(input) };
};

describe("Form 1099-MISC Box 5 (fishing boat proceeds)", () => {
  it("flows to Schedule C, Schedule SE, federal AGI, and state income matching 1099-NEC Box 1", () => {
    runProperty({
      name: "1099-MISC box 5 fishing boat proceeds matches independent SE oracle and 1099-NEC",
      runs: 60,
      baseSeed: 0x1099_0005,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        box5Cents: rng.cents(500, 220_000),
        fedWithheldCents: rng.cents(0, 10_000),
        state: rng.pick(["NC", "PA", "NJ", "WI", "AR", "MO", "GA", "MD"] as const),
      }),
      check: ({ taxYear, box5Cents, fedWithheldCents, state }) => {
        const miscRun = calc({
          taxYear,
          state,
          form1099Miscs: [
            {
              id: "misc-5",
              payer: "Harbor Fishing LLC",
              box5FishingBoatProceedsCents: box5Cents,
              box4FedWithheldCents: fedWithheldCents,
              subjectToSeTax: false,
            },
          ],
        });
        const necRun = calc({
          taxYear,
          state,
          form1099Necs: [
            {
              id: "nec-1",
              payer: "Harbor Fishing LLC",
              box1NonemployeeCompensationCents: box5Cents,
              box4FedWithheldCents: fedWithheldCents,
            },
          ],
        });
        const oracle = oracleSeTax(box5Cents, taxYear);
        expect(miscRun.result.federal.scheduleCNetProfitCents).toBe(box5Cents);
        expect(miscRun.result.federal.seNetEarningsCents).toBe(oracle.seNetCents);
        expect(miscRun.result.federal.seTaxCents).toBe(oracle.seTaxCents);
        expect(miscRun.result.federal.deductibleHalfSeTaxCents).toBe(oracle.halfSeCents);
        expect(miscRun.result.federal.otherIncomeCents).toBe(0);
        expect(miscRun.result.federal.agiCents).toBe(necRun.result.federal.agiCents);
        expect(miscRun.result.federal.totalTaxCents).toBe(necRun.result.federal.totalTaxCents);
        expect(miscRun.result.state?.taxableIncomeCents).toBe(necRun.result.state?.taxableIncomeCents);
        expect(miscRun.result.state?.totalTaxCents).toBe(necRun.result.state?.totalTaxCents);
        expect(miscRun.result.invariants).toEqual([]);
      },
    });
  });

  it("routes Box 1 rent to Schedule E and Box 5 fishing proceeds to Schedule C on the same slip", () => {
    runProperty({
      name: "1099-MISC mixed box 1 and box 5 conservation",
      runs: 40,
      baseSeed: 0x1099_0501,
      generate: (rng) => ({ rentCents: rng.cents(100, 30_000), box5Cents: rng.cents(500, 60_000) }),
      check: ({ rentCents, box5Cents }) => {
        const { result } = calc({
          form1099Miscs: [
            {
              id: "misc-mixed",
              payer: "Marine Coop",
              box1RentsCents: rentCents,
              box5FishingBoatProceedsCents: box5Cents,
              subjectToSeTax: false,
            },
          ],
        });
        const oracle = oracleSeTax(box5Cents, 2025);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(rentCents);
        expect(result.federal.scheduleCNetProfitCents).toBe(box5Cents);
        expect(result.federal.seTaxCents).toBe(oracle.seTaxCents);
        expect(result.federal.totalIncomeCents).toBe(rentCents + box5Cents);
      },
    });
  });
});

describe("Form 1099-MISC Box 6 (medical and health care payments)", () => {
  it("defaults to Schedule C/SE with a confirmable review warning when box6SubjectToSeTax is omitted", () => {
    runProperty({
      name: "1099-MISC box 6 omitted SE flag defaults to Schedule C/SE and warns",
      runs: 50,
      baseSeed: 0x1099_0006,
      generate: (rng) => ({ box6Cents: rng.cents(500, 150_000) }),
      check: ({ box6Cents }) => {
        const omitted = calc({
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          fedEstimatedPaymentsCents: box6Cents,
          form1099Miscs: [{ id: "m6", payer: "Health Plan", box6MedicalHealthCarePaymentsCents: box6Cents }],
        });
        const confirmed = calc({
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          fedEstimatedPaymentsCents: box6Cents,
          form1099Miscs: [{ id: "m6", payer: "Health Plan", box6MedicalHealthCarePaymentsCents: box6Cents, box6SubjectToSeTax: true }],
        });
        expect(omitted.result.federal.scheduleCNetProfitCents).toBe(confirmed.result.federal.scheduleCNetProfitCents);
        expect(omitted.result.federal.seTaxCents).toBe(confirmed.result.federal.seTaxCents);
        expect(omitted.result.warnings.map((w) => w.code)).toContain("FORM_1099_MISC_BOX6_SE_TAX_REVIEW");
        expect(omitted.result.invariants).toEqual([]);
        const omittedReadiness = filingReadiness(omitted.input, omitted.result);
        const confirmedReadiness = filingReadiness(confirmed.input, confirmed.result);
        expect(omittedReadiness.status).toBe("draft");
        expect(omittedReadiness.reasons.map((r) => r.code)).toContain("FORM_1099_MISC_BOX6_SE_TAX_REVIEW");
        expect(confirmed.result.warnings.map((w) => w.code)).not.toContain("FORM_1099_MISC_BOX6_SE_TAX_REVIEW");
        expect(confirmedReadiness.reasons.map((r) => r.code)).not.toContain("FORM_1099_MISC_BOX6_SE_TAX_REVIEW");
        if (box6Cents >= 2_500_000) expect(confirmedReadiness.status).toBe("ready");
      },
    });
  });

  it("reports Box 6 on Schedule 1 line 8z without SE tax or NIIT when box6SubjectToSeTax is false", () => {
    runProperty({
      name: "1099-MISC box 6 non-SE routes to Schedule 1 other income without SE tax or NIIT",
      runs: 50,
      baseSeed: 0x1099_0600,
      generate: (rng) => ({ box6Cents: rng.cents(500, 80_000), state: rng.pick(["NC", "PA", "NJ", "AR", "MO", "GA", "MD"] as const) }),
      check: ({ box6Cents, state }) => {
        const base = {
          state,
          w2s: [{ id: "w1", owner: "primary", employer: "Clinic", box1WagesCents: 25_000_000, box2FedWithheldCents: 5_000_000 }],
        };
        const box6NonSe = calc({
          ...base,
          form1099Miscs: [{ id: "m6", payer: "Insurer", box6MedicalHealthCarePaymentsCents: box6Cents, box6SubjectToSeTax: false }],
        });
        const box3NonSe = calc({
          ...base,
          form1099Miscs: [{ id: "m3", payer: "Insurer", box3OtherIncomeCents: box6Cents, subjectToSeTax: false }],
        });
        expect(box6NonSe.result.federal.scheduleCNetProfitCents).toBe(0);
        expect(box6NonSe.result.federal.seTaxCents).toBe(0);
        expect(box6NonSe.result.federal.niitCents).toBe(0);
        expect(box6NonSe.result.federal.otherIncomeCents).toBe(box6Cents);
        expect(box6NonSe.result.federal.totalTaxCents).toBe(box3NonSe.result.federal.totalTaxCents);
        expect(box6NonSe.result.state?.totalTaxCents).toBe(box3NonSe.result.state?.totalTaxCents);
        expect(box6NonSe.result.warnings.map((w) => w.code)).not.toContain("FORM_1099_MISC_BOX6_SE_TAX_REVIEW");
      },
    });
  });
});

describe("Form 1099-MISC Schedule C overlap and double-count guard", () => {
  it("warns without invariant when Box 5/6 and scheduleCBusinesses receipts coexist, and stays silent for expenses-only business", () => {
    runProperty({
      name: "1099-MISC box 5/6 overlap with scheduleCBusinesses receipts warns; expenses-only nets cleanly",
      runs: 40,
      baseSeed: 0x1099_0506,
      generate: (rng) => ({ amount: rng.cents(2_000, 100_000), expenses: rng.cents(100, 1_500), useBox6: rng.bool() }),
      check: ({ amount, expenses, useBox6 }) => {
        const misc = useBox6
          ? { id: "m", payer: "Insurer", box6MedicalHealthCarePaymentsCents: amount, box6SubjectToSeTax: true }
          : { id: "m", payer: "Boat", box5FishingBoatProceedsCents: amount };
        const overlap = calc({
          form1099Miscs: [misc],
          scheduleCBusinesses: [{ owner: "primary", businessName: "Practice", grossReceiptsCents: amount, suppliesCents: expenses }],
        });
        expect(overlap.result.warnings.map((w) => w.code)).toContain("SCHEDULE_C_MISC_AND_NET_PROFIT_COMBINED");
        expect(overlap.result.invariants).toEqual([]);
        expect(overlap.result.federal.scheduleCNetProfitCents).toBe(amount + amount - expenses);

        const expensesOnly = calc({
          form1099Miscs: [misc],
          scheduleCBusinesses: [{ owner: "primary", businessName: "Practice", grossReceiptsCents: 0, suppliesCents: expenses }],
        });
        expect(expensesOnly.result.warnings.map((w) => w.code)).not.toContain("SCHEDULE_C_MISC_AND_NET_PROFIT_COMBINED");
        expect(expensesOnly.result.federal.scheduleCNetProfitCents).toBe(amount - expenses);
      },
    });
  });
});

describe("Form 1099-MISC provenance, exports, dedupe, validation, and MCP guides", () => {
  it("flows Box 5 and Box 6 into provenance, filing plan, TXF (559/560), dedupe keys, unit hints, and MCP guide", () => {
    const { input, result } = calc({
      form1099Miscs: [
        {
          id: "m-56",
          payer: "Coast Medical & Boat",
          box5FishingBoatProceedsCents: 120_000,
          box6MedicalHealthCarePaymentsCents: 80_000,
          box6SubjectToSeTax: true,
          box4FedWithheldCents: 10_000,
        },
      ],
    });
    const prov = buildReturnProvenance(input, result);
    const line23 = prov.federal.find((p) => p.form === "Form 1040" && p.line === "23");
    expect(line23?.given.some((g) => g.source === "input.form1099Miscs[0]")).toBe(true);

    const plan = buildFilingPlan(input, result);
    const miscSection = plan.sections.find((s) => s.id === "form_1099_misc");
    expect(miscSection?.present).toBe(true);
    expect(miscSection?.items.map((i) => i.label)).toEqual(
      expect.arrayContaining(["1099-MISC #1 Box 5 Fishing boat proceeds", "1099-MISC #1 Box 6 Medical and health care payments"]),
    );
    expect(describeTxfCoverage(input).categories).toContain("form_1099_misc");
    expect(plan.options.find((o) => o.id === "txf")?.eligible).toBe(true);

    const txf = exportTxf(input);
    expect(txf).toContain("N559");
    expect(txf).toContain("N560");

    const baseRow = Form1099MiscSchema.parse({ id: "a", payer: "Payer", box5FishingBoatProceedsCents: 50_000 });
    const diffBox5 = Form1099MiscSchema.parse({ id: "b", payer: "Payer", box5FishingBoatProceedsCents: 60_000 });
    const diffBox6 = Form1099MiscSchema.parse({ id: "c", payer: "Payer", box6MedicalHealthCarePaymentsCents: 50_000 });
    const diffBox6Flag = Form1099MiscSchema.parse({
      id: "d",
      payer: "Payer",
      box6MedicalHealthCarePaymentsCents: 50_000,
      box6SubjectToSeTax: false,
    });
    expect(form1099MiscDedupKey(baseRow)).not.toBe(form1099MiscDedupKey(diffBox5));
    expect(form1099MiscDedupKey(diffBox6)).not.toBe(form1099MiscDedupKey(diffBox6Flag));
    const explicitSpouse = Form1099MiscSchema.parse({ id: "s", payer: "Boat", owner: "spouse", box5FishingBoatProceedsCents: 50_000 });
    const omittedOwner = Form1099MiscSchema.parse({ id: "o", payer: "Boat", box5FishingBoatProceedsCents: 50_000 });
    const deduped = dedupeExtractedRecords({
      w2s: [],
      form1099Ints: [],
      form1099Divs: [],
      form1099Miscs: [explicitSpouse, omittedOwner],
      scheduleCOwner: "spouse",
    });
    expect(deduped.form1099Miscs).toHaveLength(1);

    expect(unitSanityHints(input)).toEqual([]);
    const dollarScaleMisc = calc({
      form1099Miscs: [
        {
          id: "m-56-dollars",
          payer: "Coast Medical & Boat",
          box5FishingBoatProceedsCents: 1_200,
          box6MedicalHealthCarePaymentsCents: 800,
          box6SubjectToSeTax: true,
        },
      ],
    }).input;
    const hints = unitSanityHints(dollarScaleMisc);
    expect(hints.some((h) => h.includes("box5FishingBoatProceedsCents"))).toBe(true);
    expect(hints.some((h) => h.includes("box6MedicalHealthCarePaymentsCents"))).toBe(true);

    const guide = readMcpResource(EXTRACTION_RECORDS_GUIDE_URI, true);
    expect(guide.ok).toBe(true);
    if (guide.ok) {
      expect(guide.content.text).toContain("form1099Miscs");
      expect(guide.content.text).toContain("box5FishingBoatProceedsCents");
      expect(guide.content.text).toContain("box6MedicalHealthCarePaymentsCents");
      expect(guide.content.text).toContain("box6SubjectToSeTax");
    }
  });
});

describe("Form 1099-MISC extraction schema and unsupported boxes (9, 10, 11, 12, 14, 15)", () => {
  it("imports Box 5 and Box 6 via native extraction without false Box 4 withholding warnings", () => {
    const normalized = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        form1099Miscs: [
          {
            payerOrEmployerName: "Bay Fleet",
            box4FedWithheld: "500.00",
            box5FishingBoatProceeds: "2000.00",
            box6MedicalHealthCarePayments: "1500.00",
          },
        ],
      }),
    ).page;
    const batches = nativePageRecords(normalized, "native-56");
    const misc = batches.find((b) => b.kind === "1099_misc")?.records[0];
    expect(misc).toMatchObject({
      box4FedWithheldCents: 50_000,
      box5FishingBoatProceedsCents: 200_000,
      box6MedicalHealthCarePaymentsCents: 150_000,
    });
    const pageWarnings = collectNativePageWarnings(normalized, 2025);
    expect(pageWarnings.some((w) => w.message.includes("withholding exceeds"))).toBe(false);
  });

  it("emits a warning naming each non-zero unsupported box (9, 10, 11, 12, 14, 15) without silently dropping it", async () => {
    const cases: Array<{ field: string; centsField: string; boxLabel: string }> = [
      { field: "box9CropInsuranceProceeds", centsField: "box9CropInsuranceProceedsCents", boxLabel: "Box 9" },
      { field: "box10GrossProceedsPaidToAttorney", centsField: "box10GrossProceedsPaidToAttorneyCents", boxLabel: "Box 10" },
      { field: "box11FishPurchasedForResale", centsField: "box11FishPurchasedForResaleCents", boxLabel: "Box 11" },
      { field: "box12Section409aDeferrals", centsField: "box12Section409aDeferralsCents", boxLabel: "Box 12" },
      { field: "box14ExcessGoldenParachutePayments", centsField: "box14ExcessGoldenParachutePaymentsCents", boxLabel: "Box 14" },
      { field: "box14OvertimeCompensation", centsField: "box14OvertimeCompensationCents", boxLabel: "Box 14" },
      { field: "box15NonqualifiedDeferredCompensation", centsField: "box15NonqualifiedDeferredCompensationCents", boxLabel: "Box 15" },
    ];
    for (const { field, centsField, boxLabel } of cases) {
      const nativeSubmit = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "single",
        documents: [{ form1099Miscs: [{ payerOrEmployerName: "Payer", box5FishingBoatProceeds: "1000.00", [field]: dollars(25_000) }] }],
      });
      expect(nativeSubmit.isError).toBeUndefined();
      const nativeWarnings = (nativeSubmit.structuredContent?.warnings ?? []) as Array<{ message: string }>;
      expect(
        nativeWarnings.some((w) => w.message.includes(boxLabel)),
        `native ${boxLabel}`,
      ).toBe(true);

      const engineSubmit = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "single",
        documents: [{ form1099Miscs: [{ id: "e1", payer: "Payer", box5FishingBoatProceedsCents: 100_000, [centsField]: 25_000 }] }],
      });
      expect(engineSubmit.isError).toBeUndefined();
      const engineWarnings = (engineSubmit.structuredContent?.warnings ?? []) as Array<{ message: string }>;
      expect(
        engineWarnings.some((w) => w.message.includes(boxLabel)),
        `engine ${boxLabel}`,
      ).toBe(true);
    }

    const zeroUnsupported = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [
        { form1099Miscs: [{ payerOrEmployerName: "Payer", box5FishingBoatProceeds: "1000.00", box9CropInsuranceProceeds: "0.00" }] },
      ],
    });
    const zeroWarnings = (zeroUnsupported.structuredContent?.warnings ?? []) as Array<{ message: string }>;
    expect(zeroWarnings.some((w) => w.message.includes("Box 9"))).toBe(false);
  });
});
