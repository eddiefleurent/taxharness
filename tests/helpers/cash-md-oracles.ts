import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

export type CashMdScenarioId =
  | "allegany-2025"
  | "montgomery-2025"
  | "otis-oriole-2025"
  | "tammy-terrapin-2025"
  | "carla-charles-2026-practice"
  | "howard-hughes-2026-practice"
  | "wayne-washington-2026-practice";

export type CashMdSourceCatalogEntry = {
  readonly id: CashMdScenarioId;
  readonly taxpayer: string;
  readonly catalogCycle: "TY2025" | "TY2026_PRACTICE_ON_2025_FORMS";
  readonly formTaxYear: 2025;
  readonly scenarioUrl: string;
  readonly scenarioSha256: string;
  readonly answerKeyUrl: string;
  readonly answerKeySha256: string;
};

export type CashMdFederalBreakdown = {
  readonly agiCents: number;
  readonly deductionCents: number;
  readonly qbiDeductionCents: number;
  readonly obbbDeductionsCents: number;
  readonly taxableIncomeCents: number;
  readonly incomeTaxCents: number;
  readonly childTaxCreditAndOdcCents: number;
  readonly childAndDependentCareCreditCents: number;
  readonly educationNonrefundableCreditCents: number;
  readonly seTaxCents: number;
  readonly earlyDistributionPenaltyCents: number;
  readonly form4137TipTaxCents: number;
  readonly totalTaxCents: number;
  readonly totalWithheldCents: number;
  readonly earnedIncomeCreditCents: number;
  readonly additionalChildTaxCreditCents: number;
  readonly educationRefundableCreditCents: number;
  readonly netPremiumTaxCreditCents: number;
  readonly totalPaymentsCents: number;
  readonly refundOrOwedCents: number;
};

export type CashMdGap = { readonly field: keyof CashMdFederalBreakdown; readonly engineMinusKeyCents: number; readonly reason: string };

export type CashMdKeyState502 = {
  readonly mdAgiCents: number;
  readonly mdTaxableIncomeCents: number;
  readonly mdStateTaxBeforeCreditsCents: number;
  readonly mdLocalTaxAfterCreditsCents: number;
  readonly mdWithheldCents: number;
  readonly mdRefundableEicCents: number;
  readonly mdRefundCents: number;
  readonly mdBalanceDueCents: number;
};

export type CashMdEngineStateExpectation = {
  readonly federalAgiLineCents: number;
  readonly deductionCents: number;
  readonly personalExemptionsCents: number;
  readonly taxableIncomeCents: number;
  readonly totalTaxCents: number;
  readonly withholdingCents: number;
  readonly refundCents: number;
  readonly amountOwedCents: number;
};

export type CashMdOracleCase = {
  readonly id: CashMdScenarioId;
  readonly taxpayer: string;
  readonly draft: TaxReturnInputDraft;
  readonly publishedKeyFederal: CashMdFederalBreakdown;
  readonly expectedEngineFederal: CashMdFederalBreakdown;
  readonly federalGaps: readonly CashMdGap[];
  readonly publishedKeyMd502: CashMdKeyState502;
  readonly expectedEngineMd502: CashMdEngineStateExpectation;
  readonly mdStateGapReason: string;
};

export { CASH_MD_TRAINING_SOURCES } from "./cash-md-oracles-builders.js";

import { CASH_MD_ORACLE_CASES_A } from "./cash-md-oracles-cases-a.js";
import { CASH_MD_ORACLE_CASES_B } from "./cash-md-oracles-cases-b.js";
import { CASH_MD_ORACLE_CASES_C } from "./cash-md-oracles-cases-c.js";

export const CASH_MD_ORACLE_CASES: readonly CashMdOracleCase[] = [
  ...CASH_MD_ORACLE_CASES_A,
  ...CASH_MD_ORACLE_CASES_B,
  ...CASH_MD_ORACLE_CASES_C,
];
