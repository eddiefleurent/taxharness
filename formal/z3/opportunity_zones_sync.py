"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/opportunity-zones.ts (IRC 1400Z-2)."""

from __future__ import annotations

import re

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from capital_assets_sync_common import bounded, date_z3, scalar
from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from opportunity_zones_sync_cases import opportunity_zones_sync_cases as opportunity_zones_sync_cases
from sync_dates import date_before_z3, ordinal_day_z3, valid_date_z3

EIN = re.compile(r"\d\d-\d{7}")
FUND_NAME = re.compile(r"\bqof\b|opportunity\s+fund", re.IGNORECASE)
ST, LT = "shortTermDeferredGainCents", "longTermDeferredGainCents"
DEFERRAL_MUTANTS = ("window_181_days", "window_before_sale", "defer_beyond_gain")
STEP_UP_MUTANTS = ("seven_year_after_2019", "no_five_year_tier")


def deferral_z3(lot: dict, mode: str, mutant: str | None = None) -> dict:
    """IRC 1400Z-2(a): elect deferral of eligible gain invested within 180 days of the sale."""
    requested = If(lot["explicit"] > 0, lot["explicit"], If(lot["only_z"], _max0(-lot["adjustment"]), 0))
    days = ordinal_day_z3(*lot["invested"]) - ordinal_day_z3(*lot["sold"])
    latest = days <= (181 if mutant == "window_181_days" else 180)
    in_window = Implies(And(lot["has_sold"], lot["has_invested"]), latest if mutant == "window_before_sale" else And(days >= 0, latest))
    other_adjustment = If(lot["only_z"], 0, If(And(lot["has_z"], requested > 0), lot["adjustment"] + requested, lot["adjustment"]))
    raw_gain = lot["proceeds"] - lot["basis"] + other_adjustment
    gain = If(raw_gain > 0, _line_nonneg(raw_gain, mode), 0)
    wanted = _line_nonneg(requested, mode)
    limited = wanted if mutant == "defer_beyond_gain" else _min2(gain, wanted)
    return dict(
        requested=requested, inWindow=in_window, otherAdjustment=other_adjustment,
        deferred=If(And(requested > 0, in_window, gain > 0), limited, 0), gain=gain,
    )


def step_up_z3(cents, dated, acquired, mode: str, mutant: str | None = None):
    """IRC 1400Z-2(b)(2)(B): 15% / 10% basis step-up when held 7 / 5 years by December 31, 2026."""
    seven = acquired[0] <= (2020 if mutant == "seven_year_after_2019" else 2019)
    five = BoolVal(False) if mutant == "no_five_year_tier" else acquired[0] <= 2021
    percent = If(And(dated, seven), 85, If(And(dated, five), 90, 100))
    return If(percent == 100, cents, _round_nonneg(cents * percent, 100, mode))


def consume_z3(balance, wanted):
    """Draw as much of ``wanted`` as ``balance`` allows; returns (new balance, still wanted)."""
    drawn = _min2(balance, wanted)
    return balance - drawn, wanted - drawn


def prove_opportunity_zones_sync() -> None:
    lot: dict = {key: Int(f"oz_{key}") for key in ("proceeds", "basis", "adjustment", "explicit")}
    lot |= {key: Bool(f"oz_{key}") for key in ("only_z", "has_z", "has_sold", "has_invested")}
    lot |= {key: tuple(Ints(f"oz_{key}_y oz_{key}_m oz_{key}_d")) for key in ("sold", "invested")}
    dom = [
        bounded(0, 500_000_000, lot["proceeds"], lot["basis"], lot["explicit"]), bounded(-500_000_000, 500_000_000, lot["adjustment"]),
        Implies(lot["only_z"], lot["has_z"]),
        *[And(bounded(2018, 2027, lot[key][0]), valid_date_z3(*lot[key])) for key in ("sold", "invested")],
    ]
    dated = And(lot["has_sold"], lot["has_invested"])
    for mode in ROUNDING_MODES:
        def law(mutant: str | None, m_mode: str = mode):
            r = deferral_z3(lot, m_mode, mutant)
            too_late = ordinal_day_z3(*lot["invested"]) > ordinal_day_z3(*lot["sold"]) + 180
            return And(
                r["deferred"] >= 0, r["deferred"] <= _max0(r["gain"]),
                Implies(And(dated, Or(date_before_z3(lot["invested"], lot["sold"]), too_late)), r["deferred"] == 0),
            )

        prove(f"opportunity-zone deferral window and gain limit {mode}", [*dom, Not(law(None))])
        for mutant in DEFERRAL_MUTANTS:
            expect_counterexample(f"opportunity-zone deferral {mode} {mutant}", [*dom, Not(law(mutant))])

        cents, (year, month, day) = Int("oz_step"), Ints("oz_step_y oz_step_m oz_step_d")
        step_dom = [bounded(0, 100_000_000, cents), cents % 2_000 == 0, bounded(2018, 2026, year), valid_date_z3(year, month, day)]

        def step_law(mutant: str | None, m_mode: str = mode):
            net = step_up_z3(cents, BoolVal(True), (year, month, day), m_mode, mutant)
            held_7 = Not(date_before_z3((IntVal(2026), IntVal(12), IntVal(31)), (year + 7, month, day)))
            held_5 = Not(date_before_z3((IntVal(2026), IntVal(12), IntVal(31)), (year + 5, month, day)))
            return 100 * net == cents * If(held_7, 85, If(held_5, 90, 100))

        prove(f"opportunity-zone basis step-up tiers {mode}", [*step_dom, Not(step_law(None))])
        for mutant in STEP_UP_MUTANTS:
            expect_counterexample(f"opportunity-zone step-up {mode} {mutant}", [*step_dom, Not(step_law(mutant))])

    first, second, wanted = Ints("oz_first oz_second oz_wanted")
    left, after_first = consume_z3(first, wanted)
    right, unmet = consume_z3(second, after_first)
    sane = [first >= 0, second >= 0, wanted >= 0]
    conserved = And(left + right + wanted == first + second + unmet, left >= 0, right >= 0, unmet >= 0, Implies(unmet > 0, left + right == 0), Implies(left > 0, right == second))
    prove("opportunity-zone inclusion draws holdings in order and conserves gain", [*sane, Not(conserved)])
    expect_counterexample("opportunity-zone double-counted inclusion", [*sane, Not(left + _max0(second - wanted) + wanted == first + second + unmet)])


