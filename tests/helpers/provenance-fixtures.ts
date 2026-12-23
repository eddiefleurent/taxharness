import { buildFilingTransferSheet, type FilingLine } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturnWithState, type LineProvenance } from "../../src/tax/index.js";
import { STATE_MODULES } from "../../src/tax/states/index.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { buildTraceIndex, mirrorGroups, mirrorTrace, traceForRow } from "../../src/ui/shared/form-preview-model.js";
import { factEditTarget, lineEditTargets } from "../../src/ui/shared/provenance-edit-targets.js";
import { makeRandomReturn, type SeededRng } from "./property-harness.js";

const TAINT_STATES = ["NC", "CA", "VA", "NY", "none"] as const;
export const SENTINEL_SSN = "123-45-6789";
export const SENTINEL_EIN = "98-7654321";

export function generateTaintedCase(rng: SeededRng): TaxReturnInput {
  const draft = makeRandomReturn(rng);
  const state = rng.pick(TAINT_STATES);
  return TaxReturnInputSchema.parse({
    ...draft,
    filingStatus: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
    state,
    w2s: (draft.w2s ?? []).map((w, i) => ({
      ...w,
      id: `${SENTINEL_SSN}-w2-${i}`,
      employer: `Acme ${SENTINEL_EIN} ${SENTINEL_SSN}`,
      box5MedicareWagesCents: rng.bool(0.3) ? rng.cents(100_000, 600_000) : w.box5MedicareWagesCents,
    })),
    form1099Ints: (draft.form1099Ints ?? []).map((f, i) => ({ ...f, id: `i-${i}`, payer: `Bank ${SENTINEL_EIN}` })),
    form1099Divs: (draft.form1099Divs ?? []).map((f, i) => ({ ...f, id: `d-${i}`, payer: `Broker ${SENTINEL_EIN}` })),
    capitalLots: (draft.capitalLots ?? []).map((l) => ({ ...l, broker: `Broker ${SENTINEL_SSN}`, description: `Lot ${SENTINEL_EIN}` })),
    ...(rng.bool(0.25) && { partYearStates: [{ state: "NC" as const, residency: "full_year" as const }] }),
  });
}

export const SAMPLE_2025_FIXTURE: TaxReturnInput = TaxReturnInputSchema.parse(SAMPLE_2025_INPUT);

export const STUDENT_LOAN_INPUT: TaxReturnInput = TaxReturnInputSchema.parse({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  w2s: [{ id: "sl-w2", owner: "primary", employer: "E", box1WagesCents: 6_500_000, box2FedWithheldCents: 800_000 }],
  form1098Es: [{ id: "sl-1098e", lender: "FedLoan", box1StudentLoanInterestCents: 120_000 }],
});

