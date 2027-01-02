"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/carryover-pass-through.ts."""

from __future__ import annotations

from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not

from common import concrete_values, expect_counterexample, prove
from graduated_replay import replay_bun_cases

AT_RISK_WARNING = (
    "At-risk disallowed losses and IRC 465(e) recapture carry forward by activity (Form 6198). "
    "Confirm next year's amount at risk."
)
BASIS_WARNING = (
    "Basis-suspended K-1 losses carry forward by entity and category (IRC 1366(d)(2), 704(d)). "
    "Confirm next year's basis."
)


def _loan_basis_model(is_guarantee, end_bal, end_basis, mutant: str | None = None):
    kept = And(Not(is_guarantee), end_bal > 0)
    beg_basis = (
        If(end_basis > end_bal, end_basis, end_bal)
        if mutant == "max_instead_of_min"
        else If(end_basis < end_bal, end_basis, end_bal)
    )
    law = And(
        Implies(is_guarantee, Not(kept)),
        Implies(end_bal <= 0, Not(kept)),
        Implies(kept, And(beg_basis <= end_bal, beg_basis <= end_basis, beg_basis >= 0)),
    )
    return dict(kept=kept, beginningDebtBasisCents=beg_basis), law


def prove_carryover_pass_through() -> None:
    is_g = Bool("pt_g")
    eb, db = Int("pt_eb"), Int("pt_db")
    pre = [eb >= 0, db >= 0]
    _, law = _loan_basis_model(is_g, eb, db)
    prove("Pass-through S-Corp loan carryover basis cap", [*pre, Not(law)])
    _, mlaw = _loan_basis_model(is_g, eb, db, "max_instead_of_min")
    expect_counterexample("Pass-through loan basis max_instead_of_min", [*pre, Not(mlaw)])


