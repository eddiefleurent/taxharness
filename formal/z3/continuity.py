"""Carryover two-year conservation, expiration boundaries, deferred credit mappings and engine replay."""

import json
import subprocess

from common import ROOT
from continuity_credits import prove_deferred_credits


def prove_continuity() -> None:
    prove_deferred_credits()
    source = """
    import {rollForward} from "./src/tax/carryover-ledger.ts";
    import {calculateReturn} from "./src/tax/engine.ts";
    import {TaxReturnInputSchema as schema} from "./src/tax/core/schemas.ts";
    let draft=schema.parse({taxYear:2024,state:"none",priorShortTermLossCarryforwardCents:12345,
        foreignPassiveIncomeCents:0,foreignTaxCreditVintages:[{basket:"passive",taxYear:2015,amountCents:321},
            {basket:"foreign_branch",taxYear:2015,amountCents:654}],
        carryoverLedger:{version:1,sourceYear:2023,provenance:"calculated",warnings:[],expectedDocuments:[],
        entries:[{kind:"charityCash",amountCents:456,originYear:2020,provenance:"calculated"}]}});
    const checks=[];
    for(let i=0;i<2;i++){
        draft=schema.parse(rollForward(calculateReturn(draft),draft));
        checks.push([draft.priorShortTermLossCarryforwardCents,
          draft.carryoverLedger.entries.find(r=>r.kind==="charityCash")?.amountCents??0,
          draft.foreignTaxCreditVintages?.find(v=>v.basket==="passive")?.amountCents??0,
          draft.carryoverLedger.entries.find(r=>r.kind==="ftcForeignBranch")?.amountCents??0,
          draft.foreignTaxCreditVintages?.find(v=>v.basket==="foreign_branch")?.amountCents??0]);
        draft.foreignPassiveIncomeCents=0;
    }
    console.log(JSON.stringify(checks));
    """
    output = subprocess.check_output(["bun", "-e", source], cwd=ROOT, text=True)
    if json.loads(output) != [[12345, 456, 321, 654, 654], [12345, 0, 0, 0, 0]]:
        raise ValueError("Carryover Bun replay did not conserve balances at the expiry boundary")
