import type { EngineWarning, WarningTarget } from "./core/engine-warning.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { miscOwner, TAX_PARAMS } from "./core/params.js";
import type { TaxReturnInput, W2 } from "./core/schemas.js";
import { medicareWagesForW2 } from "./core/schemas-info-returns.js";

const FICA_ROUNDING_TOLERANCE_CENTS = 500;
const PRETAX_DEFERRAL_CODES = new Set(["D", "E", "F", "G", "S"]);
const RETIREMENT_PLAN_BOX12_CODES = new Set(["D", "E", "F", "S", "AA", "BB"]);

function ceilBpsCents(baseCents: number, bps: bigint): number {
  if (baseCents <= 0) return 0;
  return Number((BigInt(baseCents) * bps + 9_999n) / 10_000n);
}

function w2BoxConsistencyWarnings(input: TaxReturnInput, includedW2s: readonly W2[]): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const yearFed = TAX_PARAMS[input.taxYear].federal;
  const wageBase = yearFed.oasdiWageBaseCents;
  const addlMedThreshold = yearFed.additionalMedicareWithholdingThresholdCents;

  includedW2s.forEach((w) => {
    const index = input.w2s.indexOf(w);
    const target: WarningTarget = index >= 0 ? { group: "w2s", index } : { section: "review-group-w2s" };
    const box1 = w.box1WagesCents;
    const box2 = w.box2FedWithheldCents;
    const box3 = w.box3SsWagesCents;
    const box4 = w.socialSecurityTaxWithheldCents;
    const box7 = w.box7SocialSecurityTipsCents;
    const ssTotal = sumSafeCents([box3, box7]);
    const box5Explicit = w.box5MedicareWagesCents;
    const box6 = w.box6MedicareWithheldCents;
    const issues: string[] = [];

    if (box5Explicit === 0 && box3 > 0) {
      issues.push(`Box 5 Medicare wages is $0 while Box 3 Social Security wages is ${formatUsd(box3)}`);
    } else if (box5Explicit !== undefined && ssTotal > 0 && box5Explicit < ssTotal) {
      issues.push(`Box 5 Medicare wages (${formatUsd(box5Explicit)}) is below Box 3 + Box 7 (${formatUsd(ssTotal)})`);
    }

    const isRrtaOnly = medicareWagesForW2(w) === 0 && (w.rrtaCompensationCents ?? 0) > 0;
    if (isRrtaOnly) {
      if (box6 > 0) {
        issues.push(
          `RRTA-only W-2 has Box 6 Medicare tax (${formatUsd(box6)}); enter RRTA Additional Medicare Tax withheld in rrtaAdditionalMedicareWithheldCents instead`,
        );
      }
    } else {
      const medBase = medicareWagesForW2(w);
      const addlMedBase = Math.max(0, sumSafeCents([medBase, -addlMedThreshold]));
      const statutoryMaxBox6 = sumSafeCents([ceilBpsCents(medBase, 145n), ceilBpsCents(addlMedBase, 90n), FICA_ROUNDING_TOLERANCE_CENTS]);
      if (box6 > statutoryMaxBox6) {
        issues.push(`Box 6 Medicare tax withheld (${formatUsd(box6)}) exceeds the statutory rate on Box 5 wages (${formatUsd(medBase)})`);
      }
    }

    if (box1 > 0) {
      const preTaxDeferrals = sumSafeCents((w.box12 ?? []).filter((e) => PRETAX_DEFERRAL_CODES.has(e.code)).map((e) => e.amountCents));
      const expectedFicaCeiling = sumSafeCents([box1, preTaxDeferrals]);
      const maxFica = Math.max(box3, box5Explicit ?? 0);
      const gap = sumSafeCents([maxFica, -expectedFicaCeiling]);
      const extremeScale =
        (BigInt(maxFica) >= BigInt(expectedFicaCeiling) * 50n && gap >= 500_000) ||
        (BigInt(maxFica) >= BigInt(expectedFicaCeiling) * 10n && gap > 3_500_000);
      if (extremeScale) {
        issues.push(
          `Box 3/Box 5 wages (${formatUsd(maxFica)}) are orders of magnitude above Box 1 plus pre-tax deferrals (${formatUsd(expectedFicaCeiling)}), suggesting mixed dollars and cents`,
        );
      }
    }

    if (ssTotal > wageBase) {
      issues.push(`Box 3 + Box 7 (${formatUsd(ssTotal)}) exceeds the ${input.taxYear} Social Security wage base (${formatUsd(wageBase)})`);
    }
    if (ssTotal > 0) {
      const statutoryMaxBox4 = sumSafeCents([ceilBpsCents(ssTotal, 620n), FICA_ROUNDING_TOLERANCE_CENTS]);
      if (box4 > statutoryMaxBox4) {
        issues.push(`Box 4 Social Security tax withheld (${formatUsd(box4)}) exceeds 6.2% of Box 3 + Box 7 (${formatUsd(ssTotal)})`);
      }
    }
    if (box1 === 0 && box2 > 0) {
      issues.push(`Box 2 federal withholding (${formatUsd(box2)}) is reported with Box 1 wages of $0`);
    }

    if (issues.length > 0) {
      warnings.push({
        code: "W2_BOX_CONSISTENCY_REVIEW",
        message: `W-2 (${w.employer}) has inconsistent box entries: ${issues.join("; ")}. Verify the W-2 amounts in integer cents or confirm that the boxes match your Form W-2.`,
        target,
      });
    }
  });
  return warnings;
}

function withholdingExceedsGrossWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const included = (owner?: string) => includesSpouse || owner !== "spouse";
  const push = (label: string, withheld: number, gross: number, target: WarningTarget) => {
    warnings.push({
      code: "WITHHOLDING_EXCEEDS_GROSS_PAYMENT",
      message: `${label} reports withholding (${formatUsd(withheld)}) above the gross payment (${formatUsd(gross)}). Verify that the withholding and gross income boxes were not swapped, or confirm that the document is accurate.`,
      target,
    });
  };

  includedW2s.forEach((w) => {
    const index = input.w2s.indexOf(w);
    const target: WarningTarget = index >= 0 ? { group: "w2s", index, field: "box17StateWithheldCents" } : { section: "review-group-w2s" };
    const grossStateBase = w.box16StateWagesCents > 0 ? w.box16StateWagesCents : w.box1WagesCents;
    if (w.box17StateWithheldCents > grossStateBase) {
      push(`W-2 (${w.employer}) Box 17 state withholding`, w.box17StateWithheldCents, grossStateBase, target);
    }
    for (const extra of w.additionalStates ?? []) {
      const extraBase = (extra.incomeCents ?? 0) > 0 ? (extra.incomeCents ?? 0) : w.box1WagesCents;
      if (extra.withheldCents > extraBase) {
        push(`W-2 (${w.employer}) ${extra.state} state withholding`, extra.withheldCents, extraBase, target);
      }
    }
  });

  input.form1099Rs.forEach((f, index) => {
    if (!included(f.owner)) return;
    const gross = f.box1GrossDistributionCents;
    if (f.box4FedWithheldCents > gross) {
      push(`Form 1099-R #${index + 1} (${f.payer}) Box 4`, f.box4FedWithheldCents, gross, { section: "review-section-tech" });
    }
    if ((f.stateWithheldCents ?? 0) > gross) {
      push(`Form 1099-R #${index + 1} (${f.payer}) state`, f.stateWithheldCents ?? 0, gross, { section: "review-section-tech" });
    }
  });

  input.form1099Necs.forEach((f, index) => {
    if (!included(f.owner)) return;
    const gross = f.box1NonemployeeCompensationCents;
    if (f.box4FedWithheldCents > gross) {
      push(`Form 1099-NEC #${index + 1} (${f.payer}) Box 4`, f.box4FedWithheldCents, gross, { section: "review-section-tech" });
    }
    if ((f.stateWithheldCents ?? 0) > gross) {
      push(`Form 1099-NEC #${index + 1} (${f.payer}) state`, f.stateWithheldCents ?? 0, gross, { section: "review-section-tech" });
    }
  });

  input.form1099Ints.forEach((f, index) => {
    if (!included(f.owner)) return;
    const gross = sumSafeCents([f.box1InterestCents, f.box3UsTreasuryInterestCents, f.box8TaxExemptInterestCents]);
    if (f.box4FedWithheldCents > gross) {
      push(`Form 1099-INT #${index + 1} (${f.payer}) Box 4`, f.box4FedWithheldCents, gross, { group: "form1099Ints", index });
    }
    if ((f.box17StateWithholdingCents ?? 0) > gross) {
      push(`Form 1099-INT #${index + 1} (${f.payer}) Box 17`, f.box17StateWithholdingCents ?? 0, gross, { group: "form1099Ints", index });
    }
  });

  input.form1099Divs.forEach((f, index) => {
    if (!included(f.owner)) return;
    const gross = sumSafeCents([
      f.box1aOrdinaryDividendsCents,
      f.box2aCapitalGainDistCents,
      f.box3NondividendDistributionsCents ?? 0,
      f.exemptInterestDividendsCents,
    ]);
    if (f.box4FedWithheldCents > gross) {
      push(`Form 1099-DIV #${index + 1} (${f.payer}) Box 4`, f.box4FedWithheldCents, gross, { group: "form1099Divs", index });
    }
    if ((f.box16StateWithholdingCents ?? 0) > gross) {
      push(`Form 1099-DIV #${index + 1} (${f.payer}) Box 16`, f.box16StateWithholdingCents ?? 0, gross, { group: "form1099Divs", index });
    }
  });

  input.formW2Gs.forEach((f, index) => {
    if (!included(f.owner)) return;
    const gross = f.box1GrossWinningsCents;
    if (f.box4FederalWithholdingCents > gross) {
      push(`Form W-2G #${index + 1} Box 4`, f.box4FederalWithholdingCents, gross, { group: "formW2Gs", index });
    }
    if (f.box15StateWithholdingCents > gross) {
      push(`Form W-2G #${index + 1} Box 15`, f.box15StateWithholdingCents, gross, { group: "formW2Gs", index });
    }
  });

  input.capitalLots.forEach((lot, index) => {
    if (!included(lot.owner)) return;
    const gross = Math.max(0, lot.proceedsCents);
    if ((lot.box4FedWithheldCents ?? 0) > gross) {
      push(`Capital lot (${lot.id}) Box 4`, lot.box4FedWithheldCents ?? 0, gross, { group: "capitalLots", index });
    }
    if ((lot.box16StateWithholdingCents ?? 0) > gross) {
      push(`Capital lot (${lot.id}) Box 16`, lot.box16StateWithholdingCents ?? 0, gross, { group: "capitalLots", index });
    }
  });

  return warnings;
}