def carryover_pass_through_sync_cases() -> list[dict]:
    cases: list[dict] = []
    cases.append(dict(input={}, f={}))
    cases.append(dict(
        input=dict(
            sCorpBases=[
                dict(id="sc1", entityName="Alpha S", k1Id="k1-1", electLossesBeforeNondeductible=True),
                dict(id="sc2", entityName="Beta S", electLossesBeforeNondeductible=False),
            ],
            partnershipBases=[
                dict(id="p1", entityName="Gamma LP", k1Id="k1-p1"),
                dict(id="p2", entityName="Delta LP"),
            ],
            atRiskActivities=[
                dict(id="ar1", activityName="Act 1", k1Id="k1-a1"),
                dict(id="ar2", activityName="Act 2"),
                dict(id="ar3", activityName="Act 3"),
            ],
        ),
        f=dict(
            form7203s=[
                dict(
                    line15EndingStockBasisCents=100_000,
                    nondeductibleCarryoverOutCents=5_000,
                    losses=[
                        dict(category="ordinary", carryoverOutCents=25_000),
                        dict(category="capital", carryoverOutCents=0),
                    ],
                    loans=[
                        dict(id="l1", kind="direct", line20EndingBalanceCents=50_000, line31EndingDebtBasisCents=30_000),
                        dict(id="l2", kind="direct", line20EndingBalanceCents=40_000, line31EndingDebtBasisCents=60_000),
                        dict(id="l3", kind="direct", line20EndingBalanceCents=0, line31EndingDebtBasisCents=10_000),
                        dict(id="l4", kind="guarantee", line20EndingBalanceCents=80_000, line31EndingDebtBasisCents=80_000),
                    ],
                ),
            ],
            partnershipBases=[
                dict(
                    endingBasisCents=200_000,
                    losses=[
                        dict(category="ordinary", carryoverOutCents=15_000),
                        dict(category="section1231", carryoverOutCents=0),
                    ],
                ),
            ],
            form6198s=[
                dict(
                    carryoverOutCents=100_000,
                    carryoverOutByTier=dict(capitalCents=10_000, section1231Cents=20_000, ordinaryCents=30_000, taxPreferenceCents=40_000),
                    nextBeginningAtRiskCents=5_000,
                    lossesAllowedToDateCents=50_000,
                    recaptureToDateCents=2_000,
                ),
                dict(
                    carryoverOutCents=0,
                    carryoverOutByTier=dict(capitalCents=0, section1231Cents=0, ordinaryCents=0, taxPreferenceCents=0),
                    nextBeginningAtRiskCents=90_000,
                    lossesAllowedToDateCents=0,
                    recaptureToDateCents=0,
                ),
            ],
        ),
    ))
    cases.append(dict(
        input=dict(sCorpBases=[dict(id="sc1", entityName="Only S", electLossesBeforeNondeductible=False)]),
        f=dict(form7203s=[dict(line15EndingStockBasisCents=10_000, nondeductibleCarryoverOutCents=0, losses=[dict(category="ordinary", carryoverOutCents=0)], loans=[])]),
    ))
    cases.append(dict(
        input=dict(atRiskActivities=[dict(id="ar1", activityName="Only AR")]),
        f=dict(form6198s=[dict(carryoverOutCents=10_000, carryoverOutByTier=dict(capitalCents=10_000, section1231Cents=0, ordinaryCents=0, taxPreferenceCents=0), nextBeginningAtRiskCents=0, lossesAllowedToDateCents=0, recaptureToDateCents=0)]),
    ))
    cases.append(dict(
        input=dict(sCorpBases=[], partnershipBases=[], atRiskActivities=[]),
        f=dict(form7203s=[], partnershipBases=[], form6198s=[]),
    ))
    cases.append(dict(
        input=dict(
            sCorpBases=[dict(id="sc1", entityName="One Cent S", electLossesBeforeNondeductible=False)],
            partnershipBases=[dict(id="ps1", entityName="One Cent P")],
            atRiskActivities=[dict(id="ar1", activityName="One Cent AR")],
        ),
        f=dict(
            form7203s=[dict(
                line15EndingStockBasisCents=1,
                nondeductibleCarryoverOutCents=0,
                losses=[dict(category="ordinary", carryoverOutCents=1)],
                loans=[dict(id="l1", kind="direct", line20EndingBalanceCents=1, line31EndingDebtBasisCents=1)],
            )],
            partnershipBases=[dict(endingBasisCents=1, losses=[dict(category="ordinary", carryoverOutCents=1)])],
            form6198s=[dict(
                carryoverOutCents=1,
                carryoverOutByTier=dict(capitalCents=1, section1231Cents=0, ordinaryCents=0, taxPreferenceCents=0),
                nextBeginningAtRiskCents=0,
                lossesAllowedToDateCents=0,
                recaptureToDateCents=0,
            )],
        ),
    ))
    cases.append(dict(
        input=dict(
            sCorpBases=[dict(id="sc1", entityName="No F7203")],
            partnershipBases=[dict(id="ps1", entityName="No PBase")],
            atRiskActivities=[dict(id="ar1", activityName="No F6198")],
        ),
        f=dict(),
    ))
    return cases


def _loss_seed(rows: list[dict]) -> dict:
    return {
        row["category"]: dict(currentCents=0, carryoverCents=row["carryoverOutCents"])
        for row in rows
        if row["carryoverOutCents"] > 0
    }


def _push_rows(entries: list[dict], source: str, rows: list[dict]) -> None:
    for row in rows:
        if row["carryoverOutCents"] > 0:
            entries.append(dict(kind="basis", amountCents=row["carryoverOutCents"], source=source, lossCategory=row["category"], provenance="calculated"))


