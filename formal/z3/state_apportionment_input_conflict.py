"""Prove and replay the source-selection, threshold and diagnostic for conflicting apportionment inputs."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, Bools, FPVal, Float64, If, Implies, Ints, IntVal, Not, Or, RealVal, RNE, ToInt, ToReal, fpDiv, fpToFP, fpToReal

from anchors import AnchorDrift, check_snippets
from common import ROOT, CheckError, concrete_values, expect_counterexample, prove, read
from state_anchor_definitions_graduated import STATE_APPORTIONMENT_INPUT_CONFLICT_ANCHORS
from state_apportionment_ratio import _resolve_ratio_concrete


def _uses_federal_agi(is_va, part_year, has_va_agi):
    return And(is_va, part_year, has_va_agi)


def _magnitude(gap_num, mutant=None):
    negative = gap_num <= 0 if mutant == "nonpositive" else gap_num < 1 if mutant == "less_than_one" else gap_num < 0
    return gap_num if mutant == "signed_gap" else If(negative, -gap_num, gap_num)


def _should_warn(full_year, has_ratio, federal_agi_selected, has_source, has_inferred, gap_num, gap_den, mutant=None):
    magnitude = _magnitude(gap_num, mutant)
    outside = magnitude * 200 >= gap_den if mutant == "inclusive_threshold" else magnitude * 200 > gap_den
    return And(Not(full_year), has_ratio, Or(federal_agi_selected, has_source), has_inferred, outside)


def _basis_points(scaled_num, den):
    return (scaled_num + den / 2) / den


def _display_tenths(real_percent):
    return ToInt(real_percent * 10 + RealVal("1/2"))


def _percent_tenths(num, den):
    points = _basis_points(num * 10_000, den)
    number = fpToFP(RNE(), ToReal(points), Float64())
    percent = fpDiv(RNE(), number, FPVal(100, Float64()))
    return _display_tenths(fpToReal(percent))


def prove_state_apportionment_input_conflict() -> None:
    try:
        check_snippets(
            STATE_APPORTIONMENT_INPUT_CONFLICT_ANCHORS,
            {path: read(path) for path in STATE_APPORTIONMENT_INPUT_CONFLICT_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    va, part_year, full_year, has_va_agi, has_ratio, has_source, inferred = Bools(
        "conflict_va conflict_part_year conflict_full_year conflict_has_va_agi conflict_has_ratio conflict_has_source conflict_inferred"
    )
    gap_num, gap_den = Ints("conflict_gap_num conflict_gap_den")
    va_agi = _uses_federal_agi(va, part_year, has_va_agi)
    warn = _should_warn(full_year, has_ratio, va_agi, has_source, inferred, gap_num, gap_den)
    reverse = _should_warn(full_year, has_ratio, va_agi, has_source, inferred, -gap_num, gap_den)
    prove("apportionment input conflict Virginia AGI selection and missing-input gates", [
        gap_den > 0,
        Not(And(
            Implies(And(va, part_year, has_va_agi), va_agi),
            Implies(Or(Not(va), Not(part_year), Not(has_va_agi)), Not(va_agi)),
            Implies(Or(full_year, Not(has_ratio), Not(inferred), And(Not(va_agi), Not(has_source))), Not(warn)),
        )),
    ])
    eligible = [Not(full_year), has_ratio, Or(va_agi, has_source), inferred, gap_den > 0]
    prove("apportionment input conflict is symmetric and warns strictly outside half a percentage point", [
        *eligible,
        Not(And(warn == reverse, warn == Or(200 * gap_num > gap_den, 200 * gap_num < -gap_den))),
    ])
    for mutant in ("signed_gap", "inclusive_threshold"):
        broken = _should_warn(full_year, has_ratio, va_agi, has_source, inferred, gap_num, gap_den, mutant)
        expect_counterexample(f"apportionment input conflict {mutant}", [*eligible, broken != warn])
    for mutant in ("nonpositive", "less_than_one"):
        prove(f"apportionment input conflict absolute value {mutant} is equivalent", [
            _magnitude(gap_num, mutant) != _magnitude(gap_num),
        ])

    scaled, den, q, rem = Ints("conflict_scaled conflict_den conflict_q conflict_rem")
    prove("apportionment percent rounds to basis points with half-up ties", [
        scaled >= 0, den > 0, rem >= 0, rem < den,
        scaled + den / 2 == q * den + rem,
        _basis_points(scaled, den) == q,
        Not(And(2 * (q * den - scaled) > -den, 2 * (q * den - scaled) <= den)),
    ])
    percent_num, percent_den = Ints("conflict_percent_num conflict_percent_den")
    real_percent = ToReal(percent_num) / ToReal(percent_den)
    tenths = _display_tenths(real_percent)
    prove("apportionment percent displays one decimal with nearest rounding (ties up)", [
        percent_num >= 0, percent_den > 0,
        Not(And(
            ToReal(tenths) - RealVal("1/2") <= real_percent * 10,
            real_percent * 10 < ToReal(tenths) + RealVal("1/2"),
            tenths == (tenths / 10) * 10 + tenths % 10,
            tenths % 10 >= 0,
            tenths % 10 < 10,
        )),
    ])


def _model(vector: dict, mutant=None):
    entry = vector["entry"]
    state, residency = entry["state"], entry["residency"]
    va_agi = _uses_federal_agi(BoolVal(state == "VA"), BoolVal(residency == "part_year"), BoolVal("stateSourceFederalAgiCents" in entry))
    has_source = BoolVal("stateSourceIncomeCents" in entry)
    source = If(va_agi, entry.get("stateSourceFederalAgiCents", 0), entry.get("stateSourceIncomeCents", 0))
    scale = vector.get("scale", 0)
    inferred = _resolve_ratio_concrete(
        IntVal(0), IntVal(0), IntVal(0), IntVal(1),
        If(Or(va_agi, has_source), 1, 0), source, IntVal(vector.get("worldwide", vector["agi"])),
        IntVal(state == "NY"), IntVal(vector.get("aboveOne", False)), IntVal(scale > 0), IntVal(scale or 1),
    )
    num, den = (IntVal(n) for n in vector["ratio"])
    inferred_num, inferred_den = inferred["num"], inferred["den"]
    warn = _should_warn(
        BoolVal(residency == "full_year"), BoolVal("apportionmentRatio" in entry), va_agi, has_source, inferred["hasResult"] == 1,
        inferred_num * den - num * inferred_den, den * inferred_den, mutant,
    )
    return dict(
        warn=warn, vaAgi=va_agi,
        explicit=If(warn, _percent_tenths(num, den), 0),
        inferred=If(warn, _percent_tenths(inferred_num, inferred_den), 0),
    )


def cases() -> list[dict]:
    def row(num=1, den=2, source=2_000, agi=10_000, state="SC", residency="nonresident", explicit=True, va_agi=None, **base):
        entry = dict(state=state, residency=residency)
        if explicit:
            entry["apportionmentRatio"] = num / den
        if source is not None:
            entry["stateSourceIncomeCents"] = source
        if va_agi is not None:
            entry["stateSourceFederalAgiCents"] = va_agi
        return dict(entry=entry, ratio=[num, den], agi=agi, **base)

    return [
        row(), row(residency="full_year"), row(explicit=False), row(source=None),
        row(state="VA", residency="part_year", va_agi=5_000),
        row(state="VA", residency="part_year", source=None, va_agi=7_000),
        row(state="VA", residency="part_year", va_agi=0),
        row(state="VA", residency="part_year"),
        row(state="VA", va_agi=5_000), row(state="VA", source=None, va_agi=7_000),
        row(residency="part_year", va_agi=5_000), row(residency="part_year", source=None, va_agi=7_000),
        *(row(source=source, agi=100_000) for source in (49_497, 49_499, 49_500, 49_501, 50_000, 50_499, 50_500, 50_501, 50_503)),
        *(row(num=num, den=100_000) for num in (12_544, 12_545, 12_546, 12_549, 12_550, 12_554, 12_555, 12_650)),
        row(num=2_511, den=20_000), row(num=1, den=3), row(num=0),
        row(agi=0), row(agi=0, state="NY"), row(source=-10, agi=-100),
        row(source=14_550, state="CO", aboveOne=True), row(source=14_550),
        row(source=6_499, worldwide=20_000, scale=1_000),
    ]


def expected(vector: dict) -> list[dict]:
    values = concrete_values(_model(vector))
    if not values["warn"]:
        return []
    field = "stateSourceFederalAgiCents" if values["vaAgi"] else "stateSourceIncomeCents"
    explicit, inferred = (f"{values[key] // 10}.{values[key] % 10}%" for key in ("explicit", "inferred"))
    state = vector["entry"]["state"]
    return [dict(
        code="STATE_APPORTIONMENT_INPUTS_DISAGREE",
        message=f"{state}: the apportionmentRatio entered works out to {explicit}, but the {field} entered is {inferred} of total income. Tax is prorated with the ratio. Remove the one that is wrong.",
    )]


def replay_state_apportionment_input_conflict() -> None:
    rows = [dict(vector=v, expected=expected(v)) for v in cases()]
    for mutant in ("signed_gap", "inclusive_threshold"):
        if not any(concrete_values(_model(row["vector"], mutant))["warn"] != bool(row["expected"]) for row in rows):
            raise CheckError(3, f"Apportionment input conflict replay does not distinguish {mutant} mutant")
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_apportionment_input_conflict.js"))],
            input=json.dumps(dict(rows=rows)),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"Apportionment input conflict Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"Apportionment input conflict Bun replay failed: {completed.stderr}")
    actual = json.loads(completed.stdout)
    if len(actual) != len(rows):
        raise CheckError(3, f"Apportionment input conflict replay returned {len(actual)} rows, expected {len(rows)}")
    for index, (value, row) in enumerate(zip(actual, rows, strict=True)):
        if value != row["expected"]:
            raise CheckError(3, f"Apportionment input conflict replay row {index}: {value!r} != {row['expected']!r}")
    print(f"  Apportionment input conflict replay: {len(rows)} rows")
