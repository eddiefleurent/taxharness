import {
  hasPositiveW2Box12Code,
  includesSpouseWagesFromStatusContext,
  isCombatPayElectionEnabled,
  SECTION_402G_BOX12_CODES,
  SECTION_501C18D_BOX12_CODE,
  sumW2Box12CodeByOwner,
} from "../../src/tax/core/w2-box12-evidence.js";

export function evalW2Box12EvidenceRow({ code, owner, status, survivor, w2s, election }) {
  return {
    deferralCodes: SECTION_402G_BOX12_CODES,
    section501c18dCode: SECTION_501C18D_BOX12_CODE,
    election: isCombatPayElectionEnabled(election),
    includesSpouse: includesSpouseWagesFromStatusContext(status, survivor),
    totalCents: sumW2Box12CodeByOwner(w2s ?? [], owner, code),
    positive: hasPositiveW2Box12Code(w2s, status, code, survivor),
  };
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalW2Box12EvidenceRow)));
