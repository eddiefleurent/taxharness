import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildCarryforwardFromReturn, mergeCarryforwardIntoTaxInput, parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { setForm2210Field, setPriorYearTax } from "../../src/ui/review/advanced-edits.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { partitionUploadFiles } from "../../src/ui/upload/carryforward-files.js";
import { UploadPanel } from "../../src/ui/upload/UploadPanel.js";
import { importCarryforwardJson } from "../../src/workspace/carryforward.js";
import { makeRandomReturn, runProperty } from "../helpers/property-harness.js";

describe("UI carryforward JSON import and tech-investor summary cards", () => {
  it("Property: carryforward JSON import round-trips cleanly and merges capital losses, QBI, AMT credit, and Form 2210", () => {
    runProperty({
      name: "carryforward JSON import",
      runs: 25,
      baseSeed: 0xcf00_0001,
      generate: (rng) => ({
        priorReturn: { ...makeRandomReturn(rng), taxYear: 2024 as const },
        currentReturn: { ...makeRandomReturn(rng), taxYear: 2025 as const },
        amtCredit: rng.int(0, 4_000_000),
      }),
      check: ({ priorReturn, currentReturn, amtCredit }) => {
        const priorResult = calculateReturn(priorReturn);
        const payload = buildCarryforwardFromReturn(priorResult, { amtCreditCarryforwardCents: amtCredit });
        const imported = importCarryforwardJson(currentReturn, JSON.stringify(payload));
        const serverParsed = parsePriorYearCarryforward(JSON.stringify(payload));
        const serverMerged = mergeCarryforwardIntoTaxInput(currentReturn, serverParsed.carryforward, { overwriteNonZero: true });
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;
        expect(imported.carryforward).toEqual(serverParsed.carryforward);
        expect(imported.nextInput.priorShortTermLossCarryforwardCents).toBe(serverMerged.priorShortTermLossCarryforwardCents ?? 0);
        expect(imported.nextInput.priorLongTermLossCarryforwardCents).toBe(serverMerged.priorLongTermLossCarryforwardCents ?? 0);
        expect(imported.nextInput.priorQbiLossCarryforwardCents).toBe(serverMerged.priorQbiLossCarryforwardCents ?? 0);
        expect(TaxReturnInputSchema.safeParse(imported.nextInput).success).toBe(true);
        expect(imported.summary).toContain("Imported");
        if (amtCredit > 0) {
          expect(imported.nextInput.priorYearAmtCreditCents).toBe(amtCredit);
        }
        if ((payload.priorYearFederalTaxCents ?? 0) > 0 || payload.priorYearAgiCents !== 0 || payload.filingStatus !== undefined) {
          expect(imported.nextInput.form2210).toEqual({
            priorYearTaxCents: payload.priorYearFederalTaxCents,
            priorYearAgiCents: payload.priorYearAgiCents,
            ...(payload.filingStatus !== undefined ? { priorYearFilingStatus: payload.filingStatus } : {}),
          });
        }
        const baseInvariantCodes = new Set(calculateReturn(currentReturn).invariants.map((i) => i.code));
        const recalculated = calculateReturn(imported.nextInput);
        expect(recalculated.invariants.filter((i) => !baseInvariantCodes.has(i.code))).toEqual([]);
      },
    });
  });

  it("Property: Form 2210 editor edits always preserve schema validity and imported JSON-only keys", () => {
    runProperty({
      name: "Form 2210 editor schema alignment",
      runs: 40,
      baseSeed: 0x2210_ed17,
      generate: (rng) => {
        const detailKind = rng.int(0, 3);
        const steps = Array.from({ length: rng.int(3, 8) }, () => ({
          op: rng.int(0, 2),
          tax: rng.int(0, 3) === 0 ? undefined : rng.int(0, 5_000_000),
          agi: rng.int(0, 3) === 0 ? undefined : rng.int(0, 3) === 0 ? 0 : rng.int(-2_000_000, 30_000_000),
          irs: rng.int(0, 2) === 0 ? true : rng.int(0, 1) === 0 ? false : undefined,
        }));
        return { detailKind, steps };
      },
      check: ({ detailKind, steps }) => {
        const baseForm2210: TaxReturnInputDraft["form2210"] =
          detailKind === 1
            ? { priorYearTaxCents: 100_000, priorYearFilingStatus: "mfj" }
            : detailKind === 2
              ? { priorYearTaxCents: 100_000, priorYearJointTaxAllocationRatio: 0.5 }
              : detailKind === 3
                ? { priorYearTaxCents: 100_000, penaltyTiming: { asOfDate: "2026-04-15", estimatedPayments: [] } }
                : undefined;
        let draft: TaxReturnInputDraft = baseForm2210 ? { ...SAMPLE_2025_INPUT, form2210: baseForm2210 } : { ...SAMPLE_2025_INPUT };
        for (const step of steps) {
          const prevForm = draft.form2210;
          draft =
            step.op === 0
              ? setPriorYearTax(draft, step.tax)
              : step.op === 1
                ? setForm2210Field(draft, "priorYearAgiCents", step.agi)
                : setForm2210Field(draft, "letIrsCalculatePenalty", step.irs);
          expect(TaxReturnInputSchema.safeParse(draft).success).toBe(true);
          if (detailKind === 1 && prevForm?.priorYearFilingStatus !== undefined && draft.form2210 !== undefined) {
            expect(draft.form2210.priorYearFilingStatus).toBe("mfj");
          }
          if (detailKind === 2 && prevForm?.priorYearJointTaxAllocationRatio !== undefined && draft.form2210 !== undefined) {
            expect(draft.form2210.priorYearJointTaxAllocationRatio).toBe(0.5);
          }
          if (detailKind === 3) expect(draft.form2210?.penaltyTiming?.asOfDate).toBe("2026-04-15");
          if (
            detailKind !== 3 &&
            step.op === 0 &&
            step.tax === undefined &&
            (prevForm?.priorYearAgiCents ?? 0) === 0 &&
            prevForm?.letIrsCalculatePenalty !== true
          ) {
            expect(draft.form2210).toBeUndefined();
          }
        }
      },
    });
  });

  it("Property: clearing priorYearTaxCents on a rolled-forward return with zero prior-year AGI and imported metadata drops safe harbor", () => {
    const underpaid: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Tech Co", box1WagesCents: 22_000_000, box2FedWithheldCents: 2_000_000 }],
    };
    const statuses = ["single", "mfj", "mfs", "hoh"] as const;
    runProperty({
      name: "Form 2210 clear rolled-forward prior-year tax",
      runs: 30,
      baseSeed: 0x2210_c1ea,
      generate: (rng) => ({
        priorYearTaxCents: rng.int(0, 2_000_000),
        includeZeroAgi: rng.bool(),
        priorYearFilingStatus: statuses[rng.int(0, statuses.length - 1)] ?? "mfj",
        metaVariant: rng.int(0, 2),
      }),
      check: ({ priorYearTaxCents, includeZeroAgi, priorYearFilingStatus, metaVariant }) => {
        const form2210: TaxReturnInputDraft["form2210"] = {
          priorYearTaxCents,
          ...(includeZeroAgi ? { priorYearAgiCents: 0 } : {}),
          priorYearFilingStatus,
          ...(metaVariant === 1 ? { priorYearJointTaxAllocationRatio: 0.5 } : {}),
          ...(metaVariant === 2 ? { priorYearSpouseSeparateTaxCents: 100_000 } : {}),
        };
        const rolled: TaxReturnInputDraft = { ...underpaid, form2210 };
        const before = calculateReturn(rolled);
        expect(before.federal.form2210?.safeHarborMet).toBe(true);

        const cleared = setPriorYearTax(rolled, undefined);
        expect(TaxReturnInputSchema.safeParse(cleared).success).toBe(true);
        expect(cleared).not.toHaveProperty("form2210");
        expect(cleared.form2210?.priorYearTaxCents).toBeUndefined();

        const after = calculateReturn(cleared);
        expect(after.federal.form2210).toBeUndefined();
        const codes = filingReadiness(cleared, after).reasons.map((r) => r.code);
        expect(codes).toContain("FORM_2210_UNDERPAYMENT_REVIEW");
        expect(codes).not.toContain("FORM_2210_BOX_E_ALLOCATION_ESTIMATE");
      },
    });
  });

  it("rejects malformed or unsupported carryforward JSON and partitions upload files", () => {
    const badJson = importCarryforwardJson(SAMPLE_2025_INPUT, "{not valid json");
    expect(badJson.ok).toBe(false);

    const badVersion = importCarryforwardJson(SAMPLE_2025_INPUT, JSON.stringify({ schemaVersion: 99, priorYearFederalTaxCents: 100 }));
    expect(badVersion.ok).toBe(false);

    const negativeAmount = importCarryforwardJson(
      SAMPLE_2025_INPUT,
      JSON.stringify({ schemaVersion: 1, shortTermLossCarryforwardCents: -100 }),
    );
    expect(negativeAmount.ok).toBe(false);

    const partitioned = partitionUploadFiles([
      { name: "w2.pdf", type: "application/pdf" },
      { name: "carryforward-2024.json", type: "application/json" },
      { name: "brokerage.csv", type: "text/csv" },
      { name: "PRIOR.JSON", type: "" },
    ]);
    expect(partitioned.jsonFiles.map((f) => f.name)).toEqual(["carryforward-2024.json", "PRIOR.JSON"]);
    expect(partitioned.ingestFiles.map((f) => f.name)).toEqual(["w2.pdf", "brokerage.csv"]);
  });

  it("renders SummaryCards and UploadPanel cleanly", () => {
    const simpleResult = calculateReturn(SAMPLE_2025_INPUT);
    const simpleSummaryHtml = renderToStaticMarkup(createElement(SummaryCards, { result: simpleResult }));
    expect(simpleSummaryHtml).not.toContain("summary-tech-investor");
    expect(simpleSummaryHtml).not.toContain("multistate-summary-card");

    const partYearStates: StateResidency[] = [
      { state: "CA", residency: "full_year" },
      { state: "NY", residency: "nonresident", apportionmentRatio: 0.3 },
    ];
    const richInput: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      state: "CA",
      partYearStates,
      isoBargainElementCents: 20_000_000,
      priorYearAmtCreditCents: 500_000,
      form1099Rs: [
        {
          id: "r-1",
          payer: "Fidelity IRA",
          box1GrossDistributionCents: 700_000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "2",
          iraSepSimple: true,
          isRothConversion: true,
          box2bTaxableAmountNotDetermined: true,
          earlyDistributionException: false,
        },
        {
          id: "r-2",
          payer: "Early 401k",
          box1GrossDistributionCents: 500_000,
          box2aTaxableAmountCents: 500_000,
          box4FedWithheldCents: 50_000,
          box7DistributionCode: "1",
          iraSepSimple: false,
          isRothConversion: false,
          box2bTaxableAmountNotDetermined: false,
          earlyDistributionException: false,
        },
      ],
      form8606: {
        nondeductibleBasisCents: 700_000,
        priorBasisCents: 0,
        yearEndTraditionalIraValueCents: 1_400_000,
        traditionalIraDistributionsCents: 0,
        rothConversionCents: 700_000,
      },
      form1099Necs: [
        { id: "nec-1", payer: "Startup Advisory", owner: "primary", box1NonemployeeCompensationCents: 1_500_000, box4FedWithheldCents: 0 },
      ],
      form1099Miscs: [
        {
          id: "misc-1",
          payer: "Patent Royalties",
          box1RentsCents: 0,
          box2RoyaltiesCents: 300_000,
          box3OtherIncomeCents: 0,
          box4FedWithheldCents: 0,
          box8SubstitutePaymentsCents: 0,
          subjectToSeTax: false,
        },
      ],
      form2210: { priorYearTaxCents: 5_000_000, priorYearAgiCents: 20_000_000 },
      capitalLots: [
        ...(SAMPLE_2025_INPUT.capitalLots ?? []),
        {
          id: "espp-1",
          source: "1099-b",
          broker: "E*TRADE",
          description: "ACME ESPP",
          term: "short",
          covered: true,
          proceedsCents: 2_000_000,
          costBasisCents: 1_500_000,
          washSaleDisallowedCents: 0,
          esppOrdinaryIncomeCents: 250_000,
        },
      ],
    };

    const richResult = calculateReturn(richInput);
    expect(richResult.invariants).toEqual([]);

    const richSummaryHtml = renderToStaticMarkup(createElement(SummaryCards, { result: richResult }));
    expect(richSummaryHtml).toContain("summary-tech-investor");
    expect(richSummaryHtml).toContain("summary-amt-card");
    expect(richSummaryHtml).toContain("summary-form8606-card");
    expect(richSummaryHtml).toContain("summary-form2210-card");
    expect(richSummaryHtml).toContain("summary-penalty-card");
    expect(richSummaryHtml).toContain("multistate-summary-card");
    expect(richSummaryHtml).toContain("Multi-State (2)");

    const uploadHtml = renderToStaticMarkup(
      createElement(UploadPanel, {
        files: [],
        loading: false,
        names: { primary: "", spouse: "" },
        focusUpload: false,
        compact: false,

        carryforwardStatus: {
          kind: "success",
          message: "Imported 2024 carryforward JSON.",
          warnings: ["Prior-year AMT credit carryforward imported for review (Form 8801)."],
        },

        onNamesChange: () => undefined,
        onAddFiles: () => undefined,
        onRemoveFile: () => undefined,
        onProcess: () => undefined,
      }),
    );
    expect(uploadHtml).toContain("upload-privacy-reassurance");
    expect(uploadHtml).not.toContain("upload-privacy-consent");
    expect(uploadHtml).toContain(".json");
    expect(uploadHtml).toContain("carryforward-import-status");
    expect(uploadHtml).toContain("Imported 2024 carryforward JSON.");

    const pdfUploadHtml = renderToStaticMarkup(
      createElement(UploadPanel, {
        files: [new File(["%PDF-1.4"], "w2.pdf", { type: "application/pdf" })],
        loading: false,
        names: { primary: "", spouse: "" },
        focusUpload: false,
        compact: false,

        onNamesChange: () => undefined,
        onAddFiles: () => undefined,
        onRemoveFile: () => undefined,
        onProcess: () => undefined,
      }),
    );
    expect(pdfUploadHtml).not.toContain("upload-privacy-consent");
    expect(pdfUploadHtml).toContain("Process 1 file");
  });
});
