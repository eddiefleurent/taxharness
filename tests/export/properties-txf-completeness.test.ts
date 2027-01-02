import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { dispatchExportToolCall } from "../../src/mcp/core/export-tools.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { txfManualSteps } from "../../src/ui/shared/return-guide.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs"];
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;

function oracleUsd(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString("en-US");
  const rem = String(abs % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}$${dollars}.${rem}`;
}

function ty2025SingleMultiFormRepro(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    scheduleDRateGainConfirmed: true,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 9_500_000,
        box2FedWithheldCents: 1_400_000,
        box3SsWagesCents: 9_500_000,
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        owner: "primary",
        source: "1099-b",
        broker: "Vanguard",
        description: "VTI ETF",
        dateAcquired: "2022-01-15",
        dateSold: "2025-06-10",
        proceedsCents: 1_500_000,
        costBasisCents: 1_000_000,
        term: "long",
        covered: true,
        box4FedWithheldCents: 240_000,
      },
    ],
    scheduleCNetProfitCents: 4_000_000,
    form1099Necs: [
      {
        id: "nec-1",
        owner: "primary",
        payer: "Client LLC",
        box1NonemployeeCompensationCents: 500_000,
        box4FedWithheldCents: 0,
        state: "CA",
        stateWithheldCents: 35_000,
      },
    ],
    formW2Gs: [
      {
        id: "w2g-1",
        owner: "primary",
        payerName: "Bellagio",
        box1GrossWinningsCents: 300_000,
        box4FederalWithholdingCents: 72_000,
        box15StateWithholdingCents: 15_000,
        state: "CA",
      },
    ],
    gamblingWinningsCents: 50_000,
    form1099Ks: [
      {
        id: "k-1",
        owner: "primary",
        payerName: "Stripe",
        box1aGrossAmountCents: 800_000,
        box4FederalWithholdingCents: 192_000,
        box8StateWithholdingCents: 20_000,
        state: "CA",
      },
    ],
    form1099SAs: [
      {
        id: "sa-1",
        owner: "primary",
        payerName: "Fidelity HSA",
        box1GrossDistributionCents: 250_000,
        qualifiedMedicalExpensesCents: 200_000,
      },
    ],
    form1099Qs: [
      {
        id: "q-1",
        owner: "primary",
        payerName: "Vanguard 529",
        box1GrossDistributionCents: 400_000,
        box2EarningsCents: 100_000,
        box3BasisCents: 300_000,
        qualifiedEducationExpensesCents: 200_000,
      },
    ],
    form4797Section1231GainCents: 350_000,
    seHealthInsurance: { owner: "primary", premiumsPaidCents: 420_000 },
    seRetirement: { planType: "sep_ira", owner: "primary", employerContributionCents: 300_000, employeeDeferralCents: 0 },
    iraDeduction: { primary: { traditionalContributionCents: 200_000, coveredByWorkplacePlan: false } },
    educatorExpenses: { primaryExpensesCents: 30_000, primaryEligibleEducator: true },
    studentLoanInterest: { interestPaidCents: 88_016, form1098EReceived: false, disqualified: false },
    reviewedWarnings: ["FORM_1099K_CLASSIFICATION_REVIEW", "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED"],
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
  };
}

describe("TXF completeness manifest and total reconciliation", () => {
  it("reports every omitted form, withholding field, and Schedule 1 adjustment in the TY2025 Single reproduction", () => {
    const draft = ty2025SingleMultiFormRepro();
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);

    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const coverage = describeTxfCoverage(draft, result);
    const steps = txfManualSteps(draft, result, coverage);
    const stepKeys = new Set(steps.map((s) => s.key));
    const noticesText = coverage.manualEntryNotices.join("\n");

    const expectedKeys = [
      "form-w2g",
      "gambling-winnings",
      "form-1099-k",
      "form-1099-sa",
      "form-1099-q",
      "form-4797-1231",
      "se-health-insurance",
      "se-retirement",
      "ira-deduction",
      "educator-expenses",
      "manual-student-loan-interest",
      "form-1099-b-backup-withholding",
      "form-1099-nec-state-withholding",
    ];
    for (const key of expectedKeys) {
      expect(stepKeys.has(key), `missing manual step key ${key}`).toBe(true);
    }

    expect(noticesText).toContain("W-2G");
    expect(noticesText).toContain("$3,000.00");
    expect(noticesText).toContain("$720.00");
    expect(noticesText).toContain("$500.00");
    expect(noticesText).toContain("1099-K");
    expect(noticesText).toContain("$8,000.00");
    expect(noticesText).toContain("$1,920.00");
    expect(noticesText).toContain("1099-SA");
    expect(noticesText).toContain("Form 8889");
    expect(noticesText).toContain("$2,500.00");
    expect(noticesText).toContain("1099-Q");
    expect(noticesText).toContain("$4,000.00");
    expect(noticesText).toContain("Form 4797");
    expect(noticesText).toContain("$3,500.00");
    expect(noticesText).toContain("Self-employed health insurance");
    expect(noticesText).toContain("$4,200.00");
    expect(noticesText).toContain("retirement");
    expect(noticesText).toContain("$3,000.00");
    expect(noticesText).toContain("Traditional IRA");
    expect(noticesText).toContain("$2,000.00");
    expect(noticesText).toContain("Educator expenses");
    expect(noticesText).toContain("$300.00");
    expect(noticesText).toContain("Manual student loan interest");
    expect(noticesText).toContain("$880.16");
    expect(noticesText).toContain("backup withholding");
    expect(noticesText).toContain("$2,400.00");
    expect(noticesText).toContain("1099-NEC");
    expect(noticesText).toContain("$350.00");

    const plan = buildFilingPlan(draft, result);
    const txfOption = plan.options.find((opt) => opt.id === "txf");
    expect(txfOption?.id).toBe("txf");
    for (const notice of coverage.manualEntryNotices) {
      expect(txfOption?.cons ?? []).toContain(notice);
    }

    const mcp = dispatchExportToolCall("taxharness_txf", { input: draft });
    expect(mcp).not.toBeNull();
    expect(mcp!.isError).toBeUndefined();
    const payload = mcp!.structuredContent as { warnings: Array<{ code: string; message: string }>; manualEntryNotices: string[] };
    expect(payload.manualEntryNotices).toEqual(coverage.manualEntryNotices);
    expect(payload.warnings.some((w) => w.code === "TXF_UNEXPORTED_ITEMS")).toBe(true);
  });

  it("does not duplicate manual student loan interest notices when form1098Es already covers N636", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
      form1098Es: [{ id: "e-1", owner: "primary", lenderName: "Nelnet", box1StudentLoanInterestCents: 180_000 }],
      studentLoanInterest: { interestPaidCents: 0, form1098EReceived: true, disqualified: false },
    };
    const result = calculateReturn(draft);
    const coverage = describeTxfCoverage(draft, result);
    const steps = txfManualSteps(draft, result, coverage);
    expect(coverage.categories).toContain("form_1098_e");
    expect(coverage.manualEntryNotices.some((n) => /student loan/i.test(n))).toBe(false);
    expect(steps.some((s) => s.key === "manual-student-loan-interest")).toBe(false);
  });

  it("fails reconcileTxfExport with ExportReconciliationError when withholding, adjustments, or unexported income are unaccounted", () => {
    const draft = ty2025SingleMultiFormRepro();
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const txf = exportTxf(parsed, result);

    const extraWithheldResult = {
      ...result,
      federal: { ...result.federal, totalWithheldCents: result.federal.totalWithheldCents + 50_000 },
    };
    let withheldError: unknown;
    try {
      reconcileTxfExport(parsed, extraWithheldResult, txf);
    } catch (err) {
      withheldError = err;
    }
    expect(withheldError).toBeInstanceOf(ExportReconciliationError);
    expect((withheldError as ExportReconciliationError).issues.some((i) => i.code === "total_fed_withheld_mismatch")).toBe(true);

    const extraAdjResult = { ...result, federal: { ...result.federal, adjustmentsCents: result.federal.adjustmentsCents + 75_000 } };
    let adjError: unknown;
    try {
      reconcileTxfExport(parsed, extraAdjResult, txf);
    } catch (err) {
      adjError = err;
    }
    expect(adjError).toBeInstanceOf(ExportReconciliationError);
    expect((adjError as ExportReconciliationError).issues.some((i) => i.code === "total_adjustments_mismatch")).toBe(true);

    const extraGamblingResult = {
      ...result,
      federal: { ...result.federal, gamblingWinningsCents: (result.federal.gamblingWinningsCents ?? 0) + 10_000 },
    };
    expect(() => reconcileTxfExport(parsed, extraGamblingResult, txf)).toThrow(ExportReconciliationError);

    const extra4797Result = {
      ...result,
      federal: {
        ...result.federal,
        scheduleD: {
          ...result.federal.scheduleD,
          form4797Section1231GainLossCents: result.federal.scheduleD.form4797Section1231GainLossCents + 25_000,
        },
      },
    };
    expect(() => reconcileTxfExport(parsed, extra4797Result, txf)).toThrow(ExportReconciliationError);
  });

  it("property: TY2025 and TY2026 across Single, MFJ, and MFS preserve exact manifest coverage, owner filtering, and total reconciliation", () => {
    function generateCase(rng: SeededRng) {
      const taxYear = rng.pick(YEARS);
      const filingStatus = rng.pick(STATUSES);
      const roundingMode = rng.pick(ROUNDING_MODES);
      const includesSpouse = filingStatus === "mfj";
      const c = (lo: number, hi: number) => rng.cents(lo, hi);

      const primaryW2g = rng.bool(0.5) ? { gross: c(500, 4_000), fed: c(0, 600), state: c(0, 200) } : null;
      const spouseW2g = rng.bool(0.5) ? { gross: c(500, 4_000), fed: c(0, 600), state: c(0, 200) } : null;
      const gamblingCents = rng.bool(0.4) ? c(100, 1_500) : 0;
      const primary1099K = rng.bool(0.5) ? { gross: c(1_000, 8_000), fed: c(0, 900), state: c(0, 300), personal: rng.bool(0.3) } : null;
      const spouse1099K = rng.bool(0.5) ? { gross: c(1_000, 8_000), fed: c(0, 900), state: c(0, 300), personal: rng.bool(0.3) } : null;
      const primarySa = rng.bool(0.45) ? c(200, 3_000) : 0;
      const spouseSa = rng.bool(0.45) ? c(200, 3_000) : 0;
      const primaryQ = rng.bool(0.45) ? c(300, 5_000) : 0;
      const spouseQ = rng.bool(0.45) ? c(300, 5_000) : 0;
      const section1231Cents = rng.bool(0.5) ? (rng.bool(0.6) ? c(500, 6_000) : -c(500, 6_000)) : 0;
      const primaryLotFed = rng.bool(0.5) ? c(100, 2_000) : 0;
      const spouseLotFed = rng.bool(0.5) ? c(100, 2_000) : 0;
      const primaryNecState = rng.bool(0.5) ? c(50, 800) : 0;
      const spouseNecState = rng.bool(0.5) ? c(50, 800) : 0;
      const seHealthOwner = rng.bool(0.65) ? ("primary" as const) : ("spouse" as const);
      const seHealthCents = rng.bool(0.5) ? c(500, 4_000) : 0;
      const seRetOwner = rng.bool(0.65) ? ("primary" as const) : ("spouse" as const);
      const seRetCents = rng.bool(0.5) ? c(500, 3_000) : 0;
      const primaryIraCents = rng.bool(0.5) ? c(500, 3_000) : 0;
      const spouseIraCents = rng.bool(0.5) ? c(500, 3_000) : 0;
      const primaryEdCents = rng.bool(0.5) ? c(50, 300) : 0;
      const spouseEdCents = rng.bool(0.5) ? c(50, 300) : 0;
      const useForm1098E = rng.bool(0.4);
      const manualSliPrimary = !useForm1098E && rng.bool(0.5) ? c(100, 2_000) : 0;
      const manualSliSpouse = !useForm1098E && rng.bool(0.4) ? c(100, 1_500) : 0;

      const draft: TaxReturnInputDraft = {
        taxYear,
        filingStatus,
        roundingMode,
        w2s: [
          { id: "w2-p", owner: "primary", employer: "P Corp", box1WagesCents: c(30_000, 70_000), box2FedWithheldCents: c(2_000, 8_000) },
          { id: "w2-s", owner: "spouse", employer: "S Corp", box1WagesCents: c(20_000, 50_000), box2FedWithheldCents: c(1_000, 6_000) },
        ],
        scheduleCNetProfitCents: 3_000_000,
        spouseScheduleCNetProfitCents: 2_000_000,
        capitalLots: [
          {
            id: "lot-p",
            owner: "primary",
            source: "1099-b",
            broker: "Broker P",
            description: "Stock P",
            dateAcquired: "2023-01-10",
            dateSold: `${taxYear}-05-10`,
            proceedsCents: 1_000_000,
            costBasisCents: 800_000,
            term: "long",
            covered: true,
            ...(primaryLotFed > 0 ? { box4FedWithheldCents: primaryLotFed } : {}),
          },
          {
            id: "lot-s",
            owner: "spouse",
            source: "1099-b",
            broker: "Broker S",
            description: "Stock S",
            dateAcquired: "2023-02-10",
            dateSold: `${taxYear}-06-10`,
            proceedsCents: 900_000,
            costBasisCents: 700_000,
            term: "long",
            covered: true,
            ...(spouseLotFed > 0 ? { box4FedWithheldCents: spouseLotFed } : {}),
          },
        ],
        form1099Necs: [
          {
            id: "nec-p",
            owner: "primary",
            payer: "Client P",
            box1NonemployeeCompensationCents: 400_000,
            ...(primaryNecState > 0 ? { state: "CA", stateWithheldCents: primaryNecState } : {}),
          },
          {
            id: "nec-s",
            owner: "spouse",
            payer: "Client S",
            box1NonemployeeCompensationCents: 300_000,
            ...(spouseNecState > 0 ? { state: "CA", stateWithheldCents: spouseNecState } : {}),
          },
        ],
        formW2Gs: [
          ...(primaryW2g
            ? [
                {
                  id: "w2g-p",
                  owner: "primary" as const,
                  box1GrossWinningsCents: primaryW2g.gross,
                  box4FederalWithholdingCents: primaryW2g.fed,
                  box15StateWithholdingCents: primaryW2g.state,
                },
              ]
            : []),
          ...(spouseW2g
            ? [
                {
                  id: "w2g-s",
                  owner: "spouse" as const,
                  box1GrossWinningsCents: spouseW2g.gross,
                  box4FederalWithholdingCents: spouseW2g.fed,
                  box15StateWithholdingCents: spouseW2g.state,
                },
              ]
            : []),
        ],
        ...(gamblingCents > 0 ? { gamblingWinningsCents: gamblingCents } : {}),
        form1099Ks: [
          ...(primary1099K
            ? [
                {
                  id: "k-p",
                  owner: "primary" as const,
                  box1aGrossAmountCents: primary1099K.gross,
                  box4FederalWithholdingCents: primary1099K.fed,
                  box8StateWithholdingCents: primary1099K.state,
                  isPersonalOrNonBusiness: primary1099K.personal,
                },
              ]
            : []),
          ...(spouse1099K
            ? [
                {
                  id: "k-s",
                  owner: "spouse" as const,
                  box1aGrossAmountCents: spouse1099K.gross,
                  box4FederalWithholdingCents: spouse1099K.fed,
                  box8StateWithholdingCents: spouse1099K.state,
                  isPersonalOrNonBusiness: spouse1099K.personal,
                },
              ]
            : []),
        ],
        form1099SAs: [
          ...(primarySa > 0
            ? [{ id: "sa-p", owner: "primary" as const, box1GrossDistributionCents: primarySa, qualifiedMedicalExpensesCents: primarySa }]
            : []),
          ...(spouseSa > 0
            ? [{ id: "sa-s", owner: "spouse" as const, box1GrossDistributionCents: spouseSa, qualifiedMedicalExpensesCents: spouseSa }]
            : []),
        ],
        form1099Qs: [
          ...(primaryQ > 0
            ? [
                {
                  id: "q-p",
                  owner: "primary" as const,
                  box1GrossDistributionCents: primaryQ,
                  box2EarningsCents: Math.floor(primaryQ / 4),
                  box3BasisCents: primaryQ - Math.floor(primaryQ / 4),
                  qualifiedEducationExpensesCents: primaryQ,
                },
              ]
            : []),
          ...(spouseQ > 0
            ? [
                {
                  id: "q-s",
                  owner: "spouse" as const,
                  box1GrossDistributionCents: spouseQ,
                  box2EarningsCents: Math.floor(spouseQ / 4),
                  box3BasisCents: spouseQ - Math.floor(spouseQ / 4),
                  qualifiedEducationExpensesCents: spouseQ,
                },
              ]
            : []),
        ],
        form4797Section1231GainCents: section1231Cents,
        ...(seHealthCents > 0 ? { seHealthInsurance: { owner: seHealthOwner, premiumsPaidCents: seHealthCents } } : {}),
        ...(seRetCents > 0
          ? {
              seRetirement: {
                planType: "sep_ira" as const,
                owner: seRetOwner,
                employerContributionCents: seRetCents,
                employeeDeferralCents: 0,
              },
            }
          : {}),
        ...(primaryIraCents > 0 || spouseIraCents > 0
          ? {
              iraDeduction: {
                ...(primaryIraCents > 0
                  ? { primary: { traditionalContributionCents: primaryIraCents, coveredByWorkplacePlan: false } }
                  : {}),
                ...(spouseIraCents > 0 ? { spouse: { traditionalContributionCents: spouseIraCents, coveredByWorkplacePlan: false } } : {}),
              },
            }
          : {}),
        ...(primaryEdCents > 0 || spouseEdCents > 0
          ? {
              educatorExpenses: {
                primaryExpensesCents: primaryEdCents,
                spouseExpensesCents: spouseEdCents,
                primaryEligibleEducator: true,
                spouseEligibleEducator: true,
              },
            }
          : {}),
        ...(useForm1098E
          ? { form1098Es: [{ id: "e-p", owner: "primary", box1StudentLoanInterestCents: 150_000 }] }
          : manualSliPrimary > 0 || manualSliSpouse > 0
            ? {
                studentLoanInterest: {
                  interestPaidCents: manualSliPrimary,
                  spouseInterestPaidCents: manualSliSpouse,
                  form1098EReceived: false,
                  disqualified: false,
                },
              }
            : {}),
      };

      const expectedKeys = new Set<string>();
      const activeW2gGross = (primaryW2g?.gross ?? 0) + (includesSpouse ? (spouseW2g?.gross ?? 0) : 0);
      if (activeW2gGross > 0) expectedKeys.add("form-w2g");
      if (gamblingCents > 0) expectedKeys.add("gambling-winnings");
      const active1099KGross = (primary1099K?.gross ?? 0) + (includesSpouse ? (spouse1099K?.gross ?? 0) : 0);
      if (active1099KGross > 0) expectedKeys.add("form-1099-k");
      const activeSaGross = primarySa + (includesSpouse ? spouseSa : 0);
      if (activeSaGross > 0) expectedKeys.add("form-1099-sa");
      const activeQGross = primaryQ + (includesSpouse ? spouseQ : 0);
      if (activeQGross > 0) expectedKeys.add("form-1099-q");
      if (section1231Cents !== 0) expectedKeys.add("form-4797-1231");
      if (seHealthCents > 0 && (includesSpouse || seHealthOwner !== "spouse")) expectedKeys.add("se-health-insurance");
      if (seRetCents > 0 && (includesSpouse || seRetOwner !== "spouse")) expectedKeys.add("se-retirement");
      if (primaryIraCents + (includesSpouse ? spouseIraCents : 0) > 0) expectedKeys.add("ira-deduction");
      if (primaryEdCents + (includesSpouse ? spouseEdCents : 0) > 0) expectedKeys.add("educator-expenses");
      const activeManualSli = manualSliPrimary + (includesSpouse ? manualSliSpouse : 0);
      if (activeManualSli > 0) expectedKeys.add("manual-student-loan-interest");
      const activeLotFed = primaryLotFed + (includesSpouse ? spouseLotFed : 0);
      if (activeLotFed > 0) expectedKeys.add("form-1099-b-backup-withholding");
      const activeNecState = primaryNecState + (includesSpouse ? spouseNecState : 0);
      if (activeNecState > 0) expectedKeys.add("form-1099-nec-state-withholding");

      return { draft, expectedKeys, activeLotFed, activeNecState, activeW2gGross, active1099KGross };
    }

    runProperty({
      name: "txf completeness manifest, owner filtering, and total reconciliation",
      runs: 60,
      baseSeed: 20260701,
      generate: generateCase,
      check: ({ draft, expectedKeys, activeLotFed, activeNecState, activeW2gGross, active1099KGross }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        const steps = txfManualSteps(draft, result, coverage);
        const allManifestKeys = [
          "form-w2g",
          "gambling-winnings",
          "form-1099-k",
          "form-1099-sa",
          "form-1099-q",
          "form-4797-1231",
          "se-health-insurance",
          "se-retirement",
          "ira-deduction",
          "educator-expenses",
          "manual-student-loan-interest",
          "form-1099-b-backup-withholding",
          "form-1099-nec-state-withholding",
        ];
        const actualKeys = new Set(steps.map((s) => s.key));
        for (const key of allManifestKeys) {
          expect(actualKeys.has(key), `step key ${key} mismatch`).toBe(expectedKeys.has(key));
        }

        const joinedNotices = coverage.manualEntryNotices.join("\n");
        if (activeW2gGross > 0) expect(joinedNotices).toContain(oracleUsd(activeW2gGross));
        if (active1099KGross > 0) expect(joinedNotices).toContain(oracleUsd(active1099KGross));
        if (activeLotFed > 0) expect(joinedNotices).toContain(oracleUsd(activeLotFed));
        if (activeNecState > 0) expect(joinedNotices).toContain(oracleUsd(activeNecState));

        const tamperedWithholding = {
          ...result,
          federal: { ...result.federal, totalWithheldCents: result.federal.totalWithheldCents + 100 },
        };
        expect(() => reconcileTxfExport(parsed, tamperedWithholding, txf)).toThrow(ExportReconciliationError);

        const tamperedAdjustments = { ...result, federal: { ...result.federal, adjustmentsCents: result.federal.adjustmentsCents + 100 } };
        expect(() => reconcileTxfExport(parsed, tamperedAdjustments, txf)).toThrow(ExportReconciliationError);
      },
    });
  });

  it("preserves manifest coverage notices on partial drafts via TXF_FALLBACK_KEYS", () => {
    const partialDraft = {
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "bad-w2", owner: "primary" }],
      formW2Gs: [{ id: "w2g-1", owner: "primary", box1GrossWinningsCents: 120_000, box4FederalWithholdingCents: 28_800 }],
      form1099Ks: [{ id: "k-1", owner: "primary", box1aGrossAmountCents: 250_000 }],
      form1099SAs: [{ id: "sa-1", owner: "primary", box1GrossDistributionCents: 90_000 }],
      form1099Qs: [{ id: "q-1", owner: "primary", box1GrossDistributionCents: 150_000 }],
      form4797Section1231GainCents: 175_000,
      seHealthInsurance: { owner: "primary", premiumsPaidCents: 240_000 },
      seRetirement: { planType: "sep_ira", owner: "primary", employerContributionCents: 100_000, employeeDeferralCents: 0 },
      iraDeduction: { primary: { traditionalContributionCents: 150_000 } },
      educatorExpenses: { primaryExpensesCents: 25_000, primaryEligibleEducator: true },
      studentLoanInterest: { interestPaidCents: 60_000, form1098EReceived: false, disqualified: false },
    } as unknown as TaxReturnInputDraft;

    expect(TaxReturnInputSchema.safeParse(partialDraft).success).toBe(false);
    const coverage = describeTxfCoverage(partialDraft);
    const joined = coverage.manualEntryNotices.join("\n");
    expect(joined).toContain("W-2G");
    expect(joined).toContain("$1,200.00");
    expect(joined).toContain("1099-K");
    expect(joined).toContain("1099-SA");
    expect(joined).toContain("1099-Q");
    expect(joined).toContain("Form 4797");
    expect(joined).toContain("Self-employed health insurance");
    expect(joined).toContain("retirement");
    expect(joined).toContain("Traditional IRA");
    expect(joined).toContain("Educator expenses");
    expect(joined).toContain("Manual student loan interest");
  });
});
