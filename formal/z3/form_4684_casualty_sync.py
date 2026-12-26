"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-4684.ts (IRC 165(h), 165(i), 139)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not

from business_property_sync_common import line, rated
from capital_assets_sync_common import bounded, date_z3, scalar
from common import ROUNDING_MODES, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from form_4684_casualty_sync_cases import form_4684_casualty_sync_cases as form_4684_casualty_sync_cases
from sync_dates import date_before_z3

EVENT_FLOOR, DISASTER_FLOOR = 10_000, 50_000
STATE_DISASTERS_FROM = 2026
ITEM_MUTANTS = ("ignore_reimbursement", "loss_above_basis", "gain_and_loss")
NETTING_MUTANTS = ("undeclared_fully_deductible", "drop_disaster_priority")


def casualty_item_z3(basis, reimbursed, before, after, total_loss, mutant: str | None = None) -> dict:
    """Form 4684 lines 2-9 / 20-27: gain over basis, or the smaller of basis and value decline less reimbursement."""
    gain = _max0(reimbursed - basis)
    shown_before, shown_after = If(gain > 0, 0, before), If(gain > 0, 0, after)
    decline = _max0(shown_before - shown_after)
    smaller = If(gain > 0, 0, If(total_loss, basis, decline if mutant == "loss_above_basis" else _min2(basis, decline)))
    loss = _max0(smaller - (IntVal(0) if mutant == "ignore_reimbursement" else reimbursed))
    return dict(gain=gain, before=shown_before, after=shown_after, decline=decline, smaller=smaller, loss=loss + gain if mutant == "gain_and_loss" else loss)


def personal_netting_z3(gains, qualified, declared, undeclared, mutant: str | None = None) -> dict:
    """IRC 165(h)(5): undeclared losses offset personal gains only; qualified disaster losses net first."""
    allowed = undeclared if mutant == "undeclared_fully_deductible" else _min2(undeclared, gains)
    losses = qualified + declared + allowed
    excess = _max0(losses - gains)
    disaster = IntVal(0) if mutant == "drop_disaster_priority" else _min2(excess, qualified)
    return dict(losses=losses, netGain=_max0(gains - losses), disasterLoss=disaster, remaining=_max0(excess - disaster))


def agi_floor_z3(remaining, agi, mode: str) -> dict:
    floor = If(remaining > 0, _round_nonneg(_max0(agi), 10, mode), 0)
    return dict(line17AgiFloorCents=floor, scheduleALine15CasualtyLossCents=_max0(remaining - floor))


def prove_form_4684_casualty_sync() -> None:
    basis, reimbursed, before, after = Ints("cas_basis cas_reimbursed cas_before cas_after")
    total = Bool("cas_total_loss")
    dom = [bounded(0, 500_000_000, basis, reimbursed, before, after)]

    def item_law(mutant: str | None):
        r = casualty_item_z3(basis, reimbursed, before, after, total, mutant)
        return And(
            r["loss"] >= 0, r["loss"] <= _max0(basis - reimbursed), Implies(r["gain"] > 0, And(r["loss"] == 0, r["smaller"] == 0)),
            Implies(Not(total), r["loss"] <= _max0(before - after)), Implies(And(total, r["gain"] == 0), r["loss"] == basis - reimbursed),
        )

    prove("casualty item loss is bounded by unreimbursed basis and value decline", [*dom, Not(item_law(None))])
    for mutant in ITEM_MUTANTS:
        expect_counterexample(f"casualty item {mutant}", [*dom, Not(item_law(mutant))])

    gains, qualified, declared, undeclared = Ints("cas_gains cas_qualified cas_declared cas_undeclared")
    net_dom = [bounded(0, 500_000_000, gains, qualified, declared, undeclared)]

    def netting_law(mutant: str | None):
        r = personal_netting_z3(gains, qualified, declared, undeclared, mutant)
        return And(
            r["disasterLoss"] + r["remaining"] <= qualified + declared, r["disasterLoss"] <= qualified,
            Implies(r["remaining"] > 0, r["disasterLoss"] == qualified), gains + r["disasterLoss"] + r["remaining"] == r["losses"] + r["netGain"],
        )

    prove("personal casualty netting never deducts undeclared losses beyond personal gains", [*net_dom, Not(netting_law(None))])
    for mutant in NETTING_MUTANTS:
        expect_counterexample(f"personal casualty netting {mutant}", [*net_dom, Not(netting_law(mutant))])
    remaining, agi = Int("cas_remaining"), Int("cas_agi")
    for mode in ROUNDING_MODES:
        floor = agi_floor_z3(remaining, agi, mode)
        floor_dom = [bounded(0, 500_000_000, remaining), bounded(-500_000_000, 500_000_000, agi)]
        allowed = floor["scheduleALine15CasualtyLossCents"]
        prove(f"casualty AGI floor {mode}", [*floor_dom, Not(And(allowed >= 0, allowed <= remaining, Implies(agi <= 0, allowed == remaining)))])


