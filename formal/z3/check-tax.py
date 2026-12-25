#!/usr/bin/env python3
"""Z3 proofs for federal integer-cent tax worksheets.

Prints RESULT ok and exits 0 when every theorem holds, every mutant is caught,
the known rounding findings still reproduce, and the single Z3 AST matches src/tax/.
`--only task[,task]` runs a subset (used by the retry-policy test).
"""

from __future__ import annotations

import concurrent.futures
import contextlib
import inspect
import io
import itertools
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
Z3_DIR = HERE
VENV_DIR = HERE.parent / ".venv"
Z3_SOLVER_VERSION = "5.4.1.0"
Z3_SOLVER_PIN = f"z3-solver=={Z3_SOLVER_VERSION}"

if str(Z3_DIR) not in sys.path:
    sys.path.append(str(Z3_DIR))


def z3_pin_ok() -> bool:
    try:
        from importlib.metadata import PackageNotFoundError, version
    except ImportError:
        return False
    try:
        return version("z3-solver") == Z3_SOLVER_VERSION
    except PackageNotFoundError:
        return False


def ensure_z3() -> None:
    if z3_pin_ok():
        return
    if os.environ.get("TAXHARNESS_TAX_PROOF_PY") == "1":
        sys.exit(f"{Z3_SOLVER_PIN} is missing and the local virtualenv could not provide it")
    venv = VENV_DIR
    py = venv / "bin" / "python"
    pip = venv / "bin" / "pip"
    if not py.exists():
        subprocess.check_call([sys.executable, "-m", "venv", str(venv)])
    subprocess.check_call([str(pip), "install", Z3_SOLVER_PIN])
    env = os.environ.copy()
    env["TAXHARNESS_TAX_PROOF_PY"] = "1"
    os.execve(str(py), [str(py), str(Path(__file__).resolve()), *sys.argv[1:]], env)


ensure_z3()

import z3  # noqa: E402

