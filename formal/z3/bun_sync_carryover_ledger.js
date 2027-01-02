import { carryoverTotals, rollForward } from "../../src/tax/carryover-ledger.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";

export function evalCarryoverLedgerRow(c) {
  if (c.kind === "totals") {
    return carryoverTotals(c.entries);
  }
  if (c.kind === "rollForward") {
    const input = TaxReturnInputSchema.parse(c.input);
    try {
      const out = rollForward(c.result, input);
      return {
        error: null,
        taxYear: out.taxYear,
        priorShortTermLossCarryforwardCents: out.priorShortTermLossCarryforwardCents ?? null,
        priorLongTermLossCarryforwardCents: out.priorLongTermLossCarryforwardCents ?? null,
        priorQbiLossCarryforwardCents: out.priorQbiLossCarryforwardCents ?? null,
        priorQbiSstbLossCarryforwardCents: out.priorQbiSstbLossCarryforwardCents ?? null,
        priorYearAmtCreditCents: out.priorYearAmtCreditCents ?? null,
        priorYearNonActivePassiveLossCents: out.priorYearNonActivePassiveLossCents ?? null,
        form2210: out.form2210 ?? null,
        nolCarryforward: out.nolCarryforward ?? null,
        form8606: out.form8606 ?? null,
        spouseForm8606: out.spouseForm8606 ?? null,
        passiveActivities: out.passiveActivities ?? null,
        scheduleEProperties: out.scheduleEProperties ?? null,
        k1s: out.k1s ?? null,
        scheduleK1s: out.scheduleK1s ?? null,
        foreignTaxCreditVintages: out.foreignTaxCreditVintages ?? null,
        form4562: out.form4562
          ? {
              priorYearSection179CarryforwardCents: out.form4562.priorYearSection179CarryforwardCents,
              includeW2WagesInSection179Limit: out.form4562.includeW2WagesInSection179Limit,
              assets: out.form4562.assets.map((a) => ({
                owner: a.owner,
                placedInServiceYear: a.placedInServiceYear,
                method: a.method,
                convention: a.convention,
                priorExpensingCents: a.priorExpensingCents,
                priorDepreciationCents: a.priorDepreciationCents,
                section179ElectedCents: a.section179ElectedCents,
                bonusEligible: a.bonusEligible,
                priorYearSection179CarryforwardCents: a.priorYearSection179CarryforwardCents,
              })),
            }
          : null,
        form6252: out.form6252
          ? {
              isYearOfSale: out.form6252.isYearOfSale,
              priorYearPaymentsReceivedCents: out.form6252.priorYearPaymentsReceivedCents,
              paymentsReceivedCurrentYearCents: out.form6252.paymentsReceivedCurrentYearCents,
            }
          : null,
        provenance: out.carryoverLedger.provenance,
        sourceYear: out.carryoverLedger.sourceYear,
        entries: out.carryoverLedger.entries,
        warnings: out.carryoverLedger.warnings,
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalCarryoverLedgerRow)));