def _holding(entry: dict, mode: str, warnings: list[dict]) -> dict:
    code = (entry.get("code") or "").strip().upper()
    if code and code not in set("ABCDEFGH"):
        warnings.append({"code": "QOF_INVALID_SPECIAL_GAIN_CODE"})
        code = ""
    return {
        "qofEin": entry["qofEin"].strip(), **({"dateAcquired": entry["dateAcquired"]} if entry.get("dateAcquired") else {}),
        "description": (entry.get("description") or "").strip() or "Qualified Opportunity Fund", "code": code,
        **{key: scalar(_line_nonneg(IntVal(entry[key]), mode)) for key in (ST, LT)},
    }


def _lot_view(lot: dict) -> dict:
    keys = ("id", "description", "term", "proceedsCents", "costBasisCents", "adjustmentCents", "adjustmentCode", "dateAcquired", "owner", "covered", "reportedOn1099B", "washSaleDisallowedCents")
    return {key: lot.get(key) for key in keys}


def _elect(lot: dict, mode: str, lots: list[dict], rows: list[dict], warnings: list[dict]) -> None:
    code = lot.get("adjustmentCode") or ""
    has_sold, sold = date_z3(lot.get("dateSold"))
    has_invested, invested = date_z3(lot.get("qofInvestmentDate"))
    terms = deferral_z3(dict(
        proceeds=IntVal(lot["proceedsCents"]), basis=IntVal(lot["costBasisCents"]), adjustment=IntVal(lot.get("adjustmentCents", 0)),
        explicit=IntVal(lot.get("qofDeferredGainCents", 0)), only_z=BoolVal(code == "Z"), has_z=BoolVal("Z" in code),
        has_sold=has_sold, sold=sold, has_invested=has_invested, invested=invested,
    ), mode)
    r = concrete_values(terms)
    if r["requested"] <= 0:
        if "Z" in code and code != "Z":
            warnings.append({"code": "QOF_COMBINED_ADJUSTMENT_CODE_REVIEW", "target": "review-group-capitalLots"})
        lots.append(lot)
        return
    kept = dict(lot)
    if "Z" in code:
        rest = code.replace("Z", "")
        kept |= {"adjustmentCode": rest or None, "adjustmentCents": r["otherAdjustment"] if rest and "adjustmentCents" in lot else None}
    lots.append(kept)
    if not r["inWindow"]:
        warnings.append({"code": "QOF_180_DAY_WINDOW_EXCEEDED"})
    if r["deferred"] <= 0:
        return
    raw_ein = (lot.get("qofEin") or "").strip()
    ein = raw_ein if EIN.fullmatch(raw_ein) and raw_ein != "00-0000000" else ""
    invested_on = lot["qofInvestmentDate"].strip() if scalar(has_invested) else None
    missing = [label for label, absent in (("QOF EIN", not ein), ("QOF investment date", invested_on is None)) if absent]
    if missing:
        warnings.append({"code": "QOF_DEFERRAL_DETAILS_INCOMPLETE", "missing": " and ".join(missing), "target": "review-group-capitalLots"})
    dated = {"dateAcquired": invested_on} if invested_on else {}
    lots.append({
        "id": f"{lot['id']}#qof-deferral", "description": ein, "term": lot["term"], "proceedsCents": 0, "costBasisCents": 0,
        "adjustmentCents": -r["deferred"], "adjustmentCode": "Z", "owner": lot.get("owner"), "covered": False, "reportedOn1099B": False, "washSaleDisallowedCents": 0, **dated,
    })
    rows.append({
        "qofEin": ein, **dated, "description": lot["description"], "code": "",
        ST: r["deferred"] if lot["term"] == "short" else 0, LT: r["deferred"] if lot["term"] == "long" else 0,
    })