from anchors import anchors  # noqa: E402
from bun_sync import bun_check  # noqa: E402
from common import CheckError, env_int, expect_counterexample, parse_tables, prove, read, set_race_threads, set_timeout_floor_ms  # noqa: E402
from credit_waterfall import prove_credit_waterfall  # noqa: E402
from dependent_credits import prove_dependent_credits  # noqa: E402
from eic import prove_eic  # noqa: E402
from form_1116 import prove_form_1116  # noqa: E402
from form_1116_baskets import prove_form_1116_baskets  # noqa: E402
from form_2210 import prove_form_2210  # noqa: E402
from form_2441 import prove_form_2441  # noqa: E402
from form_6251 import prove_form_6251  # noqa: E402
from form_8582 import prove_form_8582, prove_form_8582_activities  # noqa: E402
from form_8606 import prove_form_8606  # noqa: E402
from form_8839 import prove_form_8839  # noqa: E402
from form_8863 import prove_form_8863  # noqa: E402
from form_8880 import prove_form_8880  # noqa: E402
from form_8889 import prove_hsa  # noqa: E402
from form_8949_adjustments import prove_form_8949_adjustments  # noqa: E402
from form_8959 import prove_form_8959  # noqa: E402
from form_8960 import prove_form_8960  # noqa: E402
from form_8962 import prove_form_8962  # noqa: E402
from form_8995a import prove_qbi, prove_qbi_aggregation, prove_qbi_multi_trade, prove_qbi_sstb_loss  # noqa: E402
from bun_sync_composed import prove_composed_federal  # noqa: E402
from continuity import prove_continuity  # noqa: E402
from bun_sync_federal_worksheets import prove_federal_worksheets  # noqa: E402
from bun_sync_worksheets import prove_deduction_credit_worksheets, prove_supplemental_income_worksheets  # noqa: E402
from federal_worksheet_gaps import prove_federal_worksheet_gaps, replay_federal_worksheet_gaps  # noqa: E402
from federal_gaps_sweep import prove_federal_gaps_sweep, replay_federal_gaps_sweep  # noqa: E402
from bun_sync_state_cliffs import prove_state_cliffs  # noqa: E402
from state_apportionment_ratio import prove_state_apportionment_ratio, replay_state_apportionment_ratio  # noqa: E402
from state_brackets import prove_state_brackets, replay_state_brackets  # noqa: E402
from state_community_property import prove_state_community_property, replay_state_community_property  # noqa: E402
from state_dependent_care_benefits import prove_state_dependent_care_benefits, replay_state_dependent_care_benefits  # noqa: E402
from state_move_dates import prove_state_move_dates, replay_state_move_dates  # noqa: E402
from state_muni_interest import prove_state_muni_interest, replay_state_muni_interest  # noqa: E402
from state_ostc import prove_state_ostc, replay_state_ostc  # noqa: E402
from state_part_year_methods import prove_state_part_year_methods, replay_state_part_year_methods  # noqa: E402
from state_ptet import prove_state_ptet, replay_state_ptet  # noqa: E402
from obbb import prove_obbb_deductions  # noqa: E402
from printed_tariff import prove_printed_tariff  # noqa: E402
from qdcg import minimal_whole_dollar_drop, prove_qdcg_cents, prove_qdcg_wd_bounds, prove_qdcg_wd_joint  # noqa: E402
from retry_policy import classify, decide  # noqa: E402
from schedule_a import prove_schedule_a  # noqa: E402
from schedule_d import prove_schedule_d  # noqa: E402
from schedule_d_worksheet import prove_schedule_d_worksheet  # noqa: E402
from se import prove_se  # noqa: E402
from social_security import prove_social_security  # noqa: E402
from tapers import prove_tapers  # noqa: E402
from reconciler_tasks import RECONCILER_PROOFS  # noqa: E402
from specialty_income_calculators import prove_specialty_income_calculators, replay_specialty_income_calculators  # noqa: E402
from deduction_election_calculators import prove_deduction_election_calculators, replay_deduction_election_calculators  # noqa: E402
from loss_amendment_tasks import prove_loss_amendment_federal  # noqa: E402
from oil_gas_fixed_point import prove_oil_gas_fixed_point, replay_oil_gas_fixed_point  # noqa: E402
from business_loss_qbi_credit_calculators import prove_business_loss_qbi_credit_calculators, replay_business_loss_qbi_credit_calculators  # noqa: E402
from form_collection_expansion import prove_form_collection_expansion, replay_form_collection_expansion  # noqa: E402
from core_federal_sync_tasks import prove_core_federal_sync  # noqa: E402
from credits_forms_sync_tasks import prove_credits_forms_sync  # noqa: E402
_PROVE_PAIR_TASKS = {
    "form_1116": prove_form_1116,
    "form_1116_baskets": prove_form_1116_baskets,
    "form_6251": prove_form_6251,
    "form_8606": prove_form_8606,
    "form_2210": prove_form_2210,
    "form_2441": prove_form_2441,
    "obbb": prove_obbb_deductions,
    "qbi_multi": prove_qbi_multi_trade,
    "qbi_sstb_loss": prove_qbi_sstb_loss,
    "qbi_aggregation": prove_qbi_aggregation,
    "form_8582_activities": prove_form_8582_activities,
    "form_8962": prove_form_8962,
    "social_security": prove_social_security,
    "eic": prove_eic,
    "form_8839": prove_form_8839,
    "form_8863": prove_form_8863,
    "form_8880": prove_form_8880,
    "form_8959": prove_form_8959,
    "form_8960": prove_form_8960,
    "form_8949_adjustments": prove_form_8949_adjustments,
    "credit_waterfall": prove_credit_waterfall,
    "loss_amendment_federal": prove_loss_amendment_federal,
    **RECONCILER_PROOFS,
}


