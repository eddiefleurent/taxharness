import { dayNumber, inferHoldingPeriod, parseDate, parseHoldingPeriod } from "../../src/tax/holding-period.ts";

export function evalHoldingPeriodRow(c) {
  if (c.kind === "parseDate") {
    return { date: parseDate(c.value) ?? null };
  }
  if (c.kind === "dayNumber") {
    return { dayNumber: dayNumber(c.value ?? undefined) ?? null };
  }
  if (c.kind === "infer") {
    return { period: inferHoldingPeriod(c.acquired, c.sold) ?? null };
  }
  if (c.kind === "parsePeriod") {
    return { period: parseHoldingPeriod(c.value) ?? null };
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalHoldingPeriodRow)));
