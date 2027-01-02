"""Statutory indexing policy, amendment precedence and drift classification."""

from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or

from common import expect_counterexample, prove
from graduated_replay import replay_bun_cases
from param_indexing_cases import param_indexing_sync_cases, param_indexing_sync_expected


def prove_param_indexing() -> None:
    current_year, switch_year, before, after, expected = [Int(n) for n in ("current_year", "switch_year", "before", "after", "expected")]
    mode = Int("amendment_mode")
    indexed, has_switch, old_exists, new_exists, callback = [
        Bool(n) for n in ("indexed", "has_switch", "old_exists", "new_exists", "callback")
    ]
    no_rule, numeric, added, removed, unchanged, predicate = range(6)
    clean, mismatch, addition, removal, stale, frozen_change = range(6)

    def model(mutant=""):
        switch_active = current_year >= switch_year if mutant == "index_at_threshold" else current_year > switch_year
        effective = Or(indexed, And(has_switch, switch_active))
        amendment_matches = If(mode == numeric, And(new_exists, after == expected),
                               If(mode == added, And(Not(old_exists), new_exists),
                                  If(mode == removed, And(old_exists, Not(new_exists)),
                                     If(mode == unchanged, And(old_exists, new_exists, before == after), callback))))
        default = If(Not(old_exists), addition, If(Not(new_exists), removal,
                     If(effective, If(before == after, stale, clean),
                        If(before != after, frozen_change if mutant != "permit_frozen_change" else clean, clean))))
        has_amendment = And(mode != no_rule, mutant != "ignore_amendment")
        reason = If(Not(Or(old_exists, new_exists)), clean, If(has_amendment, If(amendment_matches, clean, mismatch), default))
        return effective, reason

    def law(result):
        effective, reason = result
        observed = Or(old_exists, new_exists)
        plain = mode == no_rule
        both = And(old_exists, new_exists)
        return And(
            Implies(And(Not(indexed), Or(Not(has_switch), current_year <= switch_year)), Not(effective)),
            Implies(Or(indexed, And(has_switch, current_year > switch_year)), effective),
            Implies(Not(observed), reason == clean),
            Implies(And(plain, observed), And(
                (reason == addition) == And(Not(old_exists), new_exists),
                (reason == removal) == And(old_exists, Not(new_exists)),
                (reason == stale) == And(both, effective, before == after),
                (reason == frozen_change) == And(both, Not(effective), before != after),
                reason != mismatch,
            )),
            Implies(And(Not(plain), observed), Or(reason == clean, reason == mismatch)),
            Implies(And(observed, mode == numeric), (reason == clean) == And(new_exists, after == expected)),
            Implies(And(observed, mode == added), (reason == clean) == And(Not(old_exists), new_exists)),
            Implies(And(observed, mode == removed), (reason == clean) == And(old_exists, Not(new_exists))),
            Implies(And(observed, mode == unchanged), (reason == clean) == And(both, before == after)),
            Implies(And(observed, mode == predicate), (reason == clean) == callback),
        )

    domain = [mode >= no_rule, mode <= predicate]
    prove("parameter drift enforces indexing and freezes unless an explicit amendment matches", [*domain, Not(law(model()))])
    for mutant in ("index_at_threshold", "permit_frozen_change", "ignore_amendment"):
        expect_counterexample(f"parameter indexing {mutant}", [*domain, Not(law(model(mutant)))])


def replay_param_indexing() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_param_indexing.js"), param_indexing_sync_cases(),
                     param_indexing_sync_expected, "param-indexing")


if __name__ == "__main__":
    prove_param_indexing()
    replay_param_indexing()
