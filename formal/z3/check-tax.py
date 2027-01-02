#!/usr/bin/env python3
"""Z3 proofs for federal integer-cent tax worksheets.

Prints RESULT ok and exits 0 when every theorem holds, every mutant is caught,
the known rounding findings still reproduce, and the single Z3 AST matches src/tax/.
`--only task[,task]` runs a subset (used by the retry-policy test).
"""

from __future__ import annotations

import concurrent.futures
import contextlib
import importlib
import inspect
import io
import itertools
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
Z3_DIR = HERE

if str(Z3_DIR) not in sys.path:
    sys.path.append(str(Z3_DIR))

import proof_cache  # noqa: E402
from z3_bootstrap import ensure_z3  # noqa: E402


ensure_z3(Path(__file__).resolve(), HERE.parent / ".venv")

import z3  # noqa: E402

from common import CheckError, env_int, expect_counterexample, parse_tables, prove, read, set_race_threads, set_timeout_floor_ms  # noqa: E402
from reconciler_tasks import RECONCILER_PROOFS  # noqa: E402
from retry_policy import classify, decide  # noqa: E402

_PROVE_PAIR_TASKS = {
    "form_1116": ("form_1116", "prove_form_1116"),
    "form_1116_baskets": ("form_1116_baskets", "prove_form_1116_baskets"),
    "form_6251": ("form_6251", "prove_form_6251"),
    "form_8606": ("form_8606", "prove_form_8606"),
    "form_2210": ("form_2210", "prove_form_2210"),
    "form_2441": ("form_2441", "prove_form_2441"),
    "obbb": ("obbb", "prove_obbb_deductions"),
    "qbi_multi": ("form_8995a", "prove_qbi_multi_trade"),
    "qbi_sstb_loss": ("form_8995a", "prove_qbi_sstb_loss"),
    "qbi_aggregation": ("form_8995a", "prove_qbi_aggregation"),
    "form_8582_activities": ("form_8582", "prove_form_8582_activities"),
    "form_8962": ("form_8962", "prove_form_8962"),
    "social_security": ("social_security", "prove_social_security"),
    "eic": ("eic", "prove_eic"),
    "form_8839": ("form_8839", "prove_form_8839"),
    "form_8863": ("form_8863", "prove_form_8863"),
    "form_8880": ("form_8880", "prove_form_8880"),
    "form_8959": ("form_8959", "prove_form_8959"),
    "form_8960": ("form_8960", "prove_form_8960"),
    "form_8949_adjustments": ("form_8949_adjustments", "prove_form_8949_adjustments"),
    "credit_waterfall": ("credit_waterfall", "prove_credit_waterfall"),
    "loss_amendment_federal": ("loss_amendment_tasks", "prove_loss_amendment_federal"),
    **RECONCILER_PROOFS,
}


