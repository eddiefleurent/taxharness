import { Window } from "happy-dom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatUsd as exportFormatUsd } from "../../src/export/transfer-sheet.js";
import { formatUsd, sumSafeCents } from "../../src/tax/core/money.js";
import { TAX_PARAMS } from "../../src/tax/core/params.js";
import { type CapitalLot, FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { directForeignTaxCreditCapCents, socialSecurityWithholdingByOwner } from "../../src/tax/credits.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.js";
import { applyWashSaleChains } from "../../src/tax/wash-sale-chains.js";
import { analyzeCrossAccountWashSales } from "../../src/tax/wash-sale-ledger.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { WorkspaceBanners } from "../../src/ui/workbench/WorkspaceChrome.js";
import type { WorkspaceTab } from "../../src/ui/workbench/workspace-context.js";
import { makeRandomReturn, runProperty, type SeededRng } from "../helpers/property-harness.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

function parse(markup: string): Document {
  const win = new Window();
  win.document.body.innerHTML = markup;
  return win.document as unknown as Document;
}

describe("Property: USD formatting and engine warnings never emit raw integer cents", () => {
  it("formatUsd in tax/money and export/transfer-sheet are identical and format cents accurately", () => {
    expect(exportFormatUsd).toBe(formatUsd);
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(650_000)).toBe("$6,500.00");
    expect(formatUsd(-123_456)).toBe("-$1,234.56");
    expect(formatUsd(5)).toBe("$0.05");

    runProperty({
      name: "formatUsd formats any integer cent amount with two decimal places and sign",
      baseSeed: 0xc0ffee,
      runs: 100,
      generate: (rng) => rng.int(-50_000_000, 50_000_000),
      check: (cents) => {
        const formatted = formatUsd(cents);
        expect(formatted).toMatch(/^-?\$\d{1,3}(?:,\d{3})*\.\d{2}$/);
        const digits = Number(formatted.replace(/[^0-9]/g, ""));
        expect(digits).toBe(Math.abs(cents));
        expect(formatted.startsWith("-")).toBe(cents < 0);
      },
    });
  });

  it("no engine warning emits raw integer cents across randomized returns with triggers", () => {
    runProperty({
      name: "engine warnings always format currency as USD instead of raw cents",
      baseSeed: 0x2441,
      runs: 80,
      generate: (rng): TaxReturnInputDraft => {
        const base = makeRandomReturn(rng);
        return {
          ...base,
          filingStatus: rng.pick(FILING_STATUSES),
          state: "NC",
          w2s: [
            ...(base.w2s ?? []),
            {
              id: "w2-missing-state",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: rng.cents(3_000_000, 12_000_000),
              box2FedWithheldCents: rng.cents(100_000, 500_000),
              box10DependentCareBenefitsCents: rng.cents(600_000, 900_000),
              state: "",
              box17StateWithheldCents: rng.cents(50_000, 900_000),
            },
          ],
          dependentCareQualifyingPersons: 1,
          dependentCareExpensesCents: rng.cents(200_000, 500_000),
          hsa: { coverage: "self", age55OrOlder: false, directContributionsCents: rng.cents(500_000, 900_000) },
          isoBargainElementCents: rng.cents(10_000_000, 30_000_000),
        };
      },
      check: (input) => {
        const result = calculateReturn(input);
        for (const warning of result.warnings) {
          expect(warning.message).not.toMatch(/\d+\s+cents\b/i);
        }
        const uncredited = result.warnings.find((w) => w.code === "W2_STATE_WITHHOLDING_WITHOUT_STATE");
        expect(uncredited?.message).toMatch(/\$[\d,]+\.\d{2} not credited/);
        const care = result.warnings.find((w) => w.code === "FORM_2441_TAXABLE_EMPLOYER_BENEFITS");
        if (care) {
          expect(care.message).toMatch(/Taxable employer dependent care benefits: \$[\d,]+\.\d{2}\./);
        }
      },
    });
  });

  it("formats $2,200.00 not credited in ReviewQueueRail when W-2 #1 Box 15 state is cleared on sample return", () => {
    const input: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      w2s: (SAMPLE_2025_INPUT.w2s ?? []).map((w2, index) => (index === 0 ? { ...w2, state: "" } : w2)),
    };
    const result = calculateReturn(input);
    const noop = () => undefined;
    const { items } = buildReviewQueue({ input, result, readiness: null, openFindings: [], audit: [], importWarnings: [] });
    const markup = renderToStaticMarkup(
      createElement(ReviewQueueRail, {
        items,
        activeIndex: 0,
        onSelect: noop,
        onPrevious: noop,
        onNext: noop,
        onConfirmFinding: noop,
        onConfirmW2Owner: noop,
      }),
    );
    expect(markup).toContain("$2,200.00 not credited");
    expect(markup).not.toContain("220000 cents");
  });

  function capitalLot(input: {
    id: string;
    symbol: string;
    source: "1099-b" | "crypto";
    accountId: string;
    broker: string;
    dateAcquired?: string;
    dateSold?: string;
    proceedsCents: number;
    costBasisCents: number;
    quantity?: number;
    covered?: boolean;
    reportedOn1099B?: boolean;
  }): CapitalLot {
    return {
      id: input.id,
      source: input.source,
      broker: input.broker,
      description: input.symbol,
      symbol: input.symbol,
      accountId: input.accountId,
      ...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
      term: "short",
      covered: input.covered ?? true,
      ...(input.reportedOn1099B !== undefined ? { reportedOn1099B: input.reportedOn1099B } : {}),
      ...(input.dateAcquired !== undefined ? { dateAcquired: input.dateAcquired } : {}),
      ...(input.dateSold !== undefined ? { dateSold: input.dateSold } : {}),
      proceedsCents: input.proceedsCents,
      costBasisCents: input.costBasisCents,
      washSaleDisallowedCents: 0,
    };
  }

  function guardTriggeringInput(rng: SeededRng): { input: TaxReturnInputDraft; foreignVariant: "carryforward" | "cap" } {
    const foreignVariant = rng.pick(["carryforward", "cap"] as const);
    const lossProceeds = rng.cents(1, 400);
    const chainProceeds = rng.cents(1, 400);
    const chainLossCents = rng.cents(1, 5_000);
    const duplicateProceeds = rng.cents(1_500, 9_000);
    const mismatchProceeds = rng.cents(5_000, 9_000);
    return {
      foreignVariant,
      input: {
        taxYear: 2025,
        filingStatus: "mfj",
        state: "NC",
        roundingMode: "cents",
        w2s: [
          {
            id: "w2-primary",
            owner: "primary",
            employer: "Acme",
            box1WagesCents: rng.cents(1_000, 20_000),
            box2FedWithheldCents: 0,
            socialSecurityTaxWithheldCents: rng.cents(12_000, 30_000),
            state: "",
            box17StateWithheldCents: rng.cents(100, 5_000),
          },
          {
            id: "w2-spouse-a",
            owner: "spouse",
            employer: "Beta",
            box1WagesCents: rng.cents(1_000, 10_000),
            box2FedWithheldCents: 0,
            socialSecurityTaxWithheldCents: rng.cents(6_000, 9_000),
            ownerUncertain: true,
            state: "NC",
            box17StateWithheldCents: 0,
          },
          {
            id: "w2-spouse-b",
            owner: "spouse",
            employer: "Gamma",
            box1WagesCents: rng.cents(1_000, 10_000),
            box2FedWithheldCents: 0,
            socialSecurityTaxWithheldCents: rng.cents(6_000, 9_000),
            ownerUncertain: true,
            state: "NC",
            box17StateWithheldCents: 0,
          },
        ],
        form1099Divs: [
          {
            id: "div-ftc",
            payer: "Payer",
            box1aOrdinaryDividendsCents: 0,
            box7ForeignTaxPaidCents: foreignVariant === "cap" ? rng.cents(700, 2_000) : 0,
          },
        ],
        priorForeignTaxCreditCarryforwardCents: foreignVariant === "carryforward" ? rng.cents(100, 500) : 0,
        adjustmentsToIncomeCents: rng.cents(1, 300),
        itemizedDeductionsCents: rng.cents(1, 1_000),
        form1099Rs: [
          { id: "r-1", payer: "Payer", box1GrossDistributionCents: rng.cents(1, 500), state: "", stateWithheldCents: rng.cents(1, 100) },
        ],
        capitalLots: [
          capitalLot({
            id: "wash-loss",
            symbol: "WASH",
            source: "1099-b",
            accountId: "A-1",
            broker: "Schwab",
            dateAcquired: "2024-12-01",
            dateSold: "2025-01-10",
            proceedsCents: lossProceeds,
            costBasisCents: lossProceeds + rng.cents(1, 5_000),
            quantity: 10,
          }),
          capitalLot({
            id: "wash-replacement",
            symbol: "WASH",
            source: "1099-b",
            accountId: "B-2",
            broker: "Fidelity",
            dateAcquired: "2025-01-15",
            dateSold: "2025-12-01",
            proceedsCents: rng.cents(500, 2_000),
            costBasisCents: rng.cents(100, 400),
          }),
          capitalLot({
            id: "chain-loss",
            symbol: "CHAIN",
            source: "1099-b",
            accountId: "A-1",
            broker: "Schwab",
            dateAcquired: "2024-12-01",
            dateSold: "2025-01-10",
            proceedsCents: chainProceeds,
            costBasisCents: chainProceeds + chainLossCents,
            quantity: 10,
          }),
          capitalLot({
            id: "chain-replacement",
            symbol: "CHAIN",
            source: "1099-b",
            accountId: "B-2",
            broker: "Fidelity",
            dateAcquired: "2025-01-15",
            dateSold: "2025-12-01",
            proceedsCents: rng.cents(500, 2_000),
            costBasisCents: rng.cents(100, 400),
            quantity: 10,
          }),
          capitalLot({
            id: "duplicate-reported",
            symbol: "DUP",
            source: "crypto",
            accountId: "C-3",
            broker: "Coinbase",
            dateSold: "2025-03-01",
            proceedsCents: duplicateProceeds,
            costBasisCents: 100_000,
            quantity: 1,
            reportedOn1099B: true,
          }),
          capitalLot({
            id: "duplicate-csv",
            symbol: "DUP",
            source: "crypto",
            accountId: "C-3",
            broker: "Coinbase",
            dateSold: "2025-03-01",
            proceedsCents: duplicateProceeds,
            costBasisCents: 100_000,
            quantity: 1,
            reportedOn1099B: false,
          }),
          capitalLot({
            id: "mismatch-reported",
            symbol: "MIS",
            source: "crypto",
            accountId: "D-4",
            broker: "Kraken",
            dateSold: "2025-03-02",
            proceedsCents: mismatchProceeds,
            costBasisCents: 100_000,
            quantity: 1,
            reportedOn1099B: true,
          }),
          capitalLot({
            id: "mismatch-csv",
            symbol: "MIS",
            source: "crypto",
            accountId: "D-4",
            broker: "Kraken",
            dateSold: "2025-03-02",
            proceedsCents: mismatchProceeds - rng.cents(500, 1_000),
            costBasisCents: 100_000,
            quantity: 1,
            reportedOn1099B: false,
          }),
          capitalLot({
            id: "missing-basis",
            symbol: "MB",
            source: "crypto",
            accountId: "C-3",
            broker: "Coinbase",
            dateSold: "2025-03-03",
            proceedsCents: rng.cents(100, 5_000),
            costBasisCents: 0,
            quantity: 1,
            covered: false,
            reportedOn1099B: true,
          }),
          capitalLot({
            id: "bad-date-lot",
            symbol: "BADDATE",
            source: "1099-b",
            accountId: "A-1",
            broker: "Schwab",
            dateAcquired: "2024-01-01",
            dateSold: "02/30/2025",
            proceedsCents: 100,
            costBasisCents: 100,
          }),
          capitalLot({
            id: "date-order-lot",
            symbol: "ORDER",
            source: "1099-b",
            accountId: "A-1",
            broker: "Schwab",
            dateAcquired: "2025-05-01",
            dateSold: "2025-04-01",
            proceedsCents: 100,
            costBasisCents: 100,
          }),
        ],
      },
    };
  }

  function rawNumberRuns(message: string): string[] {
    const stripped = message
      .replace(/-?\$[\d,]+\.\d{2}/g, " ")
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
      .replace(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, " ")
      .replace(/\b(?:Form|Schedule|Box|TY|Rev\. Rul\.|IRC section|section|Line)\s*[A-Za-z]?-?\d+(?:[A-Za-z]|-?\d+)*(?:\([a-z]\))?/gi, " ")
      .replace(/\b(?:19|20)\d{2}\b/g, " ")
      .replace(/\b\d+\s*%/g, " ")
      .replace(/\b[A-Za-z]+-\d+\b/g, " ");
    return [...stripped.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) => match[0]).filter((run) => !/^\d{1,2}$/.test(run));
  }

  it("keeps years, dates and share counts out of the raw-number allowlist while flagging bare cents", () => {
    expect(rawNumberRuns("Capital lot (z-early): acquired 2025-05-01 is after sale date 2025-04-01 (2025) (30 shares).")).toEqual([]);
    expect(rawNumberRuns("Form 1099-DA lot x (TY2025) reports 100% of proceeds; see Box 17 and record 2.")).toEqual([]);
    expect(rawNumberRuns("The excess Social Security credit of 1908180 is not claimed.")).toEqual(["1908180"]);
    expect(rawNumberRuns("Form 1099-DA proceeds mismatch by (91151).")).toEqual(["91151"]);
  });

  it("formats every guard and capital warning amount as USD for randomized trigger sets", () => {
    runProperty({
      name: "guard and capital warning amounts are USD formatted",
      baseSeed: 0x5eed_c0de,
      runs: 60,
      generate: guardTriggeringInput,
      check: ({ input, foreignVariant }) => {
        const parsedInput = TaxReturnInputSchema.parse(input);
        const result = calculateReturn(input);
        const messages = [...result.warnings, ...result.invariants];
        const codes = new Set(messages.map((message) => message.code));
        for (const code of [
          "FTC_FORM_1116_REQUIRED",
          "LUMP_SUM_ITEMIZED_DEDUCTIONS",
          "LUMP_SUM_ADJUSTMENTS_TO_INCOME",
          "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY",
          "EXCESS_SOCIAL_SECURITY_UNCONFIRMED",
          "W2_OWNER_UNCONFIRMED",
          "W2_STATE_MISSING",
          "FORM_1099_STATE_MISSING",
          "CROSS_ACCOUNT_WASH_SALE_POSSIBLE",
          "WASH_SALE_CHAIN_APPLIED",
          "FORM_1099_DA_DUPLICATE_DISPOSAL",
          "FORM_1099_DA_PROCEEDS_MISMATCH",
          "FORM_1099_DA_MISSING_BASIS",
          "CAPITAL_LOT_INVALID_DATE",
          "CAPITAL_LOT_DATE_ORDER",
        ]) {
          expect(codes.has(code), `${code} should trigger (${foreignVariant})`).toBe(true);
        }
        const expectRendered = (code: string, cents: number, times: number) => {
          const rendered = formatUsd(cents);
          const built = messages
            .filter((item) => item.code === code)
            .map((item) => item.message)
            .join("\n");
          const occurrences = built.split(rendered).length - 1;
          expect(occurrences, `${code} should render ${rendered} ${times} time(s) (${foreignVariant}): ${built}`).toBe(times);
        };
        for (const item of messages) {
          expect(rawNumberRuns(item.message), item.message).toEqual([]);
          expect(item.message).not.toMatch(/\b\d+\s+cents\b/i);
          expect(item.message).not.toMatch(/\$\d{4,}/);
          for (const amount of item.message.match(/-?\$[\d,]+\.\d{2}/g) ?? []) {
            expect(amount).toMatch(/^-?\$\d{1,3}(?:,\d{3})*\.\d{2}$/);
          }
        }

        const paidForeignTaxCents = sumSafeCents(parsedInput.form1099Divs.map((div) => div.box7ForeignTaxPaidCents));
        if (foreignVariant === "carryforward") {
          expectRendered("FTC_FORM_1116_REQUIRED", parsedInput.priorForeignTaxCreditCarryforwardCents, 1);
        } else {
          expectRendered("FTC_FORM_1116_REQUIRED", paidForeignTaxCents, 1);
          expectRendered("FTC_FORM_1116_REQUIRED", directForeignTaxCreditCapCents(parsedInput.filingStatus), 2);
        }
        expectRendered("LUMP_SUM_ITEMIZED_DEDUCTIONS", parsedInput.itemizedDeductionsCents, 1);
        expectRendered("LUMP_SUM_ADJUSTMENTS_TO_INCOME", parsedInput.adjustmentsToIncomeCents, 1);
        expectRendered("FORM_1099_STATE_MISSING", parsedInput.form1099Rs[0]?.stateWithheldCents ?? 0, 1);

        const socialSecurityOwners = socialSecurityWithholdingByOwner(parsedInput.w2s, TAX_PARAMS[parsedInput.taxYear]);
        const refundOwner = socialSecurityOwners.find((owner) => owner.employerMustRefundCents > 0);
        expect(refundOwner?.employerMustRefundCents ?? 0).toBeGreaterThan(0);
        expectRendered("SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY", refundOwner?.withheldCents ?? 0, 1);
        expectRendered("SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY", refundOwner?.employerMustRefundCents ?? 0, 1);
        const suppressedOwner = socialSecurityOwners.find((owner) => owner.suppressedCents > 0);
        expect(suppressedOwner?.suppressedCents ?? 0).toBeGreaterThan(0);
        expectRendered("EXCESS_SOCIAL_SECURITY_UNCONFIRMED", suppressedOwner?.suppressedCents ?? 0, 1);

        const washMatch = analyzeCrossAccountWashSales(parsedInput.capitalLots, parsedInput.capitalAcquisitions).matches.find(
          (match) => match.lossLotId === "wash-loss",
        );
        expect(washMatch?.disallowedLossCents ?? 0).toBeGreaterThan(0);
        expectRendered("CROSS_ACCOUNT_WASH_SALE_POSSIBLE", washMatch?.disallowedLossCents ?? 0, 1);
        const chainLink = applyWashSaleChains(parsedInput.capitalLots, parsedInput.capitalAcquisitions).links[0];
        expect(chainLink?.disallowedLossCents ?? 0).toBeGreaterThan(0);
        expectRendered("WASH_SALE_CHAIN_APPLIED", chainLink?.disallowedLossCents ?? 0, 1);

        const reconciled = reconcileForm1099DA(parsedInput.capitalLots);
        const duplicate = reconciled.duplicateDisposals[0];
        expect(duplicate?.reportedProceedsCents ?? 0).toBeGreaterThan(0);
        const duplicateAmounts = new Map<number, number>();
        for (const cents of [duplicate?.reportedProceedsCents ?? 0, duplicate?.csvProceedsCents ?? 0]) {
          duplicateAmounts.set(cents, (duplicateAmounts.get(cents) ?? 0) + 1);
        }
        for (const [cents, times] of duplicateAmounts) {
          expectRendered("FORM_1099_DA_DUPLICATE_DISPOSAL", cents, times);
        }
        const mismatch = reconciled.proceedsMismatches[0];
        expect(mismatch?.proceedsDiffCents ?? 0).toBeGreaterThan(0);
        expectRendered("FORM_1099_DA_PROCEEDS_MISMATCH", mismatch?.reportedProceedsCents ?? 0, 1);
        expectRendered("FORM_1099_DA_PROCEEDS_MISMATCH", mismatch?.csvProceedsCents ?? 0, 1);
        expectRendered("FORM_1099_DA_PROCEEDS_MISMATCH", mismatch?.proceedsDiffCents ?? 0, 1);
        const missingBasis = reconciled.missingBasisLots[0];
        expect(missingBasis?.proceedsCents ?? 0).toBeGreaterThan(0);
        expectRendered("FORM_1099_DA_MISSING_BASIS", missingBasis?.proceedsCents ?? 0, 1);
      },
    });
  });
});

