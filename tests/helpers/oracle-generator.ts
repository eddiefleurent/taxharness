import type {
  CapitalLot,
  FilingStatus,
  Form1099Div,
  Form1099Int,
  RoundingMode,
  StateCode,
  TaxReturnInputDraft,
  TaxYear,
  W2,
} from "../../src/tax/core/schemas.js";
import type { SeededRng } from "./property-harness.js";

export const ORACLE_FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
export const ORACLE_TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
export const ORACLE_STATE_POOL: readonly StateCode[] = [
  "none",
  "NC",
  "CA",
  "NY",
  "NJ",
  "VA",
  "MD",
  "OR",
  "CT",
  "IL",
  "GA",
  "MI",
  "PA",
  "CO",
  "TX",
  "FL",
  "WA",
  "AK",
  "DC",
];

export interface OracleGenerateOptions {
  roundingMode?: RoundingMode;
  taxYear?: TaxYear;
  filingStatus?: FilingStatus;
  state?: StateCode;
  maxDependents?: number;
}

const medicareWithheldFor = (medicareWagesCents: number): number => Math.floor((medicareWagesCents * 145 + 5000) / 10000);

function oracleW2(rng: SeededRng, index: number, owner: "primary" | "spouse"): W2 {
  const box1 = rng.cents(0, 220000);
  const box5 = box1 + (rng.bool(0.5) ? 0 : rng.int(0, 25_000));
  const extraWithheld = rng.bool(0.3) ? rng.int(0, 1000) : 0;
  return {
    id: `w2-${index}-${rng.digits(4)}`,
    owner,
    employer: `Employer ${rng.digits(4)} LLC`,
    box1WagesCents: box1,
    box2FedWithheldCents: rng.int(0, box1),
    box3SsWagesCents: Math.min(box1, 17_610_000),
    box7SocialSecurityTipsCents: 0,
    socialSecurityTaxWithheldCents: 0,
    box5MedicareWagesCents: box5,
    box6MedicareWithheldCents: medicareWithheldFor(box5) + extraWithheld,
    state: rng.pick(["NC", "VA", "CA", ""]),
    box16StateWagesCents: box1,
    box17StateWithheldCents: rng.int(0, Math.floor(box1 * 0.06)),
  };
}

function oracleInt(rng: SeededRng, index: number): Form1099Int {
  const interest = rng.cents(0, 25000);
  return {
    id: `int-${index}-${rng.digits(4)}`,
    payer: `Bank ${rng.digits(3)}`,
    box1InterestCents: interest,
    box2EarlyWithdrawalPenaltyCents: rng.bool(0.15) ? rng.cents(0, 2000) : undefined,
    box3UsTreasuryInterestCents: rng.cents(0, 15000),
    box4FedWithheldCents: rng.bool(0.2) ? rng.int(0, Math.round(interest * 0.24)) : 0,
    box8TaxExemptInterestCents: rng.cents(0, 5000),
  };
}

function oracleDiv(rng: SeededRng, index: number, foreignTaxCents: number): Form1099Div {
  const ordinary = rng.cents(0, 30000);
  return {
    id: `div-${index}-${rng.digits(4)}`,
    payer: `Broker ${rng.digits(3)}`,
    box1aOrdinaryDividendsCents: ordinary,
    box1bQualifiedDividendsCents: rng.int(0, ordinary),
    box2aCapitalGainDistCents: rng.bool(0.3) ? rng.cents(0, 5000) : 0,
    box4FedWithheldCents: rng.bool(0.2) ? rng.int(0, Math.round(ordinary * 0.24)) : 0,
    section199aDividendsCents: rng.int(0, ordinary),
    box7ForeignTaxPaidCents: foreignTaxCents,
    exemptInterestDividendsCents: rng.bool(0.2) ? rng.cents(0, 3000) : 0,
    box13SpecifiedPrivateActivityBondInterestCents: 0,
    usTreasuryDividendCents: rng.int(0, ordinary),
  };
}

function oracleLot(rng: SeededRng, index: number): CapitalLot {
  const proceeds = rng.cents(0, 40000);
  const basis = rng.cents(0, 40000);
  const loss = Math.max(0, basis - proceeds);
  return {
    id: `lot-${index}-${rng.digits(4)}`,
    source: rng.pick(["1099-b", "crypto"] as const),
    broker: rng.pick(["Fidelity", "Schwab", "Coinbase", "Kraken"]),
    description: `${rng.pick(["VTI", "AAPL", "BTC", "ETH", "SPY"])}-${rng.digits(3)}`,
    term: rng.pick(["short", "long"] as const),
    covered: rng.bool(),
    dateAcquired: "2023-02-14",
    dateSold: "2025-07-21",
    proceedsCents: proceeds,
    costBasisCents: basis,
    washSaleDisallowedCents: loss > 0 && rng.bool(0.35) ? rng.int(0, loss) : 0,
  };
}

