"""Explicit-credit replay fixtures for the PTET confirmation state machine."""

from z3 import And, If, IntVal, Or

from common import concrete_values, z3_line, zmax, zmin
from state_apportionment_amounts import MISSING, transition
from z3_rounding import z3_apply, z3_round_half_up_nonneg


def _flat_default_credits(v, slots, result, ostc_warnings):
    for slot in slots:
        entry, row = slot["entry"], slot["draft"]
        if entry["residency"] != "full_year" or entry["state"] != "IN" or entry.get("otherStateCredits"):
            continue
        if slot["state"]["status"] != "calculated" or row["ostcEligibleTaxCents"] <= 0:
            continue
        available = IntVal(row["ostcEligibleTaxCents"])
        direct_hsa = z3_line(IntVal(v.get("hsaDeduction", 0)), v["mode"]) > 0
        for other in slots:
            other_entry, other_row = other["entry"], other["draft"]
            if other_entry["residency"] != "nonresident" or other_entry["state"] != "CA" or other["state"]["status"] != "calculated":
                continue
            source = other_entry.get("stateSourceIncomeCents")
            num, den = other_row["fraction"]
            if num <= 0:
                continue
            if source is not None:
                flat_claim = z3_apply(zmin(IntVal(source), IntVal(row["taxableIncomeCents"])), IntVal(300), IntVal(10_000), v["mode"])
                overlap_claim = zmin(IntVal(row["ostcEligibleTaxCents"]), z3_apply(IntVal(row["ostcEligibleTaxCents"]), IntVal(num), IntVal(den), v["mode"]))
                claiming_tax = If(direct_hsa, overlap_claim, flat_claim)
                fallback = direct_hsa
            else:
                claiming_tax = zmin(IntVal(row["ostcEligibleTaxCents"]), z3_apply(IntVal(row["ostcEligibleTaxCents"]), IntVal(num), IntVal(den), v["mode"]))
                fallback = True
            other_tax = IntVal(other_row["ostcEligibleTaxCents"])
            credit = If(not row["barsOtherStateCredit"], zmax(IntVal(0), zmin(claiming_tax, zmin(other_tax, available))), 0)
            fields = concrete_values(dict(credit=credit, fallback=fallback))
            available -= credit
            if fields["credit"] > 0:
                result.setdefault("IN", []).append(dict(otherState="CA", creditCents=fields["credit"]))
                if fields["fallback"] and ostc_warnings is not None:
                    ostc_warnings.setdefault("IN", []).append(dict(
                        code="STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE",
                        message="Estimated IN credit for CA using proportional overlap because CA and IN tax different income bases. Enter doubleTaxedIncomeCents (\"Income taxed by both IN and CA\") to apply the statutory flat-rate credit.",
                    ))


def _credits(v, slots, ostc_warnings=None):
    result = {}
    for slot in slots:
        entry, row = (slot[k] for k in ("entry", "draft"))
        available = IntVal(row["ostcEligibleTaxCents"])
        for item in sorted(entry.get("otherStateCredits", []), key=lambda item: item["otherState"]):
            source = item["otherState"]
            if not any(candidate["entry"]["state"] == source for candidate in slots):
                continue
            entity = z3_line(IntVal(item.get("entityLevelPtetPaidCents", 0)), v["mode"])
            paid = z3_line(IntVal(item["actualOtherStateTaxPaidCents"]), v["mode"]) + entity
            denominator = IntVal(row["ostcIncomeBaseCents"])
            scale = 10_000
            share = z3_round_half_up_nonneg(zmin(IntVal(item["doubleTaxedIncomeCents"]), denominator) * scale, denominator)
            cap = If(denominator > 0, z3_apply(IntVal(row["ostcEligibleTaxCents"]), share, IntVal(scale), v["mode"]), 0)
            claiming_ok = Or(
                slot["state"]["status"] == "calculated",
                And(slot["state"]["status"] == "no_income_tax", IntVal(row["ostcEligibleTaxCents"]) > 0),
            )
            credit = If(And(not row["barsOtherStateCredit"], claiming_ok), zmax(IntVal(0), zmin(cap, zmin(available, paid))), 0)
            fields = concrete_values(dict(credit=credit, entity=entity))
            available -= credit
            if fields["credit"] > 0:
                credit_item = dict(otherState=source, creditCents=fields["credit"])
                if fields["entity"] > 0:
                    credit_item["entityLevelPtetPaidCents"] = fields["entity"]
                result.setdefault(entry["state"], []).append(credit_item)
    _flat_default_credits(v, slots, result, ostc_warnings)
    for slot in slots:
        if slot["draft"]["barsOtherStateCredit"]:
            result.pop(slot["entry"]["state"], None)
    return result


