import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";

export const SAMPLE_2025_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  roundingMode: "cents",
  state: "OH",
  w2s: [
    {
      id: "w2-primary",
      owner: "primary",
      employer: "Midwest Supply Co",
      box1WagesCents: 92_000_00,
      box2FedWithheldCents: 11_500_00,
      box3SsWagesCents: 92_000_00,
      box5MedicareWagesCents: 92_000_00,
      box6MedicareWithheldCents: 1_334_00,
      state: "OH",
      box16StateWagesCents: 92_000_00,
      box17StateWithheldCents: 2_200_00,
    },
    {
      id: "w2-spouse",
      owner: "spouse",
      employer: "Riverdale Clinic",
      box1WagesCents: 68_000_00,
      box2FedWithheldCents: 8_200_00,
      box3SsWagesCents: 68_000_00,
      box5MedicareWagesCents: 68_000_00,
      box6MedicareWithheldCents: 986_00,
      state: "OH",
      box16StateWagesCents: 68_000_00,
      box17StateWithheldCents: 1_550_00,
    },
  ],
  form1099Ints: [
    {
      id: "int-regional",
      payer: "First Regional Bank",
      box1InterestCents: 1_400_00,
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    },
  ],
  form1099Divs: [
    {
      id: "div-vanguard",
      payer: "Vanguard",
      box1aOrdinaryDividendsCents: 2_800_00,
      box1bQualifiedDividendsCents: 2_100_00,
      box2aCapitalGainDistCents: 0,
      box4FedWithheldCents: 0,
      section199aDividendsCents: 0,
      box7ForeignTaxPaidCents: 45_00,
      usTreasuryDividendCents: 0,
    },
  ],
  capitalLots: [
    {
      id: "lot-voo",
      source: "1099-b",
      broker: "Vanguard",
      description: "VOO",
      term: "long",
      covered: true,
      proceedsCents: 15_000_00,
      costBasisCents: 11_200_00,
      washSaleDisallowedCents: 0,
    },
    {
      id: "lot-contoso",
      source: "1099-b",
      broker: "E*TRADE",
      description: "25 sh Contoso",
      term: "short",
      covered: true,
      proceedsCents: 6_400_00,
      costBasisCents: 5_900_00,
      washSaleDisallowedCents: 0,
    },
  ],
  priorShortTermLossCarryforwardCents: 0,
  priorLongTermLossCarryforwardCents: 0,
  adjustmentsToIncomeCents: 0,
  itemizedDeductionsCents: 0,
  fedEstimatedPaymentsCents: 0,
  ncEstimatedPaymentsCents: 0,
};

export function sampleFor(
  options: Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "state" | "roundingMode" | "qualifyingSurvivingSpouse">,
): TaxReturnInputDraft {
  const next: TaxReturnInputDraft = { ...SAMPLE_2025_INPUT, ...options };
  if (next.filingStatus !== "mfj" || next.qualifyingSurvivingSpouse !== true) delete next.qualifyingSurvivingSpouse;
  return next;
}
