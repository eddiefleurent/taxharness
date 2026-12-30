"""Bridge the federal worksheet models to their real TypeScript implementations."""

import json
import os
import shutil
import subprocess
from pathlib import Path

from z3 import And, Int, IntVal, Not, Or

import proof_cache
from common import CheckError, ROOT, ROUNDING_MODES, concrete_values, expect_counterexample, prove
from federal_worksheet_models import actual_office, child, depreciation, exchange, home_office, household, installment, investment, line5_worksheet_pref, sibling_share

# Raw fixture amounts are integer cents; non-money inputs are noted by the adapters.
CASES = {
    depreciation: [
        [300_000, 200_000, 20_000, 100_000, 0, 0],
        [410_000_050, 280_000_000, 0, 500_000_000, 1, 0],
        [410_000_050, 280_000_000, 0, 500_000_000, 1, 1],
        [300_000, 200_000, 20_000, 100_000, 0, 1],
        [650_000_000, 300_000_000, 50, 0, 2, 0],
        [123_456, 10_001, 121, 500_000, 2, 0],
    ],
    home_office: [[301, 500_000], [300, 123_400], [0, 0], [55, 35_000]],
    actual_office: [
        [50_000, 10_000, 45_000, 25_000, 30_000, 100, 200],
        [90_000, 10_049, 20_050, 12_000, 52_000, 2_000, 1_000],
        [5_000, 10_000, 0, 0, 150, 100, 20_000],
    ],
    installment: [
        [100_000, 20_000, 0, 0, 0, 30_000, 0],
        [200_000, 30_000, 80_000, 10_000, 22_251, 0, 1],
        [300_500, 150_000, 115_000, 41, 23_503, 72_083, 0],
        [100_000, 110_000, 0, 0, 5_000, 0, 1],
    ],
    exchange: [
        [100_000, 200_000, 25_000, 3_000, 10_000, 2_000, 0, 1_000],
        [100_000, 90_000, 0, 15_000, 9_000, 2_000, 100, 0],
        [100_000, 110_000, 10_000, 0, 0, 0, 1_050, 50_000],
    ],
    investment: [
        [15_000, 1_000, 20_000, 3_000, 500, 100, 1_200, 800, 500, 0, 0],
        [12_050, 11_001, 99, 50, 20_000, 10_000, 100, 500, 900, 0, 0],
        [0, 12_000, 0, 33_000, 10, 0, 0, 0, 0, 0, 0],
        [2_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 2_000_000, 0],
        [1_500_000, 0, 0, 50_000, 1_000_000, 0, 0, 0, 0, 300_000, 1_000_000],
    ],
    child: [
        [300_000, 50_000, 0, 0, 0, 50_000, 1, 1, 0, 0, 300_000, 0, 0, 0],
        [270_050, 390_000, 0, 10_000_000, 100_000, 39_000, 1, 1, 0, 0, 270_050, 0, 0, 0],
        [690_000, 600_000, 150_000, 12_500_000, 90_000, 60_000, 1, 1, 0, 0, 690_000, 0, 0, 0],
        [690_000, 600_000, 0, 0, 0, 60_000, 1, 0, 0, 0, 690_000, 0, 0, 0],
        [270_000, 200_000, 0, 0, 0, 20_000, 1, 1, 0, 0, 270_000, 0, 0, 0],
        [500_000, 300_000, 0, 7_500_000, 0, 30_000, 0, 1, 0, 0, 500_000, 0, 0, 0],
        # Branch 1 (line5 < line3): Worksheet 3 proration with directly connected + AGI deduction
        [900_000, 500_000, 60_000, 12_000_000, 0, 50_000, 1, 1, 400_000, 200_000, 900_000, 340_000, 0, 0],
        # Branch 2 (line5 >= line3, line2 <= secondThreshold): standard 270k proration
        [900_000, 800_000, 0, 12_000_000, 0, 80_000, 1, 1, 300_000, 300_000, 900_000, 0, 0, 0],
        # Branch 3 (line5 >= line3, line2 > secondThreshold): itemized direct + 135k base proration
        [800_000, 700_000, 200_000, 12_000_000, 0, 70_000, 1, 1, 400_000, 500_000, 800_000, 0, 0, 0],
        [690_000, 600_000, 0, 12_500_000, 500_000, 60_000, 1, 1, 0, 0, 690_000, 0, 200_000, 300_000],
    ],
    household: [
        [17_610_000, 20_000_000, 4_500_000, 5_000_000, 10_000, 17_610_000],
        [279_950, 280_000, 99_950, 100_000, 250, 279_950],
        [700_100, 70_000, 175_025, 50_000, 0, 700_100],
        [200_000, 200_000, 60_000, 40_000, 0, 200_000],
        [150_000, 100_000, 50_000, 49_900, 0, 150_000],
        [480_000, 120_000, 120_000, 30_000, 0, 0],
    ],
}