def _addback(v, slot, sources):
    code = slot["entry"]["state"]
    if code != "IA":
        return 0
    paid = {item["otherState"]: item.get("entityLevelPtetPaidCents", 0)
            for entry in v.get("input", {}).get("partYearStates", [])
            if entry["state"] == code for item in entry.get("otherStateCredits", [])}
    return concrete_values(dict(amount=sum((z3_line(IntVal(paid[s]), v["mode"]) for s in sources), IntVal(0))))["amount"]


def _confirmed(v, slots, credits):
    confirmed = {}
    for slot in slots:
        if slot["entry"]["residency"] == "nonresident":
            continue
        code = slot["entry"]["state"]
        sources = [item["otherState"] for item in credits.get(code, []) if item.get("entityLevelPtetPaidCents", 0) > 0]
        if _addback(v, slot, sources) > 0:
            confirmed[code] = sources
    return confirmed


def resolve_passes(v, slots, calls, post_calls, build_draft, ostc_warnings=None):
    from state_apportionment_outputs import module_output

    def recalculate(slot, sources, index):
        code = slot["entry"]["state"]
        calls.append([code, code if v["primary"] == "none" else v["primary"], v["agi"], _addback(v, slot, sources)])
        spec = slot["spec"]
        options = spec.get("passes", [])
        current = dict(spec, **(options[index] if index < len(options) else {}))
        state, stat = module_output(slot["entry"], current)
        new = build_draft(v, slot["entry"], current, state, stat)
        if new is None:
            entry = dict(slot["entry"], apportionmentRatio=slot["draft"]["apportionmentRatio"])
            new = build_draft(v, entry, current, state, stat)
        slot.update(spec=current, state=state, statutory=stat, draft=new)

    def compute_credits():
        if ostc_warnings is not None:
            ostc_warnings.clear()
        for slot in slots:
            amount = slot["draft"]["ostcEligibleTaxCents"]
            if concrete_values(dict(active=And("post" in slot["spec"], slot["entry"]["residency"] != "nonresident", IntVal(amount) > 0)))["active"]:
                post_calls.append([slot["entry"]["state"], amount])
        return _credits(v, slots, ostc_warnings)

    credits = compute_credits()
    confirmed = _confirmed(v, slots, credits)
    if not confirmed:
        return credits, confirmed
    baselines = [dict(slot) for slot in slots]
    for slot in slots:
        if sources := confirmed.get(slot["entry"]["state"]):
            recalculate(slot, sources, 1)
    credits = compute_credits()
    next_sets = _confirmed(v, slots, credits)
    for slot, baseline in zip(slots, baselines, strict=True):
        code = slot["entry"]["state"]
        before, after = confirmed.get(code, []), next_sets.get(code, [])
        if not before:
            continue
        universe = sorted(set(before) | set(after))
        action = concrete_values(dict(step=transition([s in before for s in universe], [s in after for s in universe])))["step"]
        if action == 1:
            slot.update(baseline)
            del confirmed[code]
        elif action == 3:
            confirmed[code] = after
            recalculate(slot, after, 2)
    return credits, confirmed


