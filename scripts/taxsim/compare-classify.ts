import type {
  ClassifiedDivergence,
  TaxHarnessExpectation,
  TaxsimDeltaCategory,
  TaxsimDivergence,
  TaxsimOutputRow,
} from "./compare-types.js";
import {
  KNOWN_POST_2021_STATE_LAW_DELTAS,
  STATE_DEFLATION_STATES,
  TAXSIM_AUTO_ITEMIZE_OR_DEDUCT_STATES,
  TAXSIM_LOW_INCOME_CREDIT_STATES,
  TAXSIM_TOLERANCE_DOLLARS,
} from "./compare-types.js";
import { TAXSIM_STATE_BY_CODE } from "./mapper.js";
import type { TaxsimVector } from "./vectors.js";

export function classifySingle(
  divergence: TaxsimDivergence,
  vector: TaxsimVector | undefined,
  output: TaxsimOutputRow | undefined,
  expectation: TaxHarnessExpectation | undefined,
): ClassifiedDivergence {
  const state = vector?.stratum.state ?? (output ? (TAXSIM_STATE_BY_CODE[output.state] ?? String(output.state)) : "UNKNOWN");
  const year = vector?.stratum.taxYear ?? output?.year ?? 0;
  const filingStatus = vector?.stratum.filingStatus ?? "unknown";
  const profile = vector?.stratum.profile ?? "standard";
  const wrap = (category: TaxsimDeltaCategory, reason: string): ClassifiedDivergence => ({
    ...divergence,
    state,
    year,
    filingStatus,
    profile,
    category,
    reason,
  });

  if (divergence.field === "fiitax") {
    if (output?.v25 !== undefined && output.v25 > 0 && Math.abs(divergence.diff + output.v25) <= TAXSIM_TOLERANCE_DOLLARS) {
      return wrap(
        "taxsim_model_quirk",
        "TAXSIM-35 auto-claims federal Earned Income Tax Credit (v25); TaxHarness routes EITC to eligibility review",
      );
    }
    if (
      (state === "IA" || state === "VA") &&
      year === 2022 &&
      output &&
      expectation &&
      Math.abs(output.v18 - expectation.v18 - 2_950) <= 1
    ) {
      return wrap(
        "taxsim_model_quirk",
        "TAXSIM-35 forces federal itemization ($10k SALT cap vs $12,950 std ded) to unlock IA/VA state itemization",
      );
    }
    if (output?.v43 !== undefined && expectation?.niit !== undefined) {
      const regularDiff = output.fiitax - output.v43 - (expectation.fiitax - expectation.niit);
      if (Math.abs(regularDiff) <= TAXSIM_TOLERANCE_DOLLARS && Math.abs(output.v43 - expectation.niit) > TAXSIM_TOLERANCE_DOLLARS) {
        return wrap("taxsim_model_quirk", "TAXSIM-35 deducts imputed SALT/sales tax from NII on standard-deduction returns when state > 0");
      }
      if (year === 2023 && filingStatus === "mfs" && Math.abs(regularDiff + 1.25) <= 0.1) {
        return wrap("taxsim_model_quirk", "TAXSIM-35 derives 2023 MFS 15% LTCG top as $276,925 instead of Rev. Proc. 2022-38 $276,900");
      }
    }
    if (year === 2023 && filingStatus === "mfs" && Math.abs(divergence.diff + 1.25) <= 0.1) {
      return wrap("taxsim_model_quirk", "TAXSIM-35 derives 2023 MFS 15% LTCG top as $276,925 instead of Rev. Proc. 2022-38 $276,900");
    }
    return wrap("unclassified", "Unexplained federal tax divergence");
  }

  if (divergence.field === "v10" || divergence.field === "v18" || divergence.field === "qbid") {
    if (divergence.field === "v18" && (state === "IA" || state === "VA") && year === 2022 && Math.abs(divergence.diff - 2_950) <= 1) {
      return wrap(
        "taxsim_model_quirk",
        "TAXSIM-35 forces federal itemization ($10k SALT cap vs $12,950 std ded) to unlock IA/VA state itemization",
      );
    }
    return wrap("unclassified", `Unexplained federal ${divergence.field} divergence`);
  }

  if (year >= 2024) return wrap("unclassified", "State divergence requires investigation against the 2024 TAXSIM beta");

  const lawDelta = KNOWN_POST_2021_STATE_LAW_DELTAS[state];
  if (lawDelta && year <= 2023 && year >= lawDelta.effectiveYear) {
    return wrap("post_2021_law", lawDelta.summary);
  }

  const depCount = vector?.draft.federalDependentCredits?.dependents?.length ?? 0;
  if (depCount > 0) {
    return wrap(
      "taxsim_model_quirk",
      "TAXSIM-35 applies state dependent exemptions/credits (TaxHarness models filer exemptions only outside NC)",
    );
  }

  if (profile === "low_income" && TAXSIM_LOW_INCOME_CREDIT_STATES.has(state)) {
    return wrap("taxsim_model_quirk", "TAXSIM-35 includes state refundable EITC / grocery / low-income poverty credits");
  }
  if ((output?.v10 ?? 0) <= 25_000 && TAXSIM_LOW_INCOME_CREDIT_STATES.has(state)) {
    return wrap("taxsim_model_quirk", "TAXSIM-35 includes state refundable EITC / grocery / low-income poverty credits");
  }

  if (state === "NJ") {
    if ((output?.v10 ?? 0) >= 1_000_000) {
      return wrap("taxsim_model_quirk", "TAXSIM-35 retains NJ pre-2020 $5M millionaire threshold instead of $1M (10.75%)");
    }
    const hasCarryforward =
      (vector?.draft.priorLongTermLossCarryforwardCents ?? 0) > 0 || (vector?.draft.priorShortTermLossCarryforwardCents ?? 0) > 0;
    if (hasCarryforward) {
      return wrap("taxsim_model_quirk", "NJ disallows federal prior-year capital loss carryforwards, which TAXSIM-35 nets into stcg/ltcg");
    }
  }

  if (state === "PA" && (vector?.draft.form4797Section1231GainCents ?? 0) < 0) {
    return wrap(
      "taxsim_model_quirk",
      "PA 72 P.S. 7303 forbids cross-class loss offsets; TAXSIM-35 folds negative §1231 losses into otherprop",
    );
  }

  if (state === "KY" && filingStatus === "mfj") {
    return wrap("taxsim_model_quirk", "TAXSIM-35 doubles KY standard deduction for MFJ; KY Form 740 grants one deduction per return");
  }

  if (state === "IL" && (output?.v10 ?? 0) > (filingStatus === "mfj" ? 500_000 : 250_000)) {
    return wrap("taxsim_model_quirk", "TAXSIM-35 omits IL 35 ILCS 5/204(g) personal exemption cliff above $250k/$500k AGI");
  }

  if (state === "VT" && (profile === "ltcg" || (vector?.draft.capitalLots?.some((lot) => lot.term === "long") ?? false))) {
    return wrap(
      "taxsim_model_quirk",
      "TAXSIM-35 applies VT 40% farm/business LTCG exclusion to all LTCG; TaxHarness uses universal $5,000 flat exclusion",
    );
  }

  if (TAXSIM_AUTO_ITEMIZE_OR_DEDUCT_STATES.has(state)) {
    return wrap("taxsim_model_quirk", "TAXSIM-35 auto-itemizes FICA/SALT or deducts pre-2023 federal income tax for this state");
  }

  if (year <= 2023 && STATE_DEFLATION_STATES.has(state)) {
    return wrap(
      "taxsim_2021_deflation",
      "TAXSIM-35 deflates 2022-2023 income to 2021 law dollars via federal CPI rather than state-indexed/unindexed brackets",
    );
  }

  return wrap("unclassified", "Unexplained state tax divergence");
}
