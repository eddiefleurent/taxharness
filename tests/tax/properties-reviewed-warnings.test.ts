import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { type MergeBase, mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { createInitialReturnDocument, reduceReturnDocument } from "../../src/ui/draft/return-state.js";
import { inputAfterEdit } from "../../src/workspace/return-edits.js";
import { cleanReturn, confirmableFederalWarningCases } from "../helpers/warning-readiness-fixtures.js";

const HSA_WARNING_CODE = "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED";

function sampleCarryoverLedger(reviewed: boolean): NonNullable<TaxReturnInputDraft["carryoverLedger"]> {
  return {
    version: 1,
    sourceYear: 2024,
    provenance: "user_attested",
    reviewed,
    entries: [{ kind: "shortTerm", amountCents: 150_000, provenance: "user_attested" }],
    expectedDocuments: [{ form: "interest", issuer: "Muni Bank" }],
    warnings: ["Verify prior-year carryover balances against prior return."],
  };
}

function multiGateDraft(): TaxReturnInputDraft {
  return cleanReturn({
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 22_000_000, box2FedWithheldCents: 2_000_000 }],
    form1099Ints: [
      {
        id: "int-1",
        payer: "Muni Bank",
        box1InterestCents: 0,
        box8TaxExemptInterestCents: 3_000_000,
        box9PrivateActivityBondInterestCents: 3_000_000,
      },
    ],
    form1099SAs: [
      {
        id: "sa-1",
        payerName: "HSA Bank",
        owner: "primary",
        accountType: "hsa",
        box1GrossDistributionCents: 150_000,
        distributionCode: "1",
      },
    ],
    carryoverLedger: sampleCarryoverLedger(false),
  });
}

function applyEdit(state: ReturnType<typeof createInitialReturnDocument>, mutate: (input: TaxReturnInputDraft) => TaxReturnInputDraft) {
  if (state.kind !== "loaded") throw new Error("Expected loaded return");
  const nextInput = mutate(state.taxInput);
  const edited = inputAfterEdit(state.taxInput, nextInput);
  const result = calculateReturn(edited);
  const nextState = reduceReturnDocument(state, { type: "apply_calculation", taxInput: edited, result });
  if (nextState.kind !== "loaded") throw new Error("Expected loaded edited return");
  return { state: nextState, result };
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += 1) {
    const current = items[i];
    if (current === undefined) continue;
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) out.push([current, ...tail]);
  }
  return out;
}

function mergeBaseFor(taxInput: TaxReturnInputDraft): MergeBase {
  return { taxInput, audit: [], importWarnings: [], totalCostUsd: 0 };
}

it.each(confirmableFederalWarningCases())("reopens $code after a return edit", ({ code, draft }) => {
  const result = calculateReturn(draft);
  const initial = createInitialReturnDocument({ taxInput: draft, result });
  const reviewed = { ...draft, reviewedWarnings: [code] };
  const confirmed = reduceReturnDocument(initial, { type: "apply_calculation", taxInput: reviewed, result });
  if (confirmed.kind !== "loaded") throw new Error("Missing return");
  expect(filingReadiness(confirmed.taxInput, result).reasons.some((reason) => reason.code === code)).toBe(false);
  const taxInput = { ...confirmed.taxInput, w2s: draft.w2s?.map((row) => ({ ...row, box2FedWithheldCents: 123456 })) };
  const recalculated = calculateReturn(taxInput);
  const edited = reduceReturnDocument(confirmed, { type: "apply_calculation", taxInput, result: recalculated });
  if (edited.kind !== "loaded") throw new Error("Missing edited return");
  const reason = filingReadiness(edited.taxInput, recalculated).reasons.find((item) => item.code === code);
  expect(reason?.confirmable).toBe(true);
  expect(reason?.message).not.toMatch(/scheduleC[A-Z]|reviewedWarnings/);
  expect(evaluateExportGate(edited.taxInput, recalculated).ok).toBe(false);
});

