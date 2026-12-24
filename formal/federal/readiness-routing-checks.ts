import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { EngineWarning } from "../../src/tax/core/engine-warning.js";
import {
  STATE_WARNING_READINESS_POLICY,
  WARNING_READINESS_POLICY,
  warningReadinessPolicy,
} from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { PROVISIONAL_2026_PARAMS } from "../../src/tax/states/provisional-params.js";

const NON_WARNING_TAX_FILES = new Set([
  "src/tax/invariants.ts",
  "src/tax/scope-fences.ts",
  "src/tax/family-filing-readiness.ts",
  "src/tax/individual-break-steps.ts",
  "src/tax/pass-through-filing-steps.ts",
  "src/tax/international-filing-steps.ts",
  "src/tax/filing-readiness.ts",
  "src/tax/state-scope-fences.ts",
  "src/tax/core/warning-readiness-policy.ts",
  "src/tax/core/warning-readiness-policy-state.ts",
  "src/tax/core/warning-readiness-policy-federal.ts",
  "src/tax/core/warning-readiness-policy-amt.ts",
  "src/tax/core/warning-readiness-policy-federal-breaks.ts",
  "src/tax/core/warning-readiness-policy-international.ts",
  "src/tax/core/warning-readiness-policy-pass-through.ts",
]);

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function collectEmittedWarningCodesFromSource(repoRoot: string): string[] {
  const codes = new Set<string>();
  for (const file of walkTsFiles(join(repoRoot, "src", "tax"))) {
    const rel = relative(repoRoot, file).split(sep).join("/");
    if (NON_WARNING_TAX_FILES.has(rel)) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/code:\s*"([A-Z][A-Z0-9_]{3,})"/g)) {
      if (match[1]) codes.add(match[1]);
    }
    for (const match of text.matchAll(/code:\s*[^?\n]+\?\s*"([A-Z][A-Z0-9_]{3,})"\s*:\s*"([A-Z][A-Z0-9_]{3,})"/g)) {
      if (match[1]) codes.add(match[1]);
      if (match[2]) codes.add(match[2]);
    }
  }
  return [...codes].sort((a, b) => a.localeCompare(b));
}

function makeCleanDraft(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 800_000,
        state: "NC",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: 200_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  };
}

function isStatePolicyCode(code: string): boolean {
  return Object.hasOwn(STATE_WARNING_READINESS_POLICY, code);
}

interface SyntheticWarning {
  code: string;
  message: string;
}

function isEngineWarning(warning: SyntheticWarning): warning is SyntheticWarning & EngineWarning {
  return typeof warning.code === "string";
}

function asSyntheticEngineWarning(warning: SyntheticWarning): EngineWarning {
  if (!isEngineWarning(warning)) throw new Error("Expected synthetic warning with string code");
  return warning;
}

function withFederalWarningOnly(base: TaxCalculationResult, warning: SyntheticWarning): TaxCalculationResult {
  return {
    ...base,
    warnings: [asSyntheticEngineWarning(warning)],
    state: { ...base.state, warnings: [] },
    stateReturns: undefined,
  };
}

function withPrimaryStateWarningOnly(
  base: TaxCalculationResult,
  warning: SyntheticWarning,
  taxableIncomeCents: number,
): TaxCalculationResult {
  return {
    ...base,
    warnings: [],
    state: { ...base.state, taxableIncomeCents, warnings: [asSyntheticEngineWarning(warning)] },
    stateReturns: undefined,
  };
}

function withSecondaryStateWarningOnly(
  base: TaxCalculationResult,
  warning: SyntheticWarning,
  primaryTaxableIncomeCents: number,
  secondaryTaxableIncomeCents: number,
): TaxCalculationResult {
  const secondaryState = {
    ...base.state,
    code: "MD" as const,
    residency: "part_year" as const,
    apportionmentRatio: 0.5,
    apportionedTaxBeforeCreditsCents: 0,
    otherStateTaxCreditCents: 0,
    otherStateTaxCredits: [],
    taxableIncomeCents: secondaryTaxableIncomeCents,
    warnings: [asSyntheticEngineWarning(warning)],
  };
  return {
    ...base,
    warnings: [],
    state: { ...base.state, taxableIncomeCents: primaryTaxableIncomeCents, warnings: [] },
    stateReturns: [secondaryState],
  };
}

