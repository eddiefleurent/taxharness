import type { SyntheticCase } from "./synthetic-colab-cases-part2.js";
import { SMOKE_CASES_PART2 } from "./synthetic-colab-cases-part2.js";

export type { SyntheticCase } from "./synthetic-colab-cases-part2.js";

const dollars = (amount: number): number => Math.round(amount * 100);

export function buildSmokeCases(): SyntheticCase[] {
  return [
    {
      id: "smoke-single-2024-interest-dividends",
      taxInput: {
        taxYear: 2024,
        filingStatus: "single",
        state: "NC",
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Synthetic Harbor LLC",
            box1WagesCents: dollars(58_400),
            box2FedWithheldCents: dollars(6_200),
            box16StateWagesCents: dollars(58_400),
            box17StateWithheldCents: dollars(2_600),
            box12: [
              { code: "D", amountCents: dollars(1_200) },
              { code: "DD", amountCents: dollars(9_800) },
            ],
          },
        ],
        form1099Ints: [
          { id: "int-1", payer: "Synthetic Credit Union", box1InterestCents: dollars(845), box4FedWithheldCents: dollars(12) },
        ],
        form1099Divs: [
          {
            id: "div-1",
            payer: "Synthetic Index Fund",
            box1aOrdinaryDividendsCents: dollars(3_220),
            box1bQualifiedDividendsCents: dollars(2_100),
            box4FedWithheldCents: dollars(30),
          },
        ],
      },
    },
    {
      id: "smoke-mfj-2025-schedule-c",
      taxInput: {
        taxYear: 2025,
        filingStatus: "mfj",
        state: "VA",
        w2s: [
          {
            id: "w2-a",
            owner: "primary",
            employer: "Synthetic Data Co",
            box1WagesCents: dollars(94_000),
            box2FedWithheldCents: dollars(11_400),
            box16StateWagesCents: dollars(94_000),
            box17StateWithheldCents: dollars(4_100),
            box12: [{ code: "D", amountCents: dollars(3_000) }],
          },
          {
            id: "w2-b",
            owner: "spouse",
            employer: "Synthetic Clinic",
            box1WagesCents: dollars(61_500),
            box2FedWithheldCents: dollars(6_700),
            box16StateWagesCents: dollars(61_500),
            box17StateWithheldCents: dollars(2_400),
          },
        ],
        form1099Necs: [{ id: "nec-1", payer: "Synthetic Studio", owner: "primary", box1NonemployeeCompensationCents: dollars(18_400) }],
        scheduleCNetProfitCents: dollars(26_500),
        qbiTrades: [
          {
            id: "qbi-1",
            name: "Synthetic Studio",
            qbiCents: dollars(24_100),
            w2WagesCents: 0,
            ubiaCents: dollars(4_000),
            isSstb: false,
            materialParticipation: true,
          },
        ],
        studentLoanInterest: { interestPaidCents: dollars(1_850), form1098EReceived: true },
        educatorExpenses: { primaryExpensesCents: dollars(420), spouseExpensesCents: dollars(180) },
        saversCredit: {
          primary: { contributionsCents: dollars(2_000), distributionsCents: 0 },
          spouse: { contributionsCents: dollars(1_500), distributionsCents: 0 },
        },
      },
    },
    {
      id: "smoke-hoh-2025-eic-aotc",
      taxInput: {
        taxYear: 2025,
        filingStatus: "hoh",
        state: "NC",
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Synthetic Bakery",
            box1WagesCents: dollars(24_800),
            box2FedWithheldCents: dollars(900),
            box16StateWagesCents: dollars(24_800),
            box17StateWithheldCents: dollars(800),
          },
        ],
        earnedIncomeCredit: { qualifyingChildrenCount: 2 },
        federalDependentCredits: {
          dependents: [{ qualifyingChildUnder17: true }, { qualifyingChildUnder17: true }],
          primaryTin: "work_ssn",
        },
        form8863: { students: [{ id: "student-1", creditType: "aotc", qualifiedExpensesCents: dollars(4_000) }] },
        ncQualifyingChildCount: 2,
      },
    },
    {
      id: "smoke-mfs-2026-adoption-hsa",
      taxInput: {
        taxYear: 2026,
        filingStatus: "mfs",
        state: "TX",
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Synthetic Logistics",
            box1WagesCents: dollars(88_000),
            box2FedWithheldCents: dollars(13_200),
          },
        ],
        hsa: { coverage: "self", directContributionsCents: dollars(4_150), eligibleMonths: 12 },
        adoptionCredit: {
          carryforwards: [{ originYear: 2023, amountCents: dollars(7_500), fromPriorJointReturn: true }],
          children: [{ id: "child-1", qualifiedExpensesCents: dollars(5_000), priorYearExpensesCents: dollars(9_000) }],
        },
      },
    },
    {
      id: "smoke-single-2026-ira-capital",
      taxInput: {
        taxYear: 2026,
        filingStatus: "single",
        state: "CA",
        form1099Rs: [
          {
            id: "r-1",
            payer: "Synthetic Retirement Trust",
            box1GrossDistributionCents: dollars(32_000),
            box2aTaxableAmountCents: dollars(29_500),
            box7DistributionCode: "7",
            recipientUnderAge59Half: false,
          },
        ],
        form8606: {
          nondeductibleBasisCents: dollars(6_000),
          priorBasisCents: dollars(6_000),
          yearEndTraditionalIraValueCents: dollars(48_000),
          traditionalIraDistributionsCents: dollars(4_000),
          rothConversionCents: dollars(12_000),
        },
        capitalLots: [
          {
            id: "lot-1",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Synthetic Broad ETF",
            term: "long",
            covered: true,
            dateAcquired: "2022-03-01",
            dateSold: "2026-06-15",
            proceedsCents: dollars(18_000),
            costBasisCents: dollars(11_000),
          },
          {
            id: "lot-2",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Synthetic Tech Shares",
            term: "short",
            covered: true,
            dateAcquired: "2026-01-10",
            dateSold: "2026-09-10",
            proceedsCents: dollars(7_400),
            costBasisCents: dollars(8_100),
          },
        ],
      },
    },
    ...SMOKE_CASES_PART2,
  ];
}