def _optional(entry: dict, *keys: str) -> dict:
    return {key: entry[key] for key in keys if entry.get(key) is not None}


def _item(entry: dict, reimbursed: int, total: bool, mode: str) -> dict:
    amounts = (line(entry[key], mode) for key in ("costOrAdjustedBasisCents",))
    before, after = (line(entry[key], mode) for key in ("fmvBeforeCents", "fmvAfterCents"))
    return concrete_values(casualty_item_z3(*(IntVal(v) for v in (*amounts, reimbursed, before, after)), BoolVal(total)))


def _section_a(event: dict, year: int, mode: str, warnings: list[dict]) -> dict:
    relief = line(event["irc139ReliefCents"], mode)
    pool = relief if event["insuranceIncludesIrc139Relief"] else 0
    if pool > 0:
        warnings.append({"code": "IRC_139_RELIEF_EXCLUDED_FROM_INSURANCE", "cents": [relief], "years": []})
    rows = []
    for prop in event["properties"]:
        raw = line(prop["insuranceOrReimbursementCents"], mode)
        offset = min(raw, pool)
        pool -= offset
        item = _item(prop, raw - offset, False, mode)
        rows.append({
            **_optional(prop, "description", "dateAcquired"), "line2BasisCents": line(prop["costOrAdjustedBasisCents"], mode),
            "line3InsuranceCents": raw - offset, "line4GainCents": item["gain"], "line5FmvBeforeCents": item["before"], "line6FmvAfterCents": item["after"],
            "line7FmvDeclineCents": item["decline"], "line8SmallerOfBasisOrDeclineCents": item["smaller"], "line9LossCents": item["loss"],
        })
    federal = event["federallyDeclaredDisaster"]
    qualified, elected = federal and event["isQualifiedDisasterLoss"], federal and event["electPriorYear165i"]
    loss = sum(row["line9LossCents"] for row in rows)
    floor = 0 if loss == 0 else DISASTER_FLOOR if qualified else EVENT_FLOOR
    net = max(0, loss - floor)
    if elected:
        warnings.append({"code": "IRC_165I_PRIOR_YEAR_ELECTION", "cents": [], "years": [year - 1, year + 1]})
    if net > 0 and not _declared(event, year):
        warnings.append({"code": "FORM_4684_NON_FEDERALLY_DECLARED_LIMITED", "cents": [], "years": []})
    return {
        **_optional(event, "description", "disasterDate", "femaDisasterCode"), "federallyDeclaredDisaster": federal,
        "stateDeclaredDisaster": event["stateDeclaredDisaster"], "isQualifiedDisasterLoss": qualified, "electPriorYear165i": elected,
        **({"election165iDeadlineYear": year + 1} if elected else {}), "excludedIrc139ReliefCents": relief, "properties": rows,
        "line10TotalLossCents": loss, "line11EventFloorCents": floor, "line12NetEventLossCents": net,
        "totalEventGainCents": sum(row["line4GainCents"] for row in rows),
    }


def _declared(event: dict, year: int) -> bool:
    return event["federallyDeclaredDisaster"] or (year >= STATE_DISASTERS_FROM and event["stateDeclaredDisaster"])


def _section_b(event: dict, mode: str, warnings: list[dict]) -> dict:
    reimbursed = line(event["insuranceOrReimbursementCents"], mode)
    item = _item(event, reimbursed, event["isTotalLossOrTheft"], mode)
    if item["loss"] > 0 and not event["profitMotivated"]:
        warnings.append({"code": "FORM_4684_SECTION_B_PROFIT_MOTIVE_REQUIRED", "cents": [], "years": []})
    return {
        **_optional(event, "description", "dateAcquired", "discoveryYear"), **{key: event[key] for key in ("holdingPeriod", "propertyCategory", "profitMotivated")},
        "line20BasisCents": line(event["costOrAdjustedBasisCents"], mode), "line21InsuranceCents": reimbursed, "line22GainCents": item["gain"],
        "line23FmvBeforeCents": item["before"], "line24FmvAfterCents": item["after"], "line25FmvDeclineCents": item["decline"],
        "line26SmallerOrBasisCents": item["smaller"], "line27LossCents": item["loss"] if event["profitMotivated"] else 0,
    }


def _short_term(prop: dict, event: dict) -> bool:
    """IRC 1222: short-term when the casualty falls on or before the first anniversary of acquisition."""
    (has_start, start), (has_end, end) = date_z3(prop.get("dateAcquired")), date_z3(event.get("disasterDate"))
    anniversary = (start[0] + 1, start[1], start[2])
    return scalar(And(has_start, has_end, Not(date_before_z3(end, start)), Not(date_before_z3(anniversary, end))))


