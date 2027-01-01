"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/qsbs.ts (IRC 1202)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from capital_assets_sync_common import bounded, date_z3
from common import ROUNDING_MODES, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, zmax
from sync_dates import date_before_z3, valid_date_z3

PRE_CAPS = {"single": 1_000_000_000, "mfj": 1_000_000_000, "hoh": 1_000_000_000, "mfs": 500_000_000}
POST_CAPS = {"single": 1_500_000_000, "mfj": 1_500_000_000, "hoh": 1_500_000_000, "mfs": 750_000_000}
ENACTED = (2025, 7, 4)
FULL_EXCLUSION_AFTER = (2010, 9, 27)
RECOVERY_ACT_START = (2009, 2, 18)
FLAGS = ("long", "has_override", "has_acquired", "has_sold")
MUTANTS = ("five_years_exact", "ignore_used", "ignore_prior", "sum_caps", "amt_on_recent", "short_term")


def _anniversary(date, years: int):
    return date[0] + years, date[1], date[2]


def _on_or_after(left, right):
    return Not(date_before_z3(left, right))


def exclusion_percent_z3(lot: dict, tax_year, mutant: str | None = None):
    """IRC 1202(a): tiered 3/4/5-year percentages after enactment, issue-date percentages before it."""
    acquired, sold = lot["acquired"], lot["sold"]
    post = And(lot["has_acquired"], date_before_z3(ENACTED, acquired))

    def tier(years: int):
        return If(lot["has_sold"], _on_or_after(sold, _anniversary(acquired, years)), tax_year - acquired[0] >= years)

    new_law = If(tier(5), 100, If(tier(4), 75, If(tier(3), 50, 0)))
    held = _on_or_after(sold, _anniversary(acquired, 5)) if mutant == "five_years_exact" else date_before_z3(_anniversary(acquired, 5), sold)
    issue_tier = If(date_before_z3(FULL_EXCLUSION_AFTER, acquired), 100, If(_on_or_after(acquired, RECOVERY_ACT_START), 75, 50))
    old_law = If(And(lot["has_sold"], Not(held)), 0, issue_tier)
    dated = If(Not(lot["has_acquired"]), 100, If(post, new_law, old_law))
    chosen = If(lot["has_override"], lot["override"], dated)
    return post, chosen if mutant == "short_term" else If(lot["long"], chosen, 0)


def qsbs_lot_z3(lot: dict, state: dict, caps, tax_year, mode: str, mutant: str | None = None) -> dict:
    post, percent = exclusion_percent_z3(lot, tax_year, mutant)
    gain = lot["proceeds"] - lot["basis"] + lot["adjustment"]
    dollar_cap = If(post, caps[1], caps[0])
    used = IntVal(0) if mutant == "ignore_used" else state["used"]
    prior = IntVal(0) if mutant == "ignore_prior" else state["prior"]
    dollar_room = _max0(dollar_cap - prior - used)
    basis_room = _max0(10 * state["aggregate"] - used)
    room = dollar_room + basis_room if mutant == "sum_caps" else zmax(dollar_room, basis_room)
    eligible = If(And(gain > 0, percent > 0), _min2(gain, room), 0)
    excluded = _round_nonneg(eligible * percent, 100, mode)
    old_stock = Or(Not(lot["has_acquired"]), Not(date_before_z3(FULL_EXCLUSION_AFTER, lot["acquired"])))
    preference_applies = percent < 100 if mutant == "amt_on_recent" else And(percent < 100, old_stock)
    return dict(
        exclusionPercent=percent,
        isPostObbba=post,
        realizedGainCents=gain,
        eligibleGainCents=eligible,
        excludedGainCents=excluded,
        taxable28RateGainCents=eligible - excluded,
        taxableRegularLtcgCents=_max0(gain) - eligible,
        amtPreferenceCents=If(And(eligible > 0, preference_applies), _round_nonneg(excluded * 7, 100, mode), 0),
    )


