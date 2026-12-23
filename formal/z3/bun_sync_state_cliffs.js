import { calculateReturn } from "../../src/tax/engine.ts";

const rows = await Bun.stdin.json();
for (const { name, input, expected } of rows) {
  const state = calculateReturn(input).state;
  if (state.code !== input.state) throw new Error(`${name}: expected state ${input.state}, got ${state.code}`);
  for (const [line, value] of Object.entries(expected)) {
    const matches = state.lines.filter((item) => item.line === line);
    if (matches.length !== 1 || matches[0].amountCents !== value) {
      throw new Error(`${name} line ${line}: expected ${value}, got ${matches.map((item) => item.amountCents)}`);
    }
  }
}
console.log(rows.length);