_REPLAY_TASKS = {
    "state_ostc": ("state_ostc", "prove_state_ostc", "replay_state_ostc"),
    "state_ostc_eligibility": ("state_ostc_eligibility", "prove_state_ostc_eligibility", "replay_state_ostc_eligibility"),
    "state_ptet": ("state_ptet", "prove_state_ptet", "replay_state_ptet"),
    "state_community_property": ("state_community_property", "prove_state_community_property", "replay_state_community_property"),
    "state_brackets": ("state_brackets", "prove_state_brackets", "replay_state_brackets"),
    "state_apportionment_input_conflict": ("state_apportionment_input_conflict", "prove_state_apportionment_input_conflict", "replay_state_apportionment_input_conflict"),
    "state_apportionment_ratio": ("state_apportionment_ratio", "prove_state_apportionment_ratio", "replay_state_apportionment_ratio"),
    "state_apportionment_summary": ("state_apportionment_summary", "prove_state_apportionment_summary", "replay_state_apportionment_summary"),
    "state_apportionment": ("state_apportionment", "prove_state_apportionment", "replay_state_apportionment"),
    "state_part_year_methods": ("state_part_year_methods", "prove_state_part_year_methods", "replay_state_part_year_methods"),
    "state_move_dates": ("state_move_dates", "prove_state_move_dates", "replay_state_move_dates"),
    "state_muni_interest": ("state_muni_interest", "prove_state_muni_interest", "replay_state_muni_interest"),
    "state_estimated_payments": ("state_estimated_payments", "prove_state_estimated_payments", "replay_state_estimated_payments"),
    "state_withholding": ("state_withholding", "prove_state_withholding", "replay_state_withholding"),
    "state_own_refund": ("state_own_refund", "prove_state_own_refund", "replay_state_own_refund"),
    "state_reciprocity": ("state_reciprocity", "prove_state_reciprocity", "replay_state_reciprocity"),
    "state_northeast_helpers": ("state_northeast_helpers", "prove_state_northeast_helpers", "replay_state_northeast_helpers"),
    "state_schedule_helpers": ("state_schedule_helpers", "prove_state_schedule_helpers", "replay_state_schedule_helpers"),
    "state_casualty_loss": ("state_casualty_loss", "prove_state_casualty_loss", "replay_state_casualty_loss"),
    "state_dependent_care_benefits": ("state_dependent_care_benefits", "prove_state_dependent_care_benefits", "replay_state_dependent_care_benefits"),
    "state_pre_obbba_dependent_care": ("state_pre_obbba_dependent_care", "prove_state_pre_obbba_dependent_care", "replay_state_pre_obbba_dependent_care"),
    "federal_worksheet_gaps": ("federal_worksheet_gaps", "prove_federal_worksheet_gaps", "replay_federal_worksheet_gaps"),
    "federal_gaps_sweep": ("federal_gaps_sweep", "prove_federal_gaps_sweep", "replay_federal_gaps_sweep"),
    "specialty_income_calculators": ("specialty_income_calculators", "prove_specialty_income_calculators", "replay_specialty_income_calculators"),
    "deduction_election_calculators": ("deduction_election_calculators", "prove_deduction_election_calculators", "replay_deduction_election_calculators"),
    "oil_gas_fixed_point": ("oil_gas_fixed_point", "prove_oil_gas_fixed_point", "replay_oil_gas_fixed_point"),
    "business_loss_qbi_credit_calculators": ("business_loss_qbi_credit_calculators", "prove_business_loss_qbi_credit_calculators", "replay_business_loss_qbi_credit_calculators"),
    "form_collection_expansion": ("form_collection_expansion", "prove_form_collection_expansion", "replay_form_collection_expansion"),
    "federal_state_allocations": ("federal_state_allocations", "prove_federal_state_allocations", "replay_federal_state_allocations"),
    "safe_harbor_calculators": ("safe_harbor_calculators", "prove_safe_harbor_calculators", "replay_safe_harbor_calculators"),
    "section_501c18d": ("section_501c18d", "prove_section_501c18d", "replay_section_501c18d"),
    "form_1099r_helpers": ("form_1099r_helpers", "prove_form_1099r_helpers", "replay_form_1099r_helpers"),
    "form_8962_helpers": ("form_8962_helpers", "prove_form_8962_helpers", "replay_form_8962_helpers"),
    "health_giving_calculators": ("health_giving_calculators", "prove_health_giving_calculators", "replay_health_giving_calculators"),
    "w2_local_withholding": ("w2_local_withholding", "prove_w2_local_withholding", "replay_w2_local_withholding"),
    "form_1040_balance": ("form_1040_balance", "prove_form_1040_balance", "replay_form_1040_balance"),
    "form_8962_merge": ("form_8962_merge", "prove_form_8962_merge", "replay_form_8962_merge"),
    "household_credits": ("household_credits", "prove_household_credits", "replay_household_credits"),
    "holding_period": ("holding_period", "prove_holding_period", "replay_holding_period"),
    "carryover_pass_through": ("carryover_pass_through", "prove_carryover_pass_through", "replay_carryover_pass_through"),
    "carryover_vintage_merge": ("carryover_vintage_merge", "prove_carryover_vintage_merge", "replay_carryover_vintage_merge"),
    "carryover_ledger_entries": ("carryover_ledger_entries", "prove_carryover_ledger_entries", "replay_carryover_ledger_entries"),
    "carryover_ledger": ("carryover_ledger", "prove_carryover_ledger", "replay_carryover_ledger"),
}

_ZERO_ARG_TASKS = {
    "schedule_d": ("schedule_d", "prove_schedule_d"),
    "continuity": ("continuity", "prove_continuity"),
    "state_cliffs": ("bun_sync_state_cliffs", "prove_state_cliffs"),
    "deduction_credit_worksheets": ("bun_sync_worksheets", "prove_deduction_credit_worksheets"),
    "supplemental_income_worksheets": ("bun_sync_worksheets", "prove_supplemental_income_worksheets"),
    "form_8582": ("form_8582", "prove_form_8582"),
    "qdcg_cents": ("qdcg", "prove_qdcg_cents"),
    "schedule_d_worksheet": ("schedule_d_worksheet", "prove_schedule_d_worksheet"),
    "qdcg_wd_joint": ("qdcg", "prove_qdcg_wd_joint"),
    "qdcg_wd_bounds": ("qdcg", "prove_qdcg_wd_bounds"),
    "hsa": ("form_8889", "prove_hsa"),
    "dependent_credits": ("dependent_credits", "prove_dependent_credits"),
    "se": ("se", "prove_se"),
    "tapers": ("tapers", "prove_tapers"),
    "printed_tariff": ("printed_tariff", "prove_printed_tariff"),
    "core_federal_sync": ("core_federal_sync_tasks", "prove_core_federal_sync"),
    "credits_forms_sync": ("credits_forms_sync_tasks", "prove_credits_forms_sync"),
    "capital_deferral_sync": ("capital_deferral_sync_tasks", "prove_capital_deferral_sync"),
    "credit_carryover_sync": ("credit_carryover_sync_tasks", "prove_credit_carryover_sync"),
    "business_deductions_sync": ("business_deductions_sync_tasks", "prove_business_deductions_sync"),
    "capital_assets_sync": ("capital_assets_sync_tasks", "prove_capital_assets_sync"),
    "business_property_sync": ("business_property_sync_tasks", "prove_business_property_sync"),
    "individual_return_sync": ("individual_return_sync_tasks", "prove_individual_return_sync"),
}

