import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents, RECORD_ARRAY_KEYS } from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { assembleSpecialForms, mapNativeSpecialForms } from "../../src/pipeline/native-pdf/native-special-forms.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta } from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

describe("Form 1099-LTC and Form 1099-C native extraction schemas", () => {
  it("registers form1099Ltcs and form1099Cs in RECORD_ARRAY_KEYS and parses valid payloads", () => {
    expect(RECORD_ARRAY_KEYS).toContain("form1099Ltcs");
    expect(RECORD_ARRAY_KEYS).toContain("form1099Cs");

    const parsed = NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      legibility: "clear",
      taxYear: 2025,
      form1099Ltcs: [
        {
          payerOrEmployerName: "Acme Life Insurance",
          box1GrossLtcBenefits: "12000.50",
          box2AcceleratedDeathBenefits: "3000.25",
          box3PerDiem: true,
          box4QualifiedContract: true,
          box5TerminallyIll: true,
          dateCertified: "2025-02-10",
        },
      ],
      form1099Cs: [
        {
          payerOrEmployerName: "Metro Credit Bank",
          box1DateOfIdentifiableEvent: "2025-05-15",
          box2AmountOfDebtDischarged: "8500.00",
          box3InterestIncluded: "450.75",
          box4DebtDescription: "Credit card balance",
          box5PersonallyLiable: true,
          box6IdentifiableEventCode: "A",
          box7FairMarketValueOfProperty: "0.00",
        },
      ],
    });

    const { page: normalized, issues } = normalizePageToCents(parsed);
    expect(issues).toEqual([]);
    expect(normalized.form1099Ltcs?.[0]?.box1GrossLtcBenefitsCents).toBe(1_200_050);
    expect(normalized.form1099Ltcs?.[0]?.box2AcceleratedDeathBenefitsCents).toBe(300_025);
    expect(normalized.form1099Cs?.[0]?.box2AmountOfDebtDischargedCents).toBe(850_000);
    expect(normalized.form1099Cs?.[0]?.box3InterestIncludedCents).toBe(45_075);
    expect(normalized.form1099Cs?.[0]?.box7FairMarketValueOfPropertyCents).toBe(0);

    const special = mapNativeSpecialForms(normalized, { documentIndex: 1, pageIndex: 0 });
    const assembled = assemblePostExtractionRecords({
      sinks: createNativeRecordSinks(),
      capitalLots: [],
      educationHealth: [],
      specialForms: [special],
      scheduleCOwner: "primary",
      meta: createNativeAssemblyMeta(),
    });
    const specialAssembled = assembleSpecialForms([
      { form1099Ltcs: assembled.reconciled.form1099Ltcs, form1099Cs: assembled.reconciled.form1099Cs },
    ]);

    expect(specialAssembled.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_500_075);
    expect(specialAssembled.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(1_200_050);
    expect(specialAssembled.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents).toBe(1_200_050);
    expect(specialAssembled.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents).toBe(300_025);
    expect(specialAssembled.acceleratedDeathBenefits?.illnessStatus).toBe("terminally_ill");
    expect(specialAssembled.acceleratedDeathBenefits?.isPerDiem).toBe(true);
    expect(specialAssembled.acceleratedDeathBenefits?.form1099LtcReceived).toBe(true);

    expect(specialAssembled.form982?.canceledDebtCents).toBe(850_000);
    expect(specialAssembled.form982?.title11Bankruptcy).toBe(true);
    expect(specialAssembled.form982?.insolvency).toBe(false);
  });

  it("rejects invalid Form 1099-C identifiable event codes", () => {
    const res = NativePageExtractionSchema.safeParse({
      pageKind: "tax_form",
      legibility: "clear",
      form1099Cs: [{ payerOrEmployerName: "Metro Credit Bank", box2AmountOfDebtDischarged: "5000.00", box6IdentifiableEventCode: "Z" }],
    });
    expect(res.success).toBe(false);
  });
});

