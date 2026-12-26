import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { evaluateAmtWithExclusionItems, isoDispositionWarnings } from "../../src/tax/form-8801.ts";
import { runAstMutationChecks2 } from "./bun_sync_runner_ast_checks_2.js";
import { runAstMutationChecks3 } from "./bun_sync_runner_ast_checks_3.js";
import { runAstMutationChecks8 } from "./bun_sync_runner_ast_checks_8.js";
import { runAstMutationChecks9 } from "./bun_sync_runner_ast_checks_9.js";
import { runAstMutationChecks10 } from "./bun_sync_runner_ast_checks_10.js";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks(input) {
  const extra = input.extraForms ?? {};
  const ws = input.worksheets ?? {};

  if ((extra.form8801 ?? []).length > 0) {
    const p25 = taxParamsFor(2025, "single");
    const math = makeLineMath("cents");
    const noAmt = evaluateAmtWithExclusionItems(
      {
        isoBargainElementCents: 0,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 1_000_000,
        taxableIncomeCents: 1_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: p25.federal.standardDeductionCents,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 100_000,
        appliedForeignTaxCreditCents: 0,
      },
      {},
      p25,
      "cents",
      math,
    );
    assertEq(noAmt.tentativeAmt, undefined, "evaluateAmtWithExclusionItems no tentativeAmt");
    assertEq(noAmt.exclusionTentativeMinimumTaxCents, 0, "evaluateAmtWithExclusionItems no exclusionTmt");
    const withIso = evaluateAmtWithExclusionItems(
      {
        isoBargainElementCents: 20_000_000,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 10_000_000,
        taxableIncomeCents: 10_000_000,
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: p25.federal.standardDeductionCents,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 2_000_000,
        appliedForeignTaxCreditCents: 0,
      },
      {},
      p25,
      "cents",
      math,
    );
    assertEq((withIso.tentativeAmt?.tentativeMinimumTaxCents ?? 0) > withIso.exclusionTentativeMinimumTaxCents, true, "evaluateAmtWithExclusionItems iso exclusion < full TMT");
    const noIsoWarns = isoDispositionWarnings({ taxYear: 2025 });
    assertEq(noIsoWarns.length, 0, "isoDispositionWarnings undefined equityCompFacts");
  }

  runAstMutationChecks2(input);
  runAstMutationChecks3(input);
  runAstMutationChecks8();
  runAstMutationChecks9();
  runAstMutationChecks10();
}