_TABLE_ARG_TASKS = {
    "composed_federal": ("bun_sync_composed", "prove_composed_federal"),
    "federal_worksheets": ("bun_sync_federal_worksheets", "prove_federal_worksheets"),
    "qbi": ("form_8995a", "prove_qbi"),
    "schedule_a": ("schedule_a", "prove_schedule_a"),
}


def _load_attr(module_name: str, attr_name: str):
    return getattr(importlib.import_module(module_name), attr_name)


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
                proof_cache.reuse(name, None, prove_conservation)
            elif name in _ZERO_ARG_TASKS:
                mod_name, fn_name = _ZERO_ARG_TASKS[name]
                proof_cache.reuse(name, None, _load_attr(mod_name, fn_name))
            elif name in _TABLE_ARG_TASKS:
                mod_name, fn_name = _TABLE_ARG_TASKS[name]
                proof_cache.reuse(name, arg, lambda: _load_attr(mod_name, fn_name)(arg))
            elif name in _REPLAY_TASKS:
                mod_name, prove_name, replay_name = _REPLAY_TASKS[name]
                mod = importlib.import_module(mod_name)
                proof_cache.reuse(f"{name}:{prove_name}", None, getattr(mod, prove_name))
                getattr(mod, replay_name)()
            elif name in _PROVE_PAIR_TASKS:
                mod_name, fn_name = _PROVE_PAIR_TASKS[name]
                proof_cache.reuse(name, None, lambda: _load_attr(mod_name, fn_name)(prove, expect_counterexample))
            elif name == "minimal_drop_and_bun_check":
                from bun_sync import bun_check
                from qdcg import minimal_whole_dollar_drop
                entry = proof_cache.lookup("minimal_whole_dollar_drop", arg)
                if entry is not None:
                    proof_cache.replay("minimal_whole_dollar_drop", entry)
                    witness_val = entry["value"]
                elif not proof_cache.enabled():
                    witness_val = minimal_whole_dollar_drop(arg)
                else:
                    with proof_cache.capture() as captured:
                        witness_val = minimal_whole_dollar_drop(arg)
                    proof_cache.finish("minimal_whole_dollar_drop", arg, witness_val, captured)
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
    from anchors import anchors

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
        ("state_ostc_eligibility", None),
        ("state_ptet", None),
        ("state_community_property", None),
        ("state_brackets", None),
        ("state_apportionment_input_conflict", None),
        ("state_apportionment_ratio", None),
        ("state_apportionment_summary", None),
        ("state_apportionment", None),
        ("state_part_year_methods", None),
        ("state_move_dates", None), ("state_muni_interest", None), ("state_own_refund", None), ("state_estimated_payments", None), ("state_withholding", None), ("state_casualty_loss", None), ("state_dependent_care_benefits", None), ("state_pre_obbba_dependent_care", None),
        ("state_reciprocity", None), ("state_northeast_helpers", None), ("state_schedule_helpers", None),
        ("federal_worksheets", tables),
        ("deduction_credit_worksheets", None),
        ("supplemental_income_worksheets", None),
        ("federal_worksheet_gaps", None),
        ("federal_gaps_sweep", None),
        ("specialty_income_calculators", None),
        ("deduction_election_calculators", None),
        ("oil_gas_fixed_point", None), ("business_loss_qbi_credit_calculators", None), ("form_collection_expansion", None), ("federal_state_allocations", None), ("safe_harbor_calculators", None), ("section_501c18d", None), ("form_1099r_helpers", None), ("form_8962_helpers", None), ("health_giving_calculators", None), ("w2_local_withholding", None), ("form_1040_balance", None), ("form_8962_merge", None), ("household_credits", None), ("holding_period", None), ("carryover_pass_through", None), ("carryover_vintage_merge", None), ("carryover_ledger_entries", None), ("carryover_ledger", None), ("core_federal_sync", None), ("credits_forms_sync", None), ("capital_deferral_sync", None), ("credit_carryover_sync", None), ("business_deductions_sync", None), ("capital_assets_sync", None), ("business_property_sync", None), ("individual_return_sync", None),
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

    failure = hard_failure or next((name for name in order if results[name][3] is not None), None)
    # The failing task prints last, so its last finished proof sits next to the error and survives log capping.
    for name in sorted(order, key=lambda task: task == failure):
        out = results[name][2]
        if out:
            print(out, end="")
    for name, first_s, outcome, retry_s in retried:
        print(format_retry_summary(name, first_s, outcome, retry_s))

    if failure is not None:
        err = results[failure][3]
        raise CheckError(err[0], f"{err[1]} [task {failure}]")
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