export function verifyWarningPolicyExhaustiveness(): number {
  const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
  const emittedCodes = collectEmittedWarningCodesFromSource(repoRoot);
  assert.ok(emittedCodes.length > 0, "Expected to discover emitted warning codes in src/tax/");

  const missingCodes = emittedCodes.filter((code) => warningReadinessPolicy(code) === undefined);
  assert.deepEqual(missingCodes, [], `Unclassified warning codes absent from WARNING_READINESS_POLICY: ${missingCodes.join(", ")}`);

  const cleanDraft = makeCleanDraft();
  const cleanResult = calculateReturn(cleanDraft);
  let checks = 0;

  for (const [code, policy] of Object.entries(WARNING_READINESS_POLICY)) {
    assert.ok(
      policy.disposition === "advisory" || policy.disposition === "blocking" || policy.disposition === "confirmable",
      `Invalid disposition for ${code}`,
    );
    const syntheticWarning = { code, message: `Synthetic ${code}` };
    const withReviewed: TaxReturnInputDraft = { ...cleanDraft, reviewedWarnings: [code] };
    const isState = isStatePolicyCode(code);

    if (policy.disposition === "blocking") {
      if ("requiresTaxableIncome" in policy && policy.requiresTaxableIncome) {
        assert.equal(isState, true, `requiresTaxableIncome policy ${code} must belong to STATE_WARNING_READINESS_POLICY`);

        const primaryTaxable = withPrimaryStateWarningOnly(cleanResult, syntheticWarning, 100_000);
        const blocked = filingReadiness(cleanDraft, primaryTaxable);
        assert.equal(blocked.status, "draft", `Blocking warning ${code} with primary taxable income must force draft`);
        assert.ok(blocked.reasons.some((r) => r.code === code), `Blocking warning ${code} missing from reasons`);
        assert.equal(evaluateExportGate(cleanDraft, primaryTaxable).ok, false, `Blocking warning ${code} must block export`);

        const stillBlocked = filingReadiness(withReviewed, primaryTaxable);
        assert.equal(stillBlocked.status, "draft", `Blocking warning ${code} must not be bypassed by reviewedWarnings`);
        assert.ok(stillBlocked.reasons.some((r) => r.code === code), `Blocking warning ${code} must remain in reasons`);

        const primaryZero = withPrimaryStateWarningOnly(cleanResult, syntheticWarning, 0);
        const unblocked = filingReadiness(cleanDraft, primaryZero);
        assert.ok(
          !unblocked.reasons.some((r) => r.code === code),
          `Conditional blocking warning ${code} must not block when primary taxableIncomeCents === 0`,
        );

        const secondaryTaxable = withSecondaryStateWarningOnly(cleanResult, syntheticWarning, 0, 100_000);
        const secondaryBlocked = filingReadiness(cleanDraft, secondaryTaxable);
        assert.equal(
          secondaryBlocked.status,
          "draft",
          `Blocking warning ${code} on taxable secondary stateReturns must force draft even when primary taxableIncomeCents === 0`,
        );
        assert.ok(secondaryBlocked.reasons.some((r) => r.code === code), `Secondary stateReturns ${code} missing from reasons`);
        assert.equal(
          evaluateExportGate(cleanDraft, secondaryTaxable).ok,
          false,
          `Secondary stateReturns ${code} must block export`,
        );
        const secondaryStillBlocked = filingReadiness(withReviewed, secondaryTaxable);
        assert.equal(secondaryStillBlocked.status, "draft", `Secondary stateReturns ${code} must not be bypassed by reviewedWarnings`);

        const secondaryZero = withSecondaryStateWarningOnly(cleanResult, syntheticWarning, 100_000, 0);
        const secondaryUnblocked = filingReadiness(cleanDraft, secondaryZero);
        assert.ok(
          !secondaryUnblocked.reasons.some((r) => r.code === code),
          `Conditional blocking warning ${code} on zero-taxable secondary stateReturns must not block even when primary taxableIncomeCents > 0`,
        );
      } else {
        const withWarning = isState
          ? withPrimaryStateWarningOnly(cleanResult, syntheticWarning, cleanResult.state.taxableIncomeCents)
          : withFederalWarningOnly(cleanResult, syntheticWarning);
        const blocked = filingReadiness(cleanDraft, withWarning);
        assert.equal(blocked.status, "draft", `Blocking warning ${code} must force draft`);
        assert.ok(blocked.reasons.some((r) => r.code === code), `Blocking warning ${code} missing from reasons`);
        assert.equal(evaluateExportGate(cleanDraft, withWarning).ok, false, `Blocking warning ${code} must block export`);

        const stillBlocked = filingReadiness(withReviewed, withWarning);
        assert.equal(stillBlocked.status, "draft", `Blocking warning ${code} must not be bypassed by reviewedWarnings`);
        assert.ok(stillBlocked.reasons.some((r) => r.code === code), `Blocking warning ${code} must remain in reasons`);
        assert.equal(evaluateExportGate(withReviewed, withWarning).ok, false, `Blocking warning ${code} must remain blocked`);

        if (isState) {
          const onSecondary = withSecondaryStateWarningOnly(cleanResult, syntheticWarning, 0, 0);
          const secBlocked = filingReadiness(cleanDraft, onSecondary);
          assert.equal(secBlocked.status, "draft", `State blocking warning ${code} on secondary stateReturns must force draft`);
          assert.ok(secBlocked.reasons.some((r) => r.code === code), `Secondary stateReturns ${code} missing from reasons`);
          assert.equal(evaluateExportGate(cleanDraft, onSecondary).ok, false, `Secondary stateReturns ${code} must block export`);
        }
      }
    } else if (policy.disposition === "confirmable") {
      const withWarning = isState
        ? withPrimaryStateWarningOnly(cleanResult, syntheticWarning, cleanResult.state.taxableIncomeCents)
        : withFederalWarningOnly(cleanResult, syntheticWarning);
      const blocked = filingReadiness(cleanDraft, withWarning);
      assert.equal(blocked.status, "draft", `Confirmable warning ${code} must force draft by default`);
      assert.ok(blocked.reasons.some((r) => r.code === code), `Confirmable warning ${code} missing from reasons`);
      assert.equal(evaluateExportGate(cleanDraft, withWarning).ok, false, `Confirmable warning ${code} must block export by default`);

      const confirmed = filingReadiness(withReviewed, withWarning);
      assert.equal(confirmed.status, "ready", `Confirmable warning ${code} must clear when included in reviewedWarnings`);
      assert.deepEqual(confirmed.reasons, [], `Confirmable warning ${code} must not leave reasons when confirmed`);
      assert.equal(evaluateExportGate(withReviewed, withWarning).ok, true, `Confirmable warning ${code} must pass export gate when confirmed`);
    } else {
      const withAdvisory = isState
        ? withPrimaryStateWarningOnly(cleanResult, syntheticWarning, cleanResult.state.taxableIncomeCents)
        : withFederalWarningOnly(cleanResult, syntheticWarning);
      const ready = filingReadiness(cleanDraft, withAdvisory);
      assert.equal(ready.status, "ready", `Advisory warning ${code} must not force draft`);
      assert.deepEqual(ready.reasons, [], `Advisory warning ${code} must not add readiness reasons`);
    }
    checks++;
  }

  for (const entry of Object.values(PROVISIONAL_2026_PARAMS)) {
    const policy = warningReadinessPolicy(entry.code);
    assert.ok(policy !== undefined, `Provisional 2026 parameter ${entry.code} is absent from WARNING_READINESS_POLICY`);
    if (entry.status !== "confirmed") {
      assert.equal(
        policy.disposition,
        "blocking",
        `Non-confirmed provisional 2026 parameter ${entry.code} (status: ${entry.status}) must resolve to blocking, not ${policy.disposition}`,
      );
    }
    checks++;
  }

  checks += verifyUnknownWarningCodeFailClosed(cleanDraft, cleanResult);
  checks += verifyNegativeRoutingChecks(cleanDraft, cleanResult);
  return checks;
}

