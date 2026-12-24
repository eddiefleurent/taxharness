"""Shared Z3 solver helpers, integer-cent rounding primitives, and tax-year constants."""

from __future__ import annotations

from z3 import And as And, BoolVal as BoolVal, If as If, Ints as Ints, IntVal as IntVal, is_false as is_false, simplify as simplify

import os
import re
import threading
import time
from pathlib import Path

from z3 import (
    AstRef, Context, Solver, Then, Z3Exception,
    is_true, main_ctx, sat, unsat,
)

from z3_rounding import (
    CheckError as CheckError, TAX_TABLE_CEILING as TAX_TABLE_CEILING,
    _abs as _abs, _alloc_prop_exact_z3 as _alloc_prop_exact_z3, _alloc_prop_z3 as _alloc_prop_z3, _line_nonneg as _line_nonneg,
    _line_signed as _line_signed, _max0 as _max0, _min2 as _min2,
    _round_div_rel as _round_div_rel, _round_nonneg as _round_nonneg,
    bracket_num_z3 as bracket_num_z3, concrete_cents as concrete_cents,
    concrete_values as concrete_values, nonnegative_line as nonnegative_line,
    ordered_edges as ordered_edges, overlap as overlap, rate_nonnegative as rate_nonnegative,
    z3_abs as z3_abs, z3_apply as z3_apply, z3_base as z3_base, z3_line as z3_line,
    z3_midpoint as z3_midpoint, z3_round_half_up_nonneg as z3_round_half_up_nonneg,
    z3_signed_dollars as z3_signed_dollars, z3_signed_half_up as z3_signed_half_up,
    zmax as zmax, zmin as zmin,
)

HERE = Path(__file__).resolve().parents[1]
ROOT = HERE.parents[0]
O_PCT = [10, 12, 22, 24, 32, 35, 37]
L_PCT = [0, 15, 20]
WITNESS_YEAR = 2022
WITNESS_STATUS = "mfs"
WITNESS_PA = 334
WITNESS_DROP = 100
Z3_SOLVER_VERSION = "5.4.1.0"
Z3_SOLVER_PIN = f"z3-solver=={Z3_SOLVER_VERSION}"


def env_int(name: str, default: int, minimum: int = 1) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw)
    except ValueError:
        raise CheckError(3, f"drift: {name}={raw!r} is not an integer") from None
    if value < minimum:
        raise CheckError(3, f"drift: {name}={value} is below the minimum {minimum}")
    return value


# Default solver budgets; CI and loaded laptops can tune them without a code change.
DEFAULT_PROOF_TIMEOUT_MS = env_int("TAXHARNESS_Z3_TIMEOUT_MS", 180_000)
DEFAULT_MUTANT_TIMEOUT_MS = env_int("TAXHARNESS_Z3_MUTANT_TIMEOUT_MS", 60_000)
FAST_PATH_TIMEOUT_MS = env_int("TAXHARNESS_Z3_FAST_PATH_MS", 200, minimum=0)
_TIMEOUT_FLOOR_MS = 0
_RACE_THREADS: int | None = None


def set_race_threads(limit: int | None) -> None:
    global _RACE_THREADS
    _RACE_THREADS = None if limit is None else max(1, int(limit))


def _effective_race_threads(strategy_count: int) -> int:
    raw = os.environ.get("TAXHARNESS_Z3_RACE_THREADS")
    if raw is not None and raw.strip() != "":
        return min(strategy_count, env_int("TAXHARNESS_Z3_RACE_THREADS", strategy_count, minimum=1))
    if _RACE_THREADS is not None:
        return min(strategy_count, _RACE_THREADS)
    return strategy_count


def set_timeout_floor_ms(ms: int) -> None:
    """Raise every later solver call to at least ``ms``.

    The isolated retry sets this to its larger budget so that proofs with an
    explicit (possibly smaller) timeout still get the full uncontended budget.
    """
    global _TIMEOUT_FLOOR_MS
    _TIMEOUT_FLOOR_MS = max(0, int(ms))


def _budget(requested: int | None, default: int) -> int:
    base = default if requested is None else int(requested)
    return max(base, _TIMEOUT_FLOOR_MS)


def read(rel: str) -> str:
    return (ROOT / rel).read_text()

