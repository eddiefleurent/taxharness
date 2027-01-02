"""Symbolic owner/jurisdiction filtering, provenance, and withholding cross-foot."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, Bools, If, Implies, IntVal, Ints, Not, Or

from anchors import AnchorDrift, check_snippets
from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove, read, z3_line
from state_anchor_definitions_graduated import STATE_WITHHOLDING_ANCHORS

FORM_SPECS = (
    ("w2", "w2s", "w2", "W-2", "box 17 state income tax withheld"),
    ("1099r", "form1099Rs", "r", "1099-R", "state tax withheld"),
    ("1099nec", "form1099Necs", "nec", "1099-NEC", "state tax withheld"),
    ("1099misc", "form1099Miscs", "misc", "1099-MISC", "state tax withheld"),
    ("1099int", "form1099Ints", "int", "1099-INT", "box 17 state income tax withheld"),
    ("1099div", "form1099Divs", "div", "1099-DIV", "box 16 state income tax withheld"),
    ("1099g", "form1099Gs", "g", "1099-G", "box 11 state income tax withheld"),
    ("1099k", "form1099Ks", "k", "1099-K", "box 8 state income tax withheld"),
    ("w2g", "formW2Gs", "w2g", "W-2G", "box 15 state income tax withheld"),
    ("1099b", "capitalLots", "lot", "1099-B", "box 16 state tax withheld"),
)
ALL, PRIMARY, SPOUSE = 0, 1, 2


def _owns(joint, spouse, owner):
    return And(Or(joint, Not(spouse)), Or(owner == ALL, owner == If(spouse, SPOUSE, PRIMARY)))


def _included(joint, spouse, owner, matches, is_lot, lot_has_tax):
    return And(_owns(joint, spouse, owner), matches, Or(Not(is_lot), lot_has_tax))


def _row(joint, spouse, owner, matches, is_lot, lot_has_tax, wage, cents, form_index, row_index):
    included = _included(joint, spouse, owner, matches, is_lot, lot_has_tax)
    return dict(included=included, wages=And(included, wage), other=If(And(included, Not(wage)), cents, 0),
                cents=cents, spouse=spouse, ordinal=form_index + 1, rowOrdinal=row_index + 1)


def _local(joint, spouse, explicit, legacy_matches, legacy, state_rows):
    rows_total = sum((If(matches, cents, 0) for matches, cents in state_rows), IntVal(0))
    return If(_owns(joint, spouse, IntVal(ALL)), If(explicit, rows_total, If(legacy_matches, legacy, 0)), 0)


def prove_state_withholding() -> None:
    try:
        check_snippets(STATE_WITHHOLDING_ANCHORS, {path: read(path) for path in STATE_WITHHOLDING_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    joint, spouse, matches, lot, lot_tax, wage, explicit, local_match = Bools(
        "withholding_joint withholding_spouse withholding_matches withholding_lot withholding_lot_tax withholding_wage "
        "withholding_explicit_local withholding_local_match")
    amount, index, row, local, legacy = Ints("withholding_amount withholding_index withholding_row withholding_local withholding_legacy")
    all_rows, primary, sp = (_row(joint, spouse, IntVal(owner), matches, lot, lot_tax, wage, amount, index, row)
                            for owner in (ALL, PRIMARY, SPOUSE))
    prove("state withholding rows partition exclusively by owner and form type", [
        Not(And(
            all_rows["included"] == Or(primary["included"], sp["included"]),
            Not(And(primary["included"], sp["included"])),
            all_rows["other"] == primary["other"] + sp["other"],
            Implies(And(Not(joint), spouse), Not(all_rows["included"])),
            Implies(Not(matches), Not(all_rows["included"])),
            Implies(And(lot, Not(lot_tax)), Not(all_rows["included"])),
            Implies(all_rows["included"], If(all_rows["wages"], amount, 0) + all_rows["other"] == amount),
            all_rows["rowOrdinal"] - all_rows["ordinal"] == row - index,
        )),
    ])
    ignore_filing = _row(BoolVal(True), spouse, IntVal(ALL), matches, lot, lot_tax, wage, amount, index, row)
    expect_counterexample("non-joint spouse withholding enters the ledger mutant", [
        Not(joint), spouse, matches, Not(lot), Not(wage), amount > 0, ignore_filing["other"] != all_rows["other"],
    ])
    local_amount = _local(joint, spouse, explicit, matches, legacy, [(local_match, local)])
    rounded = z3_line(local_amount, "wholeDollar")
    prove("explicit W-2 locality rows replace legacy box 19 even if no state matches", [
        Not(And(
            Implies(And(Not(joint), spouse), local_amount == 0),
            Implies(explicit, local_amount == If(And(Or(joint, Not(spouse)), local_match), local, 0)),
            Implies(Not(explicit), local_amount == If(And(Or(joint, Not(spouse)), matches), legacy, 0)),
            Implies(And(local >= 0, legacy >= 0),
                    And(rounded % 100 == 0, rounded - local_amount <= 50, local_amount - rounded < 50)),
        )),
    ])
    ignore_rows = _local(joint, spouse, BoolVal(False), matches, legacy, [(local_match, local)])
    expect_counterexample("box 19 used when an explicit locality row names another state mutant", [
        Not(spouse), explicit, matches, Not(local_match), legacy > 0, ignore_rows != local_amount,
    ])


def _state(code):
    return (code or "").strip().upper()


def _is_spouse(form, kind, vector):
    if kind == "1099misc" and "owner" not in form and form.get("scheduleC"):
        return BoolVal(vector.get("scheduleOwner") == "spouse")
    return BoolVal(form.get("owner") == "spouse")


def expected(vector: dict) -> dict:
    target = _state(vector["code"])
    joint = BoolVal(vector["filing"] == "mfj" and not vector.get("qss", False))
    owner = IntVal({None: ALL, "primary": PRIMARY, "spouse": SPOUSE}[vector.get("owner")])
    model = {}
    forms = []
    local_total = IntVal(0)
    other_total = IntVal(0)
    for kind, container, prefix, form_name, summary in FORM_SPECS:
        for index, form in enumerate(vector["forms"].get(kind, [])):
            spouse = _is_spouse(form, kind, vector)
            main = IntVal(form.get("cents", 0))
            additions = [(s, IntVal(c)) for s, c in form.get("extra", [])]
            lot_has_tax = Or(main > 0, *(c > 0 for _, c in additions))
            if kind == "w2":
                local_rows = [(BoolVal(_state(s) == vector["code"]), IntVal(c)) for s, c in form.get("local", [])]
                local_total += _local(joint, spouse, BoolVal(bool(local_rows)), BoolVal(_state(form.get("state")) == vector["code"]),
                                      IntVal(form.get("legacy", 0)), local_rows)
            for row_index, (state, cents) in enumerate([(form.get("state"), main), *additions], start=-1):
                key = f"{len(forms)}."
                line = _row(joint, spouse, owner, BoolVal(_state(state) == target), BoolVal(kind == "1099b"), lot_has_tax,
                            BoolVal(kind == "w2"), cents, IntVal(index), IntVal(row_index))
                model.update({key + field: value for field, value in line.items()})
                other_total += line["other"]
                forms.append((kind, container, prefix, form_name, summary, form.get("crypto", False)))
    model.update(other=other_total, local=z3_line(local_total, vector["mode"]))
    values = concrete_values(model)

    rows = []
    wages = []
    for i, (kind, container, prefix, form_name, summary, crypto) in enumerate(forms):
        key = f"{i}."
        if not values[key + "included"]:
            continue
        cents, ordinal, row_ordinal = (values[key + field] for field in ("cents", "ordinal", "rowOrdinal"))
        index = ordinal - 1
        label = f"{'1099-DA' if crypto else form_name} lot #{ordinal}" if kind == "1099b" else f"{form_name} #{ordinal}"
        row = dict(kind=kind, index=index, state=target, owner="spouse" if values[key + "spouse"] else "primary",
                   withheldCents=cents, factKey=f"{prefix}.{ordinal}", label=label, source=f"input.{container}[{index}]", summary=summary)
        if row_ordinal:
            row.update(additionalIndex=row_ordinal - 1, factKey=f"{row['factKey']}.add.{row_ordinal}",
                       label=f"{label} ({target})", source=f"{row['source']}.additionalStates[{row_ordinal - 1}]",
                       summary=f"{summary} (additional state row)")
        rows.append(row)
        if values[key + "wages"]:
            wages.append(cents)
    return dict(rows=rows, wages=wages, other=values["other"], local=values["local"])


def cases() -> list[dict]:
    forms = {
        kind: [
            dict(state=" ny ", owner="primary", cents=501 + i, extra=[["CA", 301 + i], [" NY", 71 + i]]),
            dict(state="NY", owner="spouse", cents=102 + i, extra=[[" ny ", 200 + i]]),
        ] for i, (kind, *_) in enumerate(FORM_SPECS)
    }
    forms["w2"] += [
        dict(state="NY", owner="primary", cents=0, legacy=1201, local=[["CA", 101], ["NY", 25], [" NY ", 24]]),
        dict(state="NY", owner="spouse", cents=51, legacy=950, local=[]),
        dict(state="NY", owner="primary", cents=52, legacy=150, local=[[" ca ", 99]]),
        dict(state="CA", owner="primary", cents=53, legacy=101),
        dict(state=" ny ", owner="primary", cents=54, legacy=1),
    ]
    for kind in ("1099r", "1099nec", "1099misc", "1099int", "1099div"):
        forms[kind].append(dict(state="NY", **({"owner": "primary"} if kind == "1099nec" else {})))
    forms["1099misc"].append(dict(state="NY", cents=31, scheduleC=True))
    forms["1099b"] += [
        dict(state="NY", extra=[[" ny ", 59]], crypto=True),
        dict(state="NY", cents=0, extra=[["NY", 0]]),
        dict(owner="primary", extra=[["NY", 201]]),
    ]
    forms["1099div"].append(dict(owner="primary", extra=[["NY", 22]]))
    rows = [
        dict(code=code, forms=forms, filing=filing, qss=qss, scheduleOwner="spouse", owner=owner)
        for code in ("NY", "CA", " ma ", " ny ")
        for filing, qss in (("mfj", False), ("mfj", True), ("single", False))
        for owner in (None, "primary", "spouse")
    ]
    rows.append(dict(code="NY", forms={}, filing="single"))
    rows.extend(dict(code="NY", forms={"w2": [dict(state="NY", owner="primary", cents=0, legacy=amount)]}, filing="single")
                for amount in (49, 50, 51))
    return [dict(mode=mode, **v) for mode in ROUNDING_MODES for v in rows]


def replay_state_withholding() -> None:
    rows = [dict(vector=v, expected=expected(v)) for v in cases()]
    try:
        completed = subprocess.run(["bun", str(Path(__file__).with_name("bun_sync_state_withholding.js"))],
                                   input=json.dumps(dict(rows=rows)), cwd=ROOT, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State withholding Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State withholding Bun replay failed: {completed.stderr}")
    for row, actual in zip(rows, json.loads(completed.stdout), strict=True):
        if row["expected"] != actual:
            raise CheckError(3, f"State withholding mismatch: {row} != {actual}")
    print(f"  State withholding replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
