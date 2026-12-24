import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { collectCallerLabels, createDiagnosticSanitizer } from "../../src/mcp/core/sanitize.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import type { StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { type ScheduleAInput, ScheduleAInputSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";
import { ALL_CARRYFORWARD_KEYS, makeAllCarryforwardFields, makeAllScheduleAFields } from "../helpers/return-merge-fixtures.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-merge-parity-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}

function uiMerge(base: TaxReturnInputDraft, incoming: Partial<TaxReturnInputDraft>) {
  return mergeIngestBatch(
    { taxInput: base, audit: [], importWarnings: [], totalCostUsd: 0 },
    { taxInput: { taxYear: base.taxYear, ...incoming } },
  );
}

const AAPL_CSV = [
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
  'ACCT-1,"10 sh AAPL",AAPL,037833100,2024-01-10,2025-02-01,$2500.00,$1800.00,--,Long Term,Yes',
].join("\n");

describe("UI vs MCP shared return-merge parity", () => {
  it("deduplicates a re-ingested 10-share AAPL lot against baseInputPath identically to mergeIngestBatch", async () => {
    const dir = tempDir();
    const csvPath = join(dir, "aapl.csv");
    const basePath = join(dir, "base.json");
    writeFileSync(csvPath, AAPL_CSV);

    const initialPath = join(dir, "initial.json");
    payloadOf(
      await dispatchLocalIngestFiles({ paths: [csvPath], taxYear: 2025, filingStatus: "single", state: "NC", outputPath: initialPath }),
    );
    const initialInput = TaxReturnInputSchema.parse(JSON.parse(readFileSync(initialPath, "utf8")));
    expect(initialInput.capitalLots).toHaveLength(1);
    expect(initialInput).not.toHaveProperty("form1098s");
    const base = { ...initialInput, capitalLots: initialInput.capitalLots.map((lot) => ({ ...lot, dateSold: "02/01/2025" })) };
    writeFileSync(basePath, JSON.stringify(base));

    const mergedPath = join(dir, "merged.json");
    const mcpReingest = payloadOf(await dispatchLocalIngestFiles({ paths: [csvPath], baseInputPath: basePath, outputPath: mergedPath }));
    const mcpInput = TaxReturnInputSchema.parse(JSON.parse(readFileSync(mergedPath, "utf8")));
    const uiOutcome = uiMerge(base, { capitalLots: initialInput.capitalLots });
    const uiInput = TaxReturnInputSchema.parse(uiOutcome.taxInput);

    expect(mcpInput.capitalLots).toHaveLength(1);
    expect(mcpInput.capitalLots).toEqual(uiInput.capitalLots);
    expect(mcpReingest.duplicatesDropped).toBe(1);
    expect(uiOutcome.stats.duplicatesSkipped).toBe(1);
  });

  it("deduplicates re-ingested 1099-INT and 1099-DIV records against baseInputPath identically to mergeIngestBatch", async () => {
    const dir = tempDir();
    const txfPath = join(dir, "income.txf");
    const basePath = join(dir, "base.json");
    writeFileSync(txfPath, txfFile([txfRecord(287, ["PAlly Bank", "$450.00"]), txfRecord(286, ["PVanguard", "$800.00"])]));

    const initial = payloadOf(
      await dispatchLocalIngestFiles({ paths: [txfPath], taxYear: 2025, filingStatus: "mfj", state: "NC", includeInput: true }),
    );
    const initialInput = TaxReturnInputSchema.parse(initial.input);
    expect(initialInput.form1099Ints).toHaveLength(1);
    expect(initialInput.form1099Divs).toHaveLength(1);
    writeFileSync(basePath, JSON.stringify(initialInput));

    const mcpReingest = payloadOf(await dispatchLocalIngestFiles({ paths: [txfPath], baseInputPath: basePath, includeInput: true }));
    const mcpInput = TaxReturnInputSchema.parse(mcpReingest.input);
    const uiOutcome = uiMerge(initialInput, { form1099Ints: initialInput.form1099Ints, form1099Divs: initialInput.form1099Divs });
    const uiInput = TaxReturnInputSchema.parse(uiOutcome.taxInput);

    expect(mcpInput.form1099Ints).toEqual(uiInput.form1099Ints);
    expect(mcpInput.form1099Divs).toEqual(uiInput.form1099Divs);
    expect(mcpReingest.duplicatesDropped).toBe(2);
    expect(uiOutcome.stats.duplicatesSkipped).toBe(2);
  });

  it("preserves non-zero base carryforwards and adopts missing carryforwards identically across UI and MCP for all 11 carryforward fields", async () => {
    const dir = tempDir();
    const basePath = join(dir, "base.json");
    const carryPath = join(dir, "carryforward.json");
    const baseLedger = {
      version: 1 as const,
      sourceYear: 2024,
      provenance: "calculated" as const,
      entries: [{ kind: "shortTerm" as const, amountCents: 300_000, originYear: 2024, provenance: "calculated" as const }],
      expectedDocuments: [],
      warnings: [],
    };
    const baseVintages = [{ taxYear: 2024, amountCents: 80_000, basket: "passive" as const }];
    const baseInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      priorShortTermLossCarryforwardCents: 300_000,
      priorLongTermLossCarryforwardCents: 450_000,
      priorQbiLossCarryforwardCents: 120_000,
      priorQbiSstbLossCarryforwardCents: 60_000,
      priorYearAmtCreditCents: 75_000,
      form2210: { priorYearTaxCents: 900_000 },
      form8606: { priorBasisCents: 200_000 },
      spouseForm8606: { priorBasisCents: 150_000 },
      nolCarryforward: { post2017CarryforwardCents: 500_000, pre2018CarryforwardCents: 250_000 },
      carryoverLedger: baseLedger,
      foreignTaxCreditVintages: baseVintages,
    });
    writeFileSync(basePath, JSON.stringify(baseInput));
    writeFileSync(
      carryPath,
      JSON.stringify({
        schemaVersion: 1,
        priorTaxYear: 2024,
        shortTermLossCarryforwardCents: 0,
        longTermLossCarryforwardCents: 0,
        qbiLossCarryforwardCents: 0,
        qbiSstbLossCarryforwardCents: 0,
        amtCreditCarryforwardCents: 0,
      }),
    );

    const mcpPayload = payloadOf(await dispatchLocalIngestFiles({ paths: [carryPath], baseInputPath: basePath, includeInput: true }));
    const mcpInput = TaxReturnInputSchema.parse(mcpPayload.input);
    const uiOutcome = uiMerge(baseInput, {
      priorShortTermLossCarryforwardCents: 0,
      priorLongTermLossCarryforwardCents: 0,
      priorQbiLossCarryforwardCents: 0,
      priorQbiSstbLossCarryforwardCents: 0,
      priorYearAmtCreditCents: 0,
    });
    const uiInput = TaxReturnInputSchema.parse(uiOutcome.taxInput);

    for (const key of ALL_CARRYFORWARD_KEYS) {
      expect(mcpInput[key]).toEqual(baseInput[key]);
      expect(mcpInput[key]).toEqual(uiInput[key]);
    }

    runProperty({
      name: "carryforward-all-11-ui-mcp-parity",
      runs: 30,
      baseSeed: 0x2026_c001,
      generate: (rng) => ({ baseCarry: makeAllCarryforwardFields(rng, false), incomingCarry: makeAllCarryforwardFields(rng, true) }),
      check: ({ baseCarry, incomingCarry }) => {
        const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", state: "NC", ...baseCarry });
        const sink: StructuredImportSink = {
          capitalLots: [],
          structured1099Ints: [],
          structured1099Divs: [],
          txfRecordCounts: new Map(),
          duplicatesDropped: 0,
          importWarnings: [],
          carryforwardTaxInput: incomingCarry,
        };
        const { merged } = mergeStructuredIngest(base, sink, [], { taxYear: 2025, filingStatus: "mfj", state: "NC" });
        const mcpMerged = TaxReturnInputSchema.parse(merged);
        const uiMerged = TaxReturnInputSchema.parse(uiMerge(base, incomingCarry).taxInput);
        expect(mcpMerged.form1098s).toEqual(uiMerged.form1098s);
        for (const key of ALL_CARRYFORWARD_KEYS) {
          expect(mcpMerged[key]).toEqual(uiMerged[key]);
        }
      },
    });
  });

  it("emits cross-format duplicate warnings for overlapping CSV and TXF files matching UI local-ingest", async () => {
    const dir = tempDir();
    const csvPath = join(dir, "lots.csv");
    const txfPath = join(dir, "lots.txf");
    const csvText = [
      "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
      'ACCT-1,"Fund Alpha",FAAA,000001000,2024-01-10,2025-02-01,$1000.00,$400.00,--,Long Term,Yes',
    ].join("\n");
    const txfText = txfFile([txfRecord(323, ["PFund Alpha", "D01/10/2024", "D02/01/2025", "$400.00", "$1000.00"])]);
    writeFileSync(csvPath, csvText);
    writeFileSync(txfPath, txfText);

    const mcpPayload = payloadOf(
      await dispatchLocalIngestFiles({ paths: [csvPath, txfPath], taxYear: 2025, filingStatus: "mfj", state: "NC" }),
    );
    const mcpWarnings = z.array(z.object({ message: z.string() })).parse(mcpPayload.warnings);

    const uiLocal = await runLocalDeterministicIngest(
      [new File([csvText], "lots.csv", { type: "text/csv" }), new File([txfText], "lots.txf", { type: "application/x-txf" })],
      { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
    );
    expect(uiLocal.kind).toBe("local");
    if (uiLocal.kind !== "local") return;

    const mcpCrossFormat = mcpWarnings.filter((w) => w.message.includes("Possible duplicate 1099-B"));
    const uiCrossFormat = uiLocal.data.importWarnings.filter((w) => w.message.includes("Possible duplicate 1099-B"));
    const labels = new Set<string>();
    collectCallerLabels(uiLocal.data.taxInput, labels);
    const sanitize = createDiagnosticSanitizer([...labels]);
    expect(mcpCrossFormat).toHaveLength(1);
    expect(mcpCrossFormat.map((w) => w.message)).toEqual(uiCrossFormat.map((w) => sanitize(w.message)));
  });

  it("imports Form 1098 Schedule A amounts while preserving all 30 Schedule A fields and merges Form 1098-T identically to UI mergeIngestBatch", async () => {
    const baseDraft = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      scheduleA: {
        stateAndLocalTaxesCents: 100_000,
        niitAllocableStateTaxCents: 25_000,
        stateAndLocalGeneralSalesTaxCents: 40_000,
        personalPropertyTaxesCents: 15_000,
        realEstateTaxesCents: 0,
        investmentInterest: { expensesCents: 80_000, carryforwardCents: 20_000, electionCents: 10_000, investmentExpensesCents: 5_000 },
        mortgageInterestCents: 0,
        mortgageInsurancePremiumsCents: 0,
        mortgageAverageBalanceCents: 0,
        mortgagePreDec2017AverageBalanceCents: 40_000_000,
        mortgagePostDec2017AverageBalanceCents: 20_000_000,
        mortgagePreDec2017Grandfathered: true,
        secondHomeBoatOrRv: {
          interestCents: 200_000,
          averageBalanceCents: 10_000_000,
          hasSleepingSpace: true,
          hasCookingFacilities: true,
          hasToiletFacilities: true,
        },
        charitableCashCents: 50_000,
        charitableNonCashCents: 12_000,
        medicalExpensesCents: 30_000,
        gamblingLossesCents: 10_000,
        otherItemizedCents: 8_000,
        otherTaxesCents: 6_000,
        foreignEarnedIncomeExclusionCents: 200_000,
        foreignHousingExclusionCents: 40_000,
        foreignHousingDeductionCents: 15_000,
        possessionIncomeExclusionCents: 35_000,
        charitableVolunteerMiles: 100,
        longTermCarePremiums: [{ owner: "primary", insuredAge: 55, premiumsPaidCents: 120_000, qualifiedContract: true }],
        medicalHomeImprovements: [{ costCents: 500_000, homeValueIncreaseCents: 100_000, disabilityAccessibility: false }],
        conservationEasement: { fairMarketValueCents: 1_000_000, priorYearCarryforwardCents: 0, qualifiedFarmerOrRancher: false },
        charitableGiftAnnuity: {
          propertyType: "cash",
          transferFmvCents: 1_000_000,
          adjustedBasisCents: 1_000_000,
          annuityPresentValueCents: 400_000,
          longTermCapitalGainProperty: true,
        },
        residenceRemainder: {
          certifiedRemainderValueCents: 700_000,
          propertyFmvCents: 2_000_000,
          adjustedBasisCents: 500_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: true,
        },
        museumArtGift: { fairMarketValueCents: 600_000, adjustedBasisCents: 200_000, relatedUseCertified: true, heldLongTerm: true },
        lifeInsuranceGift: { fairMarketValueCents: 300_000, costBasisCents: 200_000, charityIsOwnerAndBeneficiary: true },
      },
      form8863: {
        students: [
          {
            id: "1098t-0",
            creditType: "aotc",
            qualifiedExpensesCents: 400_000,
            details: {
              studentName: "Alex",
              institutionName: "State University",
              halfTimeEnrolled: true,
              completedFourYearsBeforeYear: false,
              claimedAotcFourPriorYears: false,
              felonyDrugConviction: false,
            },
          },
        ],
      },
    });

    const mcpPayload = payloadOf(
      await dispatchLocalSubmitExtraction({
        draft: baseDraft,
        documents: [
          {
            form1098s: [
              {
                payerOrEmployerName: "Second Lender",
                box1MortgageInterest: "3,000.00",
                box2OutstandingPrincipal: "400,000.00",
                box5MortgageInsurancePremiums: "1,200.00",
                propertyTax: "500.00",
              },
            ],
          },
          { form1098Ts: [{ payerOrEmployerName: "Tech College", box1PaymentsReceived: "1,500.00" }] },
        ],
      }),
    );
    const mcpDraft = TaxReturnInputSchema.parse(mcpPayload.draft);

    const incomingForUi: Partial<TaxReturnInputDraft> = {
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 300_000,
        mortgageAverageBalanceCents: 40_000_000,
        mortgageInsurancePremiumsCents: 120_000,
        realEstateTaxesCents: 50_000,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
      form8863: {
        students: [{ id: "1098t-0", creditType: "llc", qualifiedExpensesCents: 150_000, details: { institution: "Tech College" } }],
      },
    };
    const uiOutcome = uiMerge(baseDraft, incomingForUi);
    const uiDraft = TaxReturnInputSchema.parse(uiOutcome.taxInput);

    expect(Object.keys(mcpDraft.scheduleA ?? {}).sort()).toEqual(Object.keys(ScheduleAInputSchema.shape).sort());
    expect(mcpDraft.scheduleA?.mortgageInterestCents).toBe(300_000);
    expect(mcpDraft.scheduleA?.realEstateTaxesCents).toBe(50_000);
    expect(mcpDraft.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
    expect(mcpDraft.scheduleA?.mortgageInsurancePremiumsCents).toBe(120_000);
    expect(mcpDraft.scheduleA?.stateAndLocalTaxesCents).toBe(100_000);
    expect(mcpDraft.scheduleA).toEqual(uiDraft.scheduleA);
    expect(mcpDraft.form8863?.students).toHaveLength(2);
    expect(mcpDraft.form8863?.students.map((s) => s.qualifiedExpensesCents)).toEqual([400_000, 150_000]);
    expect(mcpDraft.form8863?.students.map((s) => s.qualifiedExpensesCents)).toEqual(
      uiDraft.form8863?.students.map((s) => s.qualifiedExpensesCents),
    );
    expect(mcpPayload.needs_review).toEqual([]);

    runProperty({
      name: "schedule-a-all-22-fields-incoming-only-and-sum",
      runs: 25,
      baseSeed: 0x2026_a022,
      generate: (rng) => ({ baseScheduleA: makeAllScheduleAFields(rng, true), incomingScheduleA: makeAllScheduleAFields(rng, true) }),
      check: ({ baseScheduleA, incomingScheduleA }) => {
        const base = TaxReturnInputSchema.parse({ taxYear: 2026, filingStatus: "mfj", state: "NC", scheduleA: baseScheduleA });
        const merged = TaxReturnInputSchema.parse(uiMerge(base, { scheduleA: incomingScheduleA }).taxInput);
        const mergedKeys = Object.keys(merged.scheduleA ?? {}).sort();
        expect(mergedKeys).toEqual(Object.keys(ScheduleAInputSchema.shape).sort());
        expect(merged.scheduleA?.investmentInterest?.expensesCents).toBe(
          (baseScheduleA.investmentInterest?.expensesCents ?? 0) + (incomingScheduleA.investmentInterest?.expensesCents ?? 0),
        );
        expect(merged.scheduleA?.mortgagePreDec2017Grandfathered).toBe(
          Boolean(baseScheduleA.mortgagePreDec2017Grandfathered || incomingScheduleA.mortgagePreDec2017Grandfathered),
        );
        const zeroBase = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "mfj",
          state: "NC",
          scheduleA: {
            stateAndLocalTaxesCents: 0,
            mortgageInterestCents: 0,
            charitableCashCents: 0,
            charitableNonCashCents: 0,
            medicalExpensesCents: 0,
            otherItemizedCents: 0,
          },
        });
        const omittedOnly: Partial<ScheduleAInput> = {
          niitAllocableStateTaxCents: 12_300,
          investmentInterest: { expensesCents: 45_000, carryforwardCents: 10_000, electionCents: 0, investmentExpensesCents: 2_000 },
          mortgagePreDec2017AverageBalanceCents: 30_000_000,
          mortgagePostDec2017AverageBalanceCents: 10_000_000,
          mortgagePreDec2017Grandfathered: true,
          otherTaxesCents: 4_000,
          foreignEarnedIncomeExclusionCents: 50_000,
          foreignHousingExclusionCents: 10_000,
          foreignHousingDeductionCents: 5_000,
          possessionIncomeExclusionCents: 7_500,
        };
        const adopted = TaxReturnInputSchema.parse(uiMerge(zeroBase, { scheduleA: omittedOnly }).taxInput);
        expect(adopted.scheduleA?.niitAllocableStateTaxCents).toBe(12_300);
        expect(adopted.scheduleA?.investmentInterest).toEqual(omittedOnly.investmentInterest);
        expect(adopted.scheduleA?.mortgagePreDec2017Grandfathered).toBe(true);
        expect(adopted.scheduleA?.possessionIncomeExclusionCents).toBe(7_500);
      },
    });
  });

  it("flags omitted students on a full Form 8863 in both paths", async () => {
    const base = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      form8863: {
        students: Array.from({ length: 20 }, (_, i) => ({ id: String(i), creditType: "llc", qualifiedExpensesCents: 10000 + i })),
      },
    });
    const result = payloadOf(
      await dispatchLocalSubmitExtraction({
        draft: base,
        documents: [{ form1098Ts: [{ payerOrEmployerName: "College", box1PaymentsReceived: "500.00" }] }],
      }),
    );
    expect(result.needs_review).toMatchObject([{ code: "student_limit" }]);
    expect(result.appliedCount).toBe(0);
    const ui = uiMerge(base, { form8863: { students: [{ id: "new", creditType: "llc", qualifiedExpensesCents: 50000 }] } });
    expect(ui.importWarnings[0]?.message).toContain("omitted");
    expect(ui.taxInput.form8863).toEqual(base.form8863);
  });

  it("flags conflicting Form 1098-T records for the same named student in both MCP and UI paths", async () => {
    const base = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      form8863: {
        students: [
          {
            id: "1098t-0",
            creditType: "aotc",
            qualifiedExpensesCents: 400_000,
            meetsAotcEligibility: true,
            details: { name: "Alex Smith", institution: "State University", received1098T: true, halfTime: true },
          },
        ],
      },
    });
    const mcpResult = payloadOf(
      await dispatchLocalSubmitExtraction({
        draft: base,
        documents: [
          {
            form1098Ts: [
              {
                payerOrEmployerName: "State University",
                recipientName: "Alex Smith",
                box1PaymentsReceived: "3,500.00",
                box8AtLeastHalfTime: true,
              },
            ],
          },
        ],
      }),
    );
    expect(mcpResult.needs_review).toMatchObject([{ code: "form_1098t_student_conflict" }]);
    expect(mcpResult.appliedCount).toBe(0);
    expect(TaxReturnInputSchema.parse(mcpResult.draft).form8863?.students).toHaveLength(1);

    const uiResult = uiMerge(base, {
      form8863: {
        students: [
          {
            id: "1098t-0",
            creditType: "aotc",
            qualifiedExpensesCents: 350_000,
            meetsAotcEligibility: true,
            details: { name: "Alex Smith", institution: "State University", received1098T: true, halfTime: true },
          },
        ],
      },
    });
    expect(uiResult.stats.recordsAdded).toBe(0);
    expect(uiResult.stats.duplicatesSkipped).toBe(1);
    expect(uiResult.taxInput.form8863?.students).toHaveLength(1);
    expect(uiResult.importWarnings.some((w) => w.filename === "Form 1098-T" && w.message.includes("conflicting"))).toBe(true);
  });

  it("reconciles documented Form 3921 detail against a legacy scalar ISO amount conservatively with 1 warning identically to UI mergeIngestBatch", async () => {
    const baseDraft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "CA", isoBargainElementCents: 400_000 });

    const mcpPayload = payloadOf(
      await dispatchLocalSubmitExtraction({
        draft: baseDraft,
        documents: [
          {
            form3921s: [
              {
                payerOrEmployerName: "Acme Corp",
                exercisePricePerShare: "10.00",
                fmvPerShareAtExercise: "35.00",
                sharesTransferred: "100",
              },
            ],
          },
        ],
      }),
    );
    const mcpDraft = TaxReturnInputSchema.parse(mcpPayload.draft);
    const mcpWarnings = z.array(z.object({ code: z.string().optional(), message: z.string() })).parse(mcpPayload.warnings);
    const mcpIsoWarnings = mcpWarnings.filter((w) => w.code === "iso_bargain_element_conflict");

    const uiOutcome = uiMerge(baseDraft, {
      isoBargainElementCents: 250_000,
      isoExercises: [
        {
          id: "local-0-form3921s-0",
          corporation: "Acme Corp",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 35_000_000,
          sharesTransferred: 100,
          bargainElementCents: 250_000,
        },
      ],
    });
    const uiDraft = TaxReturnInputSchema.parse(uiOutcome.taxInput);
    const uiIsoWarnings = uiOutcome.importWarnings.filter((w) => w.message.includes("ISO bargain element"));

    expect(mcpDraft.isoBargainElementCents).toBe(400_000);
    expect(mcpDraft.isoBargainElementCents).toBe(uiDraft.isoBargainElementCents);
    expect(mcpIsoWarnings).toHaveLength(1);
    expect(uiIsoWarnings).toHaveLength(1);
    expect(mcpIsoWarnings[0]?.message).toBe(uiIsoWarnings[0]?.message);
  });

  it("preserves Form 8962 non-overwrite behavior identically in UI and MCP", async () => {
    const baseDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 120_000, slcspCents: 200_000, aptcCents: 50_000 } },
    });
    const incoming8962 = { familySize: 1, annual: { enrollmentPremiumsCents: 999_900, slcspCents: 200_000, aptcCents: 50_000 } };

    const mcpPayload = payloadOf(
      await dispatchLocalSubmitExtraction({
        draft: baseDraft,
        documents: [{ form1095As: [{ annualEnrollmentPremium: "9,999.00", annualSlcsp: "2,000.00", annualAptc: "500.00" }] }],
      }),
    );
    const mcpDraft = TaxReturnInputSchema.parse(mcpPayload.draft);
    const uiOutcome = uiMerge(baseDraft, { form8962: incoming8962 });
    const uiDraft = TaxReturnInputSchema.parse(uiOutcome.taxInput);

    expect(mcpDraft.form8962).toEqual(baseDraft.form8962);
    expect(uiDraft.form8962).toEqual(baseDraft.form8962);
  });
});