_REPLAY_TASKS = {
    "state_ostc": (prove_state_ostc, replay_state_ostc),
    "state_ptet": (prove_state_ptet, replay_state_ptet),
    "state_community_property": (prove_state_community_property, replay_state_community_property),
    "state_brackets": (prove_state_brackets, replay_state_brackets),
    "state_apportionment_ratio": (prove_state_apportionment_ratio, replay_state_apportionment_ratio),
    "state_part_year_methods": (prove_state_part_year_methods, replay_state_part_year_methods),
    "state_move_dates": (prove_state_move_dates, replay_state_move_dates), "state_muni_interest": (prove_state_muni_interest, replay_state_muni_interest),
    "state_dependent_care_benefits": (prove_state_dependent_care_benefits, replay_state_dependent_care_benefits),
    "federal_worksheet_gaps": (prove_federal_worksheet_gaps, replay_federal_worksheet_gaps),
    "federal_gaps_sweep": (prove_federal_gaps_sweep, replay_federal_gaps_sweep),
    "specialty_income_calculators": (prove_specialty_income_calculators, replay_specialty_income_calculators),
    "deduction_election_calculators": (prove_deduction_election_calculators, replay_deduction_election_calculators),
    "oil_gas_fixed_point": (prove_oil_gas_fixed_point, replay_oil_gas_fixed_point), "business_loss_qbi_credit_calculators": (prove_business_loss_qbi_credit_calculators, replay_business_loss_qbi_credit_calculators), "form_collection_expansion": (prove_form_collection_expansion, replay_form_collection_expansion),
}

_ZERO_ARG_TASKS = {
    "schedule_d": prove_schedule_d,
    "continuity": prove_continuity,
    "state_cliffs": prove_state_cliffs,
    "deduction_credit_worksheets": prove_deduction_credit_worksheets,
    "supplemental_income_worksheets": prove_supplemental_income_worksheets,
    "form_8582": prove_form_8582,
    "qdcg_cents": prove_qdcg_cents,
    "schedule_d_worksheet": prove_schedule_d_worksheet,
    "qdcg_wd_joint": prove_qdcg_wd_joint,
    "qdcg_wd_bounds": prove_qdcg_wd_bounds,
    "hsa": prove_hsa,
    "dependent_credits": prove_dependent_credits,
    "se": prove_se,
    "tapers": prove_tapers,
    "printed_tariff": prove_printed_tariff, "core_federal_sync": prove_core_federal_sync, "credits_forms_sync": prove_credits_forms_sync,
}

_TABLE_ARG_TASKS = {
    "composed_federal": prove_composed_federal,
    "federal_worksheets": prove_federal_worksheets,
    "qbi": prove_qbi,
    "schedule_a": prove_schedule_a,
}


def _run_proof_task(task: tuple[str, object], floor_ms: int = 0, race_threads: int | None = None) -> tuple[str, object, str, tuple[int, str] | None, float]:
    name, arg = task
    started = time.perf_counter()
    buf = io.StringIO()
    val = None
    err: tuple[int, str] | None = None
    set_timeout_floor_ms(floor_ms)
    set_race_threads(race_threads)
    try:
        with contextlib.redirect_stdout(buf):
            if name == "federal_conservation":
                from federal_conservation import prove_conservation
                prove_conservation()
            elif name in _ZERO_ARG_TASKS:
                _ZERO_ARG_TASKS[name]()
            elif name in _TABLE_ARG_TASKS:
                _TABLE_ARG_TASKS[name](arg)
            elif name in _REPLAY_TASKS:
                prove_fn, replay_fn = _REPLAY_TASKS[name]
                prove_fn()
                replay_fn()
            elif name in _PROVE_PAIR_TASKS:
                _PROVE_PAIR_TASKS[name](prove, expect_counterexample)
            elif name == "minimal_drop_and_bun_check":
                witness_val = minimal_whole_dollar_drop(arg)
                bun_check(arg, witness_val)
            else:
                raise CheckError(1, f"unknown proof task {name}")
    except CheckError as exc:
        err = (exc.code, str(exc))
    finally:
        set_timeout_floor_ms(0)
        set_race_threads(None)
    return name, val, buf.getvalue(), err, time.perf_counter() - started


