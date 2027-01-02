"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/core/w2-local-withholding.ts."""

from __future__ import annotations

import re
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import CheckError, _min2, concrete_values, expect_counterexample, prove
from graduated_replay import replay_bun_cases

NYC_NAMES = frozenset({"nyc", "new york", "new york city"})
YONKERS_NAMES = frozenset({"yonkers", "yon"})


def _normalize_locality(name: str | None) -> str:
    s = (name or "").strip().lower()
    s = re.sub(r"[_-]+", " ", s)
    return re.sub(r"\s+", " ", s)


def _ny_local_model(
    is_ny,
    is_nyc_loc,
    is_yon_loc,
    generic_raw,
    ded_nyc,
    ded_yon,
    mutant: str | None = None,
):
    ny_gate = BoolVal(True) if mutant == "drop_ny_gate" else is_ny
    nyc_matches = And(ny_gate, is_nyc_loc)
    yon_matches = And(ny_gate, is_yon_loc)
    gen_nyc = If(nyc_matches, generic_raw, IntVal(0))
    gen_yon = If(yon_matches, generic_raw, IntVal(0))

    def _resolve(ded, gen, matched):
        both = And(ded > 0, gen > 0)
        applied = If(ded >= gen, ded, gen) if mutant == "max_instead_of_min" else _min2(ded, gen)
        cents = If(both, applied, If(ded > 0, ded, gen))
        consumed = If(both, BoolVal(True), matched)
        conflict = And(both, ded != gen)
        return cents, consumed, conflict

    nyc_cents, nyc_consumed, nyc_conflict = _resolve(ded_nyc, gen_nyc, nyc_matches)
    yon_cents, yon_consumed, yon_conflict = _resolve(ded_yon, gen_yon, yon_matches)
    other_cents = If(Or(nyc_consumed, yon_consumed), IntVal(0), generic_raw)

    law = And(
        nyc_cents >= 0,
        yon_cents >= 0,
        other_cents >= 0,
        Implies(Not(is_ny), And(nyc_cents == ded_nyc, yon_cents == ded_yon, other_cents == generic_raw)),
        Implies(And(is_ny, is_nyc_loc, ded_nyc > 0, generic_raw > 0), nyc_cents == _min2(ded_nyc, generic_raw)),
        Implies(And(is_ny, is_yon_loc, ded_yon > 0, generic_raw > 0), yon_cents == _min2(ded_yon, generic_raw)),
        Implies(And(is_ny, Or(is_nyc_loc, is_yon_loc)), other_cents == 0),
        nyc_cents + yon_cents + other_cents <= ded_nyc + ded_yon + generic_raw,
        Implies(Not(And(is_nyc_loc, is_yon_loc)), nyc_conflict == And(is_ny, is_nyc_loc, ded_nyc > 0, generic_raw > 0, ded_nyc != generic_raw)),
    )
    return dict(
        nycCents=nyc_cents,
        yonkersCents=yon_cents,
        otherBox19LocalCents=other_cents,
        nycConflict=nyc_conflict,
        yonConflict=yon_conflict,
    ), law


def prove_w2_local_withholding() -> None:
    is_ny = Bool("w2_is_ny")
    is_nyc = Bool("w2_is_nyc")
    is_yon = Bool("w2_is_yon")
    gen = Int("w2_gen")
    ded_nyc = Int("w2_ded_nyc")
    ded_yon = Int("w2_ded_yon")
    pre = [
        Not(And(is_nyc, is_yon)),
        gen >= 0,
        gen <= 5_000_000,
        ded_nyc >= 0,
        ded_nyc <= 5_000_000,
        ded_yon >= 0,
        ded_yon <= 5_000_000,
    ]
    _, law = _ny_local_model(is_ny, is_nyc, is_yon, gen, ded_nyc, ded_yon)
    prove("W-2 NY local withholding resolution", [*pre, Not(law)])
    for mut in ("max_instead_of_min", "drop_ny_gate"):
        _, m_law = _ny_local_model(is_ny, is_nyc, is_yon, gen, ded_nyc, ded_yon, mut)
        expect_counterexample(f"W-2 NY local withholding {mut}", [*pre, Not(m_law)])


