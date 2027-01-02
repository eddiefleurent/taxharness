"""Symbolic state payment routing, source precedence and unapplied-payment notices."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, Bools, If, Implies, IntVal, Ints, Not, Or

from anchors import AnchorDrift, check_snippets
from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove, read, z3_line
from state_anchor_definitions_graduated import STATE_ESTIMATED_PAYMENTS_ANCHORS

COMBINED = ("CA", "NY")
ADJUSTMENTS = ("stateExtensionPaymentsCents", "statePriorYearAppliedCents", "stateUseTaxCents")
SUPPORTED = (("CA", "NY", "VA"), ("CA", "NY", "VA"), ("VA",))
NO_RETURN = ("AK", "FL", "NV", "SD", "TN", "TX", "WY")
DEDICATED = dict(CA="caUseTaxCents", IL="ilCredits.useTaxCents", NC="ncUseTaxCents", NY="nyLocalResidency.useTaxCents")
SOURCES = ("stateEstimatedPaymentsCents", "ncEstimatedPaymentsCents", ADJUSTMENTS[1], ADJUSTMENTS[0])
LINES = (
    ("est", "State estimated payments"),
    ("72", "California estimated tax and other payments"),
    ("26", "Georgia estimated tax paid"),
    ("75", "Estimated tax payments and amount paid with Form IT-370"),
)
APPORTIONED = ("", "CA estimated tax and other payments", "NY estimated tax payments and amount paid with Form IT-370")


def _ledger(enabled, combines, nc, supplied, explicit, legacy, prior, extension, mode):
    fallback = And(nc, Not(supplied))
    estimate = If(fallback, legacy, If(supplied, explicit, 0))
    selected = (
        If(And(enabled, estimate > 0), estimate, 0),
        If(And(combines, prior > 0), prior, 0),
        If(And(combines, extension > 0), extension, 0),
    )
    return dict(estimate=selected[0], prior=selected[1], extension=selected[2], legacy=fallback,
                total=sum(selected), combined=If(combines, prior + extension, 0),
                rounded=z3_line(sum(selected), mode))


def _adjustment(amount, active, supported, is_use_tax, dedicated, no_return):
    return If(Or(amount <= 0, And(active, supported)), 0,
              If(Not(active), 1, If(is_use_tax, If(dedicated, 2, 3), If(no_return, 4, 5))))


def _estimated_notice(amount, active):
    return And(amount > 0, Not(active))


def _active(has_parts, listed, resident):
    return If(has_parts, listed, resident)


def _omitted(has_parts, resident_enabled, listed, joint, primary_evidence, spouse_evidence):
    return And(has_parts, resident_enabled, Not(listed), Or(primary_evidence, And(joint, spouse_evidence)))


def prove_state_estimated_payments() -> None:
    try:
        check_snippets(STATE_ESTIMATED_PAYMENTS_ANCHORS, {path: read(path) for path in STATE_ESTIMATED_PAYMENTS_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    enabled, combined, nc, supplied = Bools("payment_enabled payment_combined payment_nc payment_supplied")
    explicit, legacy, prior, extension = Ints("payment_explicit payment_legacy payment_prior payment_extension")
    d = _ledger(enabled, combined, nc, supplied, explicit, legacy, prior, extension, "cents")
    prove("payment ledger conserves positive entries and never leaks adjustments", [
        Implies(combined, And(enabled, Not(nc))), Implies(nc, enabled),
        Not(And(
            d["total"] >= 0, Implies(Not(enabled), d["total"] == 0),
            Implies(And(enabled, supplied, explicit >= 0), d["estimate"] == explicit),
            Implies(And(nc, Not(supplied), legacy >= 0), d["total"] == legacy),
            Implies(And(Not(nc), Not(supplied)), d["estimate"] == 0),
            Implies(Not(combined), And(d["prior"] == 0, d["extension"] == 0, d["combined"] == 0)),
            Implies(And(combined, prior >= 0, extension >= 0), d["total"] - d["estimate"] == d["combined"]),
        )),
    ])
    ignore_explicit = _ledger(enabled, combined, nc, BoolVal(False), explicit, legacy, prior, extension, "cents")
    expect_counterexample("legacy NC payment overrides an explicit zero mutant", [
        enabled, nc, Not(combined), supplied, explicit == 0, legacy > 0, ignore_explicit["total"] != d["total"],
    ])
    rounded = _ledger(enabled, combined, nc, supplied, explicit, legacy, prior, extension, "wholeDollar")["rounded"]
    prove("payment ledger rounds only the final total to the nearest dollar", [
        Not(And(rounded % 100 == 0, rounded - d["total"] <= 50, d["total"] - rounded < 50)),
    ])

    has_parts, listed, resident, supported, use, dedicated, no_return, joint, primary, spouse = Bools(
        "payment_parts payment_listed payment_resident payment_supported payment_use payment_dedicated "
        "payment_no_return payment_joint payment_primary payment_spouse")
    active = _active(has_parts, listed, resident)
    notice = _adjustment(explicit, active, supported, use, dedicated, no_return)
    omitted = _omitted(has_parts, enabled, listed, joint, primary, spouse)
    prove("payment notices report each positive unrouted entry and respect part-year ownership", [
        Not(And(
            Implies(has_parts, active == listed), Implies(Not(has_parts), active == resident),
            (notice == 0) == Or(explicit <= 0, And(active, supported)),
            (notice == 1) == And(explicit > 0, Not(active)),
            Implies(Or(active, explicit <= 0), Not(_estimated_notice(explicit, active))),
            Implies(And(Not(joint), Not(primary)), Not(omitted)),
            Implies(omitted, And(has_parts, enabled, Not(listed))),
        )),
    ])


def _adjustment_message(reason, field, code, cents):
    prefix = f"{field}.{code} (${cents // 100:,}.{cents % 100:02d}) was not applied because"
    if reason == 1:
        return f"{prefix} {code} is not part of this return. Add {code} to state or partYearStates, or remove {field}.{code} and account for it separately before filing."
    if reason == 2:
        return f"{prefix} stateUseTaxCents is only supported for VA. Move this amount to {DEDICATED[code]} and remove {field}.{code} before filing."
    if reason == 3:
        return f"{prefix} stateUseTaxCents is only supported for VA. Remove {field}.{code} and report or pay {code} use tax separately before filing."
    if reason == 4:
        return f"{prefix} no {code} individual income tax return is calculated. Remove {field}.{code} and account for it directly with {code} before filing."
    kind = ("extension payments", "prior-year overpayments")[ADJUSTMENTS.index(field)]
    return (f"{prefix} {kind} via {field} are only modeled for CA, NY, and VA. If {code} combines {kind} with estimated payments on one line, "
            f"move this amount into stateEstimatedPaymentsCents.{code}; otherwise remove {field}.{code} and report it directly on your {code} return before filing.")


def _active_in(vector, code):
    return _active(BoolVal("parts" in vector), BoolVal(code in vector.get("parts", [])), BoolVal(code == vector["state"]))


def expected(vector: dict) -> dict:
    code, state, mode = (vector[k] for k in ("code", "state", "mode"))
    estimates = vector.get("estimated", {})
    adjustments = [vector.get(key, {}) for key in ("extension", "prior", "use")]
    extension, prior, _ = adjustments
    legacy = vector.get("legacy", 0)
    estimates_to_check = [*estimates.items()] + ([] if "NC" in estimates else [("NC", legacy)])
    adjustments_to_check = [(field, allowed, s, cents) for field, allowed, amounts in zip(ADJUSTMENTS, SUPPORTED, adjustments, strict=True)
                            for s, cents in amounts.items()]
    joint = BoolVal(vector.get("filing", "mfj") == "mfj" and not vector.get("qss", False))
    wage_owners = {owner for s, owner in vector.get("wages", []) if s.strip().upper() == state}

    model = _ledger(BoolVal(code != "none"), BoolVal(code in COMBINED), BoolVal(code == "NC"),
                    BoolVal(code in estimates), IntVal(estimates.get(code, 0)), IntVal(legacy),
                    IntVal(prior.get(code) or 0), IntVal(extension.get(code) or 0), mode)
    model.update(
        applies=And(BoolVal(code in SUPPORTED[0]), _active_in(vector, code)),
        line=If(BoolVal(code == "CA"), 1, If(BoolVal(code == "GA"), 2, If(BoolVal(code == "NY"), 3, 0))),
        apportioned=If(BoolVal(code == "CA"), 1, If(BoolVal(code == "NY"), 2, 0)),
        omitted=_omitted(BoolVal("parts" in vector), BoolVal(state != "none"), BoolVal(state in vector.get("parts", [])),
                         joint, BoolVal("primary" in wage_owners), BoolVal("spouse" in wage_owners)),
        ptet=And(BoolVal("k1" in vector), Or(joint, BoolVal(vector.get("k1") == "primary")),
                 _active_in(vector, "CA"), Not(BoolVal(vector.get("ptetConfirmed", False)))),
    )
    for i, (s, cents) in enumerate(estimates_to_check):
        model[f"estimated{i}"] = _estimated_notice(IntVal(cents), _active_in(vector, s))
    for i, (field, allowed, s, cents) in enumerate(adjustments_to_check):
        model[f"adjustment{i}"] = _adjustment(IntVal(cents or 0), _active_in(vector, s), BoolVal(s in allowed),
                                              BoolVal(field == ADJUSTMENTS[2]), BoolVal(s in DEDICATED), BoolVal(s in NO_RETURN))
    result = concrete_values(model)

    source = SOURCES[int(result["legacy"])]
    entry_specs = (
        ("estimated", "State estimated payments entered", source, result["estimate"]),
        ("prior-year-applied", "Prior-year state overpayment applied", SOURCES[2], result["prior"]),
        ("extension", "State extension payment entered", SOURCES[3], result["extension"]),
    )
    entries = [dict(key=key, label=label, source=f"input.{field}", cents=cents)
               for key, label, field, cents in entry_specs if cents]
    estimated_warnings = [
        dict(code="STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
             message=f"State estimated payments for {s} were not applied because {s} is not part of this return.")
        for i, (s, _) in enumerate(estimates_to_check) if result[f"estimated{i}"]
    ]
    warnings = estimated_warnings + [
        dict(code="STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED", message=_adjustment_message(reason, field, s, cents),
             target=dict(section="review-section-json-fields"))
        for i, (field, _, s, cents) in enumerate(adjustments_to_check) if (reason := result[f"adjustment{i}"])
    ]
    if result["omitted"]:
        parts = ", ".join(vector["parts"])
        warnings.append(dict(
            code="STATE_NOT_IN_PART_YEAR_STATES", target=dict(section="review-section-tech"),
            message=f"state is {state} and a W-2 reports {state}, but partYearStates lists only {parts}. When partYearStates is set it replaces state, so no {state} return is calculated. Add a {state} entry to partYearStates (full_year, part_year, or nonresident) to include it.",
        ))
    if result["ptet"]:
        warnings.append(dict(code="STATE_PTET_REVIEW",
                             message="Schedule K-1 pass-through income is reported in PTET-eligible state(s) (CA) with no PTET elections entered. Confirm whether any partnership or S-corporation elected PTET, or set ptetNotElectedConfirmed: true."))
    line, label = LINES[result["line"]]
    if line == "est" and "name" in vector:
        label = f'{vector["name"]} estimated payments'
    return dict(entries=entries, combined=result["combined"],
                entered=dict(cents=result["total"], source=" + ".join(e["source"] for e in entries) or f"input.{source}"),
                rounded=result["rounded"], applies=result["applies"],
                line=dict(line=line, label=label, amountCents=result["rounded"]),
                apportioned=APPORTIONED[result["apportioned"]] or f"{code} estimated payments",
                estimatedWarnings=estimated_warnings, warnings=warnings)


def cases() -> list[dict]:
    scenarios = [
        dict(code="none", state="none"),
        dict(code="NC", state="NC", legacy=149),
        dict(code="NC", state="CA", legacy=150),
        dict(code="NC", state="CA", legacy=1),
        dict(code="NC", state="CA", legacy=500, estimated={"NC": 0}),
        dict(code="NC", state="NC", legacy=500, estimated={"NC": 151}),
        dict(code="NC", state="NC", legacy=500, estimated={"NC": -1}),
        dict(code="NC", state="VA", legacy=0),
        dict(code="NC", state="VA"),
        dict(code="VA", state="VA", name="Virginia", prior={"VA": 250}, extension={"VA": 251}, use={"VA": 301}),
        dict(code="CA", state="CA"),
        dict(code="GA", state="GA", estimated={"GA": 19}, prior={"GA": 149}, extension={"GA": 159}),
        dict(code="CA", state="CA", estimated={"CA": 49}, extension={"CA": 49}, prior={"CA": 49}),
        dict(code="CA", state="CA", estimated={"CA": 0}, extension={"CA": 0}, prior={"CA": 0}),
        dict(code="NY", state="NY", extension={"NY": 50}, prior={"NY": 101}, use={"NY": 999}),
        dict(code="NY", state="NY", extension={"NY": 1}),
        dict(code="CA", state="VA", prior={"CA": 101}, use={"CA": 876}),
        dict(code="TX", state="TX", extension={"TX": 100}, prior={"TX": 199}),
        dict(code="WA", state="WA", extension={"WA": 100}),
        dict(code="NH", state="NH", extension={"NH": 100}),
        dict(code="NC", state="NC", use={"NC": 1101}),
        dict(code="IL", state="IL", use={"IL": 1201}),
        dict(code="GA", state="GA", use={"GA": 1301}),
        dict(code="GA", state="GA", extension={"GA": 0, "NY": None}, prior={"NC": None}, use={"GA": None}),
        dict(code="CA", state="CA", parts=["VA"], estimated={"CA": 1, "VA": 50, "GA": 0},
             prior={"CA": 1, "VA": 2}, extension={"VA": 3}, use={"CA": 200, "VA": 101}, wages=[["CA", "primary"]]),
        dict(code="VA", state="CA", parts=["VA", "CA"], wages=[["CA", "primary"]]),
        dict(code="VA", state="CA", parts=[], wages=[["CA", "primary"]]),
        dict(code="VA", state="CA", parts=["VA"], wages=[[" ca ", "primary"]]),
        dict(code="VA", state="CA", parts=["VA"], wages=[["VA", "primary"]]),
        dict(code="VA", state="CA", parts=["VA"], wages=[["CA", "spouse"]]),
        dict(code="VA", state="CA", parts=["VA"], wages=[["CA", "spouse"]], filing="single"),
        dict(code="VA", state="CA", parts=["VA"], wages=[["CA", "spouse"]], filing="mfj", qss=True),
        dict(code="CA", state="CA", k1="primary", estimated={"NC": 1}, use={"CA": 100}),
        dict(code="CA", state="CA", k1="spouse", filing="single"),
        dict(code="CA", state="CA", k1="primary", ptetConfirmed=True),
        dict(code="none", state="none", parts=["VA"], wages=[["none", "primary"]]),
    ]
    return [dict(mode=mode, **v) for mode in ROUNDING_MODES for v in scenarios]


def replay_state_estimated_payments() -> None:
    rows = [dict(vector=v, expected=expected(v)) for v in cases()]
    try:
        completed = subprocess.run(["bun", str(Path(__file__).with_name("bun_sync_state_estimated_payments.js"))],
                                   input=json.dumps(dict(rows=rows)), cwd=ROOT, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State estimated payments Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State estimated payments Bun replay failed: {completed.stderr}")
    for row, actual in zip(rows, json.loads(completed.stdout), strict=True):
        if row["expected"] != actual:
            raise CheckError(3, f"State estimated payments mismatch: {row} != {actual}")
    print(f"  State estimated payments replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