def _status(entry: tuple[str, object, str, tuple[int, str] | None, float]) -> str:
    err = entry[3]
    return classify(err[0] if err else None, err[1] if err else None)


def format_retry_start(name: str, elapsed_s: float, reason: str, retry_timeout_ms: int) -> str:
    return f"retry: {name} first attempt was undecided after {elapsed_s:.2f}s ({reason}); rerunning alone with a {retry_timeout_ms} ms budget"
def format_retry_summary(name: str, first_s: float, outcome: str, retry_s: float) -> str:
    verdict = "proved" if outcome == "pass" else f"still {outcome}"
    return f"retry: {name} first attempt undecided after {first_s:.2f}s; isolated retry {verdict} after {retry_s:.2f}s"


def _executor_kwargs(workers: int) -> dict[str, object]:
    kwargs: dict[str, object] = {"max_workers": workers}
    if "max_tasks_per_child" in inspect.signature(concurrent.futures.ProcessPoolExecutor.__init__).parameters:
        kwargs["max_tasks_per_child"] = 1
    return kwargs


def _run_first_attempts(
    task_specs: list[tuple[str, object]], workers: int, allow_retry: bool = False
) -> tuple[dict[str, tuple[str, object, str, tuple[int, str] | None, float]], dict[str, dict]]:
    with concurrent.futures.ProcessPoolExecutor(**_executor_kwargs(workers)) as pool:
        entries = list(pool.map(_run_proof_task, task_specs, itertools.repeat(0), itertools.repeat(1 if workers > 1 else None)))
    results = {entry[0]: entry for entry in entries}
    decisions = {
        name: decide([{"status": _status(entry), "duration_ms": entry[4] * 1000.0}], allow_retry=allow_retry)
        for name, entry in results.items()
    }
    return results, decisions


def _retry_undecided(
    order: list[str],
    specs: dict[str, tuple[str, object]],
    results: dict[str, tuple[str, object, str, tuple[int, str] | None, float]],
    decisions: dict[str, dict],
    retry_timeout_ms: int,
) -> list[tuple[str, float, str, float]]:
    retried: list[tuple[str, float, str, float]] = []
    for name in order:
        if decisions[name]["outcome"] != "retry":
            continue
        first_s = results[name][4]
        reason = results[name][3][1] if results[name][3] else "unknown"
        print(format_retry_start(name, first_s, reason, retry_timeout_ms))
        retry = _run_proof_task(specs[name], retry_timeout_ms)
        retry_s = retry[4]
        decision = decide(
            [
                {"status": _status(results[name]), "duration_ms": first_s * 1000.0},
                {"status": _status(retry), "duration_ms": retry_s * 1000.0},
            ],
            allow_retry=retry_timeout_ms > 0,
        )
        results[name] = retry
        decisions[name] = decision
        retried.append((name, first_s, decision["outcome"], retry_s))
    return retried


def _selected_tasks(argv: list[str], task_specs: list[tuple[str, object]]) -> list[tuple[str, object]]:
    only: set[str] | None = None
    for index, arg in enumerate(argv):
        if arg == "--only" and index + 1 < len(argv):
            only = {name for name in argv[index + 1].split(",") if name}
    if only is None:
        return task_specs
    known = {spec[0] for spec in task_specs}
    unknown = sorted(only - known)
    if unknown:
        raise CheckError(3, f"drift: unknown proof task(s) {unknown}")
    return [spec for spec in task_specs if spec[0] in only]


