import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import {
  CA_540_FIELDS,
  CA_540NR_FIELDS,
  mapCa540Fields,
  mapCa540NrFields,
  mapNyIt201Fields,
  mapNyIt203Fields,
  mapVa760Fields,
  NY_IT201_FIELDS,
  NY_IT203_FIELDS,
  VA_760_FIELDS,
} from "../../src/export/states/state-field-maps.js";
import { mapVa760PyFields, mapVa763Fields, VA_760PY_FIELDS, VA_763_FIELDS } from "../../src/export/states/va-pynr-field-maps.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { formatUsd, roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/core/money.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { buildStateLines } from "../../src/tax/provenance/line-provenance-state.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const wholeDollars = (cents: number): string => String(Math.round(roundToWholeDollarsCents(cents) / 100));
const netBalance = (s: { refundCents: number; amountOwedCents: number }): number => sumSafeCents([s.refundCents, -s.amountOwedCents]);

function residentDraft(
  state: Exclude<StateCode, "none">,
  wagesCents: number,
  withheldCents: number,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state,
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.2),
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: withheldCents,
      },
    ],
    ...overrides,
  };
}

function multiStateDraft(
  targetState: "CA" | "NY" | "VA",
  residency: "part_year" | "nonresident",
  wagesCents: number,
  withheldCents: number,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  const half = Math.floor(wagesCents / 2);
  const otherHalf = wagesCents - half;
  const targetEntry =
    residency === "part_year"
      ? {
          state: targetState,
          residency,
          apportionmentRatio: 0.5,
          stateSourceIncomeCents: half,
          ...(targetState === "VA" ? { residentDays: 183 } : {}),
        }
      : { state: targetState, residency, apportionmentRatio: 0.5, stateSourceIncomeCents: half };
  const txEntry =
    residency === "part_year"
      ? { state: "TX" as const, residency: "part_year" as const, apportionmentRatio: 0.5, stateSourceIncomeCents: otherHalf }
      : { state: "TX" as const, residency: "full_year" as const, apportionmentRatio: 1 };
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "TX",
    partYearStates: [txEntry, targetEntry],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w-tx",
        owner: "primary",
        employer: "Texas Co",
        state: "TX",
        box1WagesCents: otherHalf,
        box2FedWithheldCents: Math.round(otherHalf * 0.2),
        box16StateWagesCents: otherHalf,
        box17StateWithheldCents: 0,
      },
      {
        id: "w-target",
        owner: "primary",
        employer: "Target Co",
        state: targetState,
        box1WagesCents: half,
        box2FedWithheldCents: Math.round(half * 0.2),
        box16StateWagesCents: half,
        box17StateWithheldCents: withheldCents,
      },
    ],
    ...overrides,
  };
}

