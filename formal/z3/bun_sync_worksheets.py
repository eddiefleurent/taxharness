"""Bridge the fifteen federal worksheet models to their real TypeScript implementations."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Int, IntVal, Not, Or

import proof_cache
from common import CheckError, ROOT, ROUNDING_MODES, _line_nonneg as line, concrete_values, expect_counterexample, prove
from deduction_credit_worksheets import (
    form_5695_part1,
    form_5695_part2,
    form_8396,
    home_sale_exclusion,
    ira_deduction,
    qsbs_exclusion,
    se_benefits,
)
from supplemental_income_worksheets import (
    form_1099q,
    form_1116_vintages,
    form_8815_exclusion,
    form_8958,
    individual_adjustments,
    qcd_exclusion,
    schedule_r,
    state_tax_refund,
)
from worksheet_fixtures import DEDUCTION_CREDIT_SCOPES, SUPPLEMENTAL_INCOME_SCOPES, fixtures_for, mutants_for
from worksheet_params import find_bun, load_worksheet_params, params_for


def _domain_for(model, xs, mode):
    dom = [And(x >= 0, x <= 2_000_000_000) for x in xs]
    if model is form_5695_part2:
        dom.extend([xs[0] >= xs[1], xs[1] >= xs[2]])
    elif model is form_5695_part1:
        dom.extend([xs[2] <= 1, xs[4] <= 40])
    elif model is ira_deduction:
        dom.extend([xs[5] <= 1, xs[6] <= 1, xs[7] <= 1, xs[8] <= 1])
    elif model is qsbs_exclusion:
        dom.extend([
            xs[2] >= 2000_01_01, xs[2] <= 2030_12_31, xs[3] >= xs[2], xs[3] <= 2040_12_31,
            xs[6] >= 2000_01_01, xs[6] <= 2030_12_31, xs[7] >= xs[6], xs[7] <= 2040_12_31,
        ])
    elif model is home_sale_exclusion:
        dom.extend([xs[4] <= 1000, xs[5] <= 730, xs[6] <= 2])
    elif model is form_8396:
        dom.extend([xs[1] >= 1, xs[1] <= 50, xs[2] >= 1, xs[2] <= 100])
    elif model is se_benefits:
        dom.extend([xs[6] <= 12, xs[7] <= 3])
    elif model is qcd_exclusion:
        dom.append(xs[5] <= 1)
    elif model is form_8815_exclusion:
        dom.append(xs[5] <= 1)
    elif model is form_1099q:
        dom.extend([xs[0] <= 2_000_000, xs[5] <= 2_000_000, xs[8] <= 2, xs[9] <= 2])
    elif model is form_1116_vintages:
        dom.append(line(xs[4], mode) <= line(xs[3], mode) + line(xs[1], mode) + line(xs[2], mode))
    elif model is form_8958:
        dom.extend([xs[15] <= 1, xs[21] <= 1])
    elif model is schedule_r:
        dom.extend([xs[4] <= 1, xs[5] <= 1])
    elif model is state_tax_refund:
        dom.extend([xs[4] <= 1, xs[5] <= 1])
    elif model is individual_adjustments:
        dom.extend([xs[4] <= 1, xs[5] <= 1, xs[6] <= 1])
    return dom


DEDUCTION_CREDIT_TACTICS = {
    home_sale_exclusion: ("simplify", "propagate-values", "solve-eqs", "smt"),
}


def _prove_rows(scopes_map, label_prefix: str, tactics: dict | None) -> list[dict]:
    rows = []
    for mode in ROUNDING_MODES:
        for model, scopes in scopes_map.items():
            tactic = tactics.get(model) if tactics else None
            for year, status in scopes:
                p = params_for(year, status)
                fixtures = fixtures_for(model, p)
                xs = [Int(f"ws_{i}") for i in range(len(fixtures[0]))]
                domain = _domain_for(model, xs, mode)
                label = f"{label_prefix} {model.__name__} {year} {status} {mode}"
                _, law = model(xs, mode, False, p)
                prove(label, [*domain, Not(law)], tactic=tactic)
                candidates = Or(*(And(*(x == v for x, v in zip(xs, row))) for row in fixtures))
                for mutant in mutants_for(model, p):
                    _, mutated = model(xs, mode, mutant, p)
                    m_label = label if mutant is True else f"{label} [{mutant}]"
                    expect_counterexample(m_label, [*domain, candidates, Not(mutated)])
                for row in fixtures:
                    expected, _ = model([IntVal(v) for v in row], mode, False, p)
                    rows.append(
                        dict(
                            name=model.__name__,
                            year=year,
                            status=status,
                            mode=mode,
                            xs=list(row),
                            expected=concrete_values(expected),
                        )
                    )
    return rows


def _prove_and_replay(scopes_map, label_prefix: str, tactics: dict | None = None) -> None:
    rows = proof_cache.reuse(f"{label_prefix} rows", load_worksheet_params(), lambda: _prove_rows(scopes_map, label_prefix, tactics))
    script = Path(__file__).with_name("bun_sync_worksheets.js").read_text()
    proc = subprocess.run(
        [find_bun(), "--no-env-file", "-e", script],
        cwd=ROOT,
        text=True,
        input=json.dumps(rows),
        capture_output=True,
        timeout=60,
    )
    if proc.returncode:
        raise CheckError(3, f"{label_prefix} Bun replay: {proc.stderr or proc.stdout}")
    if proc.stdout.strip() != str(len(rows)):
        raise CheckError(3, f"{label_prefix} Bun count mismatch: {proc.stdout}")
    print(f"sync: {len(rows)} {label_prefix} worksheet rows (including every mutant witness)")


def prove_deduction_credit_worksheets() -> None:
    _prove_and_replay(DEDUCTION_CREDIT_SCOPES, "DeductionCreditWorksheet", tactics=DEDUCTION_CREDIT_TACTICS)


def prove_supplemental_income_worksheets() -> None:
    _prove_and_replay(SUPPLEMENTAL_INCOME_SCOPES, "SupplementalIncomeWorksheet")
