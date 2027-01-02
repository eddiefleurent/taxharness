"""Information-return totals, reporting ownership and receipt conservation."""

from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or, Sum

from common import expect_counterexample, prove
from graduated_replay import replay_bun_cases
from info_return_totals_cases import info_return_totals_sync_cases, info_return_totals_sync_expected


def _prove_totals() -> None:
    manual, w2g, form_g, form_k, game_withheld, lot, gross = [Int(n) for n in ("manual", "w2g", "form_g", "form_k", "game_withheld", "lot", "gross")]
    explicit, primary, spouse = Int("explicit"), Int("primary"), Int("spouse")
    owner_matches, personal, joint = Bool("owner_matches"), Bool("personal"), Bool("joint")

    def model(mutant=""):
        return (
            manual + If(mutant == "omit_w2g", 0, w2g),
            form_g + form_k + game_withheld + If(mutant == "omit_lots", 0, lot),
            If(And(owner_matches, Or(Not(personal), mutant == "include_personal")), gross, 0),
            If(And(explicit > 0, mutant != "ignore_override"), explicit, primary + If(Or(joint, mutant == "always_spouse"), spouse, 0)),
        )

    def law(result):
        gambling, withheld, business, overtime = result
        return And(
            gambling - manual == w2g,
            withheld - lot == form_g + form_k + game_withheld,
            Implies(Or(personal, Not(owner_matches)), business == 0),
            Implies(And(Not(personal), owner_matches), business == gross),
            Implies(explicit > 0, overtime == explicit),
            Implies(And(explicit <= 0, joint), overtime - primary == spouse),
            Implies(And(explicit <= 0, Not(joint)), overtime == primary),
        )

    prove("information-return totals conserve withholding and partition gambling, business payments and overtime", [Not(law(model()))])
    for mutant in ("omit_w2g", "omit_lots", "include_personal", "ignore_override", "always_spouse"):
        expect_counterexample(f"information-return totals {mutant}", [Not(law(model(mutant)))])


def _prove_statutory_wages() -> None:
    wages, receipts, medicare, state = [Int(n) for n in ("wages", "receipts", "medicare", "state")]
    statutory, spouse, includes_spouse, has_medicare = [Bool(n) for n in ("statutory", "spouse", "includes_spouse", "has_medicare")]

    def model(mutant=""):
        income = If(And(statutory, wages > 0), wages, 0)
        threshold = receipts > income if mutant == "strict_coverage" else receipts >= income
        covered = And(income > 0, threshold, Or(Not(spouse), includes_spouse, mutant == "ignore_spouse_scope"))
        updated_medicare = If(And(has_medicare, mutant != "replace_medicare"), medicare, wages)
        return covered, If(covered, 0, wages), If(covered, 0, state), If(covered, updated_medicare, medicare)

    def law(result):
        covered, federal_wages, state_wages, medicare_wages = result
        eligible = And(statutory, wages > 0, Or(Not(spouse), includes_spouse))
        return And(
            Implies(And(eligible, receipts >= wages), covered),
            Implies(Or(Not(eligible), receipts < wages), Not(covered)),
            Implies(Not(covered), And(federal_wages == wages, state_wages == state, medicare_wages == medicare)),
            Implies(covered, And(federal_wages == 0, state_wages == 0)),
            Implies(And(covered, has_medicare), medicare_wages == medicare),
            Implies(And(covered, Not(has_medicare)), medicare_wages == wages),
        )

    prove("only covered statutory-employee wages are removed while Medicare evidence is preserved", [Not(law(model()))])
    for mutant in ("strict_coverage", "ignore_spouse_scope", "replace_medicare"):
        expect_counterexample(f"statutory-employee wages {mutant}", [Not(law(model(mutant)))])


def _prove_linked_nec() -> None:
    id0, id1, name0, name1, allowed0, allowed1 = [Bool(n) for n in ("id0", "id1", "name0", "name1", "allowed0", "allowed1")]
    key = Bool("has_key")
    nec, receipts0, receipts1 = Int("nec"), Int("receipts0"), Int("receipts1")
    i0, i1 = And(id0, allowed0), And(id1, allowed1)
    n0, n1 = And(name0, allowed0), And(name1, allowed1)

    def model(mutant=""):
        prefer_id = And(Or(i0, i1), mutant != "prefer_name")
        left, right = If(prefer_id, i0, n0), If(prefer_id, i1, n1)
        link0 = And(key, left, Or(Not(right), mutant == "accept_ambiguous"))
        link1 = And(key, right, Not(left))
        return (
            If(link0, 0, If(link1, 1, -1)),
            If(Or(link0, link1), 0, nec),
            receipts0 + If(link0, nec, 0),
            receipts1 + If(link1, nec, 0 if mutant != "double_credit" else If(link0, nec, 0)),
        )

    def law(result):
        linked, remaining, gross0, gross1 = result
        return And(
            Implies(Or(Not(key), And(i0, i1)), linked == -1),
            Implies(And(key, i0, Not(i1)), linked == 0),
            Implies(And(key, i1, Not(i0)), linked == 1),
            Implies(And(key, Not(Or(i0, i1))), linked == If(n0 == n1, -1, If(n0, 0, 1))),
            Implies(linked == -1, And(remaining == nec, gross0 == receipts0, gross1 == receipts1)),
            Implies(linked == 0, And(remaining == 0, gross0 - receipts0 == nec, gross1 == receipts1)),
            Implies(linked == 1, And(remaining == 0, gross1 - receipts1 == nec, gross0 == receipts0)),
            Sum(remaining, gross0, gross1) == Sum(nec, receipts0, receipts1),
        )

    prove("1099-NEC transfers once to a unique eligible Schedule C business, preferring ID over name", [Not(law(model()))])
    for mutant in ("prefer_name", "accept_ambiguous", "double_credit"):
        expect_counterexample(f"linked 1099-NEC {mutant}", [Not(law(model(mutant)))])


def prove_info_return_totals() -> None:
    _prove_totals()
    _prove_statutory_wages()
    _prove_linked_nec()


def replay_info_return_totals() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_info_return_totals.js"), info_return_totals_sync_cases(),
                     info_return_totals_sync_expected, "info-return-totals")


if __name__ == "__main__":
    prove_info_return_totals()
    replay_info_return_totals()
