import type { CarryRow } from "./core/index.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "./core/schemas.js";
import type { BasisLossRow } from "./form-7203.js";
import type { TaxCalculationResult } from "./results.js";

function lossSeed(rows: readonly BasisLossRow[]) {
  return Object.fromEntries(
    rows
      .filter((row) => row.carryoverOutCents > 0)
      .map((row) => [row.category, { currentCents: 0, carryoverCents: row.carryoverOutCents }]),
  );
}

function pushRows(entries: CarryRow[], source: string, rows: readonly BasisLossRow[]) {
  for (const row of rows)
    if (row.carryoverOutCents > 0)
      entries.push({ kind: "basis", amountCents: row.carryoverOutCents, source, lossCategory: row.category, provenance: "calculated" });
}

export function transferPassThroughBasis(
  input: TaxReturnInput,
  f: TaxCalculationResult["federal"],
  seed: TaxReturnInputDraft,
  entries: CarryRow[],
  warnings: Set<string>,
) {
  const sCorps = f.form7203s ?? [];
  if (input.sCorpBases?.length && sCorps.length)
    seed.sCorpBases = input.sCorpBases.flatMap((entity, i) => {
      const r = sCorps[i];
      if (!r) return [];
      pushRows(entries, `scorp:${entity.id}`, r.losses);
      return [
        {
          id: entity.id,
          entityName: entity.entityName,
          ...(entity.k1Id && { k1Id: entity.k1Id }),
          beginningStockBasisCents: r.line15EndingStockBasisCents,
          stockHeldOverOneYear: true,
          nondeductibleCarryoverCents: r.nondeductibleCarryoverOutCents,
          losses: lossSeed(r.losses),
          electLossesBeforeNondeductible: entity.electLossesBeforeNondeductible,
          loans: r.loans
            .filter((loan) => loan.kind !== "guarantee" && loan.line20EndingBalanceCents > 0)
            .map((loan) => ({
              id: loan.id,
              kind: loan.kind,
              beginningBalanceCents: loan.line20EndingBalanceCents,
              beginningDebtBasisCents: Math.min(loan.line31EndingDebtBasisCents, loan.line20EndingBalanceCents),
              heldOverOneYear: true,
            })),
        },
      ];
    });
  const partnerships = f.partnershipBases ?? [];
  if (input.partnershipBases?.length && partnerships.length)
    seed.partnershipBases = input.partnershipBases.flatMap((entity, i) => {
      const r = partnerships[i];
      if (!r) return [];
      pushRows(entries, `partnership:${entity.id}`, r.losses);
      return [
        {
          id: entity.id,
          entityName: entity.entityName,
          ...(entity.k1Id && { k1Id: entity.k1Id }),
          beginningBasisCents: r.endingBasisCents,
          losses: lossSeed(r.losses),
          interestHeldOverOneYear: true,
        },
      ];
    });
  const atRisk = f.form6198s ?? [];
  if (input.atRiskActivities?.length && atRisk.length)
    seed.atRiskActivities = input.atRiskActivities.flatMap((activity, i) => {
      const r = atRisk[i];
      if (!r) return [];
      const tiers = [
        ["netCapital", r.carryoverOutByTier.capitalCents],
        ["netSection1231", r.carryoverOutByTier.section1231Cents],
        ["ordinaryBusiness", r.carryoverOutByTier.ordinaryCents],
        ["section59e", r.carryoverOutByTier.taxPreferenceCents],
      ] as const;
      for (const [lossCategory, amountCents] of tiers)
        if (amountCents > 0)
          entries.push({ kind: "at_risk", amountCents, source: `atrisk:${activity.id}`, lossCategory, provenance: "calculated" });
      return [
        {
          id: activity.id,
          activityName: activity.activityName,
          ...(activity.k1Id && { k1Id: activity.k1Id }),
          priorYearNondeductibleCents: r.carryoverOutCents,
          ...(r.carryoverOutCents > 0 && { priorYearCarryovers: r.carryoverOutByTier }),
          beginningAtRiskCents: r.nextBeginningAtRiskCents,
          priorLossesAllowedCents: r.lossesAllowedToDateCents,
          priorRecaptureCents: r.recaptureToDateCents,
        },
      ];
    });
  if (entries.some((row) => row.kind === "at_risk"))
    warnings.add(
      "At-risk disallowed losses and IRC 465(e) recapture carry forward by activity (Form 6198). Confirm next year's amount at risk.",
    );
  if (entries.some((row) => row.kind === "basis"))
    warnings.add("Basis-suspended K-1 losses carry forward by entity and category (IRC 1366(d)(2), 704(d)). Confirm next year's basis.");
}