def carryover_pass_through_sync_expected(case: dict) -> dict:
    inp = case["input"]
    f = case["f"]
    seed: dict = {}
    entries = list(case.get("initialEntries") or [])
    warnings: list[str] = []

    s_corps = f.get("form7203s") or []
    if inp.get("sCorpBases") and s_corps:
        out_sc = []
        for i, entity in enumerate(inp["sCorpBases"]):
            if i >= len(s_corps):
                continue
            r = s_corps[i]
            _push_rows(entries, f"scorp:{entity['id']}", r["losses"])
            loans = []
            for loan in r["loans"]:
                m, _ = _loan_basis_model(BoolVal(loan["kind"] == "guarantee"), IntVal(loan["line20EndingBalanceCents"]), IntVal(loan["line31EndingDebtBasisCents"]))
                mv = concrete_values(m)
                if mv["kept"]:
                    loans.append(dict(
                        id=loan["id"],
                        kind=loan["kind"],
                        beginningBalanceCents=loan["line20EndingBalanceCents"],
                        beginningDebtBasisCents=mv["beginningDebtBasisCents"],
                        heldOverOneYear=True,
                    ))
            item = dict(
                id=entity["id"],
                entityName=entity["entityName"],
                beginningStockBasisCents=r["line15EndingStockBasisCents"],
                stockHeldOverOneYear=True,
                nondeductibleCarryoverCents=r["nondeductibleCarryoverOutCents"],
                losses=_loss_seed(r["losses"]),
                electLossesBeforeNondeductible=entity["electLossesBeforeNondeductible"],
                loans=loans,
            )
            if entity.get("k1Id"):
                item["k1Id"] = entity["k1Id"]
            out_sc.append(item)
        seed["sCorpBases"] = out_sc

    partnerships = f.get("partnershipBases") or []
    if inp.get("partnershipBases") and partnerships:
        out_p = []
        for i, entity in enumerate(inp["partnershipBases"]):
            if i >= len(partnerships):
                continue
            r = partnerships[i]
            _push_rows(entries, f"partnership:{entity['id']}", r["losses"])
            item = dict(
                id=entity["id"],
                entityName=entity["entityName"],
                beginningBasisCents=r["endingBasisCents"],
                losses=_loss_seed(r["losses"]),
                interestHeldOverOneYear=True,
            )
            if entity.get("k1Id"):
                item["k1Id"] = entity["k1Id"]
            out_p.append(item)
        seed["partnershipBases"] = out_p

    at_risk = f.get("form6198s") or []
    if inp.get("atRiskActivities") and at_risk:
        out_ar = []
        for i, act in enumerate(inp["atRiskActivities"]):
            if i >= len(at_risk):
                continue
            r = at_risk[i]
            tier_map = r["carryoverOutByTier"]
            for cat, amt in (
                ("netCapital", tier_map["capitalCents"]),
                ("netSection1231", tier_map["section1231Cents"]),
                ("ordinaryBusiness", tier_map["ordinaryCents"]),
                ("section59e", tier_map["taxPreferenceCents"]),
            ):
                if amt > 0:
                    entries.append(dict(kind="at_risk", amountCents=amt, source=f"atrisk:{act['id']}", lossCategory=cat, provenance="calculated"))
            item = dict(
                id=act["id"],
                activityName=act["activityName"],
                priorYearNondeductibleCents=r["carryoverOutCents"],
                beginningAtRiskCents=r["nextBeginningAtRiskCents"],
                priorLossesAllowedCents=r["lossesAllowedToDateCents"],
                priorRecaptureCents=r["recaptureToDateCents"],
            )
            if act.get("k1Id"):
                item["k1Id"] = act["k1Id"]
            if r["carryoverOutCents"] > 0:
                item["priorYearCarryovers"] = tier_map
            out_ar.append(item)
        seed["atRiskActivities"] = out_ar

    if any(row["kind"] == "at_risk" for row in entries):
        warnings.append(AT_RISK_WARNING)
    if any(row["kind"] == "basis" for row in entries):
        warnings.append(BASIS_WARNING)
    return dict(seed=seed, entries=entries, warnings=warnings)


def replay_carryover_pass_through() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_carryover_pass_through.js"),
        carryover_pass_through_sync_cases(),
        carryover_pass_through_sync_expected,
        "carryover-pass-through",
    )