export function generateOracleReturn(rng: SeededRng, options: OracleGenerateOptions = {}): TaxReturnInputDraft {
  const filingStatus = options.filingStatus ?? rng.pick(ORACLE_FILING_STATUSES);
  const joint = filingStatus === "mfj";
  const foreignCapCents = joint ? 60000 : 30000;
  const w2Count = rng.int(0, 3);
  const dependentCount = rng.int(0, options.maxDependents ?? 4);
  const dependents = Array.from({ length: dependentCount }, () => ({
    qualifyingChildUnder17: rng.bool(0.6),
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
  const divCount = rng.int(0, 3);
  const foreignBudget = rng.bool(0.3) ? rng.int(0, foreignCapCents) : 0;
  return {
    taxYear: options.taxYear ?? rng.pick(ORACLE_TAX_YEARS),
    filingStatus,
    roundingMode: options.roundingMode ?? "cents",
    state: options.state ?? rng.pick(ORACLE_STATE_POOL),
    w2s: Array.from({ length: w2Count }, (_, i) =>
      oracleW2(rng, i, joint ? rng.pick(["primary", "spouse"] as const) : rng.bool(0.05) ? "spouse" : "primary"),
    ),
    form1099Ints: Array.from({ length: rng.int(0, 3) }, (_, i) => oracleInt(rng, i)),
    form1099Divs: Array.from({ length: divCount }, (_, i) => oracleDiv(rng, i, i === 0 ? foreignBudget : 0)),
    capitalLots: Array.from({ length: rng.int(0, 5) }, (_, i) => oracleLot(rng, i)),
    priorShortTermLossCarryforwardCents: rng.bool(0.4) ? rng.cents(0, 20000) : 0,
    priorLongTermLossCarryforwardCents: rng.bool(0.4) ? rng.cents(0, 20000) : 0,
    scheduleCNetProfitCents: rng.bool(0.5) ? rng.cents(-40000, 120000) : 0,
    scheduleCOwner: joint ? rng.pick(["primary", "spouse"] as const) : "primary",
    priorQbiLossCarryforwardCents: rng.bool(0.2) ? rng.cents(0, 20000) : 0,
    qbiW2WagesCents: rng.bool(0.5) ? rng.cents(0, 300000) : 0,
    qbiUbiaCents: rng.bool(0.3) ? rng.cents(0, 500000) : 0,
    qbiIsSstb: rng.bool(0.3),
    scheduleEOrdinaryIncomeCents: rng.bool(0.3) ? rng.cents(-15000, 30000) : 0,
    form4797Section1231GainCents: rng.bool(0.2) ? rng.cents(-10000, 15000) : 0,
    k1ShortTermCapitalGainCents: rng.bool(0.25) ? rng.cents(-10000, 15000) : 0,
    k1LongTermCapitalGainCents: rng.bool(0.25) ? rng.cents(-10000, 15000) : 0,
    adjustmentsToIncomeCents: rng.bool(0.3) ? rng.cents(0, 15000) : 0,
    itemizedDeductionsCents: rng.bool(0.3) ? rng.cents(0, 45000) : 0,
    fedEstimatedPaymentsCents: rng.bool(0.3) ? rng.cents(0, 20000) : 0,
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: joint ? "work_ssn" : undefined, specialSituations: false, dependents },
  };
}

export function shrinkOracleReturn(draft: TaxReturnInputDraft): TaxReturnInputDraft[] {
  const candidates: TaxReturnInputDraft[] = [];
  const lists = ["w2s", "form1099Ints", "form1099Divs", "capitalLots"] as const;
  for (const key of lists) {
    const list = draft[key] ?? [];
    list.forEach((_, index) => {
      candidates.push({ ...draft, [key]: list.filter((__, i) => i !== index) });
    });
  }
  const dependents = draft.federalDependentCredits?.dependents ?? [];
  if (dependents.length > 0) {
    candidates.push({ ...draft, federalDependentCredits: { ...draft.federalDependentCredits, dependents: dependents.slice(0, -1) } });
  }
  return candidates;
}
