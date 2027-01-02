import {
  canonicalFederalLineKey,
  form1040CrossCheckAliases,
  form1040LineAliasesFor,
  form1040LineLabels,
  form8962ExcessAptcRepaymentLine,
  resolveForm1040LineAlias,
  schedule2AdditionalMedicareCents,
  schedule2LineLabels,
} from "../../src/tax/core/form-1040-lines.js";

export function evalForm1040LinesRow({ kind, year, form, line, federal }) {
  if (kind === "canonical") return { key: canonicalFederalLineKey(year, form, line) };
  if (kind === "medicare") return schedule2AdditionalMedicareCents(federal);
  return {
    labels: form1040LineLabels(year),
    schedule: schedule2LineLabels(year),
    repayment: form8962ExcessAptcRepaymentLine(year),
    resolved: resolveForm1040LineAlias(year, line) ?? null,
    aliases: form1040LineAliasesFor(year, line),
    crossCheck: form1040CrossCheckAliases(year, line),
  };
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalForm1040LinesRow)));