function form8606Line1Warnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const ira = individualBreaksParamsFor(input.taxYear).ira;
  const check = (label: "Primary" | "Spouse", line1Cents: number | undefined, age: number | undefined) => {
    if (!line1Cents || line1Cents <= 0) return;
    const cap =
      age !== undefined && age < 50 ? ira.contributionLimitCents : sumSafeCents([ira.contributionLimitCents, ira.catchUpLimitCents]);
    if (line1Cents > cap) {
      warnings.push({
        code: "FORM_8606_LINE1_EXCEEDS_IRA_LIMIT",
        message: `${label} Form 8606 Line 1 nondeductible contributions (${formatUsd(line1Cents)}) exceed the ${input.taxYear} IRA annual limit (${formatUsd(cap)}). Move prior-year basis to priorBasisCents (Line 2) or confirm the amount.`,
        target: { section: "review-section-breaks" },
      });
    }
  };
  check("Primary", input.form8606?.nondeductibleBasisCents, input.primaryAge);
  if (includesSpouse) check("Spouse", input.spouseForm8606?.nondeductibleBasisCents, input.spouseAge);
  return warnings;
}

function w2DeferralRetirementBoxWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  const claimsTradIra =
    (input.iraDeduction?.primary?.traditionalContributionCents ?? 0) > 0 ||
    (includesSpouse && (input.iraDeduction?.spouse?.traditionalContributionCents ?? 0) > 0);
  if (!claimsTradIra) return [];
  const warnings: EngineWarning[] = [];
  const isOwnerCovered = (owner: "primary" | "spouse") => {
    if (includedW2s.some((w) => w.owner === owner && w.box13?.retirementPlan === true)) return true;
    if (owner === "primary") return input.iraDeduction?.primary?.coveredByWorkplacePlan === true;
    return input.iraDeduction?.spouse?.coveredByWorkplacePlan === true || input.iraDeduction?.spouseCoveredByWorkplacePlan === true;
  };
  includedW2s.forEach((w) => {
    if (w.box13?.retirementPlan === true || isOwnerCovered(w.owner)) return;
    const deferrals = (w.box12 ?? []).filter((e) => RETIREMENT_PLAN_BOX12_CODES.has(e.code) && e.amountCents > 0);
    if (deferrals.length === 0) return;
    const codes = Array.from(new Set(deferrals.map((e) => e.code))).join(", ");
    const index = input.w2s.indexOf(w);
    warnings.push({
      code: "W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX",
      message: `W-2 (${w.employer}) reports workplace retirement deferrals in Box 12 (${codes}) while Box 13 Retirement plan is unchecked, which may affect your traditional IRA deduction phase-out. Check box13.retirementPlan if covered, or confirm the W-2 is accurate.`,
      target: index >= 0 ? { group: "w2s", index } : { section: "review-group-w2s" },
    });
  });
  return warnings;
}

function federalOnlyStateWithholdingWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  if (input.state !== "none" || (input.partYearStates?.length ?? 0) > 0) return [];
  const included = (owner?: string) => includesSpouse || owner !== "spouse";
  const totalStateWithheldCents = sumSafeCents([
    ...includedW2s.map((w) => w.box17StateWithheldCents),
    ...includedW2s.flatMap((w) => (w.additionalStates ?? []).map((s) => s.withheldCents)),
    ...input.form1099Rs.filter((f) => included(f.owner)).map((f) => f.stateWithheldCents ?? 0),
    ...input.form1099Necs.filter((f) => included(f.owner)).map((f) => f.stateWithheldCents ?? 0),
    ...input.form1099Miscs.filter((f) => included(miscOwner(f, input))).map((f) => f.stateWithheldCents ?? 0),
    ...input.form1099Ints.filter((f) => included(f.owner)).map((f) => f.box17StateWithholdingCents ?? 0),
    ...input.form1099Divs.filter((f) => included(f.owner)).map((f) => f.box16StateWithholdingCents ?? 0),
    ...input.form1099Gs.filter((f) => included(f.owner)).map((f) => f.box11StateWithholdingCents),
    ...input.form1099Ks.filter((f) => included(f.owner)).map((f) => f.box8StateWithholdingCents),
    ...input.formW2Gs.filter((f) => included(f.owner)).map((f) => f.box15StateWithholdingCents),
    ...input.capitalLots.filter((f) => included(f.owner)).map((f) => f.box16StateWithholdingCents ?? 0),
  ]);
  if (totalStateWithheldCents <= 0) return [];
  return [
    {
      code: "STATE_WITHHOLDING_ON_FEDERAL_ONLY_RETURN",
      message: `State withholding of ${formatUsd(totalStateWithheldCents)} is reported while state is set to "none". Set state (or partYearStates) if you want TaxHarness to calculate a state return and credit that withholding.`,
      target: { section: "review-section-multistate" },
    },
  ];
}

function scheduleAStateTaxWarnings(input: TaxReturnInput, includedW2s: readonly W2[]): EngineWarning[] {
  const { scheduleA } = input;
  if (!scheduleA || scheduleA.stateAndLocalTaxesCents > 0 || (scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0) > 0) return [];
  const withheldCents = sumSafeCents(
    includedW2s.map((w) =>
      sumSafeCents([
        w.box17StateWithheldCents,
        w.box19LocalWithheldCents ?? 0,
        ...(w.additionalStates ?? []).map((row) => row.withheldCents),
      ]),
    ),
  );
  if (withheldCents <= 0) return [];
  return [
    {
      code: "SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED",
      message: `Your W-2s show ${formatUsd(withheldCents)} of state and local income tax withheld, but Schedule A line 5a is $0. Enter state and local income tax paid during the year, including estimated payments, in scheduleA.stateAndLocalTaxesCents, or enter sales tax instead.`,
    },
  ];
}

export function w2AndWithholdingWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  return [
    ...w2BoxConsistencyWarnings(input, includedW2s),
    ...withholdingExceedsGrossWarnings(input, includedW2s, includesSpouse),
    ...form8606Line1Warnings(input, includesSpouse),
    ...w2DeferralRetirementBoxWarnings(input, includedW2s, includesSpouse),
    ...federalOnlyStateWithholdingWarnings(input, includedW2s, includesSpouse),
    ...scheduleAStateTaxWarnings(input, includedW2s),
  ];
}
