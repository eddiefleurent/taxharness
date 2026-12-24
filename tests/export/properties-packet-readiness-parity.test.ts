import { describe, expect, it } from "vitest";
import { packetReadiness } from "../../src/export/filing-pack.js";
import {
  buildFilingPlan,
  evaluateExportReadiness,
  generateValidatedFilingPacket,
  readinessHeaders,
  renderFullFilingPacketPdf,
  supportingFormDivergenceReasons,
} from "../../src/export/index.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness, markUnresolvedW2Owners } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;

const NO_TEMPLATES = { loadIrsTemplate: async () => undefined, loadStateTemplate: async () => undefined };

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: dollars(85_000),
        box2FedWithheldCents: dollars(14_000),
        state: "NC",
        box16StateWagesCents: dollars(85_000),
        box17StateWithheldCents: dollars(3_800),
      },
    ],
    ...overrides,
  };
}

describe("property: unified export readiness, packet manual steps, and transfer-sheet state fallbacks", () => {
  it("preserves stateScopeFences and warning-policy manual steps in packetReadiness while pruning only attached-form steps", () => {
    runProperty({
      name: "packet-readiness-preserves-state-and-warning-steps",
      runs: 25,
      baseSeed: 0x2026_0011,
      generate: (rng) => ({
        wagesDollars: rng.int(45_000, 140_000),
        scheduleCDollars: rng.int(5_000, 35_000),
        attachScheduleC: rng.bool(),
        includeCarryover: rng.bool(),
        includeW2OwnerUnconfirmed: rng.bool(),
        includeW2StateMissing: rng.bool(),
        includeBlockingWarningStep: rng.bool(),
        provisionalState: rng.pick(["OR", "AR", "ID"] as const),
      }),
      check: (c) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: c.provisionalState,
          federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
          scheduleCNetProfitCents: dollars(c.scheduleCDollars),
          ...(c.includeCarryover
            ? {
                carryoverLedger: {
                  version: 1 as const,
                  reviewed: false,
                  sourceYear: 2025,
                  provenance: "calculated" as const,
                  entries: [],
                  expectedDocuments: [],
                  warnings: [],
                },
              }
            : {}),
          ...(c.includeBlockingWarningStep
            ? {
                capitalLots: [
                  {
                    id: "lot-bad-date",
                    source: "1099-b" as const,
                    broker: "Broker",
                    description: "10 sh",
                    dateAcquired: "2026-09-01",
                    dateSold: "2026-03-01",
                    proceedsCents: dollars(2_000),
                    costBasisCents: dollars(1_500),
                    term: "short" as const,
                  },
                ],
              }
            : {}),
          w2s: [
            {
              id: "w1",
              owner: "primary",
              ownerUncertain: c.includeW2OwnerUnconfirmed,
              employer: "Employer",
              box1WagesCents: dollars(c.wagesDollars),
              box2FedWithheldCents: dollars(Math.trunc(c.wagesDollars * 0.16)),
              ...(c.includeW2StateMissing
                ? { box17StateWithheldCents: dollars(500) }
                : {
                    state: c.provisionalState,
                    box16StateWagesCents: dollars(c.wagesDollars),
                    box17StateWithheldCents: dollars(Math.trunc(c.wagesDollars * 0.05)),
                  }),
            },
          ],
        };
        const input = TaxReturnInputSchema.parse(draft);
        if (c.includeW2OwnerUnconfirmed) markUnresolvedW2Owners(input);
        const result = calculateReturn(input);
        const base = filingReadiness(input, result);
        const attachedForms = c.attachScheduleC ? (["f1040sc"] as const) : ([] as const);
        const packet = packetReadiness(input, result, {
          attachedForms: [...attachedForms],
          manualSteps: [{ code: "CUSTOM_PACKET_STEP", message: "Attach custom packet statement." }],
          stateExports: [
            { code: c.provisionalState, tier: "worksheet", formName: `${c.provisionalState} Return`, templateKeys: [], fallback: true },
          ],
        });

        const packetReasonCodes = new Set(packet.reasons.map((reason) => reason.code));
        for (const reason of base.reasons) {
          expect(packetReasonCodes.has(reason.code), `dropped reason ${reason.code}`).toBe(true);
        }

        const packetStepCodes = new Set(packet.manualSteps.map((step) => step.code));
        for (const step of base.manualSteps) {
          if (step.code === "SCHEDULE_C_REQUIRED") {
            expect(packetStepCodes.has("SCHEDULE_C_REQUIRED")).toBe(!c.attachScheduleC);
          } else {
            expect(packetStepCodes.has(step.code), `dropped step ${step.code}`).toBe(true);
          }
        }
        expect(packetStepCodes.has("CUSTOM_PACKET_STEP")).toBe(true);
        expect(packetStepCodes.has("STATE_ACROFORM_TEMPLATE_MISSING")).toBe(true);
        if (c.includeCarryover) expect(packetReasonCodes.has("CARRYOVER_REVIEW")).toBe(true);
        if (c.includeW2OwnerUnconfirmed) expect(packetReasonCodes.has("W2_OWNER_UNCONFIRMED")).toBe(true);
        if (c.includeW2StateMissing) expect(packetReasonCodes.has("W2_STATE_MISSING")).toBe(true);
        if (c.includeBlockingWarningStep) {
          expect(packetReasonCodes.has("CAPITAL_LOT_DATE_ORDER")).toBe(true);
          expect(packetStepCodes.has("CAPITAL_LOT_DATE_ORDER")).toBe(true);
        }
        expect(packet.manualSteps.some((step) => step.code.includes("2026_ESTIMATE"))).toBe(true);
      },
    });
  });

  it("keeps buildFilingPlan and renderFullFilingPacketPdf in exact parity on supporting-form divergence blockers", async () => {
    const cases: Array<{ label: string; overrides: Partial<TaxReturnInputDraft>; expectDivergenceCode: string | null }> = [
      {
        label: "2025 Form 8824 related-party exchange diverges",
        overrides: {
          form8824: {
            relinquishedBasisCents: dollars(50_000),
            likeKindFmvReceivedCents: dollars(90_000),
            cashBootReceivedCents: dollars(10_000),
            isRealProperty: true,
            relatedParty: true,
          },
        },
        expectDivergenceCode: "FORM_8824_RELATED_PARTY_REQUIRED",
      },
      {
        label: "2025 Form 8824 non-real-property exchange diverges",
        overrides: {
          form8824: {
            relinquishedBasisCents: dollars(40_000),
            likeKindFmvReceivedCents: dollars(70_000),
            cashBootReceivedCents: dollars(5_000),
            isRealProperty: false,
          },
        },
        expectDivergenceCode: "FORM_8824_NON_REAL_PROPERTY_REQUIRED",
      },
      {
        label: "2025 Form 8824 standard real-property exchange stays ready",
        overrides: {
          form8824: {
            relinquishedBasisCents: dollars(50_000),
            likeKindFmvReceivedCents: dollars(80_000),
            cashBootReceivedCents: dollars(10_000),
            isRealProperty: true,
          },
        },
        expectDivergenceCode: null,
      },
    ];

    for (const scenario of cases) {
      const input = TaxReturnInputSchema.parse(baseReturn(scenario.overrides));
      const result = calculateReturn(input);
      const divergences = supportingFormDivergenceReasons(input, result);
      const plan = buildFilingPlan(input, result);
      const evaluator = evaluateExportReadiness(input, result);
      const pdfResult = await renderFullFilingPacketPdf(input, NO_TEMPLATES);

      expect(plan.readyToFile, scenario.label).toBe(evaluator.ok);
      expect(
        plan.blockingReasons.map((r) => r.code),
        scenario.label,
      ).toEqual(evaluator.readiness.reasons.map((r) => r.code));

      if (scenario.expectDivergenceCode) {
        expect(
          divergences.map((d) => d.code),
          scenario.label,
        ).toContain(scenario.expectDivergenceCode);
        expect(plan.readyToFile, scenario.label).toBe(false);
        expect(plan.readinessStatus, scenario.label).toBe("draft");
        expect(
          plan.blockingReasons.map((r) => r.code),
          scenario.label,
        ).toContain(scenario.expectDivergenceCode);
        expect(pdfResult.ok, scenario.label).toBe(false);
        if (!pdfResult.ok && pdfResult.code === "export_blocked_not_ready") {
          expect(pdfResult.status, scenario.label).toBe(422);
          expect(
            pdfResult.readiness.reasons.map((r) => r.code),
            scenario.label,
          ).toEqual(plan.blockingReasons.map((r) => r.code));
        } else {
          expect.unreachable(`${scenario.label}: expected export_blocked_not_ready`);
        }
      } else {
        expect(divergences, scenario.label).toEqual([]);
        expect(plan.readyToFile, scenario.label).toBe(true);
        expect(plan.blockingReasons, scenario.label).toEqual([]);
      }
    }
  });

  it("does not report state worksheets or fallbacks for transfer-sheet exports with calculated states", async () => {
    const calculatedStates: readonly StateCode[] = ["CA", "NC", "VA", "NJ", "WV"];
    const noTaxStates: readonly StateCode[] = ["TX", "FL"];

    for (const state of [...calculatedStates, ...noTaxStates]) {
      for (const taxYear of [2025, 2026] as const) {
        const isCalculated = calculatedStates.includes(state);
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state,
          federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme Corp",
              box1WagesCents: dollars(90_000),
              box2FedWithheldCents: dollars(15_000),
              ...(isCalculated ? { state, box16StateWagesCents: dollars(90_000), box17StateWithheldCents: dollars(4_000) } : {}),
            },
          ],
        });
        const result = calculateReturn(input);
        const packet = await generateValidatedFilingPacket(result, { input, strict: true });
        const rendered = await renderFullFilingPacketPdf(input, NO_TEMPLATES, taxYear === 2025 ? { mode: "transfer-sheet" } : {});

        expect(rendered.ok, `${taxYear} ${state}`).toBe(true);
        if (!rendered.ok) continue;
        expect(rendered.transferSheetOnly, `${taxYear} ${state}`).toBe(true);

        const headers = readinessHeaders(rendered.readiness, rendered.stateFallbacks);
        expect(packet.stateExports, `${taxYear} ${state}`).toEqual([]);
        expect(rendered.stateFallbacks, `${taxYear} ${state}`).toEqual([]);
        expect(headers["X-TaxHarness-State-Fallbacks"], `${taxYear} ${state}`).toBeUndefined();
        expect(packet.readiness.status, `${taxYear} ${state}`).toBe("ready");
        expect(
          [...packet.readiness.reasons, ...packet.readiness.manualSteps]
            .map((item) => item.code)
            .filter((code) => code.startsWith("STATE_ACROFORM_")),
          `${taxYear} ${state}`,
        ).toEqual([]);
        expect(
          [...rendered.readiness.reasons, ...rendered.readiness.manualSteps]
            .map((item) => item.code)
            .filter((code) => code.startsWith("STATE_ACROFORM_")),
          `${taxYear} ${state}`,
        ).toEqual([]);
      }
    }
  });

  it("reconciles Form 8582 passive oil & gas working interests and Form 8960 Form 2555 NIIT MAGI without false divergences", () => {
    runProperty({
      name: "supporting-form-8582-oil-gas-and-8960-feie-reconciliation",
      runs: 25,
      baseSeed: 0x2025_8582,
      generate: (rng) => ({
        wagesDollars: rng.int(220_000, 450_000),
        idcDollars: rng.int(20_000, 260_000),
        foreignWagesDollars: rng.int(60_000, 140_000),
        usWagesDollars: rng.int(150_000, 260_000),
        isIndependentProducer: rng.bool(),
      }),
      check: (c) => {
        const oilGasInput = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: dollars(c.wagesDollars),
              box2FedWithheldCents: dollars(Math.trunc(c.wagesDollars * 0.3)),
            },
          ],
          oilGasBreaks: {
            properties: [
              {
                propertyName: "Suspended LLC Well",
                isWorkingInterest: true,
                limitedLiability: true,
                isIndependentProducer: c.isIndependentProducer,
                intangibleDrillingCostsCents: dollars(c.idcDollars),
              },
            ],
          },
        });
        const oilGasResult = calculateReturn(oilGasInput);
        const oilGasPlan = buildFilingPlan(oilGasInput, oilGasResult);
        expect(supportingFormDivergenceReasons(oilGasInput, oilGasResult)).toEqual([]);
        expect(oilGasPlan.readyToFile).toBe(true);
        expect(oilGasResult.federal.passiveLossDisallowedCents).toBe(dollars(c.idcDollars));

        const feieInput = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Overseas Co",
              box1WagesCents: dollars(c.foreignWagesDollars),
              box2FedWithheldCents: 0,
            },
            {
              id: "w2",
              owner: "primary",
              employer: "US Corp",
              box1WagesCents: dollars(c.usWagesDollars),
              box2FedWithheldCents: dollars(Math.trunc(c.usWagesDollars * 0.3)),
            },
          ],
          foreignEarnedIncome: [
            { qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: dollars(c.foreignWagesDollars) },
          ],
        });
        const feieResult = calculateReturn(feieInput);
        const feiePlan = buildFilingPlan(feieInput, feieResult);
        expect(supportingFormDivergenceReasons(feieInput, feieResult)).toEqual([]);
        expect(feiePlan.readyToFile).toBe(true);
        const foreignWagesCents = dollars(c.foreignWagesDollars);
        const usWagesCents = dollars(c.usWagesDollars);
        const expectedExclusionCents = Math.min(foreignWagesCents, dollars(130_000));
        const form2555 = feieResult.federal.form2555;
        expect(form2555?.netExclusionCents).toBe(expectedExclusionCents);
        expect(form2555?.foreignEarnedIncomeExclusionCents).toBe(expectedExclusionCents);
        expect(feieResult.federal.agiCents).toBe(foreignWagesCents + usWagesCents - expectedExclusionCents);
        expect(feieResult.federal.niitMagiCents).toBe(foreignWagesCents + usWagesCents);
      },
    });
  });
});