def _laws(lot: dict, state: dict, caps, row: dict):
    anniversary = _anniversary(lot["acquired"], 5)
    issuer_limit = zmax(_max0(If(row["isPostObbba"], caps[1], caps[0]) - state["prior"]), 10 * state["aggregate"])
    dated = And(lot["long"], Not(lot["has_override"]), lot["has_acquired"], lot["has_sold"])
    return And(
        Implies(Not(lot["long"]), row["eligibleGainCents"] == 0),
        Implies(And(dated, Not(row["isPostObbba"]), Not(date_before_z3(anniversary, lot["sold"]))), row["exclusionPercent"] == 0),
        Implies(row["eligibleGainCents"] > 0, row["eligibleGainCents"] + state["used"] <= issuer_limit),
        row["taxable28RateGainCents"] + row["excludedGainCents"] + row["taxableRegularLtcgCents"] == _max0(row["realizedGainCents"]),
        Implies(And(lot["has_acquired"], date_before_z3(FULL_EXCLUSION_AFTER, lot["acquired"])), row["amtPreferenceCents"] == 0),
    )


def prove_qsbs_exclusion_sync() -> None:
    lot: dict = {key: Int(f"qsync_{key}") for key in ("proceeds", "basis", "adjustment", "override")}
    lot |= {key: tuple(Ints(f"qsync_{key}_y qsync_{key}_m qsync_{key}_d")) for key in ("acquired", "sold")}
    lot |= {key: Bool(f"qsync_{key}") for key in FLAGS}
    state = {key: Int(f"qsync_{key}") for key in ("prior", "aggregate", "used")}
    tax_year = Int("qsync_year")
    dom = [
        bounded(0, 10_000_000_000, lot["proceeds"], lot["basis"], *state.values()),
        bounded(-1_000_000, 1_000_000, lot["adjustment"]),
        Or(*[lot["override"] == percent for percent in (0, 50, 75, 100)]),
        bounded(2022, 2032, tax_year),
        *[And(bounded(1994, 2032, lot[key][0]), valid_date_z3(*lot[key])) for key in ("acquired", "sold")],
    ]
    caps = (PRE_CAPS["single"], POST_CAPS["single"])
    for mode in ROUNDING_MODES:
        row = qsbs_lot_z3(lot, state, caps, tax_year, mode)
        prove(f"qsbs exclusion tiers, issuer cap, and gain conservation {mode}", [*dom, Not(_laws(lot, state, caps, row))])
        for mutant in MUTANTS:
            broken = qsbs_lot_z3(lot, state, caps, tax_year, mode, mutant)
            expect_counterexample(f"qsbs exclusion {mode} {mutant}", [*dom, Not(_laws(lot, state, caps, broken))])


def _stock(**fields) -> dict:
    return {
        "proceedsCents": 50_000_050, "costBasisCents": 1_000_000, "isQsbs": True, "symbol": "ACME",
        "dateAcquired": "2012-03-10", "dateSold": "2025-06-15", **fields,
    }


def _date_cases() -> list[dict]:
    held = {"dateAcquired": "2025-07-05"}
    rows = [
        *[_stock(dateAcquired="2020-06-15", dateSold=day) for day in ("2025-06-14", "2025-06-15", "2025-06-16")],
        *[_stock(dateAcquired="2020-12-31", dateSold=day) for day in ("2025-12-30", "2025-12-31", "2026-01-01", "2026-02-01")],
        *[_stock(**held, dateSold=day) for day in (
            "2028-07-04", "2028-07-05", "2028-12-31", "2029-07-04", "2029-07-05", "2030-07-04", "2030-07-05", "2031-01-01")],
        *[_stock(dateAcquired=day) for day in (
            "2025-07-03", "2025-07-04", "2010-09-26", "2010-09-27", "2010-09-28", "2010-10-01", "2010-08-31", "2009-02-17",
            "2009-02-18", "2009-02-19", "2009-01-20", "2009-03-01", "2008-12-31", "1999-05-05")],
        _stock(**held), _stock(dateAcquired="2025-07-04", dateSold="2030-07-04"), _stock(dateAcquired="2025-07-04", dateSold="2030-07-05"),
        _stock(dateAcquired="VARIOUS"), _stock(dateSold="VARIOUS"), _stock(dateSold=None), _stock(dateAcquired=None),
        _stock(term="short"), _stock(qsbsAcquiredDate="2009-06-01"),
        *[_stock(qsbsExclusionPercent=percent) for percent in (0, 50, 75, 100)],
        _stock(dateAcquired=None, qsbsExclusionPercent=75), _stock(dateAcquired="2010-09-28", qsbsExclusionPercent=50),
        _stock(dateAcquired="2010-09-27", qsbsExclusionPercent=50),
    ]
    undated = [
        {"lots": [_stock(**held, dateSold=None)], "taxYear": year} for year in (2025, 2027, 2028, 2029, 2030, 2031)
    ]
    return [*({"lots": [row]} for row in rows), *undated]


