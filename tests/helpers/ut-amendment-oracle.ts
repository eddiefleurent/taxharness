import { UT_TC40_AMENDED_FIELDS } from "../../src/export/amendments/state-amendment-la-al-ar-ut-id-hi-ne-maps.js";
import { UT_TC40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import type { FilingStatus } from "../../src/tax/core/schemas.js";
import { AuditInputSchema } from "../../src/tax/index.js";

export interface UtAmendmentCase {
  taxYear: 2024 | 2025;
  filingStatus: FilingStatus;
  wages: number;
  refundD: number;
  muniD: number;
  ostcD: number;
  priorPaid: number;
  priorOverpay: number;
}

const UT_TABLE: Record<2024 | 2025, Record<FilingStatus, readonly [number, number]>> = {
  2024: { single: [17_652, 14_600], mfs: [17_652, 14_600], hoh: [26_478, 21_900], mfj: [35_304, 29_200] },
  2025: { single: [18_213, 15_750], mfs: [18_213, 15_750], hoh: [27_320, 23_625], mfj: [36_426, 31_500] },
};

const roundRate = (dollars: number, num: number, den: number): number => Math.floor((dollars * num * 2 + den) / (2 * den));

export function buildUtAmendmentInputs(c: UtAmendmentCase) {
  const half = Math.floor(c.wages / 2);
  const makeW2 = (wagesDollars: number) => [
    {
      id: "w1",
      owner: "primary" as const,
      employer: "Example Payroll LLC",
      box1WagesCents: wagesDollars * 100,
      box2FedWithheldCents: 1_000_000,
      state: "UT" as const,
      box16StateWagesCents: wagesDollars * 100,
      box17StateWithheldCents: 300_000,
    },
  ];
  const orig = AuditInputSchema.parse({
    taxYear: c.taxYear,
    filingStatus: c.filingStatus,
    state: "UT",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: makeW2(c.wages - 1_000),
  });
  const corr = AuditInputSchema.parse({
    ...orig,
    w2s: makeW2(c.wages),
    form1099Ints: [{ id: "m1", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: c.muniD * 100, bondIssuerState: "NY" }],
    form1099Gs: [{ id: "g1", box2StateLocalRefundCents: c.refundD * 100 }],
    priorYearItemizedDeductions: true,
    priorYearSaltPaidCents: 900_000,
    priorYearSaltCapCents: 1_000_000,
    priorYearItemizedExcessOverStandardCents: 900_000,
    partYearStates: [
      { state: "UT", residency: "full_year" as const },
      {
        state: "NY",
        residency: "nonresident" as const,
        stateSourceIncomeCents: half * 100,
        doubleTaxedIncomeCents: half * 100,
        actualOtherStateTaxPaidCents: c.ostcD * 100,
      },
    ],
  });
  return { orig, corr };
}

export function expectedUtAmendedFields(c: UtAmendmentCase): { text: Record<string, string>; totalIncome: number; std: number } {
  const F = UT_TC40_FIELDS;
  const A = UT_TC40_AMENDED_FIELDS;
  const [threshold, std] = UT_TABLE[c.taxYear][c.filingStatus];
  const totalIncome = c.wages + c.refundD + c.muniD;
  const taxable = c.wages + c.muniD;
  const phaseoutIncome = Math.max(0, taxable - threshold);
  const phaseoutAmt = roundRate(phaseoutIncome, 13, 1_000);
  const grossTax = roundRate(taxable, c.taxYear === 2024 ? 455 : 450, 10_000);
  const line25 = Math.max(0, grossTax - Math.max(0, roundRate(std, 6, 100) - phaseoutAmt));
  const ostc = Math.min(c.ostcD, roundRate(line25, Math.floor(c.wages / 2), taxable));
  const line27 = Math.max(0, line25 - ostc);
  const line32 = line27 + c.priorOverpay;
  const line38 = 3_000 + c.priorPaid;
  return {
    totalIncome,
    std,
    text: {
      [F.filingStatus]: { single: "1", mfj: "2", mfs: "3", hoh: "4" }[c.filingStatus],
      [F.additions]: String(c.muniD),
      [F.totalIncome]: String(totalIncome),
      [F.stateRefund]: String(c.refundD),
      [F.taxableIncome]: String(taxable),
      [F.phaseoutThreshold]: String(threshold),
      [F.phaseoutIncome]: String(phaseoutIncome),
      [F.phaseoutAmount]: String(phaseoutAmt),
      [F.afterNonrefundable]: String(line25),
      [F.nonresidentTax]: String(ostc),
      [F.afterApportionment]: String(line27),
      [F.totalTaxUseTax]: String(line32),
      [F.totalWithholdingRefundable]: String(line38),
      [F.taxDue]: String(Math.max(0, line32 - line38)),
      [F.refund]: String(Math.max(0, line38 - line32)),
      [A.amendedCode]: "1",
    },
  };
}