describe("state extension, prior-year applied, and use-tax payment handling", () => {
  it("property: raising CA or NY extension or prior-year applied payments by N cents raises refund minus owed by N, matches estimated payments, and agrees with PDF lines", () => {
    runProperty({
      name: "CA and NY combined line payment conservation and PDF agreement",
      runs: 60,
      baseSeed: 0x2025_0540,
      generate: (rng) => ({
        state: rng.pick(["CA", "NY"] as const),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wagesDollars: rng.int(40_000, 140_000),
        withheldDollars: rng.int(0, 6_000),
        estCents: rng.int(0, 150_000),
        priorCents: rng.int(0, 150_000),
        extCents: rng.int(0, 150_000),
        deltaDollars: rng.int(1, 5_000),
        deltaExtraCents: rng.int(0, 99),
        bumpField: rng.pick(["extension", "prior"] as const),
      }),
      check: ({
        state,
        residency,
        roundingMode,
        wagesDollars,
        withheldDollars,
        estCents,
        priorCents,
        extCents,
        deltaDollars,
        deltaExtraCents,
        bumpField,
      }) => {
        const deltaCents = roundingMode === "wholeDollar" ? d(deltaDollars) : d(deltaDollars) + deltaExtraCents;
        const makeDraft = (overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft =>
          residency === "full_year"
            ? residentDraft(state, d(wagesDollars), d(withheldDollars), { roundingMode, ...overrides })
            : multiStateDraft(state, residency, d(wagesDollars), d(withheldDollars), { roundingMode, ...overrides });

        const baseDraft = makeDraft({
          ...(estCents > 0 ? { stateEstimatedPaymentsCents: { [state]: estCents } } : {}),
          ...(priorCents > 0 ? { statePriorYearAppliedCents: { [state]: priorCents } } : {}),
          ...(extCents > 0 ? { stateExtensionPaymentsCents: { [state]: extCents } } : {}),
        });
        const bumpedPrior = bumpField === "prior" ? sumSafeCents([priorCents, deltaCents]) : priorCents;
        const bumpedExt = bumpField === "extension" ? sumSafeCents([extCents, deltaCents]) : extCents;
        const bumpedDraft = makeDraft({
          ...(estCents > 0 ? { stateEstimatedPaymentsCents: { [state]: estCents } } : {}),
          ...(bumpedPrior > 0 ? { statePriorYearAppliedCents: { [state]: bumpedPrior } } : {}),
          ...(bumpedExt > 0 ? { stateExtensionPaymentsCents: { [state]: bumpedExt } } : {}),
        });
        const totalCombinedCents = sumSafeCents([estCents, bumpedPrior, bumpedExt]);
        const asEstimatedDraft = makeDraft({
          ...(totalCombinedCents > 0 ? { stateEstimatedPaymentsCents: { [state]: totalCombinedCents } } : {}),
        });

        const baseRes = calculateReturn(baseDraft);
        const bumpedRes = calculateReturn(bumpedDraft);
        const asEstimatedRes = calculateReturn(asEstimatedDraft);

        const pickState = (res: ReturnType<typeof calculateReturn>) =>
          residency === "full_year" ? res.state : res.stateReturns!.find((row) => row.code === state)!;
        const baseState = pickState(baseRes);
        const bumpedState = pickState(bumpedRes);
        const asEstState = pickState(asEstimatedRes);

        expect(bumpedRes.invariants).toEqual([]);
        expect(bumpedRes.warnings.map((w) => w.code)).not.toContain("STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED");
        expect(netBalance(bumpedState)).toBe(sumSafeCents([netBalance(baseState), deltaCents]));
        expect(bumpedState.estimatedPaymentsCents).toBe(asEstState.estimatedPaymentsCents);
        expect(bumpedState.refundCents).toBe(asEstState.refundCents);
        expect(bumpedState.amountOwedCents).toBe(asEstState.amountOwedCents);

        const expectedPdfEst = wholeDollars(bumpedState.estimatedPaymentsCents);
        const expectedPdfRefund = wholeDollars(bumpedState.refundCents);
        const expectedPdfOwed = wholeDollars(bumpedState.amountOwedCents);
        const residencyEntry = bumpedDraft.partYearStates?.find((entry) => entry.state === state);
        if (state === "CA" && residency === "full_year") {
          const pdf = mapCa540Fields(bumpedDraft, bumpedState, bumpedRes).text;
          expect(pdf[CA_540_FIELDS.estimatedPayments]).toBe(expectedPdfEst);
          expect(pdf[CA_540_FIELDS.refund]).toBe(expectedPdfRefund);
          expect(pdf[CA_540_FIELDS.amountOwed]).toBe(expectedPdfOwed);
        } else if (state === "CA") {
          const pdf = mapCa540NrFields(bumpedDraft, bumpedState, bumpedRes, residencyEntry).text;
          expect(pdf[CA_540NR_FIELDS.estimatedPayments]).toBe(expectedPdfEst);
          expect(pdf[CA_540NR_FIELDS.refund]).toBe(expectedPdfRefund);
          expect(pdf[CA_540NR_FIELDS.amountOwed]).toBe(expectedPdfOwed);
        } else if (residency === "full_year") {
          const pdf = mapNyIt201Fields(bumpedDraft, bumpedState, bumpedRes).text;
          expect(pdf[NY_IT201_FIELDS.estimatedPayments]).toBe(expectedPdfEst);
          expect(pdf[NY_IT201_FIELDS.refund]).toBe(expectedPdfRefund);
          expect(pdf[NY_IT201_FIELDS.amountOwed]).toBe(expectedPdfOwed);
        } else {
          const pdf = mapNyIt203Fields(bumpedDraft, bumpedState, bumpedRes, residencyEntry).text;
          expect(pdf[NY_IT203_FIELDS.estimatedPayments]).toBe(expectedPdfEst);
          expect(pdf[NY_IT203_FIELDS.refund]).toBe(expectedPdfRefund);
          expect(pdf[NY_IT203_FIELDS.amountOwed]).toBe(expectedPdfOwed);
        }
      },
    });
  });

  it("property: raising VA extension or prior-year applied payments by N cents raises refund minus owed by N without double-counting estimated payments across Form 760, 760PY, and 763", () => {
    runProperty({
      name: "VA Form 760 / 760PY / 763 payment separation and PDF agreement",
      runs: 45,
      baseSeed: 0x2025_0760,
      generate: (rng) => ({
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wagesDollars: rng.int(40_000, 120_000),
        withheldDollars: rng.int(0, 4_000),
        estDollars: rng.int(0, 1_000),
        priorDollars: rng.int(0, 1_000),
        extDollars: rng.int(0, 1_000),
        deltaDollars: rng.int(1, 2_000),
        deltaExtraCents: rng.int(0, 99),
        bumpField: rng.pick(["extension", "prior"] as const),
      }),
      check: ({
        residency,
        roundingMode,
        wagesDollars,
        withheldDollars,
        estDollars,
        priorDollars,
        extDollars,
        deltaDollars,
        deltaExtraCents,
        bumpField,
      }) => {
        const deltaCents = roundingMode === "wholeDollar" ? d(deltaDollars) : d(deltaDollars) + deltaExtraCents;
        const makeDraft = (overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft =>
          residency === "full_year"
            ? residentDraft("VA", d(wagesDollars), d(withheldDollars), { roundingMode, ...overrides })
            : multiStateDraft("VA", residency, d(wagesDollars), d(withheldDollars), { roundingMode, ...overrides });

        const estCents = d(estDollars);
        const priorCents = d(priorDollars);
        const extCents = d(extDollars);
        const bumpedPrior = bumpField === "prior" ? sumSafeCents([priorCents, deltaCents]) : priorCents;
        const bumpedExt = bumpField === "extension" ? sumSafeCents([extCents, deltaCents]) : extCents;

        const baseDraft = makeDraft({
          stateEstimatedPaymentsCents: { VA: estCents },
          statePriorYearAppliedCents: { VA: priorCents },
          stateExtensionPaymentsCents: { VA: extCents },
        });
        const bumpedDraft = makeDraft({
          stateEstimatedPaymentsCents: { VA: estCents },
          statePriorYearAppliedCents: { VA: bumpedPrior },
          stateExtensionPaymentsCents: { VA: bumpedExt },
        });
        const asEstimatedDraft = makeDraft({ stateEstimatedPaymentsCents: { VA: sumSafeCents([estCents, bumpedPrior, bumpedExt]) } });

        const baseRes = calculateReturn(baseDraft);
        const bumpedRes = calculateReturn(bumpedDraft);
        const asEstimatedRes = calculateReturn(asEstimatedDraft);
        const pickVa = (res: ReturnType<typeof calculateReturn>) =>
          residency === "full_year" ? res.state : res.stateReturns!.find((row) => row.code === "VA")!;
        const baseVa = pickVa(baseRes);
        const bumpedVa = pickVa(bumpedRes);
        const asEstVa = pickVa(asEstimatedRes);

        expect(bumpedRes.invariants).toEqual([]);
        expect(bumpedRes.warnings.map((w) => w.code)).not.toContain("STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED");
        expect(bumpedVa.estimatedPaymentsCents).toBe(estCents);
        expect(netBalance(bumpedVa)).toBe(sumSafeCents([netBalance(baseVa), deltaCents]));
        expect(bumpedVa.refundCents).toBe(asEstVa.refundCents);
        expect(bumpedVa.amountOwedCents).toBe(asEstVa.amountOwedCents);

        const residencyEntry = bumpedDraft.partYearStates?.find((entry) => entry.state === "VA");
        if (residency === "full_year") {
          const pdf = mapVa760Fields(bumpedDraft, bumpedVa, bumpedRes).text;
          expect(pdf[VA_760_FIELDS.estimatedPayments]).toBe(wholeDollars(estCents));
          expect(pdf[VA_760_FIELDS.priorYearApplied]).toBe(wholeDollars(bumpedPrior));
          expect(pdf[VA_760_FIELDS.extensionPayments]).toBe(wholeDollars(bumpedExt));
        } else if (residency === "part_year") {
          const pdf = mapVa760PyFields(bumpedDraft, bumpedVa, bumpedRes).text;
          expect(pdf[VA_760PY_FIELDS.estimatedPayments]).toBe(wholeDollars(estCents));
          expect(pdf[VA_760PY_FIELDS.priorYearApplied]).toBe(wholeDollars(bumpedPrior));
          expect(pdf[VA_760PY_FIELDS.extensionPayments]).toBe(wholeDollars(bumpedExt));
        } else {
          const pdf = mapVa763Fields(bumpedDraft, bumpedVa, bumpedRes, residencyEntry).text;
          expect(pdf[VA_763_FIELDS.estimatedPayments]).toBe(wholeDollars(estCents));
          expect(pdf[VA_763_FIELDS.priorYearApplied]).toBe(wholeDollars(bumpedPrior));
          expect(pdf[VA_763_FIELDS.extensionPayments]).toBe(wholeDollars(bumpedExt));
        }
      },
    });
  });

  it("reproduces the confirmed CA $42 extension and NY $50 extension scenarios and cites accurate provenance, transfer-sheet, and filing-plan labels", () => {
    const caBase = residentDraft("CA", d(85_000), d(3_875), { roundingMode: "wholeDollar" });
    const caBaseRes = calculateReturn(caBase);
    const caWithExt = { ...caBase, stateExtensionPaymentsCents: { CA: d(42) } };
    const caWithExtRes = calculateReturn(caWithExt);
    expect(netBalance(caWithExtRes.state)).toBe(sumSafeCents([netBalance(caBaseRes.state), d(42)]));
    expect(caWithExtRes.state.estimatedPaymentsCents).toBe(d(42));
    expect(filingReadiness(caWithExt, caWithExtRes).status).toBe("ready");

    const caProvenance = buildStateLines(TaxReturnInputSchema.parse(caWithExt), caWithExtRes).CA;
    const caPayProv = caProvenance?.find((row) => row.line === "payments");
    expect(caPayProv?.given.some((f) => f.source === "input.stateExtensionPaymentsCents" && f.amountCents === d(42))).toBe(true);
    expect(caPayProv?.given.some((f) => f.source === "input.stateEstimatedPaymentsCents")).toBe(false);
    const caSheet = buildFilingTransferSheet(caWithExtRes);
    expect(caSheet.some((row) => row.form === "Form 540" && row.line === "72" && row.amountCents === d(42))).toBe(true);
    const caPlan = buildFilingPlan(caWithExt, caWithExtRes).sections.find((s) => s.id === "estimated_payments");
    expect(caPlan?.items.some((item) => item.label.includes("CA extension") && item.amountCents === d(42))).toBe(true);

    const nyBase = residentDraft("NY", d(85_000), d(6_000), { roundingMode: "wholeDollar" });
    const nyBaseRes = calculateReturn(nyBase);
    const nyWithExt = { ...nyBase, stateExtensionPaymentsCents: { NY: d(50) } };
    const nyWithExtRes = calculateReturn(nyWithExt);
    expect(nyWithExtRes.state.refundCents).toBe(sumSafeCents([nyBaseRes.state.refundCents, d(50)]));
    expect(nyWithExtRes.state.estimatedPaymentsCents).toBe(d(50));
    expect(filingReadiness(nyWithExt, nyWithExtRes).status).toBe("ready");

    const nyProvenance = buildStateLines(TaxReturnInputSchema.parse(nyWithExt), nyWithExtRes).NY;
    const nyPayProv = nyProvenance?.find((row) => row.line === "payments");
    expect(nyPayProv?.given.some((f) => f.source === "input.stateExtensionPaymentsCents" && f.amountCents === d(50))).toBe(true);
    const nySheet = buildFilingTransferSheet(nyWithExtRes);
    expect(nySheet.some((row) => row.form === "Form IT-201" && row.line === "75" && row.amountCents === d(50))).toBe(true);
  });

  it("does not silently apply the CA community-property MFS estimated-payment split to extension or prior-year payments", () => {
    const wagesCents = d(80_000);
    const fedWhCents = d(22_000);
    const caWhCents = d(3_000);
    const baseMfs: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      spouseItemizes: false,
      roundingMode: "wholeDollar",
      state: "CA",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "CA",
          box1WagesCents: wagesCents,
          box2FedWithheldCents: fedWhCents,
          box16StateWagesCents: wagesCents,
          box17StateWithheldCents: caWhCents,
        },
      ],
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: wagesCents * 2, taxpayerCents: wagesCents, spouseCents: wagesCents },
        taxesWithheld: { totalCents: fedWhCents * 2, taxpayerCents: fedWhCents, spouseCents: fedWhCents },
        stateWithholding: { CA: { totalCents: caWhCents * 2, taxpayerCents: caWhCents, spouseCents: caWhCents } },
      },
    };

    const extOnlyDraft: TaxReturnInputDraft = { ...baseMfs, stateExtensionPaymentsCents: { CA: d(420) } };
    const extOnlyRes = calculateReturn(extOnlyDraft);
    expect(extOnlyRes.invariants).toEqual([]);
    expect(extOnlyRes.state.estimatedPaymentsCents).toBe(d(420));
    expect(filingReadiness(extOnlyDraft, extOnlyRes).status).toBe("ready");

    const bothDraft: TaxReturnInputDraft = {
      ...baseMfs,
      stateEstimatedPaymentsCents: { CA: d(500) },
      stateExtensionPaymentsCents: { CA: d(420) },
      statePriorYearAppliedCents: { CA: d(180) },
      form8958: {
        ...baseMfs.form8958!,
        stateEstimatedPayments: { CA: { totalCents: d(1_000), taxpayerCents: d(500), spouseCents: d(500) } },
      },
    };
    const bothRes = calculateReturn(bothDraft);
    expect(bothRes.invariants).toEqual([]);
    expect(bothRes.state.estimatedPaymentsCents).toBe(d(500 + 420 + 180));
    expect(filingReadiness(bothDraft, bothRes).status).toBe("ready");
  });

  it("property: unsupported state/field combinations and inactive-state entries warn in warnings (never invariants), block readiness and export, and zero amounts never warn", () => {
    const unsupportedPaymentStates = ["NC", "NJ", "IL", "MA", "OH", "PA", "TX", "FL"] as const;
    const unsupportedUseTaxStates = ["CA", "NY", "NC", "IL", "NJ", "TX"] as const;

    runProperty({
      name: "unsupported state payment fields block readiness",
      runs: 50,
      baseSeed: 0x2025_9999,
      generate: (rng) => ({
        kind: rng.pick([
          "unsupported_extension",
          "unsupported_prior",
          "unsupported_use_tax",
          "inactive_extension",
          "inactive_prior",
          "inactive_use_tax",
        ] as const),
        amountCents: rng.int(1, 500_000),
        unsupportedState: rng.pick(unsupportedPaymentStates),
        useTaxState: rng.pick(unsupportedUseTaxStates),
      }),
      check: ({ kind, amountCents, unsupportedState, useTaxState }) => {
        let draft: TaxReturnInputDraft;
        let expectedField: string;
        let expectedState: string;
        if (kind === "unsupported_extension") {
          expectedField = "stateExtensionPaymentsCents";
          expectedState = unsupportedState;
          draft = residentDraft(unsupportedState, d(75_000), d(2_000), {
            stateExtensionPaymentsCents: { [unsupportedState]: amountCents },
          });
        } else if (kind === "unsupported_prior") {
          expectedField = "statePriorYearAppliedCents";
          expectedState = unsupportedState;
          draft = residentDraft(unsupportedState, d(75_000), d(2_000), { statePriorYearAppliedCents: { [unsupportedState]: amountCents } });
        } else if (kind === "unsupported_use_tax") {
          expectedField = "stateUseTaxCents";
          expectedState = useTaxState;
          draft = residentDraft(useTaxState, d(75_000), d(2_000), { stateUseTaxCents: { [useTaxState]: amountCents } });
        } else if (kind === "inactive_extension") {
          expectedField = "stateExtensionPaymentsCents";
          expectedState = "CA";
          draft = residentDraft("NY", d(75_000), d(2_000), { stateExtensionPaymentsCents: { CA: amountCents } });
        } else if (kind === "inactive_prior") {
          expectedField = "statePriorYearAppliedCents";
          expectedState = "NY";
          draft = residentDraft("CA", d(75_000), d(2_000), { statePriorYearAppliedCents: { NY: amountCents } });
        } else {
          expectedField = "stateUseTaxCents";
          expectedState = "VA";
          draft = residentDraft("CA", d(75_000), d(2_000), { stateUseTaxCents: { VA: amountCents } });
        }

        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const matching = res.warnings.filter((w) => w.code === "STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED");
        expect(matching.length).toBeGreaterThan(0);
        const msg = matching.map((w) => w.message).join(" ");
        expect(msg).toContain(expectedField);
        expect(msg).toContain(expectedState);
        expect(msg).toContain(formatUsd(amountCents));

        const planned = buildFilingPlan(draft, res).sections.find((section) => section.id === "estimated_payments");
        expect((planned?.items ?? []).filter((item) => /prior-year overpayment|extension tax payment/.test(item.label))).toEqual([]);

        const readiness = filingReadiness(draft, res);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED");
        expect(evaluateExportGate(draft, res).ok).toBe(false);

        const bypassAttempt: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED"] };
        expect(filingReadiness(bypassAttempt, res).status).toBe("draft");
        expect(evaluateExportGate(bypassAttempt, res).ok).toBe(false);
        expect(warningAnchor("STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED", draft)).toBe("review-section-json-fields");
      },
    });

    const zeroDraft = residentDraft("NJ", d(75_000), d(2_000), {
      roundingMode: "wholeDollar",
      stateExtensionPaymentsCents: { NJ: 0, CA: 0, TX: 0 },
      statePriorYearAppliedCents: { NJ: 0, NY: 0, FL: 0 },
      stateUseTaxCents: { NJ: 0, CA: 0, VA: 0 },
    });
    const zeroRes = calculateReturn(zeroDraft);
    expect(zeroRes.invariants).toEqual([]);
    expect(zeroRes.warnings.map((w) => w.code)).not.toContain("STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED");
    expect(filingReadiness(zeroDraft, zeroRes).status).toBe("ready");
  });

  test("fills the real 2025 CA Form 540/540NR and NY Form IT-201/IT-203 AcroForm payment lines with combined estimated, prior-year, and extension totals", async () => {
    const readFilledField = async (templateName: string, values: Record<string, string>, fieldName: string): Promise<string> => {
      const doc = await PDFDocument.load(readFileSync(resolve(process.cwd(), "assets/forms/2025/states", templateName)));
      const form = doc.getForm();
      for (const [name, value] of Object.entries(values)) form.getTextField(name).setText(value);
      return form.getTextField(fieldName).getText() ?? "";
    };

    const caResDraft = residentDraft("CA", d(90_000), d(3_000), {
      roundingMode: "wholeDollar",
      stateEstimatedPaymentsCents: { CA: d(100) },
      statePriorYearAppliedCents: { CA: d(25) },
      stateExtensionPaymentsCents: { CA: d(42) },
    });
    const caRes = calculateReturn(caResDraft);
    expect(await readFilledField("ca_540.pdf", mapCa540Fields(caResDraft, caRes.state, caRes).text, CA_540_FIELDS.estimatedPayments)).toBe(
      "167",
    );

    const caNrDraft = multiStateDraft("CA", "nonresident", d(90_000), d(1_500), {
      roundingMode: "wholeDollar",
      stateEstimatedPaymentsCents: { CA: d(100) },
      statePriorYearAppliedCents: { CA: d(25) },
      stateExtensionPaymentsCents: { CA: d(42) },
    });
    const caNrRes = calculateReturn(caNrDraft);
    const caNrState = caNrRes.stateReturns!.find((row) => row.code === "CA")!;
    const caNrEntry = caNrDraft.partYearStates!.find((entry) => entry.state === "CA");
    expect(
      await readFilledField(
        "ca_540nr.pdf",
        mapCa540NrFields(caNrDraft, caNrState, caNrRes, caNrEntry).text,
        CA_540NR_FIELDS.estimatedPayments,
      ),
    ).toBe("167");

    const nyResDraft = residentDraft("NY", d(90_000), d(4_000), {
      roundingMode: "wholeDollar",
      stateEstimatedPaymentsCents: { NY: d(200) },
      statePriorYearAppliedCents: { NY: d(35) },
      stateExtensionPaymentsCents: { NY: d(50) },
    });
    const nyRes = calculateReturn(nyResDraft);
    expect(
      await readFilledField("ny_it201.pdf", mapNyIt201Fields(nyResDraft, nyRes.state, nyRes).text, NY_IT201_FIELDS.estimatedPayments),
    ).toBe("285");

    const nyNrDraft = multiStateDraft("NY", "part_year", d(90_000), d(2_000), {
      roundingMode: "wholeDollar",
      stateEstimatedPaymentsCents: { NY: d(200) },
      statePriorYearAppliedCents: { NY: d(35) },
      stateExtensionPaymentsCents: { NY: d(50) },
    });
    const nyNrRes = calculateReturn(nyNrDraft);
    const nyNrState = nyNrRes.stateReturns!.find((row) => row.code === "NY")!;
    const nyNrEntry = nyNrDraft.partYearStates!.find((entry) => entry.state === "NY");
    expect(
      await readFilledField(
        "ny_it203.pdf",
        mapNyIt203Fields(nyNrDraft, nyNrState, nyNrRes, nyNrEntry).text,
        NY_IT203_FIELDS.estimatedPayments,
      ),
    ).toBe("285");
  });
});
