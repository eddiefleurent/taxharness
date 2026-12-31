import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { IA_126_FIELDS } from "../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import { iaPyNrLines } from "../../src/export/states/pynr-midwest-south-lines.js";
import { MN_M1NR_FIELDS } from "../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import {
  fillStatePlanSpecs,
  loadStateTemplatesForReturn,
  planStatePdfExports,
  reconcileStateReadback,
} from "../../src/export/states/state-acroform-registry.js";
import { IA_1040_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const STATES_DIR = resolve(process.cwd(), "assets/forms/2025/states");
const HAVE_IA_MN_PDFS = ["ia_1040", "ia_126", "mn_m1", "mn_m1nr"].every((key) => existsSync(resolve(STATES_DIR, `${key}.pdf`)));

const loadRealStatePdf = async (key: string): Promise<Uint8Array | undefined> => {
  const path = resolve(STATES_DIR, `${key}.pdf`);
  return existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined;
};

function parseIaCents(text: Record<string, string>, field: string): number {
  const rawDollars = (text[field] ?? "0").trim();
  const rawCents = (text[`${field} (cents)`] ?? "00").trim();
  const neg = rawDollars.startsWith("-");
  const absDollars = Math.abs(Number.parseInt(rawDollars, 10) || 0);
  const absCents = Number.parseInt(rawCents, 10) || 0;
  const total = absDollars * 100 + absCents;
  return neg ? -total : total;
}

function parseWholeDollars(text: Record<string, string>, field: string): number {
  return Number.parseInt((text[field] ?? "0").trim(), 10) || 0;
}

function lineAmount(lines: readonly { line: string; amountCents: number }[], key: string): number {
  return lines.find((row) => row.line === key)?.amountCents ?? 0;
}

function buildIaPyNrDraft(opts: {
  residency: "part_year" | "nonresident";
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  iaWagesCents: number;
  otherWagesCents: number;
  surtaxRate?: number;
  includeOstc: boolean;
  ptetCents: number;
}): TaxReturnInputDraft {
  const totalWages = opts.iaWagesCents + opts.otherWagesCents;
  const iaRatio = totalWages > 0 ? opts.iaWagesCents / totalWages : 0.5;
  const otherStateTaxPaidCents = opts.includeOstc ? Math.round(opts.otherWagesCents * 0.05) : 0;
  return {
    taxYear: 2025,
    filingStatus: opts.filingStatus,
    roundingMode: opts.roundingMode,
    state: "IA",
    ...(opts.surtaxRate !== undefined ? { iaSchoolDistrictSurtaxRate: opts.surtaxRate } : {}),
    w2s: [
      {
        id: "w2-ia",
        owner: "primary",
        employer: "Iowa Employer",
        box1WagesCents: opts.iaWagesCents,
        box2FedWithheldCents: Math.round(opts.iaWagesCents * 0.15),
        state: "IA",
        box16StateWagesCents: opts.iaWagesCents,
        box17StateWithheldCents: Math.round(opts.iaWagesCents * 0.03),
      },
      {
        id: "w2-mo",
        owner: "primary",
        employer: "Missouri Employer",
        box1WagesCents: opts.otherWagesCents,
        box2FedWithheldCents: Math.round(opts.otherWagesCents * 0.15),
        state: "MO",
        box16StateWagesCents: opts.otherWagesCents,
        box17StateWithheldCents: otherStateTaxPaidCents,
      },
    ],
    partYearStates: [
      {
        state: "IA",
        residency: opts.residency,
        ...(opts.residency === "part_year" ? { startDate: "2025-01-01", endDate: "2025-07-31", residentDays: 212 } : {}),
        apportionmentRatio: iaRatio,
        stateSourceIncomeCents: opts.iaWagesCents,
        ...(opts.includeOstc && opts.residency === "part_year"
          ? {
              otherStateCredits: [
                {
                  otherState: "MO",
                  doubleTaxedIncomeCents: Math.round(opts.iaWagesCents * 0.4),
                  actualOtherStateTaxPaidCents: otherStateTaxPaidCents,
                },
              ],
            }
          : {}),
      },
      ...(opts.includeOstc && opts.residency === "part_year"
        ? [
            {
              state: "MO" as const,
              residency: "nonresident" as const,
              apportionmentRatio: 1 - iaRatio,
              stateSourceIncomeCents: opts.otherWagesCents,
            },
          ]
        : []),
    ],
    ...(opts.ptetCents > 0
      ? {
          k1s: [
            {
              entityName: "Iowa Pass-Through LLC",
              entityType: "P" as const,
              nonpassiveIncomeCents: 4_000_000,
              ptetElections: [{ state: "IA", entityPtetPaidCents: opts.ptetCents, ownerCreditCents: opts.ptetCents }],
            },
          ],
        }
      : {}),
  };
}

function buildMnPyNrDraft(opts: {
  residency: "part_year" | "nonresident";
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  mnWagesCents: number;
  otherWagesCents: number;
  inStatePtetCents: number;
  outOfStatePtetCents: number;
  muniInterestCents: number;
}): TaxReturnInputDraft {
  const totalWages = opts.mnWagesCents + opts.otherWagesCents;
  const mnRatio = totalWages > 0 ? opts.mnWagesCents / totalWages : 0.5;
  const ptetElections: { state: "MN" | "CA"; entityPtetPaidCents: number; ownerCreditCents: number }[] = [];
  if (opts.inStatePtetCents > 0) {
    ptetElections.push({ state: "MN", entityPtetPaidCents: opts.inStatePtetCents, ownerCreditCents: opts.inStatePtetCents });
  }
  if (opts.outOfStatePtetCents > 0) {
    ptetElections.push({ state: "CA", entityPtetPaidCents: opts.outOfStatePtetCents, ownerCreditCents: opts.outOfStatePtetCents });
  }
  return {
    taxYear: 2025,
    filingStatus: opts.filingStatus,
    roundingMode: opts.roundingMode,
    state: "MN",
    w2s: [
      {
        id: "w2-mn",
        owner: "primary",
        employer: "Minnesota Employer",
        box1WagesCents: opts.mnWagesCents,
        box2FedWithheldCents: Math.round(opts.mnWagesCents * 0.15),
        state: "MN",
        box16StateWagesCents: opts.mnWagesCents,
        box17StateWithheldCents: Math.round(opts.mnWagesCents * 0.05),
      },
      {
        id: "w2-ca",
        owner: "primary",
        employer: "California Employer",
        box1WagesCents: opts.otherWagesCents,
        box2FedWithheldCents: Math.round(opts.otherWagesCents * 0.15),
        state: "CA",
        box16StateWagesCents: opts.otherWagesCents,
        box17StateWithheldCents: Math.round(opts.otherWagesCents * 0.06),
      },
    ],
    ...(opts.muniInterestCents > 0
      ? {
          form1099Ints: [
            {
              id: "int-muni",
              payer: "Municipal Fund",
              box1InterestCents: 0,
              box3UsTreasuryInterestCents: 0,
              box4FedWithheldCents: 0,
              box8TaxExemptInterestCents: opts.muniInterestCents,
              bondIssuerState: "CA",
            },
          ],
        }
      : {}),
    ...(ptetElections.length > 0
      ? { k1s: [{ entityName: "Midwest Pass-Through LLC", entityType: "P" as const, nonpassiveIncomeCents: 8_000_000, ptetElections }] }
      : {}),
    partYearStates: [
      {
        state: "MN",
        residency: opts.residency,
        ...(opts.residency === "part_year" ? { startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181 } : {}),
        apportionmentRatio: mnRatio,
        stateSourceIncomeCents: opts.mnWagesCents,
        ...(opts.outOfStatePtetCents > 0 && opts.residency === "part_year"
          ? {
              otherStateCredits: [
                {
                  otherState: "CA",
                  doubleTaxedIncomeCents: Math.round(opts.mnWagesCents * 0.35),
                  actualOtherStateTaxPaidCents: Math.round(opts.otherWagesCents * 0.06),
                },
              ],
            }
          : {}),
      },
      ...(opts.outOfStatePtetCents > 0 && opts.residency === "part_year"
        ? [
            {
              state: "CA" as const,
              residency: "nonresident" as const,
              apportionmentRatio: 1 - mnRatio,
              stateSourceIncomeCents: opts.otherWagesCents,
            },
          ]
        : []),
    ],
  };
}

function buildIaAbsorbedEitcDraft(opts: { iaWagesCents?: number; ratio?: number; ptetCents?: number } = {}): TaxReturnInputDraft {
  const iaWagesCents = opts.iaWagesCents ?? 4_252_500;
  const ratio = opts.ratio ?? 0.72742;
  const ptetCents = opts.ptetCents ?? 0;
  return {
    taxYear: 2025,
    filingStatus: "hoh",
    roundingMode: "wholeDollar",
    state: "IA",
    w2s: [
      {
        id: "w2-ia",
        owner: "primary",
        employer: "Iowa Employer",
        box1WagesCents: iaWagesCents,
        box2FedWithheldCents: 0,
        state: "IA",
        box16StateWagesCents: iaWagesCents,
        box17StateWithheldCents: 0,
      },
    ],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
    },
    earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
    ...(ptetCents > 0
      ? {
          k1s: [
            {
              entityName: "Iowa Pass-Through LLC",
              entityType: "P" as const,
              nonpassiveIncomeCents: 0,
              ptetElections: [{ state: "IA" as const, entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }],
            },
          ],
        }
      : {}),
    partYearStates: [
      {
        state: "IA",
        residency: "part_year",
        startDate: "2025-01-01",
        endDate: "2025-07-31",
        residentDays: 212,
        apportionmentRatio: ratio,
        stateSourceIncomeCents: Math.round(iaWagesCents * ratio),
      },
    ],
  };
}

