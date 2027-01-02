import { isGenericSection125Box14Code, isNyTaxableBox14Code, nyBox14PretaxCents } from "../../src/tax/core/box14-ny.js";

export function evalBox14NyRow({ code, w2 }) {
  return { taxable: isNyTaxableBox14Code(code), generic: isGenericSection125Box14Code(code), pretaxCents: nyBox14PretaxCents(w2) };
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalBox14NyRow)));
