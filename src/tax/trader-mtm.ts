import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { CapitalLot, TraderMtmInput } from "./core/schemas.js";

export interface TraderMtmEntryResult {
  id?: string;
  description: string;
  dateAcquired?: string;
  dateSold?: string;
  proceedsCents: number;
  costBasisCents: number;
  ordinaryGainLossCents: number;
}

export interface TraderMtmResult {
  hasSection475Election: boolean;
  electionDate?: string;
  entries: TraderMtmEntryResult[];
  totalProceedsCents: number;
  totalCostBasisCents: number;
  netOrdinaryGainLossCents: number;
  form4797Part2Line10Cents: number;
  excludedFromWashSalesCount: number;
}

export interface TraderMtmEvaluation {
  nonMtmLots: CapitalLot[];
  result?: TraderMtmResult;
  warnings: EngineWarning[];
}

export function evaluateTraderMtm(lots: readonly CapitalLot[], traderMtm: TraderMtmInput | undefined, math: LineMath): TraderMtmEvaluation {
  const mtmLots = lots.filter((lot) => lot.isMarkToMarket === true);
  const nonMtmLots = lots.filter((lot) => lot.isMarkToMarket !== true);
  const explicitAdjustments = traderMtm?.adjustments ?? [];
  const hasElection = traderMtm?.hasSection475Election === true || mtmLots.length > 0;

  if (!hasElection) {
    const unconfirmed: EngineWarning = {
      code: "SECTION_475F_ELECTION_NOT_CONFIRMED",
      message: `Left out ${explicitAdjustments.length} section 475(f) mark-to-market ${explicitAdjustments.length === 1 ? "entry" : "entries"} because no section 475(f) election is marked. Without the election, trades are capital gains and losses: mark the election if it was made on time, or enter the trades as capital lots.`,
    };
    return { nonMtmLots: [...lots], result: undefined, warnings: explicitAdjustments.length > 0 ? [unconfirmed] : [] };
  }

  const entries: TraderMtmEntryResult[] = [
    ...mtmLots.map((lot) => {
      const proceedsCents = math.line(lot.proceedsCents);
      const costBasisCents = math.line(lot.costBasisCents);
      return {
        id: lot.id,
        description: lot.description,
        ...(lot.dateAcquired && { dateAcquired: lot.dateAcquired }),
        ...(lot.dateSold && { dateSold: lot.dateSold }),
        proceedsCents,
        costBasisCents,
        ordinaryGainLossCents: sumSafeCents([proceedsCents, -costBasisCents]),
      };
    }),
    ...explicitAdjustments.map((adj) => {
      const proceedsCents = math.line(adj.proceedsCents);
      const costBasisCents = math.line(adj.costBasisCents);
      return {
        ...(adj.id && { id: adj.id }),
        description: adj.description,
        ...(adj.dateAcquired && { dateAcquired: adj.dateAcquired }),
        ...(adj.dateSold && { dateSold: adj.dateSold }),
        proceedsCents,
        costBasisCents,
        ordinaryGainLossCents: sumSafeCents([proceedsCents, -costBasisCents]),
      };
    }),
  ];

  const totalProceedsCents = sumSafeCents(entries.map((e) => e.proceedsCents));
  const totalCostBasisCents = sumSafeCents(entries.map((e) => e.costBasisCents));
  const netOrdinaryGainLossCents = sumSafeCents(entries.map((e) => e.ordinaryGainLossCents));

  const warnings: EngineWarning[] = [
    {
      code: "SECTION_475F_TRADER_MTM_ELECTION",
      message: `IRC 475(f) mark-to-market trading net ordinary gain/loss (${formatUsd(netOrdinaryGainLossCents)}) is reported on Form 4797, Part II and Schedule 1, line 4 (exempt from wash-sale rules and self-employment tax). Confirm a timely section 475(f) election statement and Form 3115 (if changing method) were filed.`,
    },
    {
      code: "SECTION_475F_TRADER_QBI_SSTB",
      message:
        "Securities trading is a specified service trade or business under IRC 199A(d)(2). Section 475(f) ordinary gain/loss and trader expenses are qualified business income subject to the SSTB phase-out; enter the trading activity as a QBI trade marked SSTB to compute its deduction.",
    },
  ];

  return {
    nonMtmLots,
    result: {
      hasSection475Election: true,
      ...(traderMtm?.electionDate && { electionDate: traderMtm.electionDate }),
      entries,
      totalProceedsCents,
      totalCostBasisCents,
      netOrdinaryGainLossCents,
      form4797Part2Line10Cents: netOrdinaryGainLossCents,
      excludedFromWashSalesCount: mtmLots.length,
    },
    warnings,
  };
}
