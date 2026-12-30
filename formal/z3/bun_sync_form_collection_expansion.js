import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { expandFormCollections } from "../../src/tax/form-collection-expansion.ts";

function buildInput(c) {
  return TaxReturnInputSchema.parse({
    taxYear: c.taxYear ?? 2025,
    filingStatus: c.filingStatus ?? "single",
    state: "none",
    ...(c.itemizedDeductionsCents !== undefined ? { itemizedDeductionsCents: c.itemizedDeductionsCents } : {}),
    ...(c.scheduleA !== undefined ? { scheduleA: c.scheduleA } : {}),
    ...(c.form1098s !== undefined
      ? {
          form1098s: c.form1098s.map((r, idx) => ({
            id: `f1098-${idx}`,
            lender: `Lender ${idx}`,
            ...r,
          })),
        }
      : {}),
    ...(c.isoBargainElementCents !== undefined ? { isoBargainElementCents: c.isoBargainElementCents } : {}),
    ...(c.isoExercises !== undefined
      ? {
          isoExercises: c.isoExercises.map((r, idx) => ({
            id: `iso-${idx}`,
            corporation: `Corp ${idx}`,
            exercisePricePerShareMicros: 1_000_000,
            fmvPerShareAtExerciseMicros: 2_000_000,
            sharesTransferred: 100,
            ...r,
          })),
        }
      : {}),
    ...(c.form982 !== undefined ? { form982: c.form982 } : {}),
    ...(c.form1099Cs !== undefined
      ? {
          form1099Cs: c.form1099Cs.map((r, idx) => ({
            creditor: `Creditor ${idx}`,
            ...r,
          })),
        }
      : {}),
    ...(c.acceleratedDeathBenefits !== undefined ? { acceleratedDeathBenefits: c.acceleratedDeathBenefits } : {}),
    ...(c.form1099Ltcs !== undefined
      ? {
          form1099Ltcs: c.form1099Ltcs.map((r, idx) => ({
            payer: `Insurer ${idx}`,
            ...r,
          })),
        }
      : {}),
  });
}

export function evalFormCollectionExpansionRow(c) {
  const parsed = buildInput(c);
  const { input, warnings } = expandFormCollections(parsed);
  const limitWarning = warnings.find((w) => w.code === "FORM_1098_MORTGAGE_LIMIT_REVIEW");
  return {
    sameInputRef: input === parsed,
    scheduleA:
      input.scheduleA === undefined
        ? null
        : {
            mortgageInterestCents: input.scheduleA.mortgageInterestCents ?? 0,
            mortgageAverageBalanceCents: input.scheduleA.mortgageAverageBalanceCents ?? 0,
            mortgageInsurancePremiumsCents: input.scheduleA.mortgageInsurancePremiumsCents ?? 0,
            realEstateTaxesCents: input.scheduleA.realEstateTaxesCents ?? 0,
          },
    hasBalanceNote: Boolean(limitWarning?.message.includes("Review the average mortgage balance")),
    isoBargainElementCents: input.isoBargainElementCents,
    form982:
      input.form982 === undefined
        ? null
        : {
            canceledDebtCents: input.form982.canceledDebtCents,
            title11Bankruptcy: input.form982.title11Bankruptcy,
          },
    acceleratedDeathBenefits:
      input.acceleratedDeathBenefits === undefined
        ? null
        : {
            grossBenefitsReceivedCents: input.acceleratedDeathBenefits.grossBenefitsReceivedCents,
            grossLtcPaymentsCents: input.acceleratedDeathBenefits.grossLtcPaymentsCents ?? 0,
            qualifiedLtcPaymentsCents: input.acceleratedDeathBenefits.qualifiedLtcPaymentsCents ?? 0,
            acceleratedDeathBenefitsCents: input.acceleratedDeathBenefits.acceleratedDeathBenefitsCents ?? 0,
            illnessStatus: input.acceleratedDeathBenefits.illnessStatus,
            isPerDiem: input.acceleratedDeathBenefits.isPerDiem,
            form1099LtcReceived: input.acceleratedDeathBenefits.form1099LtcReceived,
          },
    warningCodes: warnings.map((w) => w.code),
  };
}

if (import.meta.main) {
  const july = { month: 7, enrollmentPremiumsCents: 30_000, slcspCents: 45_000, aptcCents: 12_000 };
  const policies = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    form1095As: [{ id: "a", months: [july] }, { id: "b", months: [{ ...july, aptcCents: 16_000 }] }],
  });
  const expanded = expandFormCollections(policies);
  const months = expanded.input.form8962?.months;
  if (
    months?.length !== 12 || months[0].aptcCents !== 0 || months[6].aptcCents !== 28_000 ||
    months[6].enrollmentPremiumsCents !== 60_000 || months[6].slcspCents !== 45_000 ||
    !expanded.warnings.some((warning) => warning.code === "FORM_1095_A_COVERAGE_REVIEW")
  ) throw new Error("Form 1095-A overlapping July coverage failed");
  const rows = JSON.parse(await Bun.stdin.text());
  for (let i = 0; i < rows.length; i += 1) {
    const { case: c, expected } = rows[i];
    const actual = evalFormCollectionExpansionRow(c);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new RangeError(
        `form-collection-expansion case #${i} (${c.name}): got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  console.log(rows.length);
}