export const RICH_FEDERAL_CA_INPUT: TaxReturnInput = TaxReturnInputSchema.parse({
  taxYear: 2025,
  filingStatus: "mfj",
  roundingMode: "cents",
  state: "CA",
  w2s: [
    {
      id: "rich-w2-1",
      owner: "primary",
      employer: "Northstar Labs",
      box1WagesCents: 21_000_000,
      box2FedWithheldCents: 3_600_000,
      box3SsWagesCents: 17_610_000,
      box5MedicareWagesCents: 21_000_000,
      box6MedicareWithheldCents: 304_500,
      state: "CA",
      box16StateWagesCents: 21_000_000,
      box17StateWithheldCents: 1_500_000,
    },
    {
      id: "rich-w2-2",
      owner: "spouse",
      employer: "Pacific Health",
      box1WagesCents: 9_500_000,
      box2FedWithheldCents: 1_400_000,
      box3SsWagesCents: 9_500_000,
      box5MedicareWagesCents: 9_500_000,
      box6MedicareWithheldCents: 137_750,
      state: "NY",
      box16StateWagesCents: 4_000_000,
      box17StateWithheldCents: 240_000,
      additionalStates: [{ state: "CA", wagesCents: 5_500_000, withheldCents: 420_000 }],
    },
  ],
  form1099Ints: [
    {
      id: "rich-int-1",
      payer: "Coastal Bank",
      box1InterestCents: 450_000,
      box2EarlyWithdrawalPenaltyCents: 15_000,
      box3UsTreasuryInterestCents: 120_000,
      box4FedWithheldCents: 20_000,
      box8TaxExemptInterestCents: 30_000,
    },
  ],
  form1099Divs: [
    {
      id: "rich-div-1",
      payer: "Vanguard",
      box1aOrdinaryDividendsCents: 680_000,
      box1bQualifiedDividendsCents: 520_000,
      box2aCapitalGainDistCents: 75_000,
      box4FedWithheldCents: 0,
      section199aDividendsCents: 40_000,
      box7ForeignTaxPaidCents: 65_000,
    },
  ],
  form1099Rs: [
    {
      id: "rich-r-1",
      payer: "Fidelity IRA",
      box1GrossDistributionCents: 250_000,
      box2aTaxableAmountCents: 250_000,
      box4FedWithheldCents: 25_000,
      box7DistributionCode: "7",
    },
  ],
  ssa1099s: [{ id: "rich-ssa-1", owner: "primary", box5NetBenefitsCents: 1_800_000, box6VoluntaryFedWithheldCents: 0 }],
  form1098Es: [{ id: "rich-1098e-1", lender: "FedLoan", box1StudentLoanInterestCents: 120_000 }],
  capitalLots: [
    {
      id: "rich-lot-1",
      source: "1099-b",
      broker: "Vanguard",
      description: "VTI 100 sh",
      term: "long",
      covered: true,
      dateAcquired: "2022-03-10",
      dateSold: "2025-08-15",
      proceedsCents: 2_600_000,
      costBasisCents: 1_800_000,
      washSaleDisallowedCents: 0,
    },
  ],
  scheduleCBusinesses: [
    {
      id: "rich-c-1",
      owner: "primary",
      businessName: "Consulting Studio",
      grossReceiptsCents: 4_800_000,
      otherExpensesCents: 800_000,
      isSstb: false,
    },
  ],
  scheduleEOrdinaryIncomeCents: 350_000,
  scheduleEProperties: [
    {
      id: "rich-e-1",
      description: "Oak St Duplex",
      rentsReceivedCents: 2_400_000,
      mortgageInterestCents: 1_900_000,
      taxesCents: 600_000,
      depreciationCents: 900_000,
      activeParticipation: true,
    },
  ],
  educatorExpenses: { primaryExpensesCents: 30_000, spouseExpensesCents: 0 },
  seRetirement: { planType: "sep_ira", owner: "primary", employerContributionCents: 300_000 },
  seHealthInsurance: { owner: "primary", premiumsPaidCents: 240_000 },
  hsa: { coverage: "family", directContributionsCents: 650_000, eligibleMonths: 12 },
  obbbDeductions: { qualifiedTipsCents: 400_000, qualifiedOvertimeCents: 350_000, primaryAge65OrOlder: true },
  isoBargainElementCents: 22_000_000,
  foreignPassiveIncomeCents: 600_000,
  foreignGeneralIncomeCents: 900_000,
  foreignGeneralTaxPaidCents: 95_000,
  form8962: { familySize: 2, annual: { enrollmentPremiumsCents: 960_000, slcspCents: 1_020_000, aptcCents: 320_000 } },
  form4684: {
    sectionAEvents: [
      {
        description: "Wildfire storm",
        disasterDate: "2025-01-12",
        femaDisasterCode: "DR-4856",
        federallyDeclaredDisaster: true,
        isQualifiedDisasterLoss: true,
        properties: [
          {
            description: "Primary residence",
            costOrAdjustedBasisCents: 50_000_000,
            fmvBeforeCents: 50_000_000,
            fmvAfterCents: 46_000_000,
            insuranceOrReimbursementCents: 1_500_000,
          },
        ],
      },
    ],
  },
  form5695: { solarElectricCostCents: 1_200_000, insulationAndAirSealingCostCents: 250_000 },
  adjustmentsToIncomeCents: 50_000,
  fedEstimatedPaymentsCents: 500_000,
});