def parse_tables(text: str) -> list[dict]:
    pattern = re.compile(
        r"(20\d\d):\s*\{.*?byStatus:\s*\{(.*?)\n  \},",
        re.S,
    )
    row = re.compile(
        r"(mfj|single|hoh|mfs):\s*status\(\s*([\d_]+)\s*,\s*\[([^\]]+)\]\s*,\s*\[([^\]]+)\]\s*,\s*\[([^\]]+)\]"
    )
    tables = []
    for year_match in pattern.finditer(text):
        year = int(year_match.group(1))
        for status, std_ded, ordinary, ltcg, qbi in row.findall(year_match.group(2)):
            o_edges = [int(part.replace("_", "")) * 100 for part in ordinary.split(",")]
            l_edges = [int(part.replace("_", "")) * 100 for part in ltcg.split(",")]
            qbi_pair = [int(part.replace("_", "")) * 100 for part in qbi.split(",")]
            if len(qbi_pair) != 2:
                raise CheckError(3, f"drift: bad QBI pair for {year} {status}")
            tables.append({
                "year": year,
                "status": status,
                "stdDed": int(std_ded.replace("_", "")) * 100,
                "ordinary": o_edges,
                "ltcg": l_edges,
                "threshold": qbi_pair[0],
                "phase": qbi_pair[1],
            })
    if len(tables) != 20:
        raise CheckError(3, f"drift: parsed {len(tables)} bracket rows, expected 20")
    for table in tables:
        if len(table["ordinary"]) != 6 or len(table["ltcg"]) != 2:
            raise CheckError(3, f"drift: bad edge count for {table['year']} {table['status']}")
        edges = table["ordinary"] + table["ltcg"]
        if any(edge <= 0 for edge in edges):
            raise CheckError(3, f"drift: nonpositive bracket edge in {table['year']} {table['status']}")
        if table["ordinary"] != sorted(set(table["ordinary"])) or table["ltcg"] != sorted(set(table["ltcg"])):
            raise CheckError(3, f"drift: bracket edges are not strictly increasing for {table['year']} {table['status']}")
        if table["threshold"] <= 0 or table["phase"] <= 0:
            raise CheckError(3, f"drift: nonpositive QBI threshold or phase for {table['year']} {table['status']}")
    print(f"brackets: {len(tables)} year/status rows, edges strictly increasing, QBI phase rows parsed")
    return tables


def _verify_sat_model(model, constraints: list) -> None:
    for constraint in constraints:
        verdict = model.eval(constraint, model_completion=True)
        if not is_true(verdict):
            raise CheckError(1, f"unsound sat model: constraint evaluated to {verdict}")


class _ContextTranslatingModel:
    def __init__(self, model, ctx: Context) -> None:
        self._model = model
        self._ctx = ctx

    def _to_local(self, item):
        return item.translate(self._ctx) if isinstance(item, AstRef) and item.ctx != self._ctx else item

    def _to_main(self, value):
        target_ctx = main_ctx()
        return value.translate(target_ctx) if isinstance(value, AstRef) and value.ctx != target_ctx else value

    def eval(self, expr, model_completion: bool = False):
        return self._to_main(self._model.eval(self._to_local(expr), model_completion=model_completion))

    def decls(self):
        return [self._to_main(decl) for decl in self._model.decls()]

    def __getitem__(self, item):
        return self._to_main(self._model[self._to_local(item)])

    def __iter__(self):
        return iter(self.decls())

    def __len__(self) -> int:
        return len(self._model)

    def __str__(self) -> str:
        return str(self._model)

    def __repr__(self) -> str:
        return repr(self._model)


class _ContextTranslatingSolver:
    def __init__(self, solver, ctx: Context) -> None:
        self._solver = solver
        self._ctx = ctx

    def model(self):
        return _ContextTranslatingModel(self._solver.model(), self._ctx)

    def reason_unknown(self) -> str:
        return self._solver.reason_unknown()


def _make_tactic_solver(tactic, ctx: Context | None = None):
    if tactic is None:
        return Solver() if ctx is None else Solver(ctx=ctx)
    if isinstance(tactic, (tuple, list)):
        return Then(*tactic).solver() if ctx is None else Then(*tactic, ctx=ctx).solver()
    return tactic.solver()