function verifyUnknownWarningCodeFailClosed(cleanDraft: TaxReturnInputDraft, cleanResult: TaxCalculationResult): number {
  let checks = 0;
  const unknownCode = "UNCLASSIFIED_RUNTIME_WARNING_TEST";
  assert.equal(warningReadinessPolicy(unknownCode), undefined, "Test unknown warning code must be absent from WARNING_READINESS_POLICY");
  const withUnknown = withFederalWarningOnly(cleanResult, { code: unknownCode, message: `Synthetic ${unknownCode}` });
  const readiness = filingReadiness(cleanDraft, withUnknown);
  assert.equal(readiness.status, "draft", "Unclassified runtime warning must force draft");
  assert.ok(readiness.reasons.some((r) => r.code === unknownCode), "Unclassified runtime warning missing from reasons");
  assert.equal(evaluateExportGate(cleanDraft, withUnknown).ok, false, "Unclassified runtime warning must block export");
  assert.notEqual(
    readiness.reasons.find((r) => r.code === unknownCode)?.confirmable,
    true,
    "Unclassified runtime warning must not be confirmable",
  );
  const withReviewed: TaxReturnInputDraft = { ...cleanDraft, reviewedWarnings: [unknownCode] };
  const reviewedReadiness = filingReadiness(withReviewed, withUnknown);
  assert.equal(reviewedReadiness.status, "draft", "Unclassified runtime warning with reviewedWarnings must force draft");
  assert.ok(
    reviewedReadiness.reasons.some((r) => r.code === unknownCode),
    "Unclassified runtime warning with reviewedWarnings missing from reasons",
  );
  assert.equal(evaluateExportGate(withReviewed, withUnknown).ok, false, "Unclassified runtime warning with reviewedWarnings must block export");
  checks++;
  return checks;
}