def w2_local_withholding_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for w2 in (
        dict(),
        dict(state="NY", box19LocalWithheldCents=12_000, box20LocalityName="NYC"),
        dict(state=" ny ", box19LocalWithheldCents=15_000, box20LocalityName="  New_York-City "),
        dict(state="NY", box19LocalWithheldCents=15_000, box20LocalityName="New York"),
        dict(state="NY", box19LocalWithheldCents=8_000, box20LocalityName="Yonkers"),
        dict(state="NY", box19LocalWithheldCents=8_000, box20LocalityName="  YON  "),
        dict(state="NY", box19LocalWithheldCents=5_000, box20LocalityName="Buffalo"),
        dict(state="CA", box19LocalWithheldCents=9_000, box20LocalityName="NYC"),
        dict(state="CA", box19LocalWithheldCents=9_000, box20LocalityName="Yonkers"),
        dict(box19LocalWithheldCents=4_000, box20LocalityName="NYC"),
        dict(state="NY", box19LocalWithheldCents=10_000, box20LocalityName="NYC", box19NycWithheldCents=10_000),
        dict(state="NY", box19LocalWithheldCents=12_000, box20LocalityName="NYC", box19NycWithheldCents=9_000),
        dict(state="NY", box19LocalWithheldCents=7_000, box20LocalityName="NYC", box19NycWithheldCents=11_000),
        dict(state="NY", box19LocalWithheldCents=6_000, box20LocalityName="yon", box19YonkersWithheldCents=9_500),
        dict(state="NY", box19LocalWithheldCents=9_500, box20LocalityName="yonkers", box19YonkersWithheldCents=6_000),
        dict(state="NY", box19LocalWithheldCents=6_000, box20LocalityName="yonkers", box19YonkersWithheldCents=6_000),
        dict(state="NY", box19LocalWithheldCents=0, box20LocalityName="NYC", box19NycWithheldCents=4_500),
        dict(state="NY", box19LocalWithheldCents=0, box20LocalityName="Yonkers", box19YonkersWithheldCents=3_500),
        dict(state="NY", box19LocalWithheldCents=2_000, box20LocalityName="NYC", box19YonkersWithheldCents=1_500),
        dict(state="NY", box19LocalWithheldCents=2_000, box20LocalityName="Yonkers", box19NycWithheldCents=1_500),
        dict(state="NY", box19LocalWithheldCents=0, box20LocalityName="Buffalo", box19NycWithheldCents=0, box19YonkersWithheldCents=0),
        dict(state="NY", box19LocalWithheldCents=100, box20LocalityName="new_york__city"),
        dict(state="NY", box19LocalWithheldCents=2, box20LocalityName="NYC", box19NycWithheldCents=1),
        dict(state="NY", box19LocalWithheldCents=1, box20LocalityName="NYC", box19NycWithheldCents=2),
        dict(state="NY", box19LocalWithheldCents=0, box20LocalityName="NYC", box19NycWithheldCents=1),
    ):
        cases.append(dict(kind="resolve", w2=w2))
    for w2 in (
        dict(state="NY", box19LocalWithheldCents=5_000, box20LocalityName="NYC"),
        dict(state="NY", box19NycWithheldCents=1, localWithholdingRows=[dict(state="NY", locality="NYC", withheldCents=1)]),
        dict(state="NY", box19YonkersWithheldCents=1, localWithholdingRows=[dict(state="NY", locality="Yonkers", withheldCents=1)]),
        dict(state="NY", box19LocalWithheldCents=5_000, box20LocalityName="Buffalo", box19NycWithheldCents=3_000, box19YonkersWithheldCents=1_000, localWithholdingRows=[]),
        dict(
            state="NY",
            box19NycWithheldCents=4_000,
            box19YonkersWithheldCents=2_000,
            localWithholdingRows=[
                dict(state=" ny ", locality="New York City", withheldCents=4_000),
                dict(state="NY", locality="YON", withheldCents=2_000),
                dict(state="NY", locality="Buffalo", withheldCents=1_500),
                dict(state="OH", locality="NYC", withheldCents=900),
            ],
        ),
        dict(
            state="NY",
            box19NycWithheldCents=0,
            box19YonkersWithheldCents=0,
            localWithholdingRows=[
                dict(state="NY", locality="NYC", withheldCents=3_200),
                dict(state="NY", locality="Yonkers", withheldCents=1_800),
            ],
        ),
        dict(
            state="NY",
            box19NycWithheldCents=5_000,
            localWithholdingRows=[
                dict(state="NY", locality="Yonkers", withheldCents=1_200),
                dict(state="NY", locality="New_York", withheldCents=5_000),
            ],
        ),
        dict(
            state="NY",
            box19YonkersWithheldCents=2_500,
            localWithholdingRows=[
                dict(state="NY", locality="NYC", withheldCents=3_000),
                dict(state="NY", locality="yonkers", withheldCents=2_500),
            ],
        ),
    ):
        cases.append(dict(kind="amounts", w2=w2))
    return cases