def _run_single_solver(constraints: list, budget: int, tactic=None, ctx: Context | None = None):
    solver = _make_tactic_solver(tactic, ctx=ctx)
    solver.set("timeout", budget)
    solver.add(constraints)
    result = solver.check()
    if result == sat:
        _verify_sat_model(solver.model(), constraints)
    return result, solver


def _race_solve(constraints: list, budget: int, tactic=None):
    started = time.perf_counter()
    if FAST_PATH_TIMEOUT_MS > 0:
        fast_budget = min(FAST_PATH_TIMEOUT_MS, budget)
        result, solver = _run_single_solver(constraints, fast_budget, tactic=tactic)
        if result in (sat, unsat):
            return result, solver
        if budget <= FAST_PATH_TIMEOUT_MS:
            raise CheckError(1, f"solver timeout or unknown: {solver.reason_unknown()}")

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    remaining_ms = max(1, budget - elapsed_ms)

    strategies: list[tuple[int, Context, list, object]] = []
    if tactic is None or isinstance(tactic, (tuple, list)):
        ctx0 = Context()
        c0 = [c.translate(ctx0) for c in constraints]
        strategies.append((0, ctx0, c0, lambda ctx=ctx0, t=tactic: _make_tactic_solver(t, ctx=ctx)))
    else:
        strategies.append((0, main_ctx(), constraints, tactic.solver))

    ctx1 = Context()
    c1 = [c.translate(ctx1) for c in constraints]

    def _make_arith2(ctx=ctx1):
        slv = Solver(ctx=ctx)
        slv.set("smt.arith.solver", 2)
        return slv

    strategies.append((1, ctx1, c1, _make_arith2))

    ctx2 = Context()
    c2 = [c.translate(ctx2) for c in constraints]
    strategies.append((
        2,
        ctx2,
        c2,
        lambda ctx=ctx2: Then("simplify", "propagate-values", "solve-eqs", "smt", ctx=ctx).solver(),
    ))

    concurrency = _effective_race_threads(len(strategies))
    if concurrency <= 1:
        seq_reasons: list[str] = []
        probe_ms = min(2_000, remaining_ms // (len(strategies) * 2))
        attempts: list[tuple[tuple[int, Context, list, object], int | None]] = (
            [(strategies[1], probe_ms), (strategies[2], probe_ms)] if probe_ms >= 50 and len(strategies) >= 3 else []
        ) + [(entry, None) for entry in strategies]
        full_seen = 0
        for (_, ctx, local_c, make_slv), fixed_ms in attempts:
            cap_ms = fixed_ms if fixed_ms is not None else max(1, max(1, budget - int((time.perf_counter() - started) * 1000)) // (len(strategies) - full_seen))
            full_seen += fixed_ms is None
            try:
                slv = make_slv()
                slv.set("timeout", cap_ms)
                slv.add(local_c)
                res = slv.check()
                if res == sat:
                    _verify_sat_model(slv.model(), local_c)
                if res in (sat, unsat):
                    return res, (slv if ctx is main_ctx() else _ContextTranslatingSolver(slv, ctx))
                if fixed_ms is None:
                    seq_reasons.append(slv.reason_unknown())
            except (Z3Exception, RuntimeError) as exc:
                if fixed_ms is None:
                    seq_reasons.append(str(exc))
        detail = "; ".join(seq_reasons) if seq_reasons else "unknown"
        raise CheckError(1, f"solver timeout or unknown: {detail}")

    active_strategies = strategies[:concurrency]
    lock = threading.Lock()
    done = threading.Event()
    winner: dict[str, object] = {"result": None, "solver": None, "idx": None}
    reasons: list[str] = []
    errors: list[CheckError] = []

    def _interrupt_losers(winner_idx: int) -> None:
        for other_idx, other_ctx, _, _ in active_strategies:
            if other_idx != winner_idx:
                # Z3_interrupt raises Z3Exception(b'canceled') once a losing
                # context has recorded the cancellation; interrupting losers
                # is best-effort cleanup and must never lose the winner.
                try:
                    other_ctx.interrupt()
                except Z3Exception as exc:
                    if "canceled" not in str(exc):
                        raise

    def _worker(idx: int, ctx: Context, local_constraints: list, make_solver) -> None:
        try:
            if done.is_set():
                return
            slv = make_solver()
            if done.is_set():
                return
            slv.set("timeout", remaining_ms)
            slv.add(local_constraints)
            with lock:
                if done.is_set():
                    return
            res = slv.check()
            if done.is_set():
                return
            if res == sat:
                _verify_sat_model(slv.model(), local_constraints)
            if res in (sat, unsat):
                with lock:
                    if winner["result"] is None:
                        winner["result"] = res
                        winner["solver"] = slv if ctx is main_ctx() else _ContextTranslatingSolver(slv, ctx)
                        winner["idx"] = idx
                        done.set()
                        _interrupt_losers(idx)
            else:
                with lock:
                    reasons.append(slv.reason_unknown())
        except CheckError as exc:
            with lock:
                errors.append(exc)
        except (Z3Exception, RuntimeError) as exc:
            with lock:
                reasons.append(str(exc))

    threads = [
        threading.Thread(target=_worker, args=(idx, ctx, local_c, make_slv), daemon=True)
        for idx, ctx, local_c, make_slv in active_strategies
    ]
    for thread in threads:
        thread.start()
    while any(thread.is_alive() for thread in threads):
        if done.is_set():
            with lock:
                win_idx = winner["idx"]
            if isinstance(win_idx, int):
                _interrupt_losers(win_idx)
        for thread in threads:
            if thread.is_alive():
                thread.join(timeout=0.005)

    if winner["result"] is not None:
        return winner["result"], winner["solver"]
    if errors:
        raise errors[0]
    detail = "; ".join(reasons) if reasons else "unknown"
    raise CheckError(1, f"solver timeout or unknown: {detail}")


def solve(constraints: list, timeout_ms: int | None = None):
    return _race_solve(constraints, _budget(timeout_ms, DEFAULT_PROOF_TIMEOUT_MS), tactic=None)


def prove(name: str, constraints: list, timeout_ms: int | None = None, tactic=None) -> None:
    budget = _budget(timeout_ms, DEFAULT_PROOF_TIMEOUT_MS)
    result, solver = _race_solve(constraints, budget, tactic=tactic)
    if result != unsat:
        model = solver.model()
        bits = " ".join(f"{decl.name()}={model[decl]}" for decl in model.decls())
        raise CheckError(1, f"FAIL proof {name}: {bits}")
    print(f"prove: {name}")


def expect_counterexample(name: str, constraints: list, timeout_ms: int | None = None) -> str:
    result, solver = solve(constraints, _budget(timeout_ms, DEFAULT_MUTANT_TIMEOUT_MS))
    if result != sat:
        raise CheckError(2, f"FAIL mutant {name}: the broken worksheet still satisfied the property")
    model = solver.model()
    bits = " ".join(f"{decl.name()}={model[decl]}" for decl in sorted(model.decls(), key=lambda item: item.name()))
    print(f"mutant: {name} -> {bits}")
    return bits


ROUNDING_MODES = ("cents", "wholeDollar")
SCHEDULE_A_EXPENSES = (
    "stateAndLocalTaxesCents", "medicalExpensesCents", "charitableCashCents",
    "charitableNonCashCents", "mortgageInterestCents", "otherItemizedCents",
)
HSA_LIMITS = {
    2022: (365_000, 730_000), 2023: (385_000, 775_000), 2024: (415_000, 830_000),
    2025: (430_000, 855_000), 2026: (440_000, 875_000),
}
OASDI_BASES = {
    2022: 14_700_000, 2023: 16_020_000, 2024: 16_860_000, 2025: 17_610_000, 2026: 18_450_000,
}
SALT_LIMITS = {
    2022: ((1_000_000, 1_000_000, 0, 0, 1), (500_000, 500_000, 0, 0, 1)),
    2023: ((1_000_000, 1_000_000, 0, 0, 1), (500_000, 500_000, 0, 0, 1)),
    2024: ((1_000_000, 1_000_000, 0, 0, 1), (500_000, 500_000, 0, 0, 1)),
    2025: ((4_000_000, 1_000_000, 50_000_000, 30, 1), (4_000_000, 1_000_000, 25_000_000, 30, 2)),
    2026: ((4_040_000, 1_000_000, 50_500_000, 30, 1), (4_040_000, 1_000_000, 25_250_000, 30, 2)),
}
