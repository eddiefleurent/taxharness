import { z } from "zod";
import type { GradedCell } from "./compare.js";

const labels = (min = 0) =>
  z
    .array(z.string().min(1))
    .min(min)
    .refine((items) => new Set(items).size === items.length);
export const Baseline = z
  .record(
    z.string().regex(/^ty25-(us|ca|il|ny|va)-\d{3}$/),
    z
      .object({ scored: labels(1), exact: labels() })
      .strict()
      .refine(({ scored, exact }) => exact.every((label) => scored.includes(label))),
  )
  .refine((rows) => Object.keys(rows).length > 0);
export type LineReport = z.infer<typeof Baseline>;

export function lineReport(cells: readonly GradedCell[]) {
  return {
    scored: cells.map((c) => c.label).sort(),
    exact: cells
      .filter((c) => c.actual === c.corrected)
      .map((c) => c.label)
      .sort(),
  };
}

export function regressions(previous: LineReport, current: LineReport): string[] {
  const failures: string[] = [];
  for (const id of new Set([...Object.keys(previous), ...Object.keys(current)])) {
    const before = previous[id];
    const after = current[id];
    if (!before || !after) {
      failures.push(`${id} household set changed`);
      continue;
    }
    if (before.scored.length !== after.scored.length || before.scored.some((label) => !after.scored.includes(label)))
      failures.push(`${id} scored fields changed`);
    for (const label of before.exact) if (!after.exact.includes(label)) failures.push(`${id} lost exact match on ${label}`);
  }
  return failures;
}