def _eval_resolve(w2: dict) -> dict:
    is_ny = (w2.get("state") or "").strip().upper() == "NY"
    loc = _normalize_locality(w2.get("box20LocalityName"))
    is_nyc = loc in NYC_NAMES
    is_yon = loc in YONKERS_NAMES
    gen = w2.get("box19LocalWithheldCents", 0)
    ded_nyc = w2.get("box19NycWithheldCents", 0)
    ded_yon = w2.get("box19YonkersWithheldCents", 0)
    fields, _ = _ny_local_model(
        BoolVal(is_ny),
        BoolVal(is_nyc),
        BoolVal(is_yon),
        IntVal(gen),
        IntVal(ded_nyc),
        IntVal(ded_yon),
    )
    vals = concrete_values(fields)
    conflicts: list[dict] = []
    if vals["nycConflict"]:
        conflicts.append(
            dict(
                localityLabel="NYC",
                dedicatedField="box19NycWithheldCents",
                dedicatedCents=ded_nyc,
                genericCents=gen,
                appliedCents=vals["nycCents"],
            )
        )
    if vals["yonConflict"]:
        conflicts.append(
            dict(
                localityLabel="Yonkers",
                dedicatedField="box19YonkersWithheldCents",
                dedicatedCents=ded_yon,
                genericCents=gen,
                appliedCents=vals["yonkersCents"],
            )
        )
    return dict(
        nycCents=vals["nycCents"],
        yonkersCents=vals["yonkersCents"],
        otherBox19LocalCents=vals["otherBox19LocalCents"],
        conflicts=conflicts,
    )


def w2_local_withholding_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    w2 = case["w2"]
    if kind == "resolve":
        return _eval_resolve(w2)
    if kind == "amounts":
        rows = w2.get("localWithholdingRows")
        if not rows:
            res = _eval_resolve(w2)
            amounts = [res["otherBox19LocalCents"], res["nycCents"], res["yonkersCents"]]
        else:
            nyc = w2.get("box19NycWithheldCents", 0)
            yon = w2.get("box19YonkersWithheldCents", 0)
            other: list[int] = []
            for row in rows:
                if row["state"].strip().upper() != "NY":
                    other.append(row["withheldCents"])
                    continue
                loc = _normalize_locality(row["locality"])
                if not (nyc > 0 and loc in NYC_NAMES) and not (yon > 0 and loc in YONKERS_NAMES):
                    other.append(row["withheldCents"])
            amounts = [*other, nyc, yon]
        return dict(amounts=amounts, totalCents=sum(amounts))
    raise CheckError(3, f"unknown w2_local_withholding case kind {kind}")


def replay_w2_local_withholding() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_w2_local_withholding.js"),
        w2_local_withholding_sync_cases(),
        w2_local_withholding_sync_expected,
        "w2-local-withholding",
    )