def _amount_cases() -> list[dict]:
    rows = [
        _stock(proceedsCents=1_000_000), _stock(proceedsCents=1_000_001), _stock(proceedsCents=900_000), _stock(proceedsCents=1_000_100),
        _stock(adjustmentCents=-500_000, adjustmentCode="B"), _stock(adjustmentCents=0, adjustmentCode="Q"),
        _stock(adjustmentCents=-1_000, adjustmentCode="R"), _stock(adjustmentCode="Q"), _stock(adjustmentCents=-500_000, adjustmentCode="T"),
        _stock(costBasisCents=0), _stock(costBasisCents=-1_000, qsbsPriorEligibleGainCents=2_000_000_000),
        _stock(costBasisCents=0, qsbsPriorEligibleGainCents=1_000_000_000), _stock(costBasisCents=10, qsbsPriorEligibleGainCents=1_000_000_000),
        _stock(costBasisCents=0, qsbsPriorEligibleGainCents=999_999_900), _stock(qsbsAggregateBasisCents=0, qsbsPriorEligibleGainCents=1_000_000_000),
        _stock(costBasisCents=0, qsbsAggregateBasisCents=1_500_000, qsbsPriorEligibleGainCents=1_000_000_000),
        _stock(costBasisCents=0, dateAcquired="2008-01-01", qsbsPriorEligibleGainCents=600_000_000, qsbsPriorExcludedCents=300_000_000),
        _stock(costBasisCents=0, dateAcquired="2008-01-01", qsbsPriorExcludedCents=300_000_000),
        _stock(proceedsCents=900_000_100_000_000, costBasisCents=0, qsbsAggregateBasisCents=900_800_000_000_000),
        *[_stock(costBasisCents=0, proceedsCents=15, dateAcquired="2008-01-01")],
        *[_stock(costBasisCents=0, proceedsCents=2, dateAcquired="2008-01-01"), _stock(costBasisCents=0, proceedsCents=1)],
    ]
    capped = [
        {"lots": [_stock(proceedsCents=2_000_000_100, costBasisCents=1_000, dateAcquired=acquired, dateSold="2031-01-01")], "status": status}
        for status in PRE_CAPS for acquired in ("2012-03-10", "2025-07-05")
    ]
    return [*({"lots": [row]} for row in rows), *capped]


def _issuer_cases() -> list[dict]:
    big = {"proceedsCents": 700_000_000, "costBasisCents": 1_000_000}
    return [
        {"lots": []},
        {"lots": [_stock(**big, qsbsPriorExcludedCents=200_000_000), _stock(**big, dateAcquired="2009-06-01")]},
        {"lots": [_stock(qsbsPriorExcludedCents=0)]},
        {"lots": [_stock(qsbsPriorExcludedCents=1), _stock(qsbsPriorExcludedCents=1)]},
        {"lots": [_stock(qsbsPriorEligibleGainCents=0, qsbsPriorExcludedCents=1)]},
        {"lots": [_stock(isQsbs=False)]},
        {"lots": [_stock(isQsbs=False), _stock()]},
        {"lots": [_stock(adjustmentCents=5, adjustmentCode="Q"), _stock(isQsbs=False)]},
        {"lots": [_stock(**big), _stock(**big), _stock(**big, qsbsIssuer="Other")]},
        {"lots": [_stock(**big, symbol=" acme "), _stock(**big), _stock(**big, symbol=None, cusip="acme"), _stock(**big, symbol=None)]},
        {"lots": [_stock(**big, qsbsPriorEligibleGainCents=400_000_000), _stock(**big, qsbsPriorEligibleGainCents=600_000_000), _stock(**big)]},
        {"lots": [_stock(**big, qsbsAggregateBasisCents=90_000_000), _stock(**big, qsbsAggregateBasisCents=120_000_000), _stock(**big)]},
        {"lots": [_stock(**big, qsbsAggregateBasisCents=120_000_000), _stock(**big, qsbsAggregateBasisCents=90_000_000)]},
        {"lots": [_stock(proceedsCents=2_000_000_000, costBasisCents=70_000_000), _stock(proceedsCents=2_000_000_000, costBasisCents=60_000_000)]},
        {"lots": [_stock(proceedsCents=2_000_000_000, costBasisCents=0), _stock(proceedsCents=2_000_000_000, costBasisCents=0)]},
        {"lots": [_stock(proceedsCents=2_000_000_000, costBasisCents=0, dateAcquired="2008-01-01"), _stock()]},
    ]


