import { mergeForm8863, mergeForm8863WithStats } from "../../src/tax/form-8863-merge.ts";

const NOTICES = [
  ["namesake", "Kept multiple Form 8863 students"],
  ["half-identified", "Kept two Form 8863 students"],
  ["conflict", "Skipped a conflicting Form 1098-T"],
];

const ROW_STEP_BUDGET = 10_000;

function underLookupBudget(evaluate) {
  const native = Set.prototype.has;
  let steps = 0;
  Set.prototype.has = function bounded(value) {
    steps += 1;
    if (steps > ROW_STEP_BUDGET) throw new RangeError("replay row exceeded its step budget without converging");
    return native.call(this, value);
  };
  try {
    return evaluate();
  } finally {
    Set.prototype.has = native;
  }
}

function merge(c) {
  const notices = [];
  const overflow = [];
  const merged = mergeForm8863WithStats(
    c.base,
    c.incoming,
    (message) => overflow.push([message.includes("allows only 20 students") ? "overflow" : message]),
    (message, student) => notices.push([NOTICES.find(([, text]) => message.startsWith(text))?.[0] ?? message, student.id]),
  );
  const quiet = mergeForm8863(c.base, c.incoming);
  if (JSON.stringify(quiet) !== JSON.stringify(merged.form8863)) throw new RangeError("optional callbacks changed the merged students");
  return { ...merged, unchanged: c.base !== undefined && quiet === c.base, notices: [...notices, ...overflow] };
}

export function run(c) {
  return underLookupBudget(() => merge(c));
}
