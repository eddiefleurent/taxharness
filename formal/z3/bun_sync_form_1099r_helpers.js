import {
  checkForm5329DateGate,
  classify1099RDistributionAccount,
  isEarlyDistribution,
  isIraDistribution,
  isIraOrRothExcessReturn,
  isRothIraDistribution,
  isSimpleIraDistribution,
  isSubjectToEarlyDistributionPenalty,
  nonRollover1099RGrossCents,
  parseBox7DistributionCodes,
  taxableAmountFor1099R,
} from "../../src/tax/core/form-1099r-helpers.ts";

const GATE_PARAM_KEYS = {
  "01": "publicSafety25YearAfterYmd",
  "20": "terminalIllnessAfterYmd",
  "24": "longTermCareAfterYmd",
};

export function evalForm1099rHelpersRow(c) {
  if (c.kind === "parseBox7") {
    return { codes: [...parseBox7DistributionCodes(c.raw)] };
  }
  if (c.kind === "account") {
    return {
      account: classify1099RDistributionAccount(c.form),
      isRothIra: isRothIraDistribution(c.form),
      isSimpleIra: isSimpleIraDistribution(c.form),
      isIra: isIraDistribution(c.form),
      isExcessReturn: isIraOrRothExcessReturn(c.form),
    };
  }
  if (c.kind === "taxable") {
    return {
      nonRolloverGrossCents: nonRollover1099RGrossCents(c.form),
      taxableCents: taxableAmountFor1099R(c.form),
    };
  }
  if (c.kind === "early") {
    const form = {
      id: "r1",
      payer: "Synthetic",
      owner: "primary",
      box1GrossDistributionCents: 100_000,
      ...c.form,
    };
    const age = c.age ?? undefined;
    return {
      isEarly: isEarlyDistribution(form, age),
      isSubject: isSubjectToEarlyDistributionPenalty(form, age),
    };
  }
  if (c.kind === "dateGate") {
    const warnings = [];
    const key = GATE_PARAM_KEYS[c.code];
    const yearParams = c.afterYmd === null ? {} : { [key]: c.afterYmd };
    const allowed = checkForm5329DateGate(c.code, c.distributionDate ?? undefined, yearParams, "Form 5329", warnings);
    return { allowed, warningCodes: warnings.map((w) => w.code) };
  }
  throw new Error(`unknown form-1099r-helpers case kind: ${c.kind}`);
}

if (import.meta.main) {
  const rows = JSON.parse(await Bun.stdin.text());
  for (let i = 0; i < rows.length; i += 1) {
    const { case: c, expected } = rows[i];
    const actual = evalForm1099rHelpersRow(c);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new RangeError(
        `form-1099r-helpers case #${i} (${c.kind}): got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  console.log(rows.length);
}
