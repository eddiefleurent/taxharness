import type { CapitalLot, Form1099Div, Form1099Int, RoundingMode, TaxReturnInputDraft, TaxYear, W2 } from "../../src/tax/core/schemas.js";
import { mulRateHalfUp, roundToWholeDollarsCents } from "../../src/tax/engine.js";

export function expectedReportedSide(lot: CapitalLot): boolean {
  return lot.reportedOn1099B === true || lot.reportedOn1099B === undefined;
}

export function oracle1099DAAssetKey(lot: CapitalLot): string {
  const symbol = lot.symbol?.trim();
  if (symbol) return symbol.toUpperCase();
  const cusip = lot.cusip?.trim();
  if (cusip) return cusip.toUpperCase();
  return lot.description.trim().toUpperCase();
}

export function oracleDayNumber(date: string | undefined): number | undefined {
  if (!date) return undefined;
  const trimmed = date.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) return Math.floor(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) / 86_400_000);
  const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  if (us) return Math.floor(Date.UTC(Number(us[3]), Number(us[1]) - 1, Number(us[2])) / 86_400_000);
  return undefined;
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SeededRng {
  private readonly rand: () => number;

  constructor(public readonly seed: number) {
    this.rand = mulberry32(seed);
  }

  next(): number {
    return this.rand();
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(probability = 0.5): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }

  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = out[i]!;
      out[i] = out[j]!;
      out[j] = tmp;
    }
    return out;
  }

  digits(length: number): string {
    let s = "";
    for (let i = 0; i < length; i++) {
      s += String(this.int(0, 9));
    }
    return s;
  }

  cents(minDollars: number, maxDollars: number, allowSubDollar = true): number {
    const dollars = this.int(minDollars, maxDollars);
    if (!allowSubDollar) return dollars * 100;
    const sub = this.pick([0, 1, 49, 50, 51, 99, this.int(0, 99)]);
    return dollars < 0 ? dollars * 100 - sub : dollars * 100 + sub;
  }
}

export function applyRationalTestRate(baseCents: number, rateNum: bigint, rateDen: bigint, wholeDollar: boolean): number {
  if (!wholeDollar) return mulRateHalfUp(baseCents, rateNum, rateDen);
  const prod = BigInt(baseCents) * rateNum;
  const absProd = prod < 0n ? -prod : prod;
  const rounded = ((absProd + 50n * rateDen) / (100n * rateDen)) * 100n;
  return prod < 0n && rounded > 0n ? -Number(rounded) : Number(rounded);
}

export interface Form8995aOracleInput {
  taxYear?: number;
  materialParticipation?: boolean;
  wholeDollar: boolean;
  taxableIncomeBeforeQbiCents: number;
  thresholdCents: number;
  phaseInRangeCents: number;
  currentQbiCents: number;
  w2WagesCents: number;
  ubiaCents: number;
  priorLossCarryforwardCents: number;
  sstb: boolean;
  reitComponentCents: number;
  incomeLimitCents: number;
}

export function form8995aOracle(o: Form8995aOracleInput): { deductionCents: number; carryforwardCents: number } {
  const rate = (base: number, num: bigint, den: bigint): number => applyRationalTestRate(base, num, den, o.wholeDollar);
  const entered = (cents: number): number => (o.wholeDollar ? roundToWholeDollarsCents(cents) : cents);
  const scheduleALine5 = o.taxableIncomeBeforeQbiCents - o.thresholdCents;
  const scheduleALine6 = o.phaseInRangeCents;
  const applicable = (base: number): number => {
    if (!o.sstb || scheduleALine5 <= 0) return base;
    if (scheduleALine5 >= scheduleALine6) return 0;
    return rate(base, BigInt(scheduleALine6 - scheduleALine5), BigInt(scheduleALine6));
  };
  const scheduleALine8 = applicable(entered(o.currentQbiCents));
  const scheduleALine9 = applicable(entered(o.w2WagesCents));
  const scheduleALine10 = applicable(entered(o.ubiaCents));
  const scheduleCLine3 = scheduleALine8 - entered(o.priorLossCarryforwardCents);
  const partIILine2 = Math.max(0, scheduleCLine3);
  const partIILine3 = rate(partIILine2, 20n, 100n);
  const partIILine5 = rate(scheduleALine9, 50n, 100n);
  const partIILine6 = rate(scheduleALine9, 25n, 100n);
  const partIILine8 = rate(scheduleALine10, 25n, 1000n);
  const partIILine9 = partIILine6 + partIILine8;
  const partIILine10 = Math.max(partIILine5, partIILine9);
  const partIILine11 = Math.min(partIILine3, partIILine10);
  const partIIILine22 = scheduleALine5;
  const partIIILine19 = partIILine3 - partIILine10;
  const partIIIApplies = partIIILine22 > 0 && partIIILine22 < o.phaseInRangeCents && partIIILine19 > 0;
  const partIIILine25 = partIIIApplies ? rate(partIIILine19, BigInt(partIIILine22), BigInt(o.phaseInRangeCents)) : 0;
  const partIILine12 = partIIIApplies ? partIILine3 - partIIILine25 : 0;
  const partIILine13 = partIIILine22 <= 0 ? partIILine3 : Math.max(partIILine11, partIILine12);
  const regularDeductionCents = Math.max(0, Math.min(partIILine13 + o.reitComponentCents, o.incomeLimitCents));
  const minimumDeductionCents = (o.taxYear ?? 0) >= 2026 && o.materialParticipation !== false && scheduleCLine3 >= 100_000 ? 40_000 : 0;
  return { deductionCents: Math.max(regularDeductionCents, minimumDeductionCents), carryforwardCents: Math.max(0, -scheduleCLine3) };
}