def settled_ptet(v, row, options, confirmed):
    code = row["code"]
    reported = sum((item.get("entityLevelPtetPaidCents", 0) for entry in v["entries"] if entry["state"] == code
                    for item in entry.get("otherStateCredits", []) if item["otherState"] in confirmed), 0)
    elections = [e for group in v.get("input", {}).get("k1s", []) for e in group.get("ptetElections", []) if e["state"] == code]
    if not reported and not elections:
        return row
    from state_apportionment_presentation import line

    wired = IntVal(row.get("ptetAddbackCents", 0))
    paid_in = sum((z3_line(IntVal(e["entityPtetPaidCents"]), v["mode"]) for e in elections), IntVal(0))
    fields = concrete_values(dict(inside=zmin(wired, paid_in), outside=zmin(wired - zmin(wired, paid_in), IntVal(reported))))
    row = dict(row)
    if fields["inside"] > 0:
        row["inStatePtetAddbackCents"] = fields["inside"]
    if fields["outside"] > 0:
        row["outOfStatePtetAddbackCents"] = fields["outside"]
        row["warnings"] = [*row["warnings"], dict(code="STATE_OSTC_PTET_ADDBACK_REVIEW",
            message=f"{code} added back out-of-state entity-level PTET reported in otherStateCredits for {', '.join(sorted(confirmed))} without a matching Schedule K-1 PTET election entry. Verify the K-1 federal deduction add-back amount before filing.")]
    if not elections:
        return row
    credit = sum((z3_line(IntVal(e.get("ownerCreditCents", 0)), v["mode"]) for e in elections), IntVal(0))
    tax, eligible = IntVal(row["totalTaxCents"]), IntVal(options["ptetEligible"])
    limit = tax + options["absorbed"] if code == "UT" else tax
    applied = zmin(credit, If(eligible == MISSING, tax, zmax(IntVal(0), zmin(limit, eligible))))
    remainder = credit - applied
    refunded, carried = (0, remainder) if code == "UT" else (remainder, 0)
    raw = tax - applied
    balance = IntVal(row["refundCents"] - row["amountOwedCents"]) + applied + refunded
    fields = concrete_values(dict(
        tax=zmax(IntVal(0), raw), refund=zmax(IntVal(0), balance), owed=zmax(IntVal(0), -balance),
        applied=applied, carried=carried, refunded=refunded, benefit=applied + refunded, credit=credit,
        refundable=IntVal(row.get("refundableCreditsCents", 0)) + refunded + zmax(IntVal(0), -raw),
        absorbed=zmax(IntVal(0), IntVal(row.get("absorbedRefundableCreditsCents", 0)) - zmax(IntVal(0), -raw) + (0 if code == "UT" else applied)),
    ))
    row.update(totalTaxCents=fields["tax"], refundCents=fields["refund"], amountOwedCents=fields["owed"])
    row.pop("absorbedRefundableCreditsCents", None)
    if fields["absorbed"] > 0:
        row["absorbedRefundableCreditsCents"] = fields["absorbed"]
    for key, field in (("ptetCreditAppliedCents", "applied"), ("ptetCreditCarryforwardCents", "carried"),
                       ("ptetCreditRefundableCents", "refunded"), ("refundableCreditsCents", "refundable")):
        if fields[field] > 0:
            row[key] = fields[field]
    lines = []
    if fields["credit"] > 0:
        lines.append(line("PTET-CR", f"{code} PTET credit ({'nonrefundable' if code == 'UT' else 'refundable'})", fields["benefit"]))
    if fields["carried"] > 0:
        lines.append(line("PTET-CF", f"{code} PTET credit carryforward (5-year limit)", fields["carried"]))
        row["warnings"] = [*row["warnings"], dict(code="STATE_PTET_CREDIT_CARRYFORWARD",
            message=f"{code} nonrefundable PTET credit exceeded current-year tax liability; remaining unused credit carries forward for up to 5 years.")]
    index = next((i for i, item in enumerate(row["lines"]) if item["line"] in ("Refund", "Owed")), len(row["lines"]))
    row["lines"][index:index] = lines
    return row
