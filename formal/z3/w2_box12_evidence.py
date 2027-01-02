"""Owner-scoped W-2 Box 12 amounts and positive evidence."""

from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or

from common import expect_counterexample, prove
from graduated_replay import replay_bun_cases


def prove_w2_box12_evidence() -> None:
    joint, survivor, first_matches, second_matches, spouse_total = [
        Bool(name) for name in ("joint", "survivor", "first_matches", "second_matches", "spouse_total")
    ]
    direct_set, direct, nested = [Bool(name) for name in ("direct_set", "direct", "nested")]
    first, second = Int("first"), Int("second")

    def model(mutant=""):
        spouse = And(joint, Or(Not(survivor), mutant == "include_survivor_spouse"))
        selected = If(And(Not(spouse_total), first_matches), first, 0) + If(
            And(Or(spouse_total, mutant == "mix_owners"), second_matches), second, 0,
        )
        positive = Or(And(first_matches, first > 0), And(spouse, second_matches, second >= 0 if mutant == "accept_zero" else second > 0))
        return selected, spouse, positive, If(And(direct_set, mutant != "skip_direct_election"), direct, nested)

    def law(result):
        total, spouse, evidence, election = result
        return And(
            Implies(Or(Not(joint), survivor), Not(spouse)),
            Implies(And(joint, Not(survivor)), spouse),
            Implies(Not(spouse_total), total == If(first_matches, first, 0)),
            Implies(spouse_total, total == If(second_matches, second, 0)),
            Implies(And(first_matches, first > 0), evidence),
            Implies(
                Or(Not(first_matches), first <= 0),
                evidence == And(joint, Not(survivor), second_matches, second > 0),
            ),
            Implies(direct_set, election == direct),
            Implies(Not(direct_set), election == nested),
        )

    prove("W-2 Box 12 evidence follows filing scope, code, positivity, and election precedence", [Not(law(model()))])
    for mutant in ("include_survivor_spouse", "mix_owners", "accept_zero", "skip_direct_election"):
        expect_counterexample(f"W-2 Box 12 {mutant}", [Not(law(model(mutant)))])


def w2_box12_evidence_sync_cases() -> list[dict]:
    status_rows = [
        dict(status={"filingStatus": status, **year, **survivor})
        for status, year, survivor in product(
            ("mfj", "mfs", "single", "hoh"),
            ({}, {"taxYear": 2022}, {"taxYear": 2026}),
            ({}, {"qualifyingSurvivingSpouse": True}, {"qualifyingSurvivingSpouse": False}),
        )
    ]
    status_rows.extend(dict(status=status, **qualifier) for status, qualifier in product(
        ("mfj", "mfs", "single", "hoh"), ({}, {"survivor": True}, {"survivor": False}),
    ))
    status_rows.extend(dict(status=status) for status in ({}, {"taxYear": 2025}, {"taxYear": 2025, "qualifyingSurvivingSpouse": True}))
    spouse_w2 = [{"owner": "spouse", "box12": [{"code": " d ", "amountCents": 21}]}]
    cases = [dict(code="D", owner="spouse", w2s=spouse_w2, election={}, **row) for row in status_rows]

    elections = [{**direct, **nested} for direct, nested in product(
        ({}, {"includeCombatPayInEarnedIncome": True}, {"includeCombatPayInEarnedIncome": False}),
        ({}, {"earnedIncomeCredit": {}}, {"earnedIncomeCredit": {"electNontaxableCombatPay": True}},
         {"earnedIncomeCredit": {"electNontaxableCombatPay": False}}),
    )]
    cases.extend(dict(code="H", owner="primary", status="single", election=election) for election in elections)
    w2_rows = (
        [],
        [{"owner": "primary"}],
        [{"box12": [{"code": "D", "amountCents": 5}]}],
        [{"owner": "primary", "box12": [{"code": " aa ", "amountCents": 0}, {"code": "D", "amountCents": 0}]}],
        [{"owner": "spouse", "box12": [{"code": "D", "amountCents": 0}]}],
        [
            {"owner": "primary", "box12": [{"code": " d ", "amountCents": 12}, {"code": "D", "amountCents": 7},
                                           {"code": "DD", "amountCents": 300}, {"code": "H", "amountCents": 1}]},
            {"owner": "primary", "box12": [{"code": " d", "amountCents": 2}, {"code": "AA", "amountCents": 4}]},
            {"owner": "spouse", "box12": [{"code": "D ", "amountCents": 31}, {"code": " d ", "amountCents": 9}]},
        ],
    )
    cases.extend(dict(code=code, owner=owner, status=status, w2s=w2s, election={})
                 for code, owner, status, w2s in product(("D", "AA", "H", "d", " d "), ("primary", "spouse"), ("mfj", "single"), w2_rows))
    return cases


def w2_box12_evidence_sync_expected(case: dict) -> dict:
    status = case["status"]
    if isinstance(status, str):
        joint = status == "mfj" and not case.get("survivor", False)
    else:
        joint = status.get("filingStatus", "mfj") == "mfj" and not status.get("qualifyingSurvivingSpouse", False)
    election = case["election"]
    elected = election.get("includeCombatPayInEarnedIncome", election.get("earnedIncomeCredit", {}).get("electNontaxableCombatPay", False))
    matching = [(w2.get("owner"), entry["amountCents"]) for w2 in case.get("w2s", [])
                for entry in w2.get("box12", []) if entry["code"].strip().upper() == case["code"]]
    return {
        "deferralCodes": ["D", "E", "F", "S", "AA", "BB", "H"],
        "section501c18dCode": "H",
        "election": elected,
        "includesSpouse": joint,
        "totalCents": sum(cents for owner, cents in matching if owner == case["owner"]),
        "positive": any(cents > 0 for owner, cents in matching if joint or owner != "spouse"),
    }


def replay_w2_box12_evidence() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_w2_box12_evidence.js"), w2_box12_evidence_sync_cases(),
                     w2_box12_evidence_sync_expected, "w2-box12-evidence")


if __name__ == "__main__":
    prove_w2_box12_evidence()
    replay_w2_box12_evidence()
