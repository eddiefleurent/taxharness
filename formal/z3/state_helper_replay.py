"""Anchor and compare direct Bun observations for shared state helpers."""

import json
import subprocess

from anchors import AnchorDrift, check_snippets
from common import ROOT, CheckError, read


def check_anchors(anchors):
    try:
        check_snippets(anchors, {path: read(path) for path in anchors})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc


def replay(runner, cases, expected):
    name = runner.stem
    rows = [dict(vector=vector, expected=expected(vector)) for vector in cases()]
    try:
        completed = subprocess.run(
            ["bun", str(runner)], input=json.dumps(dict(rows=rows)), cwd=ROOT,
            capture_output=True, text=True, timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"{name} Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"{name} Bun replay failed: {completed.stderr}")
    actual = json.loads(completed.stdout)
    if len(actual) != len(rows):
        raise CheckError(3, f"{name}: expected {len(rows)} rows, got {len(actual)}")
    for row, observed in zip(rows, actual, strict=True):
        if observed != row["expected"]:
            raise CheckError(3, f"{name} mismatch: {row}; actual: {observed}")
    print(f"  {name} replay: {len(rows)} cases")