def qsbs_exclusion_sync_cases() -> list[dict]:
    cases = [*_date_cases(), *_amount_cases(), *_issuer_cases()]
    return [{"mode": mode, "status": "single", "taxYear": 2025, **case} for case in cases for mode in ROUNDING_MODES]


def _issuer(lot: dict) -> str:
    named = next((lot[key] for key in ("qsbsIssuer", "symbol", "cusip") if lot.get(key) is not None), lot.get("description", "Lot"))
    return named.strip().upper()


def _issuer_states(lots: list[dict]) -> dict[str, dict]:
    states: dict[str, dict] = {}
    for lot in lots:
        prior_raw = lot.get("qsbsPriorEligibleGainCents")
        prior = IntVal(lot.get("qsbsPriorExcludedCents", 0) if prior_raw is None else prior_raw)
        basis, stated = _max0(IntVal(lot["costBasisCents"])), lot.get("qsbsAggregateBasisCents")
        state = states.setdefault(_issuer(lot), {"prior": IntVal(0), "aggregate": IntVal(0), "used": IntVal(0)})
        state["prior"] = zmax(state["prior"], prior)
        state["aggregate"] = state["aggregate"] + basis if stated is None else zmax(state["aggregate"], IntVal(stated))
    return states


def _lot_terms(lot: dict) -> dict:
    has_acquired, acquired = date_z3(lot.get("qsbsAcquiredDate") or lot.get("dateAcquired"))
    has_sold, sold = date_z3(lot.get("dateSold"))
    return dict(
        proceeds=IntVal(lot["proceedsCents"]), basis=IntVal(lot["costBasisCents"]), adjustment=IntVal(lot.get("adjustmentCents", 0)),
        override=IntVal(lot.get("qsbsExclusionPercent", 0)), has_override=BoolVal("qsbsExclusionPercent" in lot),
        long=BoolVal(lot.get("term", "long") == "long"), has_acquired=has_acquired, acquired=acquired, has_sold=has_sold, sold=sold,
    )


def qsbs_exclusion_sync_expected(case: dict) -> dict:
    lots, caps = case["lots"], (PRE_CAPS[case["status"]], POST_CAPS[case["status"]])
    states = _issuer_states([lot for lot in lots if lot["isQsbs"]])
    out_lots, rows = [], []
    for index, lot in enumerate(lots):
        code, adjustment = lot.get("adjustmentCode"), lot.get("adjustmentCents")
        unchanged = {"adjustmentCents": adjustment, "adjustmentCode": code}
        if not lot["isQsbs"] or (adjustment is not None and set(code or "") & {"Q", "R"}):
            out_lots.append(unchanged)
            continue
        state = states[_issuer(lot)]
        terms = qsbs_lot_z3(_lot_terms(lot), state, caps, IntVal(case["taxYear"]), case["mode"])
        row = concrete_values(terms)
        state["used"] = IntVal(concrete_values({"used": state["used"] + terms["eligibleGainCents"]})["used"])
        rows.append({"lotId": f"lot-{index}", "issuer": _issuer(lot), **row})
        coded = {"adjustmentCents": (adjustment or 0) - row["excludedGainCents"], "adjustmentCode": "".join(sorted({*(code or ""), "Q"}))}
        out_lots.append(coded if row["excludedGainCents"] > 0 else unchanged)
    totals = dict(
        totalRealizedGainCents="realizedGainCents", totalEligibleGainCents="eligibleGainCents", totalExcludedGainCents="excludedGainCents",
        total28RateGainCents="taxable28RateGainCents", totalAmtPreferenceCents="amtPreferenceCents",
    )
    summary = {**{total: sum(row[key] for row in rows) for total, key in totals.items()}, "lots": rows} if rows else None
    legacy_issuers = {
        _issuer(lot) for lot in lots
        if lot["isQsbs"] and "qsbsPriorEligibleGainCents" not in lot and lot.get("qsbsPriorExcludedCents", 0) > 0
    }
    return {"lots": out_lots, "summary": summary, "warningCodes": ["QSBS_LEGACY_PRIOR_EXCLUDED_USED"] * len(legacy_issuers)}
