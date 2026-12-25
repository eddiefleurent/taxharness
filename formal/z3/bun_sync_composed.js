import { calculateReturn } from "../../src/tax/engine.ts";

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function check(row, index) {
  const label = `Composed parity row ${index}`;
  if (!object(row) || typeof row.name !== "string" || !row.name.trim() || !object(row.input) || !object(row.expected)) {
    throw new Error(`${label}: expected {name, input, expected}`);
  }
  const name = `${label} (${row.name})`;
  const checks = Object.entries(row.expected);
  if (checks.length === 0) throw new Error(`${name}: no comparisons`);

  let result;
  try {
    result = calculateReturn(row.input);
  } catch (error) {
    throw new Error(`${name}: calculateReturn failed`, { cause: error });
  }

  for (const [path, expected] of checks) {
    if (typeof expected !== "boolean" && !Number.isSafeInteger(expected)) {
      throw new Error(`${name}: ${path} must expect a safe integer or boolean`);
    }
    const keys = path.split(".");
    if (keys.some((key) => key.length === 0)) throw new Error(`${name}: invalid path ${path}`);
    let actual = result;
    for (const key of keys) {
      if (actual === null || typeof actual !== "object" || !Object.hasOwn(actual, key)) {
        throw new Error(`${name}: missing result path ${path}; expected ${expected}`);
      }
      actual = actual[key];
    }
    if (actual !== expected) throw new Error(`${name}: ${path}: expected ${expected}, got ${String(actual)}`);
  }
}

const rows = await Bun.stdin.json();
if (!Array.isArray(rows) || rows.length === 0) throw new Error("Composed parity expected a nonempty JSON array");
rows.forEach(check);
const baseSaltInput = {
  taxYear: 2025,
  filingStatus: "single",
  w2s: [{ id: "w1", employer: "Synthetic", owner: "primary", box1WagesCents: 50_000_000, box2FedWithheldCents: 0 }],
  scheduleA: { stateAndLocalTaxesCents: 4_000_000 },
};
const prOnly = calculateReturn({ ...baseSaltInput, federalDependentCredits: { puertoRicoExcludedIncomeCents: 5_000_000 } });
const prAndSchA = calculateReturn({
  ...baseSaltInput,
  federalDependentCredits: { puertoRicoExcludedIncomeCents: 5_000_000 },
  scheduleA: { ...baseSaltInput.scheduleA, possessionIncomeExclusionCents: 5_000_000 },
});
if (
  prOnly.federal.scheduleA?.saltLimitCents !== 2_500_000 ||
  prAndSchA.federal.scheduleA?.saltLimitCents !== prOnly.federal.scheduleA?.saltLimitCents ||
  prAndSchA.federal.deductionUsed !== prOnly.federal.deductionUsed
) {
  throw new RangeError(
    `Composed territory SALT MAGI parity failed: ${prOnly.federal.scheduleA?.saltLimitCents} vs ${prAndSchA.federal.scheduleA?.saltLimitCents}`,
  );
}
console.log(rows.length);
