import { nonJointSpouseWarnings } from "../../src/tax/non-joint-spouse-guards.ts";

const GROUPS = [
  "w2s", "scheduleCBusinesses", "form1099Ints", "form1099Divs", "form1099Necs", "form1099Miscs", "form1099Gs", "form1099Ks",
  "formW2Gs", "ssa1099s", "capitalLots", "k1s", "scheduleK1s", "form1099SAs", "form1099Qs", "form1098Es",
];

export function evalNonJointSpouse(c) {
  const [warning, ...others] = nonJointSpouseWarnings(
    {
      taxYear: 2025, filingStatus: "single", qualifyingSurvivingSpouse: false,
      scheduleCOwner: "primary", scheduleCNetProfitCents: 0, spouseScheduleCNetProfitCents: 0,
      ...Object.fromEntries(GROUPS.map((group) => [group, []])),
      ...c.input,
      ...Object.fromEntries(c.undefined.map((key) => [key, undefined])),
    },
    c.excludedW2Count,
  );
  if (others.length > 0) return { extraWarnings: others.length };
  return warning ?? null;
}
