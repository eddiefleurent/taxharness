"""Z3 proofs and direct Bun replay for the shared apportionment summary."""

import json
import subprocess
from pathlib import Path

from anchors import AnchorDrift, check_snippets
from common import ROOT, CheckError, read
from state_anchor_definitions_graduated import STATE_APPORTIONMENT_SUMMARY_ANCHORS
from state_apportionment_summary_amounts import draft_expected, prove_amounts, summary_expected
from state_apportionment_summary_cases import cases as summary_cases
from state_apportionment_summary_presentation import (
    custom_expected,
    nc_expected,
    post_expected,
    prove_presentation,
    ptet_expected,
    warnings_expected,
)

EVALUATORS = dict(draft=draft_expected, summary=summary_expected, ptet=ptet_expected, post=post_expected,
                  custom=custom_expected, warnings=warnings_expected, nc=nc_expected)


def cases():
    return summary_cases()


def expected(vector):
    return EVALUATORS[vector["kind"]](vector)


def prove_state_apportionment_summary():
    try:
        check_snippets(STATE_APPORTIONMENT_SUMMARY_ANCHORS, {path: read(path) for path in STATE_APPORTIONMENT_SUMMARY_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    prove_amounts()
    prove_presentation()


def replay_state_apportionment_summary():
    rows = [dict(vector=v, expected=expected(v)) for v in cases()]
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_apportionment_summary.js"))],
            input=json.dumps(dict(rows=rows)),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"Apportionment summary Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"Apportionment summary Bun replay failed: {completed.stderr}")
    actual = json.loads(completed.stdout)
    if len(actual) != len(rows):
        raise CheckError(3, f"Apportionment summary replay returned {len(actual)} rows, expected {len(rows)}")
    for index, (value, row) in enumerate(zip(actual, rows, strict=True)):
        if value != row["expected"]:
            raise CheckError(3, f"Apportionment summary replay row {index} ({row['vector']['kind']}): {value!r} != {row['expected']!r}")
    print(f"  Apportionment summary replay: {len(rows)} rows over {len(EVALUATORS)} entry points")