def _personal(events: list[dict], offset: int, year: int, mode: str) -> dict:
    current = [event for event in events if not event["electPriorYear165i"]]
    pairs = [(row["line4GainCents"], _short_term(row, event)) for event in current for row in event["properties"]]
    short, both = sum(gain for gain, is_short in pairs if is_short), sum(gain for gain, _ in pairs)
    gains = max(0, both - offset)
    buckets = {"qualified": 0, "declared": 0, "undeclared": 0}
    for event in current:
        bucket = "qualified" if event["isQualifiedDisasterLoss"] else "declared" if _declared(event, year) else "undeclared"
        buckets[bucket] += event["line12NetEventLossCents"]
    net = concrete_values(personal_netting_z3(IntVal(gains), *(IntVal(buckets[key]) for key in ("qualified", "declared", "undeclared"))))
    short_net = rated(net["netGain"], short, both, mode) if both > 0 else 0
    return {
        "line13TotalPersonalGainsCents": gains, "line14TotalPersonalLossesCents": net["losses"], "line15NetPersonalGainCents": net["netGain"],
        "line15ShortTermPersonalGainCents": short_net, "line15LongTermPersonalGainCents": net["netGain"] - short_net,
        "netQualifiedDisasterLossCents": net["disasterLoss"], "line16RemainingPersonalLossCents": net["remaining"],
    }


def _business(events: list[dict], short_offset: int, long_offset: int) -> dict:
    def total(key: str, **match: str) -> int:
        return sum(event[key] for event in events if all(event[name] == value for name, value in match.items()))

    income = {term: total("line27LossCents", holdingPeriod=term, propertyCategory="income_producing") for term in ("short", "long")}
    trade = {term: total("line27LossCents", holdingPeriod=term, propertyCategory="business") for term in ("short", "long")}
    short_gain = max(0, total("line22GainCents", holdingPeriod="short") - short_offset)
    long_gain = max(0, total("line22GainCents", holdingPeriod="long") - long_offset)
    long_loss = trade["long"] + income["long"]
    net_loss = long_loss > long_gain
    schedule_a = income["long"] if net_loss else 0
    return {
        "sectionBShortTermIncomeProducingLossCents": income["short"], "sectionBLongTermIncomeProducingLossCents": income["long"],
        "sectionBShortTermBusinessLossCents": trade["short"], "sectionBLongTermBusinessLossCents": trade["long"],
        "sectionBShortTermGainsCents": short_gain, "sectionBLongTermGainsCents": long_gain, "sectionBTotalGainsCents": short_gain + long_gain,
        "sectionBLine31NetShortTermCents": short_gain - trade["short"], "sectionBLine36LongTermGainsCents": long_gain,
        "sectionBLine37LongTermLossesCents": long_loss, "sectionBLine38aNetLongTermBusinessCents": long_gain - trade["long"] if net_loss else 0,
        "sectionBLine38bLongTermScheduleALine16Cents": schedule_a, "sectionBLine39LongTermNetGainCents": 0 if net_loss else long_gain - long_loss,
        "sectionBScheduleALine16LossCents": income["short"] + schedule_a,
    }


def form_4684_casualty_sync_expected(case: dict) -> dict:
    entry, mode, year = case["input"], case["mode"], case["taxYear"]
    if entry is None or not (entry["sectionAEvents"] or entry["sectionBEvents"] or entry["irc139DisasterReliefCents"] > 0):
        return {"preAgi": None, "final": None}
    warnings: list[dict] = []
    offsets = {key: line(value, mode) for key, value in (case.get("offsets") or {}).items()}
    section_a = [_section_a(event, year, mode, warnings) for event in entry["sectionAEvents"]]
    section_b = [_section_b(event, mode, warnings) for event in entry["sectionBEvents"]]
    personal = _personal(section_a, offsets.get("sectionACents", 0), year, mode)
    business = _business(section_b, offsets.get("sectionBShortTermCents", 0), offsets.get("sectionBLongTermCents", 0))
    result = {
        "sectionAEvents": section_a, "sectionBEvents": section_b,
        "excludedIrc139DisasterReliefCents": line(entry["irc139DisasterReliefCents"], mode) + sum(event["excludedIrc139ReliefCents"] for event in section_a),
        **personal, **business, "line17AgiFloorCents": 0, "scheduleALine15CasualtyLossCents": 0,
        "totalScheduleALine16LossCents": personal["netQualifiedDisasterLossCents"] + business["sectionBScheduleALine16LossCents"],
        "hasPriorYear165iElection": any(event["electPriorYear165i"] for event in section_a),
    }
    floor = concrete_values(agi_floor_z3(IntVal(personal["line16RemainingPersonalLossCents"]), IntVal(case["agi"]), mode))
    return {"preAgi": {"result": result, "warnings": warnings}, "final": {"result": {**result, **floor}, "warnings": warnings}}
