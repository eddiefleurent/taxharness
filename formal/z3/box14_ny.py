"""NY W-2 Box 14 code classification and addback precedence."""

import re
from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or

from common import expect_counterexample, prove
from graduated_replay import replay_bun_cases


def prove_box14_ny() -> None:
    present, exact, prefix, exempt, generic = [Bool(name) for name in ("present", "exact", "prefix", "exempt", "generic")]
    other_taxable = Bool("other_taxable")
    first, second, legacy = [Int(name) for name in ("first", "second", "legacy")]

    def model(mutant=""):
        match = Or(exact, And(prefix, mutant != "exact_only"), And(generic, mutant == "generic_taxable"))
        taxable = And(Or(Not(exempt), mutant == "ignore_exemption"), match)
        subtotal = If(taxable, first, 0) + If(other_taxable, second, 0)
        use_items = And(present, Or(subtotal != 0, mutant != "fallback_on_zero"))
        return taxable, If(use_items, subtotal, legacy)

    def law(result):
        taxable, total = result
        return And(
            Implies(exempt, Not(taxable)),
            Implies(And(Not(exempt), Or(exact, prefix)), taxable),
            Implies(And(Not(exact), Not(prefix)), Not(taxable)),
            Implies(Not(present), total == legacy),
            Implies(And(present, taxable, other_taxable), total == first + second),
            Implies(And(present, taxable, Not(other_taxable)), total == first),
            Implies(And(present, Not(taxable), other_taxable), total == second),
            Implies(And(present, Not(taxable), Not(other_taxable)), total == 0),
        )

    prove("NY Box 14 exclusion, taxable selection, and itemized precedence", [Not(law(model()))])
    for mutant in ("exact_only", "generic_taxable", "ignore_exemption", "fallback_on_zero"):
        expect_counterexample(f"NY Box 14 {mutant}", [Not(law(model(mutant)))])


NY_CODES = frozenset(("414H", "414HSUB", "IRC125S", "NYC125TAXABLE", "NYCIRC125", "NYC125", "NY414", "NY414H"))


def _normalized(segment: str) -> str:
    return "".join(c for c in segment.upper() if not (c.isspace() or c in "_-()"))


def _taxable(code: str) -> bool:
    segments = tuple(map(_normalized, re.split(r"[/,]", code)))
    combined = "".join(segments)
    if any(marker in combined for marker in ("NOTTAXABLE", "NONTAXABLE")):
        return False
    return any(s in NY_CODES or s[:len("NYC125TAXABLE")] == "NYC125TAXABLE" for s in segments)


def box14_ny_sync_cases() -> list[dict]:
    codes = (
        *sorted(NY_CODES), "", "  ny_(414)-h  ", " 414H / misc ", "misc, IRC-125(S)", "NYC125 taxable addback",
        "NYC125TAXABLE, NON-TAXABLE", "414H/NOT,TAXABLE", "414H non taxable", "NYC125TAXABLE non taxable",
        "other/414H, NY414", " 125 ", " (irc_125) ", "125s", "IRC125S", "OTHER", "XNYC125TAXABLE", "414HX",
    )
    cases = [dict(code=code, w2={"box14Items": [{"code": code, "amountCents": 41}], "box14NyPretaxCents": 700}) for code in codes]
    for legacy, items in product(
        ({}, {"box14NyPretaxCents": 0}, {"box14NyPretaxCents": 700}),
        ({}, {"box14Items": []}, {"box14Items": [{"code": "414H", "amountCents": 0}]}),
    ):
        cases.append(dict(code="125", w2=legacy | items))
    cases.append(dict(code="414H", w2={"box14Items": [
        {"code": "414H", "amountCents": 70}, {"code": "NYC125", "amountCents": 20}, {"code": "OTHER", "amountCents": 500},
    ]}))
    return cases


def box14_ny_sync_expected(case: dict) -> dict:
    code, w2 = case["code"], case["w2"]
    items = w2.get("box14Items")
    return {
        "taxable": _taxable(code),
        "generic": _normalized(code) in {"125", "IRC125"},
        "pretaxCents": sum(item["amountCents"] for item in items if _taxable(item["code"])) if items else w2.get("box14NyPretaxCents", 0),
    }


def replay_box14_ny() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_box14_ny.js"), box14_ny_sync_cases(), box14_ny_sync_expected, "box14-ny")


if __name__ == "__main__":
    prove_box14_ny()
    replay_box14_ny()
