"""Proof and certified sync for calculateApportionedStateReturns."""

import json
import subprocess
from fractions import Fraction
from pathlib import Path

from z3 import And, BoolVal, If, IntVal, Or

from anchors import AnchorDrift, check_snippets
from common import CheckError, ROOT, concrete_values, read, z3_line
from state_anchor_definitions_graduated import STATE_APPORTIONMENT_ANCHORS
from state_apportionment_amounts import admission, primary, prove_amounts
from state_apportionment_cases import cases
from state_apportionment_outputs import finished_row, module_output, warning
from state_apportionment_presentation import prove_presentation
from state_apportionment_ptet import resolve_passes
from state_apportionment_input_conflict import expected as input_conflict
from state_apportionment_summary_amounts import draft_expected, summary_expected

NC_FIELDS = (
    "federalAgiCents", "ncAdditionsCents", "usTreasuryDeductionCents", "ncAgiDeductionsCents",
    "ncChildDeductionPerChildCents", "ncChildDeductionCents", "ncStandardDeductionCents", "ncTotalDeductionsCents",
    "ncTaxableIncomeCents", "ncTaxRate", "ncTaxCents", "ncUseTaxCents", "ncWithheldCents",
    "ncEstimatedPaymentsCents", "ncTotalPaymentsCents", "ncApplyToEstimatedTaxCents", "ncVoluntaryContributionsCents", "refundOrOwedCents",
)


def draft(v, entry, spec, state, statutory):
    full = entry["residency"] == "full_year"
    source = spec.get("sourced", entry.get("stateSourceIncomeCents"))
    fraction = Fraction(1) if full else Fraction(str(entry["apportionmentRatio"])) if "apportionmentRatio" in entry else (
        Fraction(source, spec.get("worldwide", v["agi"])) if source is not None else None
    )
    if fraction is None:
        return None
    ratio = [fraction.numerator, fraction.denominator]
    code = entry["state"]
    residents = [e["state"] for e in v["entries"] if e["residency"] != "nonresident"]
    reciprocal = entry["residency"] == "nonresident" and v.get("wages", 0) > 0 and (
        (code == "IL" and residents == ["IA"]) or (code == "IN" and residents == ["MI"])
    )
    base = dict(spec.get("base", {}))
    base["bars"] = base.get("barsOtherStateCredit", False)
    if "nc" in spec:
        base["nc"] = spec["nc"].get("ncTaxCents", 0)
    row = draft_expected(dict(entry=entry, state=state, ratio=ratio, agi=v["agi"], base=base, mode=v["mode"],
                              exempt=reciprocal, localExempt=reciprocal and code != "IN",
                              reportedWithholding=sum(w["box17StateWithheldCents"] for w in v.get("input", {}).get("w2s", [])
                                                       if w["state"] == code),
                              **({"statutory": dict(statutory, bars=statutory.get("barsOtherStateCredit", False))}
                                 if statutory is not None else {}),
                              **({"worldwide": spec["worldwide"]} if "worldwide" in spec else {})))
    return dict(row, fraction=ratio, reciprocal=reciprocal, residentCodes=residents)


def _warnings(v, slots):
    entries = v["entries"]
    movers = [slot for slot in slots if slot["entry"]["residency"] == "part_year"]
    ratios = [slot.get("draft") for slot in movers]
    wages = v.get("wages", 0)
    w2s = v.get("input", {}).get("w2s", [])
    work_wages = [sum(w["box1WagesCents"] for w in w2s if w["state"] == slot["entry"]["state"]) for slot in movers]
    use_wage_shares = And(wages > 0, wages == v["agi"], len(movers) > 1, *(BoolVal(
        "apportionmentRatio" not in slot["entry"] and slot["entry"].get("stateSourceIncomeCents") == work
    ) for slot, work in zip(movers, work_wages, strict=True)))
    raw_wages = IntVal(sum(w["box1WagesCents"] for w in w2s))
    wage_denominator = wages - z3_line(raw_wages, v["mode"]) + raw_wages
    millionths = sum((If(use_wage_shares, (2_000_000 * work + wage_denominator) / (2 * wage_denominator),
                         IntVal(2_000_000 * r["fraction"][0] + r["fraction"][1]) / (2 * r["fraction"][1]))
                      for r, work in zip(ratios, work_wages, strict=True) if r is not None), IntVal(0))
    flags = concrete_values(dict(
        total=And(len(movers) > 1, all(r is not None for r in ratios), Or(millionths < 999900, millionths > 1000100)),
        unverified=Or(*(BoolVal(e["residency"] != "full_year" and "apportionmentRatio" not in e and "stateSourceIncomeCents" in e) for e in entries)),
        estimated=Or(*(BoolVal(e["residency"] != "full_year") for e in entries)),
    ))
    out = []
    if flags["total"]:
        out.append(warning("STATE_APPORTIONMENT_RATIO_TOTAL", "Part-year state ratios do not add up to about 100%. Review state income sourcing and adjustments."))
    if flags["unverified"]:
        out.append(warning("STATE_APPORTIONMENT_RATIO_UNVERIFIED", "Confirm sourced income and worldwide income adjustments against the applicable state return instructions."))
    if flags["estimated"]:
        out.append(warning("STATE_APPORTIONMENT_ESTIMATE", "Verify source income, state adjustments, and any credit for tax paid to another state before filing."))
    for slot in slots:
        d, entry = slot.get("draft"), slot["entry"]
        if d and d["reciprocal"]:
            home = d["residentCodes"][0]
            code = entry["state"]
            out.append(warning("STATE_RECIPROCITY_REVIEW", f"{home} and {code} have a wage reciprocity agreement. Claim a refund of any {code} tax withheld on exempt wages on the {code} nonresident return."))
    invalid = sorted(slot["entry"]["state"] for slot in slots if slot["admission"] == 0)
    if invalid:
        out.append(warning("STATE_APPORTIONMENT_INCOMPLETE", f"Part-year move dates are invalid for {', '.join(invalid)}. Fix overlapping, out-of-year, or inverted date ranges before filing."))
    for slot in slots:
        state, entry, spec = (slot[k] for k in ("state", "entry", "spec"))
        code = entry["state"]
        match slot["admission"]:
            case 1:
                out.append(warning("STATE_APPORTIONMENT_INCOMPLETE", f"Enter an explicit apportionment ratio for {code} or provide state-source income with usable worldwide income."))
            case 2:
                out.append(warning("STATE_APPORTIONMENT_INCOMPLETE", f"A state tax calculation is unavailable for {code}."))
            case 3:
                if state["status"] == "no_income_tax" and state["formName"] is None and v.get("input", {}).get("stateEstimatedPaymentsCents", {}).get(code, 0) > 0:
                    out.append(warning("STATE_ESTIMATED_PAYMENTS_NOT_APPLIED", f"No {code} income tax return is calculated, so state estimated payments were not applied to a refund or balance due."))
                out.extend(input_conflict(dict(entry=entry, ratio=slot["initialRatio"], agi=v["agi"],
                                               **({"worldwide": spec["worldwide"]} if "worldwide" in spec else {}))))
    return out


