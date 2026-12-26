import { calculateForm8962, Form8962InputSchema } from "../../src/tax/core/form-8962.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";

function month([enrollmentPremiumsCents, slcspCents, aptcCents]) {
  return { enrollmentPremiumsCents, slcspCents, aptcCents };
}

function marriageYear({ month: marriageMonth, taxpayer, spouse }) {
  return {
    marriageMonth, taxpayerPreMarriageMagiCents: taxpayer[0], taxpayerPreMarriageFamilySize: taxpayer[1],
    spousePreMarriageMagiCents: spouse[0], spousePreMarriageFamilySize: spouse[1],
  };
}

function warningName({ code, message }) {
  if (code !== "FORM_8962_MFS_INELIGIBLE") return code;
  return `${code} ${message.includes("no Table 5 repayment cap") ? "in full" : "capped"}`;
}

export function evalPremiumCreditMonths(c) {
  const input = {
    ...Form8962InputSchema.parse({
      familySize: c.familySize, region: c.region, dependentModifiedAgiCents: c.depMagi ?? 0,
      mfsDomesticAbuseOrAbandonmentException: c.mfsException ?? false,
    }),
    ...(c.annual && { annual: month(c.annual) }),
    ...(c.months && { months: c.months.map(month) }),
    ...(c.shares && { sharedPolicyAllocations: c.shares.map(({ month: m, bps }) => ({ month: m, taxpayerAllocationBps: bps })) }),
    ...(c.marriage && { alternativeMarriageYear: marriageYear(c.marriage) }),
  };
  const params = c.status === "qss" ? taxParamsFor(c.year, "mfj", true) : taxParamsFor(c.year, c.status);
  const { result, warnings } = calculateForm8962(
    input, params, c.agi, c.taxExemptInt ?? 0, makeLineMath(c.mode), c.nontaxableSs, c.section911, c.repaymentLimit,
  );
  const { months = [], familySize: _size, region: _region, ...rest } = result;
  return {
    result: rest,
    months: months.map((m) => [m.enrollmentPremiumsCents, m.slcspCents, m.contributionCents, m.assistanceCents, m.ptcCents, m.aptcCents]),
    warnings: warnings.map(warningName),
  };
}