def main() -> int:
    print(f"tool: z3 {z3.get_version_string()}")
    anchors()
    tables = parse_tables(read("src/tax/core/params-years.ts"))
    # Ordered longest-processing-time-first (LPT) to minimize pool tail latency.
    task_specs = [
        ("form_1116", None),
        ("form_1116_baskets", None),
        ("form_6251", None),
        ("printed_tariff", None),
        ("tapers", None),
        ("form_8606", None),
        ("qbi_multi", None),
        ("qbi_sstb_loss", None),
        ("qbi_aggregation", None),
        ("qbi", tables),
        ("social_security", None),
        ("form_8582_activities", None),
        ("minimal_drop_and_bun_check", tables),
        ("eic", None),
        ("form_8839", None),
        ("form_2441", None),
        ("form_8962", None),
        ("schedule_a", tables),
        ("hsa", None),
        ("composed_federal", tables),
        ("continuity", None),
        ("state_cliffs", None),
        ("state_ostc", None),
        ("state_ptet", None),
        ("state_community_property", None),
        ("state_brackets", None),
        ("state_apportionment_ratio", None),
        ("state_part_year_methods", None),
        ("state_move_dates", None), ("state_muni_interest", None), ("state_dependent_care_benefits", None),
        ("federal_worksheets", tables),
        ("deduction_credit_worksheets", None),
        ("supplemental_income_worksheets", None),
        ("federal_worksheet_gaps", None),
        ("federal_gaps_sweep", None),
        ("specialty_income_calculators", None),
        ("deduction_election_calculators", None),
        ("oil_gas_fixed_point", None), ("business_loss_qbi_credit_calculators", None), ("form_collection_expansion", None), ("core_federal_sync", None), ("credits_forms_sync", None),
        ("form_8582", None),
        ("dependent_credits", None),
        ("form_8880", None),
        ("form_8863", None),
        ("form_2210", None),
        ("obbb", None),
        ("se", None),
        ("form_8959", None),
        ("form_8960", None),
        ("form_8949_adjustments", None),
        *((name, None) for name in RECONCILER_PROOFS),
        ("credit_waterfall", None),
        ("loss_amendment_federal", None),
        ("schedule_d", None),
        ("federal_conservation", None),
        ("qdcg_wd_bounds", None),
        ("qdcg_cents", None),
        ("qdcg_wd_joint", None),
        ("schedule_d_worksheet", None),
    ]
    task_specs = _selected_tasks(sys.argv[1:], task_specs)
    workers = env_int("TAXHARNESS_Z3_WORKERS", min(8, os.cpu_count() or 4))
    retry_timeout_ms = env_int("TAXHARNESS_Z3_RETRY_TIMEOUT_MS", 0, minimum=0)
    print(f"pool: {workers} worker(s), default timeout {env_int('TAXHARNESS_Z3_TIMEOUT_MS', 180_000)} ms, retry timeout {retry_timeout_ms} ms")

    order = [spec[0] for spec in task_specs]
    specs = {spec[0]: spec for spec in task_specs}
    results, decisions = _run_first_attempts(task_specs, workers, allow_retry=retry_timeout_ms > 0)

    hard_failure = next((name for name in order if decisions[name]["outcome"] == "fail"), None)
    retried: list[tuple[str, float, str, float]] = []
    if hard_failure is None:
        retried = _retry_undecided(order, specs, results, decisions, retry_timeout_ms)

    for name in order:
        out = results[name][2]
        if out:
            print(out, end="")
    for name, first_s, outcome, retry_s in retried:
        print(format_retry_summary(name, first_s, outcome, retry_s))

    failure = hard_failure or next((name for name in order if results[name][3] is not None), None)
    if failure is not None:
        err = results[failure][3]
        raise CheckError(err[0], err[1])
    if retried:
        names = ", ".join(name for name, _, _, _ in retried)
        raise CheckError(1, f"FAIL retry: proof(s) timed out on first attempt and required retry: {names}")
    print("RESULT ok")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except CheckError as exc:
        print(exc)
        raise SystemExit(exc.code) from exc