function verifyNegativeRoutingChecks(cleanDraft: TaxReturnInputDraft, cleanResult: TaxCalculationResult): number {
  let checks = 0;

  const misroutedFedBlocking = withPrimaryStateWarningOnly(
    cleanResult,
    { code: "CAPITAL_LOT_DATE_ORDER", message: "Misrouted federal blocking warning" },
    100_000,
  );
  const fedBlockingReadiness = filingReadiness(cleanDraft, misroutedFedBlocking);
  assert.equal(
    fedBlockingReadiness.status,
    "ready",
    "Negative routing: federal blocking warning placed only in result.state.warnings must not silently pass via dual-injection",
  );
  assert.ok(!fedBlockingReadiness.reasons.some((r) => r.code === "CAPITAL_LOT_DATE_ORDER"));
  checks++;

  const misroutedFedConfirmable = withPrimaryStateWarningOnly(
    cleanResult,
    { code: "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED", message: "Misrouted federal confirmable warning" },
    100_000,
  );
  const fedConfirmableReadiness = filingReadiness(cleanDraft, misroutedFedConfirmable);
  assert.equal(
    fedConfirmableReadiness.status,
    "ready",
    "Negative routing: federal confirmable warning placed only in result.state.warnings must not be picked up by stateScopeFences",
  );
  assert.ok(!fedConfirmableReadiness.reasons.some((r) => r.code === "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"));
  checks++;

  for (const code of ["IN_COUNTY_INCOME_TAX_NOT_INCLUDED", "MD_LOCAL_INCOME_TAX_NOT_INCLUDED", "OR_LOCAL_TAX_NOT_INCLUDED"] as const) {
    const misroutedStateConditional = withFederalWarningOnly(cleanResult, { code, message: `Misrouted ${code}` });
    const readiness = filingReadiness(cleanDraft, misroutedStateConditional);
    assert.equal(
      readiness.status,
      "ready",
      `Negative routing: requiresTaxableIncome policy ${code} placed only in result.warnings must not block`,
    );
    assert.ok(!readiness.reasons.some((r) => r.code === code));
    checks++;
  }

  const realMultiStateDraft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "TX",
    partYearStates: [
      { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      { state: "MD", residency: "part_year", apportionmentRatio: 0.5 },
    ],
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "TX Employer",
        box1WagesCents: 3_000_000,
        box2FedWithheldCents: 400_000,
        state: "TX",
        box16StateWagesCents: 3_000_000,
        box17StateWithheldCents: 0,
      },
      {
        id: "w2",
        owner: "primary",
        employer: "MD Employer",
        box1WagesCents: 3_000_000,
        box2FedWithheldCents: 400_000,
        state: "MD",
        box16StateWagesCents: 3_000_000,
        box17StateWithheldCents: 100_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  };
  const realMultiStateResult = calculateReturn(realMultiStateDraft);
  assert.equal(realMultiStateResult.state.taxableIncomeCents, 0, "Primary TX state must have zero taxable income");
  const secondaryMd = realMultiStateResult.stateReturns?.find((entry) => entry.code === "MD");
  assert.ok(secondaryMd !== undefined, "Expected MD in result.stateReturns");
  assert.ok(secondaryMd.taxableIncomeCents > 0, "Secondary MD state must have positive taxable income");
  assert.ok(
    secondaryMd.warnings.some((w) => w.code === "MD_LOCAL_INCOME_TAX_NOT_INCLUDED"),
    "Secondary MD state must emit MD_LOCAL_INCOME_TAX_NOT_INCLUDED",
  );
  const multiStateReadiness = filingReadiness(realMultiStateDraft, realMultiStateResult);
  assert.equal(multiStateReadiness.status, "draft", "Taxable secondary MD state without mdCounty must force draft");
  assert.ok(multiStateReadiness.reasons.some((r) => r.code === "MD_LOCAL_INCOME_TAX_NOT_INCLUDED"));
  assert.equal(evaluateExportGate(realMultiStateDraft, realMultiStateResult).ok, false);
  checks++;

  return checks;
}
