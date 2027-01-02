import {
  form1040BalanceLines,
  form1040Line1aCents,
  form1040Line38PenaltyCents,
  form1040NetBalanceCents,
} from "../../src/tax/form-1040-balance.ts";

export function evalForm1040BalanceRow(c) {
  if (c.kind === "line1a") {
    return { line1aCents: form1040Line1aCents(c.f) };
  }
  if (c.kind === "penaltyAndNet") {
    return {
      penaltyCents: form1040Line38PenaltyCents(c.f),
      netBalanceCents: form1040NetBalanceCents(c.f),
    };
  }
  if (c.kind === "balanceLines") {
    return c.overrideLetIrs !== undefined
      ? form1040BalanceLines(c.f, c.overrideLetIrs)
      : form1040BalanceLines(c.f);
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalForm1040BalanceRow)));