describe("IA and MN PY/NR unified line helpers and strict reconciliation", () => {
  it("reconciles IA PY/NR returns with OSTC, local surtax, and PTET across randomized inputs", () => {
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    const roundings: readonly RoundingMode[] = ["wholeDollar", "cents"];
    const surtaxRates = [undefined, 0, 0.03, 0.05, 0.1] as const;

    runProperty({
      name: "ia_pynr_ostc_and_surtax_identities",
      runs: 40,
      baseSeed: 20260410,
      generate: (rng: SeededRng) => {
        const residency: "part_year" | "nonresident" = rng.bool(0.75) ? "part_year" : "nonresident";
        return buildIaPyNrDraft({
          residency,
          filingStatus: rng.pick(statuses),
          roundingMode: rng.pick(roundings),
          iaWagesCents: rng.cents(45_000, 180_000, false),
          otherWagesCents: rng.cents(25_000, 120_000, false),
          surtaxRate: residency === "part_year" ? rng.pick(surtaxRates) : undefined,
          includeOstc: residency === "part_year" ? rng.bool(0.85) : false,
          ptetCents: rng.bool(0.25) ? rng.cents(500, 4_000, false) : 0,
        });
      },
      check: (draft) => {
        const result = calculateReturn(draft);
        const plans = planStatePdfExports(draft, result);
        const iaPlan = plans.find((p) => p.code === "IA");
        if (!iaPlan) throw new Error("expected IA plan");

        const mappedByKey = new Map<string, Record<string, string>>();
        for (const spec of iaPlan.specs) {
          const values = spec.mapFields(draft, iaPlan.stateReturn, result, iaPlan.residency);
          reconcileStateReadback(spec, values, draft, iaPlan.stateReturn, result, iaPlan.residency);
          mappedByKey.set(spec.key, values.text);
        }

        const ia1040 = mappedByKey.get("ia_1040");
        const ia126 = mappedByKey.get("ia_126");
        if (!ia1040 || !ia126) throw new Error("expected IA 1040 and IA 126 mappings");

        const line12 = parseIaCents(ia1040, IA_1040_FIELDS.balanceAfterCredits);
        const line13 = parseIaCents(ia1040, IA_1040_FIELDS.partYearCredit);
        const line14 = parseIaCents(ia1040, IA_1040_FIELDS.balanceAfterPartYear);
        const line15 = parseIaCents(ia1040, IA_1040_FIELDS.otherStateCredit);
        const line16 = parseIaCents(ia1040, IA_1040_FIELDS.balanceAfterOtherState);
        const line18 = parseIaCents(ia1040, IA_1040_FIELDS.balanceAfterOtherNonrefundable);
        const line19 = parseIaCents(ia1040, IA_1040_FIELDS.localSurtax);
        const line20 = parseIaCents(ia1040, IA_1040_FIELDS.totalStateLocal);
        const ia126Line34 = parseIaCents(ia126, IA_126_FIELDS.nonresidentCreditLine34);

        const noCreditDraft: TaxReturnInputDraft = {
          ...draft,
          partYearStates: draft.partYearStates
            ?.filter((entry) => entry.state === "IA")
            .map((entry) => {
              const copy = { ...entry };
              delete copy.otherStateCredits;
              return copy;
            }),
        };
        const noCreditResult = calculateReturn(noCreditDraft);
        const noCreditPlan = planStatePdfExports(noCreditDraft, noCreditResult).find((p) => p.code === "IA");
        const noCreditSpec = noCreditPlan?.specs.find((s) => s.key === "ia_1040");
        if (!noCreditPlan || !noCreditSpec) throw new Error("expected baseline IA 1040 mapping");
        const noCreditText = noCreditSpec.mapFields(noCreditDraft, noCreditPlan.stateReturn, noCreditResult, noCreditPlan.residency).text;
        const baselineLine14 = parseIaCents(noCreditText, IA_1040_FIELDS.balanceAfterPartYear);
        const baselineLine15 = parseIaCents(noCreditText, IA_1040_FIELDS.otherStateCredit);
        const baselineLine16 = parseIaCents(noCreditText, IA_1040_FIELDS.balanceAfterOtherState);

        const engineFull = lineAmount(iaPlan.stateReturn.lines, "Full");
        const engineTax = lineAmount(iaPlan.stateReturn.lines, "Tax");
        const engineCredit = lineAmount(iaPlan.stateReturn.lines, "Credit");
        const expectedLine16 = baselineLine14 > engineCredit ? baselineLine14 - engineCredit : 0;

        expect(line12).toBe(engineFull);
        expect(line13).toBe(engineFull - engineTax);
        expect(line14).toBe(engineTax);
        expect(line14).toBe(baselineLine14);
        expect(line15).toBe(engineCredit);
        expect(baselineLine15).toBe(0);
        expect(baselineLine16).toBe(baselineLine14);
        expect(line16).toBe(expectedLine16);
        expect(line18).toBe(expectedLine16);
        expect(line19).toBe(iaPlan.stateReturn.localTaxCents ?? 0);
        expect(line20).toBe(iaPlan.stateReturn.totalTaxCents + (iaPlan.stateReturn.ptetCreditAppliedCents ?? 0));
        expect(ia126Line34).toBe(line13);
        const iaEntry = draft.partYearStates?.find((e) => e.state === "IA");
        if (iaEntry?.otherStateCredits?.length) expect(line15).toBeGreaterThan(0);
        if ((draft.iaSchoolDistrictSurtaxRate ?? 0) > 0 && iaEntry?.residency === "part_year") expect(line19).toBeGreaterThan(0);
      },
    });
  });

  it("reconciles MN PY/NR returns with PTET-OOS-ADD, PTET-ADD, and M1M-1 across randomized inputs", () => {
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    const roundings: readonly RoundingMode[] = ["wholeDollar", "cents"];

    runProperty({
      name: "mn_pynr_ptet_oos_add_identities",
      runs: 40,
      baseSeed: 20260411,
      generate: (rng: SeededRng) => {
        const residency: "part_year" | "nonresident" = rng.bool(0.75) ? "part_year" : "nonresident";
        return buildMnPyNrDraft({
          residency,
          filingStatus: rng.pick(statuses),
          roundingMode: rng.pick(roundings),
          mnWagesCents: rng.cents(50_000, 180_000, false),
          otherWagesCents: rng.cents(30_000, 120_000, false),
          inStatePtetCents: rng.bool(0.6) ? rng.cents(1_000, 8_000, false) : 0,
          outOfStatePtetCents: residency === "part_year" ? rng.cents(1_000, 10_000, false) : 0,
          muniInterestCents: rng.bool(0.5) ? rng.cents(500, 5_000, false) : 0,
        });
      },
      check: (draft) => {
        const result = calculateReturn(draft);
        const plans = planStatePdfExports(draft, result);
        const mnPlan = plans.find((p) => p.code === "MN");
        if (!mnPlan) throw new Error("expected MN plan");

        const mappedByKey = new Map<string, Record<string, string>>();
        for (const spec of mnPlan.specs) {
          const values = spec.mapFields(draft, mnPlan.stateReturn, result, mnPlan.residency);
          reconcileStateReadback(spec, values, draft, mnPlan.stateReturn, result, mnPlan.residency);
          mappedByKey.set(spec.key, values.text);
        }

        const mnM1 = mappedByKey.get("mn_m1");
        const mnM1Nr = mappedByKey.get("mn_m1nr");
        if (!mnM1 || !mnM1Nr) throw new Error("expected M1 and M1NR mappings");

        const m1m1Cents = lineAmount(mnPlan.stateReturn.lines, "M1M-1");
        const ptetAddCents = lineAmount(mnPlan.stateReturn.lines, "PTET-ADD");
        const ptetOosAddCents = lineAmount(mnPlan.stateReturn.lines, "PTET-OOS-ADD");
        const mnEntry = draft.partYearStates?.find((e) => e.state === "MN");
        const ptetElections = (draft.k1s ?? []).flatMap((k1) => k1.ptetElections ?? []);
        const expectedInStatePtetCents = ptetElections
          .filter((election) => election.state === "MN")
          .reduce((total, election) => total + election.entityPtetPaidCents, 0);
        const expectedOutOfStatePtetCents =
          mnEntry?.residency === "part_year"
            ? ptetElections
                .filter((election) => election.state !== "MN")
                .reduce((total, election) => total + election.entityPtetPaidCents, 0)
            : 0;
        const expectedMuniCents = (draft.form1099Ints ?? [])
          .filter((form) => form.bondIssuerState !== "MN")
          .reduce((total, form) => total + (form.box8TaxExemptInterestCents ?? 0), 0);
        const expectedAdditionsCents = expectedMuniCents + expectedInStatePtetCents + expectedOutOfStatePtetCents;

        expect(m1m1Cents).toBe(expectedMuniCents);
        expect(ptetAddCents).toBe(expectedInStatePtetCents);
        expect(ptetOosAddCents).toBe(expectedOutOfStatePtetCents);
        if (mnEntry?.residency === "part_year") expect(ptetOosAddCents).toBeGreaterThan(0);
        if ((draft.form1099Ints?.length ?? 0) > 0) expect(m1m1Cents).toBeGreaterThan(0);

        const printedLine2 = parseWholeDollars(mnM1, MN_M1_FIELDS.additions);
        expect(printedLine2).toBe(expectedAdditionsCents / 100);

        const line15A = parseWholeDollars(mnM1Nr, MN_M1NR_FIELDS.totalIncomeA);
        const line27A = parseWholeDollars(mnM1Nr, MN_M1NR_FIELDS.totalAdjustmentsA);
        const line29 = parseWholeDollars(mnM1Nr, MN_M1NR_FIELDS.worldwideAgi);
        const expectedTotalADollars = (result.federal.agiCents + expectedAdditionsCents) / 100;
        expect(line15A).toBe(expectedTotalADollars);
        expect(line27A).toBe(0);
        expect(line29).toBe(expectedTotalADollars);
      },
    });
  });

  it("prints gross IA balances and reports an absorbed EITC as a payment, rejecting a netted line 16", () => {
    const draft = buildIaAbsorbedEitcDraft();
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "IA");
    const spec = plan?.specs.find((s) => s.key === "ia_1040");
    if (!plan || !spec) throw new Error("expected IA 1040 plan");
    expect(plan.stateReturn.totalTaxCents).toBe(29_700);
    expect(plan.stateReturn.absorbedRefundableCreditsCents).toBe(13_800);

    const values = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    const printed = (field: string) => parseIaCents(values.text, field);
    expect(printed(IA_1040_FIELDS.balanceAfterPartYear)).toBe(43_500);
    expect(printed(IA_1040_FIELDS.otherStateCredit)).toBe(0);
    expect(printed(IA_1040_FIELDS.balanceAfterOtherState)).toBe(43_500);
    expect(printed(IA_1040_FIELDS.balanceAfterOtherNonrefundable)).toBe(43_500);
    expect(printed(IA_1040_FIELDS.totalStateLocal)).toBe(43_500);
    expect(printed(IA_1040_FIELDS.eitc)).toBe(13_800);
    expect(printed(IA_1040_FIELDS.cdccCredit)).toBe(0);
    expect(printed(IA_1040_FIELDS.totalPayments)).toBe(13_800);
    expect(printed(IA_1040_FIELDS.amountDueBeforePenalty)).toBe(29_700);
    expect(() => reconcileStateReadback(spec, values, draft, plan.stateReturn, result, plan.residency)).not.toThrow();

    const tampered = { ...values, text: { ...values.text, [IA_1040_FIELDS.balanceAfterOtherState]: "297" } };
    let rejection: unknown;
    try {
      reconcileStateReadback(spec, tampered, draft, plan.stateReturn, result, plan.residency);
    } catch (error) {
      rejection = error;
    }
    if (!(rejection instanceof ExportReconciliationError)) throw new Error("expected tampered line 16 to be rejected");
    expect(rejection.issues.map((issue) => issue.field)).toContain("ia_1040:balance_after_other_state");
  });

  it("balances IA part-year tax with both absorbed EITC and refundable PTET", () => {
    const draft = buildIaAbsorbedEitcDraft({ iaWagesCents: 4_467_300, ratio: 0.7282, ptetCents: 15_000 });
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "IA");
    const spec = plan?.specs.find((s) => s.key === "ia_1040");
    if (!plan || !spec) throw new Error("expected IA 1040 plan");
    expect(plan.stateReturn.totalTaxCents).toBe(25_000);
    expect(plan.stateReturn.absorbedRefundableCreditsCents).toBe(25_000);

    const values = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    const printed = (field: string) => parseIaCents(values.text, field);
    expect(printed(IA_1040_FIELDS.balanceAfterPartYear)).toBe(50_000);
    expect(printed(IA_1040_FIELDS.eitc)).toBe(10_000);
    expect(printed(IA_1040_FIELDS.otherRefundable)).toBe(15_000);
    expect(printed(IA_1040_FIELDS.totalPayments)).toBe(25_000);
    expect(printed(IA_1040_FIELDS.amountDueBeforePenalty)).toBe(25_000);
    expect(printed(IA_1040_FIELDS.totalAmountDue)).toBe(25_000);
    expect(printed(IA_1040_FIELDS.refund)).toBe(0);
    expect(() => reconcileStateReadback(spec, values, draft, plan.stateReturn, result, plan.residency)).not.toThrow();

    const eitcOnlyAbsorbed = { ...plan.stateReturn, absorbedRefundableCreditsCents: 10_000 };
    const lines = iaPyNrLines(draft, eitcOnlyAbsorbed, result);
    expect(lines.balanceAfterPartYear).toBe(50_000);
    expect(lines.eitc).toBe(10_000);
    expect(lines.totalPayments).toBe(25_000);
  });

  it.skipIf(!HAVE_IA_MN_PDFS)(
    "strictly fills the real 2025 IA PDFs when an absorbed EITC offsets part-year tax",
    async () => {
      const draft = buildIaAbsorbedEitcDraft();
      const result = calculateReturn(draft);
      const plan = planStatePdfExports(draft, result).find((p) => p.code === "IA");
      if (!plan) throw new Error("expected IA plan");
      const templates = await loadStateTemplatesForReturn(draft, result, loadRealStatePdf);
      const filled = await fillStatePlanSpecs(plan, draft, result, templates, { includeForms: true, flatten: false, strict: true });
      expect(filled.unmappedFields).toEqual([]);
      expect(filled.entries.map((entry) => entry.key)).toEqual(["ia_1040", "ia_126"]);
    },
    60_000,
  );

  it.skipIf(!HAVE_IA_MN_PDFS)(
    "strictly fills and reconciles real 2025 PDFs for IA part-year OSTC + surtax and MN part-year PTET-OOS-ADD",
    async () => {
      const iaDraft = buildIaPyNrDraft({
        residency: "part_year",
        filingStatus: "mfj",
        roundingMode: "wholeDollar",
        iaWagesCents: 11_000_000,
        otherWagesCents: 7_000_000,
        surtaxRate: 0.05,
        includeOstc: true,
        ptetCents: 0,
      });
      const iaResult = calculateReturn(iaDraft);
      const iaPlan = planStatePdfExports(iaDraft, iaResult).find((p) => p.code === "IA");
      if (!iaPlan) throw new Error("expected IA plan");
      expect(lineAmount(iaPlan.stateReturn.lines, "Credit")).toBeGreaterThan(0);
      expect(iaPlan.stateReturn.localTaxCents ?? 0).toBeGreaterThan(0);
      const iaTemplates = await loadStateTemplatesForReturn(iaDraft, iaResult, loadRealStatePdf);
      const iaFilled = await fillStatePlanSpecs(iaPlan, iaDraft, iaResult, iaTemplates, {
        includeForms: true,
        flatten: false,
        strict: true,
      });
      expect(iaFilled.unmappedFields).toEqual([]);
      expect(iaFilled.entries.map((entry) => entry.key)).toEqual(["ia_1040", "ia_126"]);

      const mnDraft = buildMnPyNrDraft({
        residency: "part_year",
        filingStatus: "single",
        roundingMode: "wholeDollar",
        mnWagesCents: 9_500_000,
        otherWagesCents: 6_500_000,
        inStatePtetCents: 200_000,
        outOfStatePtetCents: 350_000,
        muniInterestCents: 120_000,
      });
      const mnResult = calculateReturn(mnDraft);
      const mnPlan = planStatePdfExports(mnDraft, mnResult).find((p) => p.code === "MN");
      if (!mnPlan) throw new Error("expected MN plan");
      expect(lineAmount(mnPlan.stateReturn.lines, "PTET-OOS-ADD")).toBe(350_000);
      const mnTemplates = await loadStateTemplatesForReturn(mnDraft, mnResult, loadRealStatePdf);
      const mnFilled = await fillStatePlanSpecs(mnPlan, mnDraft, mnResult, mnTemplates, {
        includeForms: true,
        flatten: false,
        strict: true,
      });
      expect(mnFilled.unmappedFields).toEqual([]);
      expect(mnFilled.entries.map((entry) => entry.key)).toEqual(["mn_m1", "mn_m1nr"]);
    },
    60_000,
  );
});
