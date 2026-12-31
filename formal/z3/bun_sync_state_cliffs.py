"""State cliff theorems and Bun witnesses for the supported wage-only slices."""

import contextlib
import io
import json
import shutil
import subprocess
from pathlib import Path

from z3 import Int, IntVal, Not, Or, With

import proof_cache
from anchors import AnchorDrift, check_snippets
from common import CheckError, ROOT, ROUNDING_MODES, concrete_values, expect_counterexample, prove, read
from state_cliffs import CLIFF_ANCHORS, CLIFF_CASES, CLIFF_CUTS, segments
from state_cliffs_midatlantic import MIDATLANTIC_ANCHORS, MIDATLANTIC_CASES


def _prove_split(label: str, wage, law, parts: list[tuple[int, int]]) -> None:
    for start, end in parts:
        for index, clause in enumerate(law.children()):
            with contextlib.redirect_stdout(io.StringIO()):
                try:
                    prove(label, [wage >= start, wage <= end, Not(clause)], tactic=With("smt", "arith.solver", 2))
                except CheckError as exc:
                    raise CheckError(exc.code, f"{exc} ({label}, wage {start}..{end}, clause {index})") from exc
    print(f"prove: {label}")


def _prove_rows() -> list[dict]:
    rows = []
    for mode in ROUNDING_MODES:
        for name, state, year, status, model, lo, hi, fixtures, extra in (*CLIFF_CASES, *MIDATLANTIC_CASES):
            label = f"state cliff {name} {year} {status} {mode}"
            wage = Int("cliffWage")
            domain = [wage >= lo, wage <= hi]
            _, law = model(wage, mode, False)
            if name in CLIFF_CUTS:
                _prove_split(label, wage, law, segments(lo, hi, CLIFF_CUTS[name]))
            else:
                prove(label, [*domain, Not(law)])
            _, broken = model(wage, mode, True)
            expect_counterexample(f"{label} mutant", [*domain, Or(*(wage == w for w in fixtures)), Not(broken)])
            for cents in fixtures:
                if not lo <= cents <= hi:
                    raise CheckError(3, f"{label}: fixture {cents} outside proof domain")
                fields, _ = model(IntVal(cents), mode, False)
                input_data = {
                    "state": state, "taxYear": year, "filingStatus": status, "roundingMode": mode,
                    "w2s": [{"id": "w", "owner": "primary", "employer": "Synthetic",
                             "box1WagesCents": cents, "box2FedWithheldCents": 0}],
                    **extra,
                }
                rows.append(dict(name=f"{label} wage={cents}", input=input_data, expected=concrete_values(fields)))
    return rows


def prove_state_cliffs():
    snippets = CLIFF_ANCHORS | MIDATLANTIC_ANCHORS
    try:
        check_snippets(snippets, {path: read(path) for path in snippets})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    rows = proof_cache.reuse("state cliff rows", None, _prove_rows)
    bun = shutil.which("bun") or str(Path.home() / ".bun" / "bin" / "bun")
    script = Path(__file__).with_name("bun_sync_state_cliffs.js")
    proc = subprocess.run([bun, str(script)], input=json.dumps(rows), cwd=ROOT, text=True, capture_output=True, timeout=60)
    if proc.returncode or proc.stdout.strip() != str(len(rows)):
        raise CheckError(3, f"state cliff Bun replay: {proc.stderr or proc.stdout}")
    print(f"sync: {len(rows)} state cliff rows")