export interface PropertyOptions<T> {
  name: string;
  runs: number;
  baseSeed: number;
  generate: (rng: SeededRng) => T;
  check: (input: T) => void;
  shrink?: (input: T) => T[];
}

export interface AsyncPropertyOptions<T> {
  name: string;
  runs: number;
  baseSeed: number;
  generate: (rng: SeededRng) => T;
  check: (input: T) => Promise<void>;
  shrink?: (input: T) => T[];
}

export function runProperty<T>(opts: PropertyOptions<T>): void {
  for (let trial = 0; trial < opts.runs; trial++) {
    const seed = (opts.baseSeed + trial) >>> 0;
    const input = opts.generate(new SeededRng(seed));
    try {
      opts.check(input);
    } catch (err) {
      let minimal = input;
      let finalErr = err instanceof Error ? err : new Error(String(err));
      if (opts.shrink) {
        let improved = true;
        let steps = 0;
        while (improved && steps < 200) {
          improved = false;
          for (const candidate of opts.shrink(minimal)) {
            steps++;
            try {
              opts.check(candidate);
            } catch (candidateErr) {
              minimal = candidate;
              finalErr = candidateErr instanceof Error ? candidateErr : new Error(String(candidateErr));
              improved = true;
              break;
            }
          }
        }
      }
      throw new Error(
        `Property "${opts.name}" failed at trial ${trial} (seed=${seed}): ${finalErr.message}\nMinimized counterexample:\n${JSON.stringify(minimal, null, 2)}`,
      );
    }
  }
}

export async function runAsyncProperty<T>(opts: AsyncPropertyOptions<T>): Promise<void> {
  for (let trial = 0; trial < opts.runs; trial++) {
    const seed = (opts.baseSeed + trial) >>> 0;
    const input = opts.generate(new SeededRng(seed));
    try {
      await opts.check(input);
    } catch (err) {
      let minimal = input;
      let finalErr = err instanceof Error ? err : new Error(String(err));
      if (opts.shrink) {
        let improved = true;
        let steps = 0;
        while (improved && steps < 200) {
          improved = false;
          for (const candidate of opts.shrink(minimal)) {
            steps++;
            try {
              await opts.check(candidate);
            } catch (candidateErr) {
              minimal = candidate;
              finalErr = candidateErr instanceof Error ? candidateErr : new Error(String(candidateErr));
              improved = true;
              break;
            }
          }
        }
      }
      throw new Error(
        `Property "${opts.name}" failed at trial ${trial} (seed=${seed}): ${finalErr.message}\nMinimized counterexample:\n${JSON.stringify(minimal, null, 2)}`,
      );
    }
  }
}

export const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

export const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

export function makeW2(rng: SeededRng, idx: number, ownerOverride?: "primary" | "spouse"): W2 {
  const wages = rng.cents(0, 220_000);
  const withheld = rng.int(0, wages);
  const ssWages = rng.cents(0, 220_000);
  const medWages = rng.bool(0.7) ? wages : rng.cents(0, 250_000);
  return {
    id: `w2-${idx}-${rng.digits(4)}`,
    owner: ownerOverride ?? rng.pick(["primary", "spouse"]),
    employer: `Employer ${rng.digits(4)} LLC`,
    box1WagesCents: wages,
    box2FedWithheldCents: withheld,
    box3SsWagesCents: ssWages,
    box7SocialSecurityTipsCents: 0,
    socialSecurityTaxWithheldCents: 0,
    box5MedicareWagesCents: medWages,
    box6MedicareWithheldCents: Math.round(medWages * 0.0145),
    state: rng.bool(0.85) ? "NC" : "VA",
    box16StateWagesCents: wages,
    box17StateWithheldCents: rng.int(0, Math.round(wages * 0.06)),
  };
}

export function make1099Int(rng: SeededRng, idx: number): Form1099Int {
  const interest = rng.cents(0, 25_000);
  const treasury = rng.cents(0, 25_000);
  return {
    id: `int-${idx}-${rng.digits(4)}`,
    payer: `Bank ${rng.digits(3)}`,
    box1InterestCents: interest,
    box3UsTreasuryInterestCents: treasury,
    box4FedWithheldCents: rng.bool(0.2) ? rng.int(0, Math.round((interest + treasury) * 0.24)) : 0,
    box8TaxExemptInterestCents: rng.cents(0, 5_000),
  };
}

