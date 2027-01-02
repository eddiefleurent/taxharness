import { evalCarryoverLedgerRow } from "./bun_sync_carryover_ledger.js";
import { evalCarryoverLedgerEntriesRow } from "./bun_sync_carryover_ledger_entries.js";
import { evalCarryoverPassThroughRow } from "./bun_sync_carryover_pass_through.js";
import { evalCarryoverVintageMergeRow } from "./bun_sync_carryover_vintage_merge.js";
import { evalForm1040BalanceRow } from "./bun_sync_form_1040_balance.js";
import { evalForm8962MergeRow } from "./bun_sync_form_8962_merge.js";
import { evalHoldingPeriodRow } from "./bun_sync_holding_period.js";
import { evalHouseholdCreditsRow } from "./bun_sync_household_credits.js";
import { evalW2LocalWithholdingRow } from "./bun_sync_w2_local_withholding.js";

export function runGraduatedAB(extraForms) {
  return {
    w2LocalWithholding: (extraForms.w2LocalWithholding ?? []).map(evalW2LocalWithholdingRow),
    form1040Balance: (extraForms.form1040Balance ?? []).map(evalForm1040BalanceRow),
    form8962Merge: (extraForms.form8962Merge ?? []).map(evalForm8962MergeRow),
    householdCredits: (extraForms.householdCredits ?? []).map(evalHouseholdCreditsRow),
    holdingPeriod: (extraForms.holdingPeriod ?? []).map(evalHoldingPeriodRow),
    carryoverPassThrough: (extraForms.carryoverPassThrough ?? []).map(evalCarryoverPassThroughRow),
    carryoverVintageMerge: (extraForms.carryoverVintageMerge ?? []).map(evalCarryoverVintageMergeRow),
    carryoverLedgerEntries: (extraForms.carryoverLedgerEntries ?? []).map(evalCarryoverLedgerEntriesRow),
    carryoverLedger: (extraForms.carryoverLedger ?? []).map(evalCarryoverLedgerRow),
  };
}