describe("scoped export gate invalidation", () => {
  it("strips reviewedWarnings when previous is null", () => {
    const next: TaxReturnInputDraft = {
      ...multiGateDraft(),
      reviewedWarnings: [HSA_WARNING_CODE],
      privateActivityBondAmtConfirmed: true,
      carryoverLedger: sampleCarryoverLedger(true),
    };
    const edited = inputAfterEdit(null, next);
    expect(Object.hasOwn(edited, "reviewedWarnings")).toBe(false);
    expect(edited.privateActivityBondAmtConfirmed).toBe(true);
    expect(edited.carryoverLedger?.reviewed).toBe(true);
  });

  it("preserves sibling export gate confirmations across all 24 resolution orders", () => {
    const steps = ["warning", "form2210", "pab", "carryover"] as const;
    for (const order of permutations(steps)) {
      const draft = multiGateDraft();
      let state = createInitialReturnDocument({ taxInput: draft, result: calculateReturn(draft) });
      for (const step of order) {
        if (step === "warning") {
          ({ state } = applyEdit(state, (input) => ({ ...input, reviewedWarnings: [HSA_WARNING_CODE] })));
        } else if (step === "form2210") {
          ({ state } = applyEdit(state, (input) => ({
            ...input,
            form2210: {
              priorYearTaxCents: 6_000_000,
              priorYearAgiCents: 22_000_000,
              penaltyTiming: { estimatedPayments: [{ date: "2025-06-15", amountCents: 500_000 }], asOfDate: "2026-04-15" },
            },
          })));
        } else if (step === "pab") {
          ({ state } = applyEdit(state, (input) => ({
            ...input,
            privateActivityBondExcludedCents: 500_000,
            privateActivityBondAmtConfirmed: true,
          })));
        } else {
          ({ state } = applyEdit(state, (input) => ({
            ...input,
            carryoverLedger: input.carryoverLedger ? { ...input.carryoverLedger, reviewed: true } : undefined,
          })));
        }
      }
      if (state.kind !== "loaded") throw new Error("Expected loaded state");
      const calc = calculateReturn(state.taxInput);
      expect(state.taxInput.reviewedWarnings, order.join("->")).toEqual([HSA_WARNING_CODE]);
      expect(state.taxInput.privateActivityBondAmtConfirmed, order.join("->")).toBe(true);
      expect(state.taxInput.carryoverLedger?.reviewed, order.join("->")).toBe(true);
      expect(filingReadiness(state.taxInput, calc).status, order.join("->")).toBe("ready");
      expect(evaluateExportGate(state.taxInput, calc).ok, order.join("->")).toBe(true);
    }
  });

  it("invalidates privateActivityBondAmtConfirmed when reported bond interest changes but not on exclusion-only edits", () => {
    const base = cleanReturn({
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 18_000_000, box2FedWithheldCents: 5_000_000 }],
      privateActivityBondInterestCents: 100_000,
      privateActivityBondAmtConfirmed: true,
      form1099Ints: [
        {
          id: "int-1",
          payer: "Muni Bank",
          box1InterestCents: 0,
          box8TaxExemptInterestCents: 3_000_000,
          box9PrivateActivityBondInterestCents: 3_000_000,
        },
      ],
      form1099Divs: [
        {
          id: "div-1",
          payer: "Muni Fund",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: 200_000,
          box13SpecifiedPrivateActivityBondInterestCents: 200_000,
        },
      ],
    });
    const doc = createInitialReturnDocument({ taxInput: base, result: calculateReturn(base) });

    const excludedEdit = applyEdit(doc, (input) => ({ ...input, privateActivityBondExcludedCents: 500_000 }));
    expect(excludedEdit.state.taxInput.privateActivityBondAmtConfirmed).toBe(true);
    expect(evaluateExportGate(excludedEdit.state.taxInput, excludedEdit.result).ok).toBe(true);

    const intEdit = applyEdit(doc, (input) => ({
      ...input,
      form1099Ints: (input.form1099Ints ?? []).map((row) => ({ ...row, box9PrivateActivityBondInterestCents: 3_500_000 })),
    }));
    expect(Object.hasOwn(intEdit.state.taxInput, "privateActivityBondAmtConfirmed")).toBe(false);
    expect(filingReadiness(intEdit.state.taxInput, intEdit.result).reasons.map((r) => r.code)).toContain(
      "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
    );
    expect(evaluateExportGate(intEdit.state.taxInput, intEdit.result).ok).toBe(false);

    const divEdit = applyEdit(doc, (input) => ({
      ...input,
      form1099Divs: (input.form1099Divs ?? []).map((row) => ({ ...row, box13SpecifiedPrivateActivityBondInterestCents: 400_000 })),
    }));
    expect(Object.hasOwn(divEdit.state.taxInput, "privateActivityBondAmtConfirmed")).toBe(false);
    expect(evaluateExportGate(divEdit.state.taxInput, divEdit.result).ok).toBe(false);

    const scalarEdit = applyEdit(doc, (input) => ({ ...input, privateActivityBondInterestCents: 250_000 }));
    expect(Object.hasOwn(scalarEdit.state.taxInput, "privateActivityBondAmtConfirmed")).toBe(false);
    expect(evaluateExportGate(scalarEdit.state.taxInput, scalarEdit.result).ok).toBe(false);
  });

  it("invalidates carryoverLedger.reviewed on filing status, carryforward, ledger data, and source document edits", () => {
    const base = cleanReturn({ state: "none", carryoverLedger: sampleCarryoverLedger(true), priorShortTermLossCarryforwardCents: 150_000 });
    const doc = createInitialReturnDocument({ taxInput: base, result: calculateReturn(base) });

    const cases: Array<{ label: string; mutate: (input: TaxReturnInputDraft) => TaxReturnInputDraft }> = [
      { label: "filingStatus", mutate: (input) => ({ ...input, filingStatus: "hoh" }) },
      { label: "carryforwardScalar", mutate: (input) => ({ ...input, priorShortTermLossCarryforwardCents: 200_000 }) },
      { label: "form8606", mutate: (input) => ({ ...input, form8606: { priorBasisCents: 500_000 } }) },
      { label: "nolCarryforward", mutate: (input) => ({ ...input, nolCarryforward: { post2017CarryforwardCents: 100_000 } }) },
      {
        label: "ledgerEntries",
        mutate: (input) => ({
          ...input,
          carryoverLedger: input.carryoverLedger
            ? { ...input.carryoverLedger, entries: [{ kind: "shortTerm", amountCents: 250_000, provenance: "user_attested" }] }
            : undefined,
        }),
      },
      {
        label: "sourceDocuments",
        mutate: (input) => ({ ...input, form1099Ints: [{ id: "int-2", payer: "New Bank", box1InterestCents: 10_000 }] }),
      },
    ];

    for (const { label, mutate } of cases) {
      const edited = applyEdit(doc, mutate);
      expect(edited.state.taxInput.carryoverLedger?.reviewed, label).toBe(false);
      expect(
        filingReadiness(edited.state.taxInput, edited.result).reasons.map((r) => r.code),
        label,
      ).toContain("CARRYOVER_REVIEW");
      expect(evaluateExportGate(edited.state.taxInput, edited.result).ok, label).toBe(false);
    }

    const noLedgerBase = cleanReturn({ state: "none" });
    const noLedgerDoc = createInitialReturnDocument({ taxInput: noLedgerBase, result: calculateReturn(noLedgerBase) });
    const noLedgerEdited = applyEdit(noLedgerDoc, (input) => ({ ...input, filingStatus: "hoh" }));
    expect(noLedgerEdited.state.taxInput.carryoverLedger).toBeUndefined();
  });

  it("re-blocks stale bond and carryover attestations in mergeIngestBatch and leaves no-op merges untouched", () => {
    const confirmedBase: TaxReturnInputDraft = {
      ...multiGateDraft(),
      reviewedWarnings: [HSA_WARNING_CODE],
      privateActivityBondAmtConfirmed: true,
      carryoverLedger: sampleCarryoverLedger(true),
      form2210: { priorYearTaxCents: 6_000_000, letIrsCalculatePenalty: true },
    };
    expect(evaluateExportGate(confirmedBase, calculateReturn(confirmedBase)).ok).toBe(true);

    const bondMerge = mergeIngestBatch(mergeBaseFor(confirmedBase), {
      taxInput: {
        taxYear: 2025,
        form1099Ints: [
          {
            id: "int-2",
            payer: "Second Muni Bank",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: 400_000,
            box9PrivateActivityBondInterestCents: 400_000,
          },
        ],
      },
    });
    expect(bondMerge.stats.changed).toBe(true);
    expect(Object.hasOwn(bondMerge.taxInput, "reviewedWarnings")).toBe(false);
    expect(Object.hasOwn(bondMerge.taxInput, "privateActivityBondAmtConfirmed")).toBe(false);
    expect(bondMerge.taxInput.carryoverLedger?.reviewed).toBe(false);
    const bondCodes = filingReadiness(bondMerge.taxInput, calculateReturn(bondMerge.taxInput)).reasons.map((r) => r.code);
    expect(bondCodes).toContain("FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW");
    expect(bondCodes).toContain("CARRYOVER_REVIEW");
    expect(bondCodes).toContain(HSA_WARNING_CODE);
    expect(evaluateExportGate(bondMerge.taxInput, calculateReturn(bondMerge.taxInput)).ok).toBe(false);

    const w2Merge = mergeIngestBatch(mergeBaseFor(confirmedBase), {
      taxInput: {
        taxYear: 2025,
        w2s: [{ id: "w2", owner: "primary", employer: "Beta Inc", box1WagesCents: 1_000_000, box2FedWithheldCents: 200_000 }],
      },
    });
    expect(w2Merge.stats.changed).toBe(true);
    expect(w2Merge.taxInput.privateActivityBondAmtConfirmed).toBe(true);
    expect(Object.hasOwn(w2Merge.taxInput, "reviewedWarnings")).toBe(false);
    expect(w2Merge.taxInput.carryoverLedger?.reviewed).toBe(false);

    const fileOnlyMerge = mergeIngestBatch(mergeBaseFor(confirmedBase), {
      taxInput: { taxYear: 2025 },
      files: [new File(["pdf"], "extra.pdf", { type: "application/pdf" })],
    });
    expect(fileOnlyMerge.stats.changed).toBe(true);
    expect(fileOnlyMerge.stats.filesAdded).toBe(1);
    expect(fileOnlyMerge.taxInput.carryoverLedger?.reviewed).toBe(false);
    expect(fileOnlyMerge.taxInput.privateActivityBondAmtConfirmed).toBe(true);

    const carryforwardMerge = mergeIngestBatch(mergeBaseFor(confirmedBase), {
      taxInput: { taxYear: 2025, priorLongTermLossCarryforwardCents: 250_000 },
    });
    expect(carryforwardMerge.stats.changed).toBe(true);
    expect(carryforwardMerge.taxInput.carryoverLedger?.reviewed).toBe(false);

    const noOpMerge = mergeIngestBatch(mergeBaseFor(confirmedBase), { taxInput: { taxYear: 2025, w2s: confirmedBase.w2s } });
    expect(noOpMerge.stats.changed).toBe(false);
    expect(noOpMerge.taxInput.reviewedWarnings).toEqual([HSA_WARNING_CODE]);
    expect(noOpMerge.taxInput.privateActivityBondAmtConfirmed).toBe(true);
    expect(noOpMerge.taxInput.carryoverLedger?.reviewed).toBe(true);

    const withoutLedger = cleanReturn({ state: "none" });
    const withoutLedgerMerge = mergeIngestBatch(mergeBaseFor(withoutLedger), {
      taxInput: {
        taxYear: 2025,
        w2s: [{ id: "w2", owner: "primary", employer: "Gamma LLC", box1WagesCents: 500_000, box2FedWithheldCents: 50_000 }],
      },
    });
    expect(withoutLedgerMerge.taxInput.carryoverLedger).toBeUndefined();
  });
});
