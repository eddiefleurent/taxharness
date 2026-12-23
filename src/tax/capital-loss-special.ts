import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { NonbusinessBadDebtEntry, TaxYear, WorthlessSecurityEntry } from "./core/schemas.js";
import { parseDate } from "./holding-period.js";

export interface WorthlessSecurityResult {
  description: string;
  dateAcquired?: string;
  deemedSaleDate: string;
  term: "short" | "long";
  costBasisCents: number;
  lossCents: number;
}

export interface NonbusinessBadDebtResult {
  debtorName: string;
  description: string;
  dateLoaned?: string;
  basisCents: number;
  shortTermLossCents: number;
}

export interface CapitalLossSpecialResult {
  worthlessSecurities: WorthlessSecurityResult[];
  nonbusinessBadDebts: NonbusinessBadDebtResult[];
  worthlessShortTermLossCents: number;
  worthlessLongTermLossCents: number;
  badDebtShortTermLossCents: number;
  scheduleDShortTermLossCents: number;
  scheduleDLongTermLossCents: number;
}

export interface CapitalLossSpecialEvaluation {
  result: CapitalLossSpecialResult;
  warnings: EngineWarning[];
}

function resolveWorthlessTerm(entry: WorthlessSecurityEntry, taxYear: TaxYear): "short" | "long" {
  if (entry.dateAcquired) {
    const acquired = parseDate(entry.dateAcquired);
    if (acquired) {
      const acqKey = acquired.year * 10_000 + acquired.month * 100 + acquired.day;
      const yearEndMinusOneKey = (taxYear - 1) * 10_000 + 12 * 100 + 31;
      return acqKey < yearEndMinusOneKey ? "long" : "short";
    }
  }
  return entry.term ?? "long";
}

export function calculateCapitalLossSpecial(
  worthlessInput: readonly WorthlessSecurityEntry[] | undefined,
  badDebtInput: readonly NonbusinessBadDebtEntry[] | undefined,
  taxYear: TaxYear,
  math: LineMath,
): CapitalLossSpecialEvaluation | undefined {
  const hasWorthless = (worthlessInput?.length ?? 0) > 0;
  const hasBadDebt = (badDebtInput?.length ?? 0) > 0;
  if (!hasWorthless && !hasBadDebt) return undefined;

  const deemedSaleDate = `${taxYear}-12-31`;
  const worthlessSecurities: WorthlessSecurityResult[] = (worthlessInput ?? [])
    .map((entry) => {
      const costBasisCents = math.line(entry.costBasisCents);
      return {
        description: entry.description.trim(),
        ...(entry.dateAcquired && { dateAcquired: entry.dateAcquired }),
        deemedSaleDate,
        term: resolveWorthlessTerm(entry, taxYear),
        costBasisCents,
        lossCents: costBasisCents,
      };
    })
    .filter((entry) => entry.lossCents > 0);

  const nonbusinessBadDebts: NonbusinessBadDebtResult[] = (badDebtInput ?? [])
    .map((entry) => {
      const basisCents = math.line(entry.basisCents);
      return {
        debtorName: entry.debtorName.trim(),
        description: entry.description?.trim() || `Nonbusiness bad debt - ${entry.debtorName.trim()}`,
        ...(entry.dateLoaned && { dateLoaned: entry.dateLoaned }),
        basisCents,
        shortTermLossCents: basisCents,
      };
    })
    .filter((entry) => entry.shortTermLossCents > 0);

  if (worthlessSecurities.length === 0 && nonbusinessBadDebts.length === 0) return undefined;

  const worthlessShortTermLossCents = sumSafeCents(worthlessSecurities.filter((e) => e.term === "short").map((e) => e.lossCents));
  const worthlessLongTermLossCents = sumSafeCents(worthlessSecurities.filter((e) => e.term === "long").map((e) => e.lossCents));
  const badDebtShortTermLossCents = sumSafeCents(nonbusinessBadDebts.map((e) => e.shortTermLossCents));

  const totalShortTermLossCents = sumSafeCents([worthlessShortTermLossCents, badDebtShortTermLossCents]);
  const totalLongTermLossCents = worthlessLongTermLossCents;

  const warnings: EngineWarning[] = [];
  if (worthlessSecurities.length > 0) {
    const totalWorthless = sumSafeCents([worthlessShortTermLossCents, worthlessLongTermLossCents]);
    warnings.push({
      code: "SECTION_165G_WORTHLESS_SECURITIES",
      message: `IRC 165(g) worthless securities (${formatUsd(totalWorthless)}) are treated as sold on ${deemedSaleDate} for $0 proceeds on Form 8949 and Schedule D. Retain evidence that the securities became totally worthless in ${taxYear}.`,
    });
  }
  if (nonbusinessBadDebts.length > 0) {
    warnings.push({
      code: "SECTION_166D_BAD_DEBT_STATEMENT",
      message: `Attach a nonbusiness bad debt statement (IRC 166(d)) for ${formatUsd(badDebtShortTermLossCents)} detailing the debt description, debtor name/relationship, collection efforts, and why the debt became totally worthless in ${taxYear}.`,
    });
  }

  return {
    result: {
      worthlessSecurities,
      nonbusinessBadDebts,
      worthlessShortTermLossCents,
      worthlessLongTermLossCents,
      badDebtShortTermLossCents,
      scheduleDShortTermLossCents: totalShortTermLossCents === 0 ? 0 : -totalShortTermLossCents,
      scheduleDLongTermLossCents: totalLongTermLossCents === 0 ? 0 : -totalLongTermLossCents,
    },
    warnings,
  };
}