def _ending(holdings: list[dict], inclusions: list[dict]) -> list[dict]:
    if not inclusions:
        return holdings
    rows = [dict(row) for row in holdings]
    for inclusion in inclusions:
        same_fund = [row for row in rows if inclusion["qofEin"] and row["qofEin"] == inclusion["qofEin"]]
        for key in (ST, LT):
            wanted = inclusion[key]
            for row in (*same_fund, *rows):
                balance, left = consume_z3(IntVal(row[key]), IntVal(wanted))
                row[key], wanted = scalar(balance), scalar(left)
    return [row for row in rows if row[ST] + row[LT] > 0]


def _final_year(holdings: list[dict], key: str, reported: int, mode: str) -> int:
    """December 31, 2026 recognition of every remaining stepped-up balance not already reported."""
    total = IntVal(0)
    for row in holdings:
        net, left = consume_z3(step_up_z3(IntVal(row[key]), *date_z3(row.get("dateAcquired")), mode), IntVal(reported))
        total, reported = total + net, scalar(left)
    return scalar(total)


def _already_on_8949(lots: list[dict], eins: set[str], term: str, mode: str) -> int:
    total = IntVal(0)
    for lot in lots:
        if lot["term"] != term or lot.get("qofDeferredGainCents", 0) > 0 or "Z" in (lot.get("adjustmentCode") or ""):
            continue
        named = (lot.get("qofEin") or "").strip() in eins or any(ein in lot["description"] for ein in eins)
        if named or FUND_NAME.search(lot["description"]):
            gain = _max0(IntVal(lot["proceedsCents"] - lot["costBasisCents"] + (lot.get("adjustmentCents") or 0)))
            total = total + _line_nonneg(gain, mode)
    return scalar(total)


def opportunity_zones_sync_expected(case: dict) -> dict:
    mode, year = case["mode"], case.get("taxYear")
    oz = case["oz"] or {}
    source = [{"id": f"lot-{index}", "description": "Lot", "term": "long", "covered": True, "washSaleDisallowedCents": 0, **lot} for index, lot in enumerate(case["lots"])]
    lots: list[dict] = []
    rows: list[dict] = []
    warnings: list[dict] = []
    for lot in source:
        _elect(lot, mode, lots, rows, warnings)
    beginning, explicit, inclusions, stated = (
        [_holding(entry, mode, warnings) for entry in oz.get(key, [])]
        for key in ("beginningHoldings", "currentYearDeferrals", "inclusionEvents", "endingHoldings")
    )
    deferrals = [*rows, *explicit]
    held = [*beginning, *deferrals]
    ending = stated or _ending(held, inclusions)
    out_lots = [_lot_view(lot) for lot in lots]
    if not (held or inclusions or ending):
        return {"lots": out_lots, "result": None, "warnings": warnings, "deadline": []}

    def total(entries: list[dict], key: str) -> int:
        return scalar(sum((IntVal(entry[key]) for entry in entries), IntVal(0)))

    included = {key: total(inclusions, key) for key in (ST, LT)}
    final = {key: _final_year(held, key, included[key], mode) if year == 2026 else 0 for key in (ST, LT)}
    eins = {row["qofEin"] for row in (*held, *inclusions)} - {""}
    matched = {key: _already_on_8949(lots, eins, term, mode) for key, term in ((ST, "short"), (LT, "long"))}
    added = {key: scalar(_max0(IntVal(included[key] + final[key] - matched[key]))) for key in (ST, LT)}
    deferred = total(deferrals, ST) + total(deferrals, LT)
    result = {
        "beginningHoldings": beginning, "currentYearDeferrals": deferrals, "inclusionEvents": inclusions, "endingHoldings": ending,
        "totalBeginningShortTermCents": total(beginning, ST), "totalBeginningLongTermCents": total(beginning, LT),
        "totalDeferredShortTermCents": total(deferrals, ST), "totalDeferredLongTermCents": total(deferrals, LT), "totalDeferredGainCents": deferred,
        "totalInclusionShortTermCents": included[ST], "totalInclusionLongTermCents": included[LT],
        "mandatory2026InclusionShortTermCents": final[ST], "mandatory2026InclusionLongTermCents": final[LT],
        "scheduleDInclusionShortTermGainCents": added[ST], "scheduleDInclusionLongTermGainCents": added[LT],
        "totalEndingShortTermCents": total(ending, ST), "totalEndingLongTermCents": total(ending, LT),
    }
    warnings.append({"code": "FORM_8997_QOF_STATEMENT", "cents": [deferred]})
    if (reported := included[ST] + included[LT]) > 0:
        extra = added[ST] + added[LT]
        warnings.append({"code": "QOF_INCLUSION_REPORT_ON_8949", "cents": [reported, extra] if extra > 0 else [reported], "matched": extra <= 0})
    outstanding = total(beginning, ST) + total(beginning, LT) + deferred
    deadline = [{"code": "QOF_DECEMBER_31_2026_INCLUSION", "cents": [outstanding]}] if year == 2026 and outstanding > 0 else []
    return {"lots": out_lots, "result": result, "warnings": warnings, "deadline": deadline}
