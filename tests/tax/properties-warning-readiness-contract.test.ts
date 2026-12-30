import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, type ExportBlockedBody, evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { type EngineWarningCode, WARNING_READINESS_POLICY, warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import {
  assertDroppedInputScenario,
  DROPPED_INPUT_BLOCKING_CODES,
  generateDroppedInputScenario,
} from "../helpers/dropped-input-warning-scenarios.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn, confirmableFederalWarningCases, hardBlockingFederalWarningCases } from "../helpers/warning-readiness-fixtures.js";

const dollars = (n: number): number => n * 100;

describe("typed warning readiness contract", () => {
  it("property: Form 8824 non-real-property exchanges never defer gain and always block export", () => {
    runProperty({
      name: "form8824 non-real-property zero deferral",
      runs: 25,
      baseSeed: 0x8824_2026,
      generate: (rng) => ({
        basisCents: rng.cents(dollars(10_000), dollars(200_000)),
        gainCents: rng.cents(dollars(1_000), dollars(300_000)),
        cashBootCents: rng.cents(0, dollars(50_000)),
      }),
      check: ({ basisCents, gainCents, cashBootCents }) => {
        const fmvReceivedCents = Math.max(0, basisCents + gainCents - cashBootCents);
        const input = cleanReturn({
          form8824: {
            relinquishedBasisCents: basisCents,
            likeKindFmvReceivedCents: fmvReceivedCents,
            cashBootReceivedCents: cashBootCents,
            isRealProperty: false,
          },
        });
        const result = calculateReturn(input);
        const f8824 = result.federal.form8824;
        expect(f8824?.deferredGainCents).toBe(0);
        expect(f8824?.recognizedGainCents).toBe(Math.max(0, f8824?.realizedGainOrLossCents ?? -1));
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "FORM_8824_NON_REAL_PROPERTY_INELIGIBLE")).toBe(true);

        const gate = evaluateExportGate(input, result);
        expect(gate.ok).toBe(false);
        expect(gate.readiness.status).toBe("draft");
        expect(gate.readiness.reasons.map((r) => r.code)).toContain("FORM_8824_NON_REAL_PROPERTY_INELIGIBLE");
      },
    });
  });

  it("blocks all reproduced false-ready cases with HTTP 422 ExportBlockedBody", async () => {
    const cases: Array<{ name: string; code: string; draft: TaxReturnInputDraft }> = [
      {
        name: "TY2025 1099-DA missing basis",
        code: "FORM_1099_DA_MISSING_BASIS",
        draft: cleanReturn({
          capitalLots: [
            {
              id: "da-missing-basis",
              source: "crypto",
              broker: "Exchange",
              description: "1 BTC",
              symbol: "BTC",
              term: "short",
              reportedOn1099B: true,
              covered: false,
              proceedsCents: dollars(50_000),
              costBasisCents: 0,
              dateSold: "2025-04-15",
            },
          ],
        }),
      },
      {
        name: "cross-state W-2 mismatch",
        code: "STATE_W2_STATE_MISMATCH",
        draft: cleanReturn({
          state: "NC",
          w2s: [
            {
              id: "w-ny",
              owner: "primary",
              employer: "Remote Inc",
              state: "NY",
              box1WagesCents: dollars(75_000),
              box2FedWithheldCents: dollars(10_000),
              box16StateWagesCents: dollars(75_000),
              box17StateWithheldCents: dollars(2_500),
            },
          ],
        }),
      },
      {
        name: "non-real-property Form 8824 exchange",
        code: "FORM_8824_NON_REAL_PROPERTY_INELIGIBLE",
        draft: cleanReturn({
          form8824: {
            relinquishedBasisCents: dollars(50_000),
            likeKindFmvReceivedCents: dollars(90_000),
            cashBootReceivedCents: dollars(5_000),
            isRealProperty: false,
          },
        }),
      },
      {
        name: "Form 1099 state withholding missing state code",
        code: "FORM_1099_STATE_MISSING",
        draft: cleanReturn({
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(1_000), box17StateWithholdingCents: dollars(50) }],
        }),
      },
    ];

    for (const { name, code, draft } of cases) {
      const result = calculateReturn(draft);
      expect(result.invariants, name).toEqual([]);
      const readiness = filingReadiness(draft, result);
      expect(readiness.status, name).toBe("draft");
      expect(
        readiness.reasons.map((r) => r.code),
        name,
      ).toContain(code);

      const gate = evaluateExportGate(draft, result);
      expect(gate.ok, name).toBe(false);
      if (!gate.ok) {
        expect(gate.response.status, name).toBe(422);
        const body: ExportBlockedBody = await gate.response.json();
        expect(body.error, name).toBe(EXPORT_BLOCKED_ERROR);
        expect(body.status, name).toBe("draft");
        expect(
          body.reasons.map((r) => r.code),
          name,
        ).toContain(code);
      }
    }
  });

  it("blocks 2026 AR low-income, ID, and OR provisional returns while keeping 2025 ready", () => {
    const cases: Array<{
      state: "AR" | "ID" | "OR";
      wagesCents: number;
      code: string;
      earnedIncomeCredit?: TaxReturnInputDraft["earnedIncomeCredit"];
    }> = [
      {
        state: "AR",
        wagesCents: dollars(15_000),
        code: "AR_LOW_INCOME_TABLE_2026_ESTIMATE",
        earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
      },
      { state: "ID", wagesCents: dollars(60_000), code: "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE" },
      { state: "OR", wagesCents: dollars(60_000), code: "OR_TAX_TABLES_2026_ESTIMATE" },
    ];
    for (const { state, wagesCents, code, earnedIncomeCredit } of cases) {
      const draft2026 = cleanReturn({
        taxYear: 2026,
        state,
        ...(earnedIncomeCredit ? { earnedIncomeCredit } : {}),
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme",
            state,
            box1WagesCents: wagesCents,
            box2FedWithheldCents: dollars(5_000),
            box16StateWagesCents: wagesCents,
            box17StateWithheldCents: dollars(1_000),
          },
        ],
      });
      const res2026 = calculateReturn(draft2026);
      expect(res2026.invariants).toEqual([]);
      expect(res2026.warnings.map((w) => w.code)).toContain(code);
      const gate2026 = evaluateExportGate(draft2026, res2026);
      expect(gate2026.ok).toBe(false);
      expect(gate2026.readiness.status).toBe("draft");
      expect(gate2026.readiness.reasons.map((r) => r.code)).toContain(code);

      const draft2025: TaxReturnInputDraft = { ...draft2026, taxYear: 2025 };
      const res2025 = calculateReturn(draft2025);
      expect(res2025.warnings.map((w) => w.code)).not.toContain(code);
      expect(filingReadiness(draft2025, res2025).status).toBe("ready");
    }
  });

  it("keeps advisory warnings out of result.invariants and out of readiness blockers", () => {
    const clean = cleanReturn();
    const res = calculateReturn(clean);
    expect(filingReadiness(clean, res).status).toBe("ready");
    for (const [code, policy] of Object.entries(WARNING_READINESS_POLICY)) {
      expect(["advisory", "blocking", "confirmable"]).toContain(policy.disposition);
      expect(warningReadinessPolicy(code)?.disposition).toBe(policy.disposition);
    }
  });

  it("blocks all 42 audited federal warnings by default, never bypasses 29 hard blockers, and confirms 13 confirmable warnings", async () => {
    const hardBlockingCases = hardBlockingFederalWarningCases();
    const confirmableCases = confirmableFederalWarningCases();

    expect(hardBlockingCases).toHaveLength(29);
    expect(confirmableCases).toHaveLength(13);

    for (const { code, draft } of hardBlockingCases) {
      expect(warningReadinessPolicy(code)?.disposition, code).toBe("blocking");
      const result = calculateReturn(draft);
      expect(result.invariants, code).toEqual([]);
      expect(
        result.warnings.map((w) => w.code),
        code,
      ).toContain(code);

      const gate = evaluateExportGate(draft, result);
      expect(gate.ok, code).toBe(false);
      expect(gate.readiness.status, code).toBe("draft");
      expect(
        gate.readiness.reasons.map((r) => r.code),
        code,
      ).toContain(code);
      if (!gate.ok) {
        expect(gate.response.status, code).toBe(422);
        const body: ExportBlockedBody = await gate.response.json();
        expect(body.error, code).toBe(EXPORT_BLOCKED_ERROR);
        expect(
          body.reasons.map((r) => r.code),
          code,
        ).toContain(code);
      }

      const attemptedBypass: TaxReturnInputDraft = { ...draft, reviewedWarnings: [code] };
      expect(TaxReturnInputSchema.safeParse(attemptedBypass).success, code).toBe(true);
      const bypassGate = evaluateExportGate(attemptedBypass, result);
      expect(bypassGate.ok, `${code} must not be bypassed`).toBe(false);
      expect(bypassGate.readiness.status, `${code} must stay draft`).toBe("draft");
      expect(
        bypassGate.readiness.reasons.map((r) => r.code),
        code,
      ).toContain(code);
    }

    for (const { code, draft } of confirmableCases) {
      expect(warningReadinessPolicy(code)?.disposition, code).toBe("confirmable");
      const result = calculateReturn(draft);
      expect(result.invariants, code).toEqual([]);
      expect(
        result.warnings.map((w) => w.code),
        code,
      ).toContain(code);

      const gate = evaluateExportGate(draft, result);
      expect(gate.ok, code).toBe(false);
      expect(gate.readiness.status, code).toBe("draft");
      expect(
        gate.readiness.reasons.map((r) => r.code),
        code,
      ).toContain(code);
      if (!gate.ok) {
        expect(gate.response.status, code).toBe(422);
        expect(gate.response.headers.get("X-TaxHarness-Readiness"), code).toBe("draft");
        const body: ExportBlockedBody = await gate.response.json();
        expect(body.error, code).toBe(EXPORT_BLOCKED_ERROR);
      }

      const confirmed: TaxReturnInputDraft = { ...draft, reviewedWarnings: [code] };
      expect(TaxReturnInputSchema.safeParse(confirmed).success, code).toBe(true);
      const confirmedGate = evaluateExportGate(confirmed, result);
      expect(confirmedGate.ok, `${code} should unblock after confirmation`).toBe(true);
      expect(confirmedGate.readiness.status, code).toBe("ready");
      expect(confirmedGate.readiness.reasons, code).toEqual([]);
    }
  });

  it("property: reviewedWarnings clears only confirmed confirmable codes and never clears blocking or unconfirmed codes", () => {
    const clean = cleanReturn();
    const baseResult = calculateReturn(clean);
    const blockingPool = Object.entries(WARNING_READINESS_POLICY)
      .filter(([, p]) => p.disposition === "blocking" && !("requiresTaxableIncome" in p && p.requiresTaxableIncome))
      .map(([code]) => code)
      .filter((code) => code !== "W2_OWNER_UNCONFIRMED" && code !== "W2_STATE_MISSING");
    const confirmablePool = Object.entries(WARNING_READINESS_POLICY)
      .filter(([, p]) => p.disposition === "confirmable")
      .map(([code]) => code);
    const advisoryPool = Object.entries(WARNING_READINESS_POLICY)
      .filter(([, p]) => p.disposition === "advisory")
      .map(([code]) => code);

    runProperty({
      name: "reviewedWarnings exact readiness reason partition",
      runs: 50,
      baseSeed: 0xc0f1_2026,
      generate: (rng) => {
        const pickSubset = (pool: string[], maxCount: number): string[] => {
          const count = rng.int(0, Math.min(maxCount, pool.length));
          const chosen = new Set<string>();
          for (let i = 0; i < count; i++) chosen.add(pool[rng.int(0, pool.length - 1)]!);
          return [...chosen];
        };
        const activeBlocking = pickSubset(blockingPool, 3);
        const activeConfirmable = pickSubset(confirmablePool, 4);
        const activeAdvisory = pickSubset(advisoryPool, 3);
        const reviewed = [...activeBlocking, ...activeConfirmable, ...activeAdvisory].filter(() => rng.int(0, 1) === 1);
        return { activeBlocking, activeConfirmable, activeAdvisory, reviewed };
      },
      check: ({ activeBlocking, activeConfirmable, activeAdvisory, reviewed }) => {
        const reviewedSet = new Set(reviewed);
        const warnings = [...activeBlocking, ...activeConfirmable, ...activeAdvisory].map((code) => ({
          code: code as EngineWarningCode,
          message: `Synthetic ${code}`,
        }));
        const synthetic: TaxCalculationResult = { ...baseResult, warnings, state: { ...baseResult.state, warnings: [] } };
        const draft: TaxReturnInputDraft = { ...clean, reviewedWarnings: reviewed };
        const readiness = filingReadiness(draft, synthetic);
        const expectedCodes = new Set([...activeBlocking, ...activeConfirmable.filter((code) => !reviewedSet.has(code))]);
        expect(new Set(readiness.reasons.map((r) => r.code))).toEqual(expectedCodes);
        expect(readiness.status).toBe(expectedCodes.size === 0 ? "ready" : "draft");
        expect(readiness.manualSteps.length > 0).toBe([...expectedCodes].some((c) => warningReadinessPolicy(c)?.manualStep));
        expect(evaluateExportGate(draft, synthetic).ok).toBe(expectedCodes.size === 0);
      },
    });
  });

  it("property: unclassified runtime warning codes always fail closed across federal and state arrays and cannot be cleared via reviewedWarnings", () => {
    const clean = cleanReturn();
    const baseResult = calculateReturn(clean);
    const asEngineWarningCode = (code: string): EngineWarningCode => code as EngineWarningCode;

    runProperty({
      name: "unclassified runtime warning fail-closed readiness across federal and state arrays",
      runs: 30,
      baseSeed: 0xfa11_c105,
      generate: (rng) => ({
        suffix: rng.int(1000, 999_999),
        includeMessage: rng.bool(),
        attemptReviewedBypass: rng.bool(),
        placement: rng.pick(["federal", "primaryState", "secondaryState"] as const),
      }),
      check: ({ suffix, includeMessage, attemptReviewedBypass, placement }) => {
        const unknownCode = `UNCLASSIFIED_TEST_WARNING_${suffix}`;
        expect(warningReadinessPolicy(unknownCode)).toBeUndefined();
        expect(TaxReturnInputSchema.safeParse(cleanReturn({ reviewedWarnings: [unknownCode] })).success).toBe(false);

        const warning = { code: asEngineWarningCode(unknownCode), message: includeMessage ? `Unknown issue ${suffix}` : "" };
        const secondaryState = {
          ...baseResult.state,
          code: "MD" as const,
          residency: "part_year" as const,
          apportionmentRatio: 0.5,
          apportionedTaxBeforeCreditsCents: 0,
          otherStateTaxCreditCents: 0,
          otherStateTaxCredits: [],
          taxableIncomeCents: 0,
          warnings: placement === "secondaryState" ? [warning] : [],
        };
        const synthetic: TaxCalculationResult = {
          ...baseResult,
          warnings: placement === "federal" ? [warning] : [],
          state: { ...baseResult.state, taxableIncomeCents: 0, warnings: placement === "primaryState" ? [warning] : [] },
          stateReturns: placement === "secondaryState" ? [secondaryState] : undefined,
        };
        const draft: TaxReturnInputDraft = attemptReviewedBypass ? { ...clean, reviewedWarnings: [unknownCode] } : clean;
        const readiness = filingReadiness(draft, synthetic);
        expect(readiness.status).toBe("draft");
        const expectedMessage = includeMessage
          ? `Unknown issue ${suffix}`
          : `Unclassified warning (${unknownCode}) requires manual review.`;
        const reason = readiness.reasons.find((r) => r.code === unknownCode);
        expect(reason).toEqual({ code: unknownCode, message: expectedMessage });

        const gate = evaluateExportGate(draft, synthetic);
        expect(gate.ok).toBe(false);
        expect(gate.readiness.status).toBe("draft");
        expect(gate.readiness.reasons.map((r) => r.code)).toContain(unknownCode);
      },
    });
  });

  it("property: advisory, confirmable, and blocking warnings in state.warnings and stateReturns[i].warnings obey the unified readiness contract", () => {
    const clean = cleanReturn();
    const baseResult = calculateReturn(clean);
    const advisoryPool = Object.entries(WARNING_READINESS_POLICY)
      .filter(([, p]) => p.disposition === "advisory")
      .map(([code]) => code);
    const blockingPool = Object.entries(WARNING_READINESS_POLICY)
      .filter(([, p]) => p.disposition === "blocking" && !("requiresTaxableIncome" in p && p.requiresTaxableIncome))
      .map(([code]) => code);
    const confirmablePool = Object.entries(WARNING_READINESS_POLICY)
      .filter(([, p]) => p.disposition === "confirmable")
      .map(([code]) => code);

    runProperty({
      name: "state arrays enforce advisory, confirmable, and blocking warning policies",
      runs: 60,
      baseSeed: 0x57a7_e001,
      generate: (rng) => ({
        placement: rng.pick(["primaryState", "secondaryState"] as const),
        kind: rng.pick(["advisory", "confirmable", "blocking"] as const),
        codeIndex: rng.int(0, 999),
        reviewed: rng.bool(),
      }),
      check: ({ placement, kind, codeIndex, reviewed }) => {
        const pool = kind === "advisory" ? advisoryPool : kind === "confirmable" ? confirmablePool : blockingPool;
        const code = pool[codeIndex % pool.length]!;
        const warning = { code: code as EngineWarningCode, message: `Synthetic ${code}` };
        const secondaryState = {
          ...baseResult.state,
          code: "MD" as const,
          residency: "part_year" as const,
          apportionmentRatio: 0.5,
          apportionedTaxBeforeCreditsCents: 0,
          otherStateTaxCreditCents: 0,
          otherStateTaxCredits: [],
          taxableIncomeCents: 0,
          warnings: placement === "secondaryState" ? [warning] : [],
        };
        const synthetic: TaxCalculationResult = {
          ...baseResult,
          warnings: [],
          state: { ...baseResult.state, taxableIncomeCents: 0, warnings: placement === "primaryState" ? [warning] : [] },
          stateReturns: placement === "secondaryState" ? [secondaryState] : undefined,
        };
        const draft: TaxReturnInputDraft = reviewed ? { ...clean, reviewedWarnings: [code] } : clean;
        const readiness = filingReadiness(draft, synthetic);
        const gate = evaluateExportGate(draft, synthetic);

        if (kind === "advisory" || (kind === "confirmable" && reviewed)) {
          expect(readiness.status).toBe("ready");
          expect(readiness.reasons).toEqual([]);
          expect(gate.ok).toBe(true);
        } else {
          expect(readiness.status).toBe("draft");
          expect(gate.ok).toBe(false);
          const reason = readiness.reasons.find((r) => r.code === code);
          expect(reason?.code).toBe(code);
          if (kind === "confirmable") {
            expect(reason?.confirmable).toBe(true);
            expect(typeof reason?.confirmLabel).toBe("string");
          } else {
            expect(reason?.confirmable).toBeUndefined();
          }
        }
      },
    });
  });

  it("validates reviewedWarnings against known warning codes and bounded lengths", () => {
    expect(TaxReturnInputSchema.safeParse(cleanReturn({ reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] })).success).toBe(
      true,
    );
    expect(TaxReturnInputSchema.safeParse(cleanReturn({ reviewedWarnings: ["NOT_A_REAL_WARNING_CODE"] })).success).toBe(false);
    expect(TaxReturnInputSchema.safeParse(cleanReturn({ reviewedWarnings: [""] })).success).toBe(false);
    expect(TaxReturnInputSchema.safeParse(cleanReturn({ reviewedWarnings: ["A".repeat(121)] })).success).toBe(false);
    expect(
      TaxReturnInputSchema.safeParse(
        cleanReturn({ reviewedWarnings: Array.from({ length: 201 }, () => "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED") }),
      ).success,
    ).toBe(false);
  });

  it("property: Iowa surtax blocks iff surtax base > 0 and both surtax rates are unset, resists reviewedWarnings bypass, and clears on explicit rate", () => {
    runProperty({
      name: "Iowa local surtax readiness gating",
      runs: 40,
      baseSeed: 0x1a_507a,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wagesDollars: rng.pick([0, 5_000, rng.int(40_000, 180_000)]),
        rateMode: rng.pick(["unset", "schoolZero", "schoolPositive", "emsZero", "emsPositive"] as const),
      }),
      check: ({ taxYear, wagesDollars, rateMode }) => {
        const rateOverrides: Partial<TaxReturnInputDraft> =
          rateMode === "unset"
            ? {}
            : rateMode === "schoolZero"
              ? { iaSchoolDistrictSurtaxRate: 0 }
              : rateMode === "schoolPositive"
                ? { iaSchoolDistrictSurtaxRate: 0.05 }
                : rateMode === "emsZero"
                  ? { iaEmsSurtaxRate: 0 }
                  : { iaEmsSurtaxRate: 0.01 };
        const draft = cleanReturn({
          taxYear,
          state: "IA",
          earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
          ...rateOverrides,
          w2s:
            wagesDollars === 0
              ? []
              : [
                  {
                    id: "w1",
                    owner: "primary",
                    employer: "Acme IA",
                    state: "IA",
                    box1WagesCents: dollars(wagesDollars),
                    box2FedWithheldCents: dollars(Math.ceil(wagesDollars * 0.3)),
                    box3SsWagesCents: Math.min(dollars(wagesDollars), dollars(147_000)),
                    box16StateWagesCents: dollars(wagesDollars),
                    box17StateWithheldCents: dollars(Math.ceil(wagesDollars * 0.06)),
                  },
                ],
        });
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const expectsSurtaxBase = wagesDollars >= 40_000;
        const hasWarning = res.state.warnings.some((w) => w.code === "IA_LOCAL_SURTAX_NOT_INCLUDED");
        expect(hasWarning).toBe(rateMode === "unset" && expectsSurtaxBase);

        const shouldBlock = rateMode === "unset" && expectsSurtaxBase;
        const gate = evaluateExportGate(draft, res);
        expect(gate.ok).toBe(!shouldBlock);
        expect(gate.readiness.status).toBe(shouldBlock ? "draft" : "ready");
        expect(gate.readiness.reasons.some((r) => r.code === "IA_LOCAL_SURTAX_NOT_INCLUDED")).toBe(shouldBlock);

        if (shouldBlock) {
          const bypassGate = evaluateExportGate({ ...draft, reviewedWarnings: ["IA_LOCAL_SURTAX_NOT_INCLUDED"] }, res);
          expect(bypassGate.ok).toBe(false);
          expect(bypassGate.readiness.reasons.some((r) => r.code === "IA_LOCAL_SURTAX_NOT_INCLUDED")).toBe(true);
        }
      },
    });
  });

  it("allows 2022 low-income Iowa resident returns with positive taxable income and $0 surtax base, allows Iowa nonresidents, and blocks positive-tax part-year Iowa returns", async () => {
    const w2 = (id: string, state: "IA" | "MN", wages: number, fedWh: number, stateWh: number) => ({
      id,
      owner: "primary" as const,
      employer: `${state} Co`,
      state,
      box1WagesCents: dollars(wages),
      box2FedWithheldCents: dollars(fedWh),
      box3SsWagesCents: dollars(wages),
      box16StateWagesCents: dollars(wages),
      box17StateWithheldCents: dollars(stateWh),
    });

    const lowIncome2022 = cleanReturn({
      taxYear: 2022,
      state: "IA",
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
      w2s: [w2("w-ia-low", "IA", 5_000, 0, 0)],
    });
    const lowRes = calculateReturn(lowIncome2022);
    expect(lowRes.invariants).toEqual([]);
    expect(lowRes.state.taxableIncomeCents).toBe(dollars(2_790));
    expect(lowRes.state.totalTaxCents).toBe(0);
    expect(lowRes.state.warnings.map((w) => w.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(evaluateExportGate(lowIncome2022, lowRes).ok).toBe(true);

    const iaNonresident = cleanReturn({
      state: "MN",
      w2s: [w2("w-mn", "MN", 60_000, 12_000, 3_500), w2("w-ia-nr", "IA", 40_000, 8_000, 1_800)],
      partYearStates: [
        { state: "MN", residency: "full_year" },
        { state: "IA", residency: "nonresident", apportionmentRatio: 0.4, stateSourceIncomeCents: dollars(40_000) },
      ],
    });
    const nrRes = calculateReturn(iaNonresident);
    const iaNr = nrRes.stateReturns?.find((r) => r.code === "IA");
    expect(nrRes.invariants).toEqual([]);
    expect(iaNr?.taxableIncomeCents).toBeGreaterThan(0);
    expect(iaNr?.warnings.map((w) => w.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(nrRes.warnings.map((w) => w.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(evaluateExportGate(iaNonresident, nrRes).ok).toBe(true);

    const iaPartYear = cleanReturn({
      state: "IA",
      w2s: iaNonresident.w2s,
      partYearStates: [
        { state: "IA", residency: "part_year", apportionmentRatio: 0.4, stateSourceIncomeCents: dollars(40_000) },
        { state: "MN", residency: "part_year", apportionmentRatio: 0.6, stateSourceIncomeCents: dollars(60_000) },
      ],
    });
    const pyRes = calculateReturn(iaPartYear);
    const blockedPy = evaluateExportGate(iaPartYear, pyRes);
    expect(blockedPy.ok).toBe(false);
    if (!blockedPy.ok) {
      expect(blockedPy.response.status).toBe(422);
      const body: ExportBlockedBody = await blockedPy.response.json();
      expect(body.error).toBe(EXPORT_BLOCKED_ERROR);
      expect(body.reasons.map((r) => r.code)).toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    }
    const configuredPy: TaxReturnInputDraft = { ...iaPartYear, iaSchoolDistrictSurtaxRate: 0 };
    expect(evaluateExportGate(configuredPy, calculateReturn(configuredPy)).ok).toBe(true);
  });

  it("property: all seven promoted dropped-input warnings block export, resist reviewedWarnings bypass, and clear once resolved", () => {
    runProperty({
      name: "seven promoted dropped-input warnings readiness contract",
      runs: 15,
      baseSeed: 0xd00b_2026,
      generate: (rng) => DROPPED_INPUT_BLOCKING_CODES.map((code) => generateDroppedInputScenario(rng, code, cleanReturn)),
      check: (scenarios) => {
        for (const scenario of scenarios) assertDroppedInputScenario(scenario);
      },
    });
  });
});
