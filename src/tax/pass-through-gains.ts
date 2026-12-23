import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateForm7203, calculatePartnershipBasis } from "./form-7203.js";
import { limitPassiveRentalLoss, type PassiveLossOutcome } from "./form-8582.js";

interface PassThroughBasisGains {
  shortTermCents: number;
  longTermCents: number;
  ordinaryCents: number;
}

export function passThroughBasisGains(input: Pick<TaxReturnInput, "sCorpBases" | "partnershipBases">): PassThroughBasisGains {
  const sCorps = (input.sCorpBases ?? []).map(calculateForm7203);
  const partnerships = (input.partnershipBases ?? []).map(calculatePartnershipBasis);
  const loans = sCorps.flatMap((r) => r.loans);
  const capital = [
    ...sCorps.map((r) => ({ cents: r.distributionGainCents, term: r.distributionGainTerm })),
    ...partnerships.map((r) => ({ cents: r.section731GainCents, term: r.section731GainTerm })),
    ...loans
      .filter((loan) => loan.repaymentGainCharacter !== "ordinary")
      .map((loan) => ({ cents: loan.line34RepaymentGainCents, term: loan.repaymentGainCharacter === "capital_long" ? "long" : "short" })),
  ];
  return {
    shortTermCents: sumSafeCents(capital.filter((g) => g.term === "short").map((g) => g.cents)),
    longTermCents: sumSafeCents(capital.filter((g) => g.term === "long").map((g) => g.cents)),
    ordinaryCents: sumSafeCents(
      loans.filter((loan) => loan.repaymentGainCharacter === "ordinary").map((loan) => loan.line34RepaymentGainCents),
    ),
  };
}

interface Section1231Netting {
  scheduleDGainCents: number;
  ordinaryCents: number;
  recapturedCents: number;
}

export function section1231Netting(netSection1231Cents: number, priorNonrecapturedLossCents: number): Section1231Netting {
  const gain = Math.max(0, netSection1231Cents);
  const recapturedCents = Math.min(gain, Math.max(0, priorNonrecapturedLossCents));
  return {
    scheduleDGainCents: sumSafeCents([gain, -recapturedCents]),
    ordinaryCents: sumSafeCents([Math.min(0, netSection1231Cents), recapturedCents]),
    recapturedCents,
  };
}

function passiveSection1231GainCents(input: TaxReturnInput, line: LineMath["line"]): number {
  return line(sumSafeCents((input.k1s ?? []).map((k1) => k1.passiveSection1231GainCents ?? 0)));
}

export function limitPassiveLossWithSection1231(...args: Parameters<typeof limitPassiveRentalLoss>): PassiveLossOutcome {
  const outcome = limitPassiveRentalLoss(...args);
  const gain = passiveSection1231GainCents(args[0], args[4].line);
  if (gain === 0) return outcome;
  return {
    ...outcome,
    scheduleEOrdinaryIncomeCents: sumSafeCents([outcome.scheduleEOrdinaryIncomeCents, -gain]),
    scheduleEBusinessNetCents: sumSafeCents([outcome.scheduleEBusinessNetCents, -gain]),
    eicScheduleEInvestmentIncomeCents: Math.max(0, sumSafeCents([outcome.eicScheduleEInvestmentIncomeCents, -gain])),
  };
}