describe("Warning surface deduplication across WorkspaceBanners, ReviewQueueBar, ReturnBar, and ReturnResultsSection", () => {
  const sampleWithFinding: TaxReturnInputDraft = {
    ...SAMPLE_2025_INPUT,
    w2s: (SAMPLE_2025_INPUT.w2s ?? []).map((w2, index) => (index === 0 ? { ...w2, state: "", ownerUncertain: true } : w2)),
  };
  const result = calculateReturn(sampleWithFinding);
  const openFindings = reviewFindingsForW2s(sampleWithFinding.w2s, []);

  function renderWorkspaceSurfaces(tab: WorkspaceTab) {
    const noop = () => undefined;
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(ReturnBar, {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "NC",
          roundingMode: "cents",
          loading: false,
          hasReturn: true,
          hasResult: true,
          exportMode: "ready",
          busy: null,
          onOptionsChange: noop,
          onExport: noop,
          onExport8949: noop,
        }),
        createElement(WorkspaceBanners, {
          calculating: false,
          readiness: null,
          exportMode: "ready",
          showFindings: result !== null && tab !== "review",
          openFindings,
          error: null,
          canRetry: false,
          ingestNotice: null,
          onReview: noop,
          onJump: noop,
          onRetry: noop,
        }),
        createElement(ReturnResultsHarness, {
          tab,
          onTabChange: noop,
          taxInput: sampleWithFinding,
          result,
          readiness: null,
          reviewVersion: 0,
          openFindings,
          audit: [],
          importWarnings: [],
          totalCostUsd: 0,
          transferLines: [],
          onJump: noop,
          onChange: noop,
          onOptionsChange: noop,
          onAddMissingFiles: noop,
          onConfirmFinding: noop,
          onAudit: noop,
        }),
      ),
    );
    return parse(html);
  }

  it("renders a single unified NextActionBar and zero duplicate review findings or readiness strips on the review tab", () => {
    const doc = renderWorkspaceSurfaces("review");
    expect(doc.querySelectorAll('section[aria-label="Review findings"]')).toHaveLength(0);
    expect(doc.querySelectorAll('[data-testid="readiness-strip"]')).toHaveLength(0);
    const actionBars = doc.querySelectorAll('[data-testid="next-action-bar"]');
    expect(actionBars).toHaveLength(1);
    expect(actionBars[0]!.textContent).toContain("Start guided review");
  });

  it("renders a single unified NextActionBar with one primary CTA on non-review tabs", () => {
    for (const tab of ["documents", "results", "file"] as const) {
      const doc = renderWorkspaceSurfaces(tab);
      expect(doc.querySelectorAll('section[aria-label="Review findings"]')).toHaveLength(0);
      expect(doc.querySelectorAll('[data-testid="readiness-strip"]')).toHaveLength(0);
      const actionBars = doc.querySelectorAll('[data-testid="next-action-bar"]');
      expect(actionBars).toHaveLength(1);
      expect(actionBars[0]!.querySelectorAll('[data-testid="next-action-cta"]')).toHaveLength(1);
      expect(actionBars[0]!.querySelector('[data-testid="review-queue-toggle"]')).not.toBeNull();
    }
  });

  it("renders state estimate caveats only in SummaryCards once calculated and not in ReturnBar", () => {
    const doc = renderWorkspaceSurfaces("review");
    expect(doc.querySelectorAll('section[aria-label="Return setup and export"] .export-note')).toHaveLength(0);
    expect(doc.querySelectorAll('[aria-label="State estimate caveats"]')).toHaveLength(1);
  });
});
