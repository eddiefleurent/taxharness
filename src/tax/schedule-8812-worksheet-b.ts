import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateDependentCredits } from "./dependent-credits.js";
import { calculateForm5695PartI } from "./form-5695.js";
import { finalizeForm8396Credit } from "./form-8396.js";
import { individualBreakAmounts } from "./individual-breaks.js";
import { calculateAdoptionCredit } from "./individual-credits.js";

type DependentCreditInputs = Parameters<typeof calculateDependentCredits>[3];
type Form8396CurrentYear = Parameters<typeof finalizeForm8396Credit>[1];

function hasForm5695PartIInput(input: TaxReturnInput["form5695"], math: LineMath): boolean {
  if (!input) return false;
  return (
    math.line(input.solarElectricCostCents) > 0 ||
    math.line(input.solarWaterHeatingCostCents) > 0 ||
    math.line(input.smallWindEnergyCostCents) > 0 ||
    math.line(input.geothermalHeatPumpCostCents) > 0 ||
    math.line(input.batteryStorageCostCents) > 0 ||
    math.line(input.fuelCellCostCents) > 0 ||
    math.line(input.priorYearCarryforwardCents) > 0
  );
}

function hasSchedule8812WorksheetBCredits(input: TaxReturnInput, form8396CurrentYear: Form8396CurrentYear, math: LineMath): boolean {
  const hasForm8396 = input.form8396 !== undefined && form8396CurrentYear !== undefined;
  const hasForm8839 =
    input.adoptionCredit !== undefined && (input.adoptionCredit.children.length > 0 || input.adoptionCredit.carryforwards.length > 0);
  return hasForm8396 || hasForm8839 || hasForm5695PartIInput(input.form5695, math);
}

export function coordinateSchedule8812WorksheetB(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  dependentCreditInputs: DependentCreditInputs,
  context: { form8396CurrentYear: Form8396CurrentYear; section911MagiCents: number; taxAfterForm5695PartIICents: number },
) {
  const { form8396CurrentYear, section911MagiCents, taxAfterForm5695PartIICents } = context;
  if (!hasSchedule8812WorksheetBCredits(input, form8396CurrentYear, math)) {
    const dependentCredits = calculateDependentCredits(input, params, math, dependentCreditInputs);
    const taxAfterDependentCreditsCents = sumSafeCents([taxAfterForm5695PartIICents, -dependentCredits.childTaxCreditAndOdcCents]);
    const form8396Eval = finalizeForm8396Credit(input.form8396, form8396CurrentYear, taxAfterDependentCreditsCents, math);
    const mortgageInterestCreditCents = form8396Eval?.result.creditCents ?? 0;
    const taxAfterMortgageInterestCents = sumSafeCents([taxAfterDependentCreditsCents, -mortgageInterestCreditCents]);
    const adoptionCredit = calculateAdoptionCredit(input.adoptionCredit, params, section911MagiCents, taxAfterMortgageInterestCents, math);
    const { adoptionNonrefundableCreditCents } = individualBreakAmounts({ adoptionCredit });
    const taxAfterAdoptionCreditCents = sumSafeCents([taxAfterMortgageInterestCents, -adoptionNonrefundableCreditCents]);
    const form5695PartIEval = calculateForm5695PartI(input.form5695, params, taxAfterAdoptionCreditCents, math);
    return { dependentCredits, coordinatedDependentCreditInputs: dependentCreditInputs, form8396Eval, adoptionCredit, form5695PartIEval };
  }

  const uncapped = calculateDependentCredits(input, params, math, {
    ...dependentCreditInputs,
    creditLimitWorksheetBCents: Number.MAX_SAFE_INTEGER,
  });
  const refundableOnly = calculateDependentCredits(input, params, math, { ...dependentCreditInputs, creditLimitWorksheetBCents: 0 });
  const creditAfterPhaseoutCents = uncapped.schedule8812?.lines[12] ?? 0;
  const tentativeActcCents = refundableOnly.additionalChildTaxCreditCents;
  const reservedNonrefundableTaxCents = Math.max(0, sumSafeCents([creditAfterPhaseoutCents, -tentativeActcCents]));

  const form8396TaxLimitCents = Math.max(0, sumSafeCents([taxAfterForm5695PartIICents, -reservedNonrefundableTaxCents]));
  const form8396Eval = finalizeForm8396Credit(input.form8396, form8396CurrentYear, form8396TaxLimitCents, math);
  const mortgageInterestCreditCents = form8396Eval?.result.creditCents ?? 0;

  const adoptionTaxLimitCents = Math.max(0, sumSafeCents([form8396TaxLimitCents, -mortgageInterestCreditCents]));
  const adoptionCredit = calculateAdoptionCredit(input.adoptionCredit, params, section911MagiCents, adoptionTaxLimitCents, math);
  const { adoptionNonrefundableCreditCents } = individualBreakAmounts({ adoptionCredit });

  const form5695PartITaxLimitCents = Math.max(0, sumSafeCents([adoptionTaxLimitCents, -adoptionNonrefundableCreditCents]));
  const form5695PartIEval = calculateForm5695PartI(input.form5695, params, form5695PartITaxLimitCents, math);
  const form5695PartICreditCents = form5695PartIEval?.result.creditCents ?? 0;

  const carryforwardCreditsAppliedCents = sumSafeCents([
    mortgageInterestCreditCents,
    adoptionNonrefundableCreditCents,
    form5695PartICreditCents,
  ]);
  const line13TaxLimitCents = Math.max(0, sumSafeCents([taxAfterForm5695PartIICents, -carryforwardCreditsAppliedCents]));
  const coordinatedDependentCreditInputs: DependentCreditInputs = {
    ...dependentCreditInputs,
    creditLimitWorksheetBCents: line13TaxLimitCents,
  };
  const dependentCredits = calculateDependentCredits(input, params, math, coordinatedDependentCreditInputs);
  return { dependentCredits, coordinatedDependentCreditInputs, form8396Eval, adoptionCredit, form5695PartIEval };
}