export function make1099Div(rng: SeededRng, idx: number): Form1099Div {
  const ordinary = rng.cents(0, 30_000);
  const qualified = rng.int(0, ordinary);
  const section199a = rng.int(0, ordinary);
  const treasury = rng.int(0, ordinary);
  return {
    id: `div-${idx}-${rng.digits(4)}`,
    payer: `Broker ${rng.digits(3)}`,
    box1aOrdinaryDividendsCents: ordinary,
    box1bQualifiedDividendsCents: qualified,
    box2aCapitalGainDistCents: rng.cents(0, 5_000),
    box4FedWithheldCents: rng.bool(0.2) ? rng.int(0, Math.round(ordinary * 0.24)) : 0,
    section199aDividendsCents: section199a,
    box7ForeignTaxPaidCents: rng.cents(0, 600),
    usTreasuryDividendCents: treasury,
    exemptInterestDividendsCents: rng.bool(0.2) ? rng.cents(0, 3_000) : 0,
    box13SpecifiedPrivateActivityBondInterestCents: 0,
  };
}

export function makeCapitalLot(rng: SeededRng, idx: number): CapitalLot {
  const proceeds = rng.cents(0, 40_000);
  const basis = rng.cents(0, 40_000);
  const rawLoss = Math.max(0, basis - proceeds);
  const washSale = rawLoss > 0 && rng.bool(0.35) ? rng.int(0, rawLoss) : 0;
  return {
    id: `lot-${idx}-${rng.digits(4)}`,
    source: rng.pick(["1099-b", "crypto"]),
    broker: rng.pick(["Fidelity", "Schwab", "Coinbase", "Kraken"]),
    description: `${rng.pick(["VTI", "AAPL", "BTC", "ETH", "SPY"])}-${rng.digits(3)}`,
    term: rng.pick(["short", "long"]),
    covered: rng.bool(),
    dateAcquired: "2023-02-14",
    dateSold: "2025-07-21",
    proceedsCents: proceeds,
    costBasisCents: basis,
    washSaleDisallowedCents: washSale,
  };
}

export function makeRandomReturn(rng: SeededRng): TaxReturnInputDraft {
  const w2Count = rng.int(0, 3);
  const intCount = rng.int(0, 3);
  const divCount = rng.int(0, 3);
  const lotCount = rng.int(0, 5);
  return {
    taxYear: rng.pick(TAX_YEARS),
    filingStatus: "mfj",
    roundingMode: rng.pick(ROUNDING_MODES),
    state: "NC",
    w2s: Array.from({ length: w2Count }, (_, i) => makeW2(rng, i)),
    form1099Ints: Array.from({ length: intCount }, (_, i) => make1099Int(rng, i)),
    form1099Divs: Array.from({ length: divCount }, (_, i) => make1099Div(rng, i)),
    capitalLots: Array.from({ length: lotCount }, (_, i) => makeCapitalLot(rng, i)),
    priorShortTermLossCarryforwardCents: rng.bool(0.4) ? rng.cents(0, 20_000) : 0,
    priorLongTermLossCarryforwardCents: rng.bool(0.4) ? rng.cents(0, 20_000) : 0,
    scheduleCNetProfitCents: rng.bool(0.6) ? rng.cents(-40_000, 120_000) : 0,
    scheduleCOwner: rng.pick(["primary", "spouse"]),
    priorQbiLossCarryforwardCents: rng.bool(0.4) ? rng.cents(0, 30_000) : 0,
    scheduleEOrdinaryIncomeCents: rng.bool(0.3) ? rng.cents(-15_000, 30_000) : 0,
    form4797Section1231GainCents: rng.bool(0.25) ? rng.cents(-10_000, 15_000) : 0,
    k1ShortTermCapitalGainCents: rng.bool(0.25) ? rng.cents(-10_000, 15_000) : 0,
    k1LongTermCapitalGainCents: rng.bool(0.25) ? rng.cents(-10_000, 15_000) : 0,
    adjustmentsToIncomeCents: rng.bool(0.3) ? rng.cents(0, 15_000) : 0,
    itemizedDeductionsCents: rng.bool(0.3) ? rng.cents(0, 45_000) : 0,
    fedEstimatedPaymentsCents: rng.bool(0.3) ? rng.cents(0, 20_000) : 0,
    ncEstimatedPaymentsCents: rng.bool(0.3) ? rng.cents(0, 8_000) : 0,
  };
}

export function formatUsd(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const body = `$${dollars}.${String(abs % 100).padStart(2, "0")}`;
  return cents < 0 ? `(${body})` : body;
}

export function dollarText(cents: number, grouped: boolean): string {
  const digits = String(Math.abs(cents)).padStart(3, "0");
  const whole = digits.slice(0, -2);
  const dollars = grouped ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : whole;
  return `${dollars}.${digits.slice(-2)}`;
}