export const MULTISTATE_NY_CA_NC_PTET_INPUT: TaxReturnInput = TaxReturnInputSchema.parse({
  taxYear: 2025,
  filingStatus: "mfj",
  roundingMode: "cents",
  state: "NY",
  partYearStates: [
    { state: "NY", residency: "full_year" },
    { state: "CA", residency: "nonresident", stateSourceIncomeCents: 9_000_000 },
    { state: "NC", residency: "nonresident", stateSourceIncomeCents: 4_500_000 },
  ],
  w2s: [
    {
      id: "ms-w2-1",
      owner: "primary",
      employer: "Empire Tech",
      box1WagesCents: 24_000_000,
      box2FedWithheldCents: 4_200_000,
      box3SsWagesCents: 17_610_000,
      box5MedicareWagesCents: 24_000_000,
      box6MedicareWithheldCents: 348_000,
      state: "NY",
      box16StateWagesCents: 15_000_000,
      box17StateWithheldCents: 950_000,
      additionalStates: [
        { state: "CA", wagesCents: 6_000_000, withheldCents: 600_000 },
        { state: "NC", wagesCents: 3_000_000, withheldCents: 135_000 },
      ],
    },
  ],
  form1099Necs: [
    {
      id: "ms-nec-1",
      payer: "West Coast Client",
      box1NonemployeeCompensationCents: 3_000_000,
      box4FedWithheldCents: 0,
      state: "NY",
      box5StateTaxWithheldCents: 100_000,
      box7StateIncomeCents: 1_500_000,
      additionalStates: [{ state: "CA", withheldCents: 150_000, incomeCents: 1_500_000 }],
    },
  ],
  ptetElections: [{ state: "NY", entityPtetPaidCents: 400_000, ownerCreditCents: 400_000, federalDeductionAddbackCents: 400_000 }],
});

export const CONTRACT_FIXTURES = [
  { name: "SAMPLE_2025_INPUT", input: SAMPLE_2025_FIXTURE },
  { name: "RICH_FEDERAL_CA_INPUT", input: RICH_FEDERAL_CA_INPUT },
  { name: "MULTISTATE_NY_CA_NC_PTET_INPUT", input: MULTISTATE_NY_CA_NC_PTET_INPUT },
] as const;

export function auditProvenanceContract(input: TaxReturnInput) {
  const result = calculateReturnWithState(input, (code) => STATE_MODULES[code]);
  const prov = buildReturnProvenance(input, result);
  const sheet = buildFilingTransferSheet(result);
  const groups = mirrorGroups(result, input, sheet);
  const traces = mirrorTrace(input, result);
  const index = buildTraceIndex(traces);

  const unresolvedTransferRows: FilingLine[] = sheet.filter((row) => !traceForRow(row, index));
  const previewRows = groups.flatMap((g) => g.entries);
  const unresolvedPreviewRows: FilingLine[] = previewRows.filter((row) => !traceForRow(row, index));

  const sheetForms = new Set(sheet.map((r) => r.form));
  const previewForms = new Set(groups.map((g) => g.form));
  const isInactiveOptionalSchedule = (form: string) =>
    (form === "Schedule B" || form === "Schedule D") && sheet.filter((r) => r.form === form).every((r) => r.amountCents === 0);
  const droppedForms = [...sheetForms].filter((form) => !previewForms.has(form) && !isInactiveOptionalSchedule(form));

  const falseZeroStateWithholding: LineProvenance[] = Object.values(prov.states)
    .flat()
    .filter(
      (line) =>
        /withheld|withholding/i.test(line.label) &&
        line.amountCents > 0 &&
        line.assumed.some((a) => /no .*withholding provided/i.test(a.statement)),
    );

  const misroutedFederalTraces: LineProvenance[] = prov.federal.filter((line) =>
    lineEditTargets(line, traces).some((t) => t.anchor === "review-section-multistate"),
  );

  const anchors = new Set<string>();
  for (const line of [...prov.federal, ...Object.values(prov.states).flat()]) {
    for (const target of lineEditTargets(line, traces)) anchors.add(target.anchor);
    for (const fact of line.given) {
      const target = factEditTarget(fact);
      if (target) anchors.add(target.anchor);
    }
  }

  return {
    result,
    prov,
    sheet,
    groups,
    traces,
    unresolvedTransferRows,
    unresolvedPreviewRows,
    droppedForms,
    falseZeroStateWithholding,
    misroutedFederalTraces,
    anchors: [...anchors],
  };
}

export function summarizeContractFailures(input: TaxReturnInput) {
  const audit = auditProvenanceContract(input);
  return {
    audit,
    unresolved: audit.unresolvedTransferRows.map((r) => `${r.form}:${r.line}:${r.label}`),
    falseZero: audit.falseZeroStateWithholding.map((l) => `${l.form}:${l.line}`),
    misrouted: audit.misroutedFederalTraces.map((l) => `${l.form}:${l.line}`),
  };
}