def _make_cases(mode, table):
    # Isolate nonlinear division from tax brackets. The child law below proves
    # the difference is a nonnegative multiple of the rounding unit.
    units, net, siblings = (Int(x) for x in ("units", "net", "siblings"))
    tax = units * (1 if mode == "cents" else 100)
    share = sibling_share(tax, net, siblings, mode, False)
    prove(f"FederalWorksheet sibling share bounds {mode}", [
        units >= 0, net >= 0, siblings >= 0, net + siblings > 0, Or(share < 0, share > tax),
    ])
    qd_s, ncg_s, l1_s, l2_s, l3_s, l5_s, dir_s, agi_s, ws3_s = (
        Int(x) for x in ("qd_s", "ncg_s", "l1_s", "l2_s", "l3_s", "l5_s", "dir_s", "agi_s", "ws3_s")
    )
    qd_out, ncg_out = line5_worksheet_pref(
        qd_s, ncg_s, l1_s, l2_s, l3_s, l5_s, IntVal(135_000), IntVal(270_000), dir_s, agi_s, ws3_s, mode,
    )
    prove(f"FederalWorksheet child worksheet proration bounds {mode}", [
        qd_s >= 0, ncg_s >= 0, l1_s >= 0, l2_s >= 0, l3_s >= 0, l5_s >= 0, dir_s >= 0, agi_s >= 0, ws3_s >= 0,
        Or(qd_out < 0, ncg_out < 0, qd_out + ncg_out > l5_s),
    ])
    rows = []
    for model, fixtures in CASES.items():
        xs = [Int(f"iron{i}") for i in range(len(fixtures[0]))]
        domain = [And(x >= 0, x <= 1_000_000_000) for x in xs]
        if model == child:
            domain.extend([xs[6] <= 1, xs[7] <= 1, xs[12] + xs[13] <= xs[4]])
        if model == depreciation:
            domain.extend([xs[4] <= 2, xs[5] <= 1])
        if model == installment:
            domain.append(xs[6] <= 1)
        if model == household:
            domain.extend([xs[2] <= xs[0], xs[3] <= xs[1], xs[5] <= xs[0]])
        label = f"FederalWorksheet {model.__name__} {mode}"
        _, law = model(xs, mode, False, table, symbolic_pref=True) if model == child else model(xs, mode, False, table)
        prove(label, [*domain, Not(law)])
        _, mutated = model(xs, mode, True, table)
        # Restrict mutant search to replayed inputs, not the universal proof.
        candidates = Or(*(And(*(x == v for x, v in zip(xs, row))) for row in fixtures))
        if model == installment:
            candidates = And(candidates, xs[4] > 0)
        if model == child:
            candidates = And(candidates, xs[4] > 0, xs[0] >= 300_000)
        expect_counterexample(label, [*domain, candidates, Not(mutated)])
        if model == depreciation:
            _, no_mfs_split = model(xs, mode, "no_mfs_split", table)
            expect_counterexample(f"{label} [no_mfs_split]", [*domain, candidates, Not(no_mfs_split)])
        if model == household:
            _, per_employee_futa = model(xs, mode, "per_employee_futa", table)
            expect_counterexample(f"{label} [per_employee_futa]", [*domain, candidates, Not(per_employee_futa)])
            _, uncapped_exempt = model(xs, mode, "uncapped_exempt_quarter", table)
            expect_counterexample(f"{label} [uncapped_exempt_quarter]", [*domain, candidates, Not(uncapped_exempt)])
        for row in fixtures:
            values = [IntVal(v) for v in row]
            expected, _ = model(values, mode, False, table)
            rows.append(dict(name=model.__name__, mode=mode, xs=list(row), expected=concrete_values(expected)))
    return rows


def prove_federal_worksheets(tables):
    table = next(t for t in tables if t["year"] == 2025 and t["status"] == "single")
    rows = proof_cache.reuse("federal worksheet rows", table, lambda: [row for mode in ROUNDING_MODES for row in _make_cases(mode, table)])
    bun = shutil.which("bun") or str(Path.home() / ".bun" / "bin" / "bun")
    runner = Path(__file__).with_name("bun_sync_federal_worksheets.js")
    proc = subprocess.run(
        [bun, "--no-env-file", str(runner)], cwd=ROOT, text=True,
        input=json.dumps(rows), capture_output=True, timeout=60,
    )
    if proc.returncode:
        raise CheckError(3, f"federal worksheet Bun replay: {proc.stderr or proc.stdout}")
    if proc.stdout.strip() != str(len(rows)):
        raise CheckError(3, f"federal worksheet Bun count mismatch: {proc.stdout}")
    print(f"sync: {len(rows)} federal worksheet rows (including every mutant witness)")
    capture = os.environ.get("TAXHARNESS_FEDERAL_WORKSHEETS_CAPTURE")
    if capture:
        Path(capture).write_text(json.dumps(rows))
