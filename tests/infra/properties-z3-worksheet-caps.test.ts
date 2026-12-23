import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, it } from "vitest";

const python = process.env.TAXHARNESS_PYTHON ?? (existsSync("formal/.venv/bin/python") ? "formal/.venv/bin/python" : "python3");
const available = spawnSync(python, ["-c", "import z3"]).status === 0;

it.skipIf(!available)(
  "checks full home-sale caps and issuer capacity across tax years and filing statuses",
  () => {
    const code = `
import sys
sys.path.insert(0, "formal/z3")
from z3 import IntVal, is_true, simplify
from deduction_credit_worksheets import home_sale_exclusion, qsbs_exclusion
from worksheet_params import load_worksheet_params

for year, statuses in load_worksheet_params().items():
    for status, p in statuses.items():
        for flag, expected in [(0, 50000000 if status == "mfj" else 25000000), (2, 25000000 if status == "mfs" else 50000000)]:
            xs = list(map(IntVal, [60000000, 0, 0, 0, 0, 730, flag]))
            fields, law = home_sale_exclusion(xs, "cents", False, p)
            assert is_true(simplify(law))
            assert simplify(fields["excludedGainCents"]).as_long() == expected, (year, status, flag)
            _, mutated = home_sale_exclusion(xs, "cents", "cap", p)
            assert is_true(simplify(~mutated))
        sold = year * 10000 + 101
        xs = list(map(IntVal, [400000000, 0, 20150101, sold, 900000000, 0, 20150101, sold, 0]))
        fields, law = qsbs_exclusion(xs, "cents", False, p)
        assert is_true(simplify(law))
        assert simplify(fields["lot2EligibleGainCents"]).as_long() == (100000000 if status == "mfs" else 600000000)
`;
    const run = spawnSync(python, ["-c", code], { encoding: "utf8", timeout: 30_000 });
    expect(run.status, run.stderr).toBe(0);
  },
  35_000,
);
