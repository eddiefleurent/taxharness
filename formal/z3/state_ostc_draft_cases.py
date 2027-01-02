"""Certified draft-row cases for `ostc-drafts.ts`, including PTET pre-exclusion and flat-rate base reconciliation."""

from __future__ import annotations


def draft_cases() -> list[dict]:
    rows = [
        ("CA", "full_year", 90_000, None), ("CA", "full_year", 90_000, 5_000), ("CA", "part_year", 90_000, -5_000),
        ("CA", "full_year", 90_000, -90_000), ("CA", "full_year", 90_000, -90_001), ("NY", "nonresident", 90_000, -5_000),
        ("CA", "full_year", 0, -5_000), ("CA", "full_year", 90_000, 0),
    ]
    base = [dict(drafts=[dict(state=state, residency=residency, eligible=eligible, **({} if delta is None else dict(delta=delta)))]) for state, residency, eligible, delta in rows]
    ga = dict(state="GA", residency="nonresident", eligible=0, source=0, worldwide=100_000)
    ptet = [["GA", 5_000, 0, 50_000]]
    pre = [
        dict(drafts=[ga], elections=ptet),
        dict(drafts=[{**ga, "residency": "full_year"}], elections=ptet),
        dict(drafts=[{**ga, "enteredRatio": 0.5}], elections=ptet),
        dict(drafts=[{**ga, "exempt": True}], elections=ptet),
        dict(drafts=[{**ga, "exempt": False}], elections=ptet),
        dict(drafts=[{k: v for k, v in ga.items() if k != "source"}], elections=ptet),
        dict(drafts=[{k: v for k, v in ga.items() if k != "worldwide"}], elections=ptet),
        dict(drafts=[{**ga, "state": "NY"}], elections=[["NY", 5_000, 0, 50_000]]),
        dict(drafts=[ga], elections=[["GA", 5_000, 0, 0]]),
        dict(drafts=[ga], elections=[["GA", 0, 0, 50_000]]),
        dict(drafts=[{**ga, "worldwide": 100}], elections=[["GA", 1, 0, 1]]),
        dict(drafts=[{**ga, "source": -50_000}], elections=ptet),
        dict(drafts=[{**ga, "source": -60_000}], elections=ptet),
        dict(drafts=[{**ga, "worldwide": -50_000}], elections=ptet),
        dict(drafts=[{**ga, "worldwide": -60_000}], elections=ptet),
        dict(drafts=[{**ga, "source": 70_000, "worldwide": 50_000}], elections=ptet),
        dict(drafts=[{**ga, "state": "NC", "source": 70_000, "worldwide": 50_000}], elections=[["NC", 5_000, 0, 50_000]]),
        dict(drafts=[{**ga, "state": "NC", "source": 0, "worldwide": -50_000}], elections=[["NC", 5_000, 0, 50_000]]),
        dict(drafts=[{**ga, "source": -50_000, "worldwide": -50_000}], elections=ptet),
        dict(drafts=[{**ga, "state": "NC", "source": 1, "worldwide": 0}], elections=[["NC", 1, 0, 1]]),
    ]
    in_fy = dict(state="IN", residency="full_year", eligible=400_000)
    pa_fy = dict(state="PA", residency="full_year", eligible=400_000)
    ca_nr = dict(state="CA", residency="nonresident", eligible=300_000, lines=[["16", 400_000]])
    nj_nr = dict(state="NJ", residency="nonresident", eligible=300_000)
    pa_nr = dict(state="PA", residency="nonresident", eligible=300_000)
    flat = [
        dict(drafts=[in_fy, ca_nr], w2s=[["IN", 7_500_000], [" ca ", 7_100_040, "primary", [[" w ", 400_000], ["D", 100_000], ["W", -50]]]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": [["16", 450_000], ["PTET-ADD", 50_000]]}], w2s=[["CA", 7_100_000, "primary", [["W", 400_000]]]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": [["16", 450_000]]}], w2s=[["CA", 7_100_000, "primary", [["W", 400_000]]]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": [["16", 400_000]]}], w2s=[["IN", 14_600_000, "primary", [["W", 400_000]]]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": []}], hsaDeduction=200_040, w2s=[["CA", 7_100_000, "primary", []]]),
        dict(drafts=[in_fy, {**ca_nr, "exempt": True}], w2s=[["CA", 7_100_000, "primary", [["W", 400_000]]]]),
        dict(drafts=[in_fy, dict(state="CA", residency="part_year", eligible=300_000)], w2s=[["CA", 7_100_000, "primary", [["W", 400_000]]]]),
        dict(drafts=[dict(state="IN", residency="part_year", eligible=300_000), ca_nr], w2s=[["CA", 7_100_000, "primary", [["W", 400_000]]]]),
        dict(drafts=[in_fy, dict(state="NY", residency="nonresident", eligible=300_000)], w2s=[["NY", 7_100_000, "primary", [["W", 400_000]]]]),
        dict(
            drafts=[in_fy, {**ca_nr, "lines": [["16", 600_000]]}],
            filingStatus="mfj",
            w2s=[["CA", 4_000_000, "primary", [["W", 200_040]]], ["CA", 3_100_000, "spouse", [["W", 400_040]]]],
        ),
        dict(
            drafts=[in_fy, {**ca_nr, "lines": [["16", 200_000]]}],
            filingStatus="mfj",
            qss=True,
            w2s=[["CA", 4_000_000, "primary", [["W", 200_000]]], ["CA", 3_100_000, "spouse", [["W", 400_000]]]],
        ),
        dict(
            drafts=[in_fy, {**ca_nr, "lines": [["16", 200_000]]}],
            filingStatus="mfs",
            w2s=[["CA", 4_000_000, "primary", [["W", 200_000]]], ["CA", 3_100_000, "spouse", [["W", 400_000]]]],
        ),
        dict(drafts=[in_fy, pa_fy, nj_nr], w2s=[["NJ", 7_000_000, "primary", [["E", 500_000], ["W", 100_000]]]]),
        dict(drafts=[pa_fy, nj_nr], w2s=[["NJ", 7_000_000, "primary", [["E", 500_000]]]]),
        dict(drafts=[in_fy, pa_fy, pa_nr], w2s=[["PA", 7_000_000, "primary", [["D", 300_000]]]]),
        dict(drafts=[in_fy, pa_nr], hsaDeduction=200_000, w2s=[["PA", 7_000_000, "primary", []]]),
        dict(drafts=[in_fy, nj_nr], hsaDeduction=200_000, w2s=[["NJ", 7_000_000, "primary", []]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": []}], w2s=[["CA", 7_100_000, "primary", []]]),
        dict(drafts=[in_fy, dict(state="CA", residency="nonresident", eligible=300_000)], w2s=[["CA", 7_100_000, "primary", [["W", 1]]]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": [["16", 400_001]]}], w2s=[["CA", 7_100_000, "primary", [["W", 400_000]]]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": []}], w2s=[["IN", 7_100_000, "primary", [["W", 1]]]]),
        dict(drafts=[in_fy, {**ca_nr, "lines": []}], hsaDeduction=1, w2s=[["CA", 7_100_000, "primary", []]]),
    ]
    return [*base, *pre, *flat]