def expected(v):
    slots, calls, post_calls = [], [], []
    for entry in v["entries"]:
        code = entry["state"]
        spec = v["modules"].get(code, {})
        if code in v["modules"]:
            calls.append([code, code if v["primary"] == "none" else v["primary"], v["agi"], 0])
        first = dict(spec, **spec.get("passes", [{}])[0])
        state, stat = module_output(entry, first, code in v["modules"])
        d = draft(v, entry, first, state, stat)
        start, end = entry.get("startDate"), entry.get("endDate")
        valid = entry["residency"] != "part_year" or (start is None and end is None) or (
            start is not None and end is not None and start[:4] == end[:4] == "2025" and start <= end
        )
        plan = concrete_values(dict(gate=admission(valid, d is not None, state["status"] in ("calculated", "no_income_tax"))))
        slots.append(dict(entry=entry, spec=spec, state=state, statutory=stat, draft=d, admission=plan["gate"],
                          initialRatio=d["fraction"] if d else None))
    warnings = _warnings(v, slots)
    admitted = [slot for slot in slots if slot["admission"] == 3]
    ostc_warnings = {}
    credits, confirmed = resolve_passes(v, admitted, calls, post_calls, draft, ostc_warnings)
    if v.get("ptet"):
        warnings = _warnings(v, slots)
    returns = [finished_row(v, slot, credits.get(slot["entry"]["state"], []), confirmed.get(slot["entry"]["state"], []),
                            post_calls, ostc_warnings.get(slot["entry"]["state"], ())) for slot in admitted]
    all_warnings = list(warnings)
    nc = concrete_values(dict.fromkeys(NC_FIELDS, IntVal(0)))
    for slot, row in zip(admitted, returns, strict=True):
        all_warnings.extend(w for w in row["warnings"] if w not in all_warnings)
        if "nc" in slot["spec"]:
            nc = dict(slot["spec"]["nc"], **concrete_values(dict(
                ncTaxableIncomeCents=IntVal(row["taxableIncomeCents"]), ncTaxCents=IntVal(row["totalTaxCents"]),
                refundOrOwedCents=IntVal(row["refundCents"]) - row["amountOwedCents"],
            )))
    idx = concrete_values(dict(index=primary([BoolVal(True) for _ in returns],
                                             [BoolVal(row["code"] == v["primary"]) for row in returns])))["index"]
    fallback = dict(code="none", status="federal_only", formName=None, lines=[], warnings=[],
                    **concrete_values(dict.fromkeys(("taxableIncomeCents", "totalTaxCents", "withholdingCents",
                                                   "estimatedPaymentsCents", "refundCents", "amountOwedCents"), IntVal(0))))
    summary = summary_expected(dict(returns=returns))
    rounded = concrete_values(dict(num=(IntVal(v["agi"]) * 20_000 + 137_500) / 275_000, den=IntVal(10_000)))
    return dict(state=returns[idx] if idx >= 0 else fallback, stateReturns=returns, nc=nc, summary=summary, warnings=all_warnings,
                multiStateWarnings=warnings, calls=calls, postCalls=post_calls, roundedRatio=[rounded["num"], rounded["den"]], summarizedReturns=summary)


def prove_state_apportionment():
    try:
        check_snippets(STATE_APPORTIONMENT_ANCHORS, {path: read(path) for path in STATE_APPORTIONMENT_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    prove_amounts()
    prove_presentation()


def replay_state_apportionment():
    rows = [dict(vector=v, expected=expected(v)) for v in cases()]
    result = subprocess.run(["bun", str(Path(__file__).with_name("bun_sync_state_apportionment.js"))],
                            input=json.dumps(dict(rows=rows)), cwd=ROOT, capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise CheckError(3, result.stderr)
    actual = json.loads(result.stdout)
    if len(actual) != len(rows):
        raise CheckError(3, f"Apportionment replay returned {len(actual)} rows, expected {len(rows)}")
    for index, (value, row) in enumerate(zip(actual, rows, strict=True)):
        if value != row["expected"]:
            mismatches = {k: [value.get(k), row["expected"].get(k)] for k in value.keys() | row["expected"].keys()
                          if value.get(k) != row["expected"].get(k)}
            raise CheckError(3, f"Apportionment replay row {index} ({row['vector'].get('id')}): {mismatches!r}")
    print(f"  Apportionment orchestration replay: {len(rows)} rows")