describe("taxharness_submit_extraction Form 1099-LTC and Form 1099-C", () => {
  it("accepts native Form 1099-LTC and Form 1099-C records and assembles valid TaxReturnInput", async () => {
    const res = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [
        {
          formType: "1099-ltc",
          record: {
            payerOrEmployerName: "Guardian LTC",
            box1GrossLtcBenefits: "25000.00",
            box3ReimbursedAmount: true,
            box5ChronicallyIll: true,
          },
        },
        {
          formType: "1099-c",
          record: { payerOrEmployerName: "Apex Lender", box2AmountOfDebtDischarged: "6200.40", box6IdentifiableEventCode: "G" },
        },
      ],
    });

    expect(res.isError).toBeUndefined();
    const body = res.structuredContent as Record<string, unknown>;
    const parsed = TaxReturnInputSchema.parse(body.draft);
    expect(parsed.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(2_500_000);
    expect(parsed.acceleratedDeathBenefits?.illnessStatus).toBe("chronically_ill");
    expect(parsed.acceleratedDeathBenefits?.isPerDiem).toBe(false);
    expect(parsed.acceleratedDeathBenefits?.form1099LtcReceived).toBe(true);
    expect(parsed.form982?.canceledDebtCents).toBe(620_040);
    expect(parsed.form982?.title11Bankruptcy).toBe(false);
    expect(parsed.form982?.insolvency).toBe(false);
    expect(body.appliedCount).toBe(2);
  });

  it("accepts engine-format Form 1099-LTC and Form 1099-C records via kind routing", async () => {
    const res = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [
        {
          kind: "1099_ltc",
          records: [
            {
              grossBenefitsReceivedCents: 1_800_000,
              illnessStatus: "terminally_ill",
              certifiedDays: 90,
              isPerDiem: true,
              form1099LtcReceived: true,
            },
          ],
        },
        { kind: "1099_c", records: [{ canceledDebtCents: 910_000, title11Bankruptcy: true, insolvency: false }] },
      ],
    });

    expect(res.isError).toBeUndefined();
    const body = res.structuredContent as Record<string, unknown>;
    const parsed = TaxReturnInputSchema.parse(body.draft);
    expect(parsed.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_800_000);
    expect(parsed.acceleratedDeathBenefits?.certifiedDays).toBe(90);
    expect(parsed.acceleratedDeathBenefits?.illnessStatus).toBe("terminally_ill");
    expect(parsed.form982?.canceledDebtCents).toBe(910_000);
    expect(parsed.form982?.title11Bankruptcy).toBe(true);
  });

  it("preserves populated acceleratedDeathBenefits and form982 on conflict and emits review findings", async () => {
    const baseDraft = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      acceleratedDeathBenefits: {
        grossBenefitsReceivedCents: 1_000_000,
        illnessStatus: "terminally_ill" as const,
        qualifiedLongTermCareCostsCents: 0,
        reimbursementsCents: 0,
        certifiedDays: 30,
        isPerDiem: true,
        viaticalSettlementProviderLicensed: true,
        form1099LtcReceived: true,
      },
      form982: {
        canceledDebtCents: 300_000,
        liabilitiesBeforeDischargeCents: 500_000,
        assetsFmvBeforeDischargeCents: 100_000,
        title11Bankruptcy: false,
        insolvency: true,
        qualifiedFarmIndebtedness: false,
        qualifiedRealPropertyBusiness: false,
        qualifiedPrincipalResidence: false,
        studentLoanDeathOrDisability: false,
        electBasisReductionFirst: false,
        nolReductionCents: 0,
        generalBusinessCreditReductionCents: 0,
        minimumTaxCreditReductionCents: 0,
        capitalLossCarryoverReductionCents: 0,
        basisReductionCents: 0,
        principalResidenceBasisReductionCents: 0,
        passiveActivityLossReductionCents: 0,
        foreignTaxCreditReductionCents: 0,
      },
    };

    const res = await dispatchLocalSubmitExtraction({
      draft: baseDraft,
      documents: [
        {
          filename: "conflicting-ltc.pdf",
          form1099Ltcs: [{ payerOrEmployerName: "Other Insurer", box1GrossLtcBenefits: "9999.00", box5ChronicallyIll: true }],
        },
        {
          filename: "conflicting-c.pdf",
          form1099Cs: [{ payerOrEmployerName: "Other Creditor", box2AmountOfDebtDischarged: "7777.00", box6IdentifiableEventCode: "A" }],
        },
      ],
    });

    expect(res.isError).toBeUndefined();
    const body = res.structuredContent as Record<string, unknown>;
    const parsed = TaxReturnInputSchema.parse(body.draft);
    expect(parsed.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_000_000);
    expect(parsed.acceleratedDeathBenefits?.certifiedDays).toBe(30);
    expect(parsed.form982?.canceledDebtCents).toBe(300_000);
    expect(parsed.form982?.liabilitiesBeforeDischargeCents).toBe(500_000);

    const findings = body.needs_review as Array<{ code: string; message: string }>;
    expect(findings.some((f) => f.code === "accelerated_death_benefits_already_populated")).toBe(true);
    expect(findings.some((f) => f.code === "form_982_already_populated")).toBe(true);

    const merged = mergeDraftBatch(
      { taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
      {
        taxInput: {
          taxYear: 2025,
          acceleratedDeathBenefits: { grossBenefitsReceivedCents: 999_900, illnessStatus: "chronically_ill", form1099LtcReceived: true },
          form982: { canceledDebtCents: 777_700, title11Bankruptcy: true, insolvency: false },
        },
        audit: [],
        importWarnings: [],
        totalCostUsd: 0,
      },
    );
    expect(merged.taxInput.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_000_000);
    expect(merged.taxInput.form982?.canceledDebtCents).toBe(300_000);
    expect(merged.importWarnings.some((w) => w.filename === "Form 1099-LTC")).toBe(true);
    expect(merged.importWarnings.some((w) => w.filename === "Form 1099-C")).toBe(true);
  });

  it("does not silently exclude mixed bankruptcy/non-bankruptcy 1099-C or mixed illness-status 1099-LTC batches", () => {
    const mixedC = assembleSpecialForms([
      {
        form1099Ltcs: [],
        form1099Cs: [
          {
            creditor: "Bank A",
            recipientName: undefined,
            accountLast4: "1111",
            box1DateOfIdentifiableEvent: "2025-03-01",
            box2AmountOfDebtDischargedCents: 500_000,
            box3InterestIncludedCents: 0,
            box4DebtDescription: "Card A",
            box5PersonallyLiable: true,
            box6IdentifiableEventCode: "A",
            box7FairMarketValueOfPropertyCents: 0,
          },
          {
            creditor: "Bank B",
            recipientName: undefined,
            accountLast4: "2222",
            box1DateOfIdentifiableEvent: "2025-04-01",
            box2AmountOfDebtDischargedCents: 1_000_000,
            box3InterestIncludedCents: 0,
            box4DebtDescription: "Card B",
            box5PersonallyLiable: true,
            box6IdentifiableEventCode: "G",
            box7FairMarketValueOfPropertyCents: 0,
          },
        ],
      },
    ]);
    expect(mixedC.form982?.canceledDebtCents).toBe(1_500_000);
    expect(mixedC.form982?.title11Bankruptcy).toBe(false);
    expect(mixedC.warnings.some((w) => w.message.includes("mix Title 11 bankruptcy"))).toBe(true);

    const mixedLtc = assembleSpecialForms([
      {
        form1099Ltcs: [
          {
            payer: "Insurer A",
            recipientName: undefined,
            accountLast4: "3333",
            box1GrossLtcBenefitsCents: 400_000,
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: true,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: false,
            box5TerminallyIll: true,
            dateCertified: "2025-01-10",
          },
          {
            payer: "Insurer B",
            recipientName: undefined,
            accountLast4: "4444",
            box1GrossLtcBenefitsCents: 600_000,
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: true,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: false,
            box5TerminallyIll: false,
            dateCertified: undefined,
          },
        ],
        form1099Cs: [],
      },
    ]);
    expect(mixedLtc.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_000_000);
    expect(mixedLtc.acceleratedDeathBenefits?.illnessStatus).toBe("none");
    expect(mixedLtc.warnings.some((w) => w.message.includes("mixed or conflicting Box 5"))).toBe(true);
  });

  it("sums equal-amount distinct 1099-C and 1099-LTC forms across sequential mergeDraftBatch and MCP runs", async () => {
    const mkC = (creditor: string, accountLast4: string, box2AmountOfDebtDischargedCents: number) => ({
      creditor,
      accountLast4,
      box2AmountOfDebtDischargedCents,
      box3InterestIncludedCents: 0,
      box5PersonallyLiable: true,
      box6IdentifiableEventCode: "G",
      box7FairMarketValueOfPropertyCents: 0,
    });
    const mkLtc = (payer: string, accountLast4: string, box1GrossLtcBenefitsCents: number) => ({
      payer,
      accountLast4,
      box1GrossLtcBenefitsCents,
      box2AcceleratedDeathBenefitsCents: 0,
      box3PerDiem: true,
      box3ReimbursedAmount: false,
      box4QualifiedContract: true,
      box5ChronicallyIll: true,
      box5TerminallyIll: false,
    });
    const first = assembleSpecialForms([
      { form1099Cs: [mkC("Alpha Bank", "1111", 500_000)], form1099Ltcs: [mkLtc("Insurer Alpha", "2222", 1_200_000)] },
    ]);
    const second = assembleSpecialForms([
      { form1099Cs: [mkC("Beta Credit Union", "3333", 500_000)], form1099Ltcs: [mkLtc("Insurer Beta", "4444", 1_200_000)] },
    ]);
    const toBatch = (a: ReturnType<typeof assembleSpecialForms>) => ({
      taxInput: {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        form982: a.form982,
        form1099Cs: a.form1099Cs,
        acceleratedDeathBenefits: a.acceleratedDeathBenefits,
        form1099Ltcs: a.form1099Ltcs,
      },
      audit: [],
      importWarnings: [],
      totalCostUsd: 0,
    });

    const merged = mergeDraftBatch(toBatch(first), toBatch(second));
    expect(merged.taxInput.form982?.canceledDebtCents).toBe(1_000_000);
    expect(merged.taxInput.form1099Cs).toHaveLength(2);
    expect(merged.taxInput.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(2_400_000);
    expect(merged.taxInput.form1099Ltcs).toHaveLength(2);
    expect(merged.stats.recordsAdded).toBe(2);
    expect(merged.importWarnings.some((w) => w.message.includes("conflicting"))).toBe(false);

    const replay = mergeDraftBatch({ taxInput: merged.taxInput, audit: [], importWarnings: [], totalCostUsd: 0 }, toBatch(second));
    expect(replay.taxInput.form982?.canceledDebtCents).toBe(1_000_000);
    expect(replay.taxInput.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(2_400_000);
    expect(replay.stats.recordsAdded).toBe(0);
    expect(replay.stats.duplicatesSkipped).toBe(2);

    const mcpDocs = (creditor: string, insurer: string) => [
      {
        filename: `${creditor}.pdf`,
        formType: "1099-c",
        record: { payerOrEmployerName: creditor, box2AmountOfDebtDischarged: "5000.00", box6IdentifiableEventCode: "G" },
      },
      {
        filename: `${insurer}.pdf`,
        formType: "1099-ltc",
        record: { payerOrEmployerName: insurer, box1GrossLtcBenefits: "12000.00", box3PerDiem: true, box5ChronicallyIll: true },
      },
    ];
    const mcpFirst = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: mcpDocs("Alpha Bank", "Insurer Alpha"),
    });
    expect(mcpFirst.isError).toBeUndefined();
    const firstDraft = TaxReturnInputSchema.parse((mcpFirst.structuredContent as Record<string, unknown>).draft);
    expect(firstDraft.form1099Cs).toHaveLength(1);
    expect(firstDraft.form1099Ltcs).toHaveLength(1);

    const mcpSecond = await dispatchLocalSubmitExtraction({ draft: firstDraft, documents: mcpDocs("Beta Credit Union", "Insurer Beta") });
    expect(mcpSecond.isError).toBeUndefined();
    const secondBody = mcpSecond.structuredContent as Record<string, unknown>;
    const secondDraft = TaxReturnInputSchema.parse(secondBody.draft);
    expect(secondDraft.form982?.canceledDebtCents).toBe(1_000_000);
    expect(secondDraft.form1099Cs).toHaveLength(2);
    expect(secondDraft.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(2_400_000);
    expect(secondDraft.form1099Ltcs).toHaveLength(2);
    expect(secondBody.appliedCount).toBe(2);
    expect(secondBody.needs_review).toEqual([]);

    const mcpReplay = await dispatchLocalSubmitExtraction({ draft: secondDraft, documents: mcpDocs("Beta Credit Union", "Insurer Beta") });
    expect(mcpReplay.isError).toBeUndefined();
    const replayBody = mcpReplay.structuredContent as Record<string, unknown>;
    const replayDraft = TaxReturnInputSchema.parse(replayBody.draft);
    expect(replayDraft.form982?.canceledDebtCents).toBe(1_000_000);
    expect(replayDraft.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(2_400_000);
    expect(replayBody.appliedCount).toBe(0);
    expect(replayBody.needs_review).toEqual([]);
  });

  it("sums unequal distinct forms, preserves manual edits, and warns on mixed status across sequential runs", async () => {
    const first = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [
        {
          filename: "bank-a.pdf",
          formType: "1099-c",
          record: { payerOrEmployerName: "Bank A", box2AmountOfDebtDischarged: "5000.00", box6IdentifiableEventCode: "A" },
        },
        {
          filename: "insurer-a.pdf",
          formType: "1099-ltc",
          record: { payerOrEmployerName: "Insurer A", box1GrossLtcBenefits: "10000.00", box3PerDiem: true, box5TerminallyIll: true },
        },
      ],
    });
    const firstDraft = TaxReturnInputSchema.parse((first.structuredContent as Record<string, unknown>).draft);
    const editedDraft = {
      ...firstDraft,
      form982: firstDraft.form982 && {
        ...firstDraft.form982,
        liabilitiesBeforeDischargeCents: 900_000,
        assetsFmvBeforeDischargeCents: 200_000,
        qualifiedPrincipalResidence: true,
      },
      acceleratedDeathBenefits: firstDraft.acceleratedDeathBenefits && {
        ...firstDraft.acceleratedDeathBenefits,
        certifiedDays: 45,
        qualifiedLongTermCareCostsCents: 300_000,
        reimbursementsCents: 50_000,
      },
    };
    const second = await dispatchLocalSubmitExtraction({
      draft: editedDraft,
      documents: [
        {
          filename: "bank-b.pdf",
          formType: "1099-c",
          record: { payerOrEmployerName: "Bank B", box2AmountOfDebtDischarged: "8500.00", box6IdentifiableEventCode: "G" },
        },
        {
          filename: "insurer-b.pdf",
          formType: "1099-ltc",
          record: { payerOrEmployerName: "Insurer B", box1GrossLtcBenefits: "7500.00", box3PerDiem: true, box5ChronicallyIll: true },
        },
      ],
    });
    expect(second.isError).toBeUndefined();
    const secondBody = second.structuredContent as Record<string, unknown>;
    const secondDraft = TaxReturnInputSchema.parse(secondBody.draft);
    expect(secondDraft.form982?.canceledDebtCents).toBe(1_350_000);
    expect(secondDraft.form982?.title11Bankruptcy).toBe(false);
    expect(secondDraft.form982?.liabilitiesBeforeDischargeCents).toBe(900_000);
    expect(secondDraft.form982?.assetsFmvBeforeDischargeCents).toBe(200_000);
    expect(secondDraft.form982?.qualifiedPrincipalResidence).toBe(true);
    expect(secondDraft.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_750_000);
    expect(secondDraft.acceleratedDeathBenefits?.illnessStatus).toBe("none");
    expect(secondDraft.acceleratedDeathBenefits?.certifiedDays).toBe(45);
    expect(secondDraft.acceleratedDeathBenefits?.qualifiedLongTermCareCostsCents).toBe(300_000);
    expect(secondDraft.acceleratedDeathBenefits?.reimbursementsCents).toBe(50_000);
    const warnings = secondBody.warnings as Array<{ code: string; message: string }>;
    expect(warnings.some((w) => w.message.includes("mix Title 11 bankruptcy"))).toBe(true);
    expect(warnings.some((w) => w.message.includes("mixed or conflicting Box 5"))).toBe(true);
  });

  it("emits conflict warnings when equal totals arrive against legacy un-itemized drafts or engine-format records", async () => {
    const legacyDraft = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      acceleratedDeathBenefits: {
        grossBenefitsReceivedCents: 1_200_000,
        illnessStatus: "chronically_ill" as const,
        isPerDiem: true,
        form1099LtcReceived: true,
      },
      form982: { canceledDebtCents: 500_000, title11Bankruptcy: false, insolvency: true },
    };

    const batchEqualDistinctFile = mergeDraftBatch(
      { taxInput: legacyDraft, audit: [], fileKeys: ["file-a.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: legacyDraft, audit: [], fileKeys: ["file-b.pdf"], importWarnings: [], totalCostUsd: 0 },
    );
    expect(batchEqualDistinctFile.taxInput.form982?.canceledDebtCents).toBe(500_000);
    expect(batchEqualDistinctFile.taxInput.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_200_000);
    expect(batchEqualDistinctFile.importWarnings.some((w) => w.filename === "Form 1099-C")).toBe(true);
    expect(batchEqualDistinctFile.importWarnings.some((w) => w.filename === "Form 1099-LTC")).toBe(true);

    const mcpLegacyEqual = await dispatchLocalSubmitExtraction({
      draft: legacyDraft,
      documents: [
        {
          filename: "second-c.pdf",
          formType: "1099-c",
          record: { payerOrEmployerName: "Second Creditor", box2AmountOfDebtDischarged: "5000.00", box6IdentifiableEventCode: "G" },
        },
        {
          filename: "second-ltc.pdf",
          formType: "1099-ltc",
          record: { payerOrEmployerName: "Second Insurer", box1GrossLtcBenefits: "12000.00", box3PerDiem: true, box5ChronicallyIll: true },
        },
      ],
    });
    const mcpLegacyFindings = (mcpLegacyEqual.structuredContent as Record<string, unknown>).needs_review as Array<{ code: string }>;
    expect(mcpLegacyFindings.some((f) => f.code === "form_982_already_populated")).toBe(true);
    expect(mcpLegacyFindings.some((f) => f.code === "accelerated_death_benefits_already_populated")).toBe(true);

    const mcpEngineEqual = await dispatchLocalSubmitExtraction({
      draft: legacyDraft,
      documents: [
        { kind: "1099_c", records: [{ canceledDebtCents: 500_000, title11Bankruptcy: false, insolvency: true }] },
        {
          kind: "1099_ltc",
          records: [
            { grossBenefitsReceivedCents: 1_200_000, illnessStatus: "chronically_ill", isPerDiem: true, form1099LtcReceived: true },
          ],
        },
      ],
    });
    const mcpEngineFindings = (mcpEngineEqual.structuredContent as Record<string, unknown>).needs_review as Array<{ code: string }>;
    expect(mcpEngineFindings.some((f) => f.code === "form_982_already_populated")).toBe(true);
    expect(mcpEngineFindings.some((f) => f.code === "accelerated_death_benefits_already_populated")).toBe(true);
  });

  it("preserves Box 1 qualified/non-qualified LTC and Box 2 ADB breakdown and warns on non-qualified Box 1", () => {
    const mk = (overrides: {
      payer: string;
      box1GrossLtcBenefitsCents: number;
      box2AcceleratedDeathBenefitsCents: number;
      box4QualifiedContract: boolean;
    }) => ({ ...overrides, box3PerDiem: true, box3ReimbursedAmount: false, box5ChronicallyIll: true, box5TerminallyIll: false });

    const box1Only = assembleSpecialForms([
      {
        form1099Cs: [],
        form1099Ltcs: [
          mk({ payer: "LTC Co", box1GrossLtcBenefitsCents: 1_200_000, box2AcceleratedDeathBenefitsCents: 0, box4QualifiedContract: true }),
        ],
      },
    ]);
    expect(box1Only.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_200_000);
    expect(box1Only.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(1_200_000);
    expect(box1Only.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents).toBe(1_200_000);
    expect(box1Only.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents).toBe(0);
    expect(box1Only.warnings.some((w) => w.message.includes("without Box 4"))).toBe(false);

    const box2Only = assembleSpecialForms([
      {
        form1099Cs: [],
        form1099Ltcs: [
          mk({ payer: "ADB Co", box1GrossLtcBenefitsCents: 0, box2AcceleratedDeathBenefitsCents: 900_000, box4QualifiedContract: false }),
        ],
      },
    ]);
    expect(box2Only.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(900_000);
    expect(box2Only.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(0);
    expect(box2Only.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents).toBe(0);
    expect(box2Only.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents).toBe(900_000);
    expect(box2Only.warnings.some((w) => w.message.includes("without Box 4"))).toBe(false);

    const nonQualified = assembleSpecialForms([
      {
        form1099Cs: [],
        form1099Ltcs: [
          mk({
            payer: "NonQual LTC",
            box1GrossLtcBenefitsCents: 700_000,
            box2AcceleratedDeathBenefitsCents: 200_000,
            box4QualifiedContract: false,
          }),
          mk({
            payer: "Qual LTC",
            box1GrossLtcBenefitsCents: 500_000,
            box2AcceleratedDeathBenefitsCents: 100_000,
            box4QualifiedContract: true,
          }),
        ],
      },
    ]);
    expect(nonQualified.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(1_500_000);
    expect(nonQualified.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(1_200_000);
    expect(nonQualified.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents).toBe(500_000);
    expect(nonQualified.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents).toBe(300_000);
    expect(nonQualified.warnings.some((w) => w.message.includes("without Box 4"))).toBe(true);
  });
});
