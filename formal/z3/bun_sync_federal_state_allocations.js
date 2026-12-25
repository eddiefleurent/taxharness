import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  allocateCapitalGainLossCents,
  allocateNetMiscRentsCents,
  allocateSocialSecurityTaxableCents,
  allocateStudentLoanInterestCents,
  calculateAdjustedTmtCents,
  splitJointCapitalCents,
  spouseOwnerShareCents,
} from "../../src/tax/federal-state-allocations.ts";

export function evalFederalStateAllocationsRow(c) {
  const math = makeLineMath(c.mode);
  if (c.kind === "rents") {
    return allocateNetMiscRentsCents(c.rawPrimary, c.rawSpouse, c.schE, c.royalties, math);
  }
  if (c.kind === "ss") {
    return allocateSocialSecurityTaxableCents(c.pGross, c.sGross, c.taxable, math);
  }
  if (c.kind === "spouseShare") {
    return { spouseShareCents: spouseOwnerShareCents(c.owner ?? undefined, c.cents, math) };
  }
  if (c.kind === "jointCapital") {
    return splitJointCapitalCents(c.pOwned, c.sOwned, c.jointRaw, math);
  }
  if (c.kind === "capital") {
    return allocateCapitalGainLossCents(c.rawPrimary, c.rawSpouse, c.combined, c.allowable, math);
  }
  if (c.kind === "studentLoan") {
    return allocateStudentLoanInterestCents(c.deduction, c.pWeight, c.sWeight, c.includesSpouse, math);
  }
  if (c.kind === "adjustedTmt") {
    const input = TaxReturnInputSchema.parse({
      taxYear: c.year,
      filingStatus: c.status,
      qualifyingSurvivingSpouse: c.qss,
      roundingMode: c.mode,
      state: "none",
    });
    const form = {
      ...(c.omitOptional ? {} : { netCapitalGainCents: 0, amtForeignTaxCreditCents: c.ftc }),
      isoBargainElementCents: 0,
      privateActivityBondInterestCents: 0,
      deductionAddBackCents: 0,
      seniorDeductionAddBackCents: 0,
      amtiCents: c.amti,
      mfsHighIncomeAdjustmentCents: 0,
      baseExemptionCents: 0,
      exemptionReductionCents: 0,
      exemptionCents: 0,
      amtTaxableExcessCents: 0,
      tentativeMinimumTaxBeforeFtcCents: 0,
      tentativeMinimumTaxCents: 0,
      amtCents: 0,
      priorYearAmtCreditAvailableCents: 0,
      priorYearAmtCreditUsedCents: 0,
      priorYearAmtCreditCarryforwardCents: 0,
      newMinimumTaxCreditGeneratedCents: 0,
      totalMinimumTaxCreditCarryforwardCents: 0,
    };
    return { adjustedTmtCents: calculateAdjustedTmtCents(input, form, c.amti, c.amti) };
  }
  throw new Error(`unknown federal-state-allocations case kind: ${c.kind}`);
}

if (import.meta.main) {
  const rows = JSON.parse(await Bun.stdin.text());
  for (let i = 0; i < rows.length; i += 1) {
    const { case: c, expected } = rows[i];
    const actual = evalFederalStateAllocationsRow(c);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new RangeError(
        `federal-state-allocations case #${i} (${c.kind}): got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  console.log(rows.length);
}
