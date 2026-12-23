import { sumSafeCents } from "../../src/tax/core/money.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { referenceFederal } from "../../tests/helpers/oracle-reference.js";
import { type RefTaxYear, referenceYearParams } from "../../tests/helpers/oracle-reference-params.js";
import {
  compareTaxsim,
  TAXSIM_TOLERANCE_DOLLARS,
  type TaxHarnessExpectation,
  type TaxsimDivergence,
  type TaxsimOutputRow,
  taxHarnessExpectation,
} from "./compare.js";
import { TAXSIM_EXTENDED_ORACLE_YEARS, TAXSIM_LIVE_YEARS } from "./mapper.js";
import type { TaxsimVector } from "./vectors.js";

export interface ReferenceDivergence extends TaxsimDivergence {
  year: number;
  filingStatus: string;
  state: string;
  profile: string;
}

export interface ReferenceComparisonReport {
  compared: number;
  skippedYears: number[];
  divergences: ReferenceDivergence[];
  byYear: Record<string, number>;
  byProfile: Record<string, number>;
  engineErrors: string[];
}

export function isExtendedReferenceYear(year: number): year is RefTaxYear {
  return TAXSIM_EXTENDED_ORACLE_YEARS.some((candidate) => candidate === year) && !TAXSIM_LIVE_YEARS.some((candidate) => candidate === year);
}

export function referenceOutputRow(vector: TaxsimVector): TaxsimOutputRow {
  const ref = referenceFederal(vector.draft);
  const fiitaxCents = sumSafeCents([
    ref.incomeTaxCents,
    ref.amtCents,
    ref.excessAptcRepaymentCents,
    ref.niitCents,
    ref.hsaAdditionalTaxesCents,
    -ref.foreignTaxCreditCents,
    -ref.form2441CreditCents,
    -ref.form5695CreditCents,
    -ref.childTaxCreditAndOdcCents,
    -ref.priorYearAmtCreditUsedCents,
    -ref.additionalChildTaxCreditCents,
    -ref.earnedIncomeCreditCents,
    -ref.netPremiumTaxCreditCents,
  ]);
  return {
    taxsimid: vector.taxsimid,
    year: vector.stratum.taxYear,
    state: 0,
    fiitax: fiitaxCents / 100,
    siitax: 0,
    v10: ref.agiCents / 100,
    v18: ref.taxableIncomeCents / 100,
    qbid: ref.qbiDeductionCents / 100,
  };
}

export function runReferenceComparison(vectors: readonly TaxsimVector[], tolerance = TAXSIM_TOLERANCE_DOLLARS): ReferenceComparisonReport {
  const outputs: TaxsimOutputRow[] = [];
  const expectations: TaxHarnessExpectation[] = [];
  const skippedYears: number[] = [];
  const engineErrors: string[] = [];
  const byYear: Record<string, number> = {};
  const byProfile: Record<string, number> = {};
  const byId = new Map<number, TaxsimVector>();

  for (const vector of vectors) {
    if (!isExtendedReferenceYear(vector.stratum.taxYear)) {
      skippedYears.push(vector.stratum.taxYear);
      continue;
    }
    referenceYearParams(vector.stratum.taxYear);
    byId.set(vector.taxsimid, vector);
    byYear[String(vector.stratum.taxYear)] = (byYear[String(vector.stratum.taxYear)] ?? 0) + 1;
    byProfile[vector.stratum.profile] = (byProfile[vector.stratum.profile] ?? 0) + 1;
    try {
      const expectation = taxHarnessExpectation(vector.taxsimid, calculateReturn(vector.draft));
      expectations.push({ ...expectation, siitax: null });
      outputs.push(referenceOutputRow(vector));
    } catch (error) {
      engineErrors.push(`taxsimid ${vector.taxsimid}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const comparison = compareTaxsim(outputs, expectations, tolerance);
  const divergences: ReferenceDivergence[] = comparison.divergences.map((item) => {
    const vector = byId.get(item.taxsimid);
    return {
      ...item,
      year: vector?.stratum.taxYear ?? 0,
      filingStatus: vector?.stratum.filingStatus ?? "unknown",
      state: vector?.stratum.state ?? "UNKNOWN",
      profile: vector?.stratum.profile ?? "standard",
    };
  });

  return { compared: comparison.compared, skippedYears, divergences, byYear, byProfile, engineErrors };
}
