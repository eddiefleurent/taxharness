"""Boundary replay rows that pin TS-side operator mutants (formal/mutation/).

Rows are inputs only: every expected value comes from the existing Z3 evaluators
(`qdcg_expected`, `social_security_expected`, `eic_expected`, `form_8863_expected`,
`worksheet_expected("se")`) and is compared with the live engine in `bun_sync.py`.
The rows sit where a flipped comparison, constant, or branch would move a result.
"""

from __future__ import annotations

from common import OASDI_BASES, ROUNDING_MODES
from eic import EIC_CREDIT_RATE_BPS, EIC_PARAMS
from mutation_hsa_amt_passive_cases import add_hsa_amt_passive_boundary_rows
from schedule_a_boundary_cases import schedule_a_boundary_rows, social_security_boundary_rows

_EIC_YEARS = (2022, 2024, 2025)
_SS_BASE = {"year": 2025, "taxExemptInt": 0}
_SE_BAND_OFFSETS = (0, 1, 4, 5, 449, 450, 451, 500)


def _nearest_dollar_cents(num: int, den: int) -> int:
    return ((num + 50 * den) // (100 * den)) * 100


def _qdcg_rows(tables: list[dict]) -> list[dict]:
    rows = [
        {"year": t["year"], "status": t["status"], "ti": ti, "ncg": 1, "mode": mode}
        for t in tables
        for mode in ROUNDING_MODES
        for ti in (1_005, 100_005, 2_000_001)
    ]
    for t in tables:
        if t["year"] == 2025 and t["status"] == "single":
            l2 = t["ltcg"][1]
            rows.append({"year": 2025, "status": "single", "ti": l2 + 2, "ncg": l2 + 2, "mode": "cents"})
    return rows


def _se_rows(tables: list[dict]) -> list[dict]:
    rows = []
    for t in tables:
        if t["status"] != "mfj":
            continue
        base = OASDI_BASES[t["year"]]
        for mode in ROUNDING_MODES:
            for offset in _SE_BAND_OFFSETS:
                rows.append({
                    "year": t["year"], "status": "mfj", "mode": mode,
                    "primaryProfit": 2 * base, "spouseProfit": 2 * base,
                    "primaryBox3": base - offset, "spouseBox3": base - offset,
                })
        rows.append({
            "year": t["year"], "status": "mfj", "mode": "cents",
            "primaryProfit": 100_000, "spouseProfit": 0,
            "primaryBox3": base - 5, "spouseBox3": 0,
        })
    for sc_owner, misc in (
        ("spouse", {}),
        ("spouse", {"subjectToSeTax": True}),
        ("spouse", {"subjectToSeTax": False}),
        ("spouse", {"box6SubjectToSeTax": False}),
        ("spouse", {"box6MedicalHealthCarePaymentsCents": 1}),
        ("spouse", {"box6MedicalHealthCarePaymentsCents": 1, "box6SubjectToSeTax": True}),
        ("spouse", {"box6MedicalHealthCarePaymentsCents": 100, "box6SubjectToSeTax": False}),
        ("spouse", {"box6MedicalHealthCarePaymentsCents": 0, "box6SubjectToSeTax": True}),
        ("spouse", {"box5FishingBoatProceedsCents": 1}),
        ("spouse", {"box5FishingBoatProceedsCents": 0}),
        (
            "spouse",
            {
                "subjectToSeTax": True,
                "box1RentsCents": 100,
                "box2RoyaltiesCents": 200,
                "box3OtherIncomeCents": 300,
                "box5FishingBoatProceedsCents": 500,
                "box6MedicalHealthCarePaymentsCents": 600,
                "box6SubjectToSeTax": True,
                "box8SubstitutePaymentsCents": 800,
            },
        ),
        (
            "spouse",
            {
                "subjectToSeTax": True,
                "box1RentsCents": 100,
                "box5FishingBoatProceedsCents": 500,
                "box6MedicalHealthCarePaymentsCents": 600,
                "box6SubjectToSeTax": False,
            },
        ),
        (
            "primary",
            {
                "subjectToSeTax": False,
                "box1RentsCents": 100,
                "box2RoyaltiesCents": 200,
                "box3OtherIncomeCents": 300,
                "box5FishingBoatProceedsCents": 500,
                "box6MedicalHealthCarePaymentsCents": 600,
                "box8SubstitutePaymentsCents": 800,
            },
        ),
        ("spouse", {"owner": "primary", "box5FishingBoatProceedsCents": 100}),
        ("primary", {"owner": "spouse", "box3OtherIncomeCents": 100}),
    ):
        rows.append({"kind": "misc", "year": 2025, "status": "mfj", "mode": "cents", "scheduleCOwner": sc_owner, "misc": misc})
    return rows


def _ss_rows() -> list[dict]:
    rows = []
    for mode in ROUNDING_MODES:
        row = {**_SS_BASE, "mode": mode}
        rows.append({**row, "status": "single", "gross": 1, "magiExSs": 100_000_000, "mfsLivedApart": False})
        rows.append({**row, "status": "single", "gross": 3, "magiExSs": 100_000_000, "mfsLivedApart": None})
        rows.append({**row, "status": "single", "gross": 3_000_000, "magiExSs": 2_000_000, "mfsLivedApart": None})
        for gross in (0, 2_400_050):
            for lived in (None, True, False):
                rows.append({**row, "status": "mfs", "gross": gross, "magiExSs": 500_050, "mfsLivedApart": lived})
    return rows


def _eic_row(year: int, status: str, mode: str, tier: int, earned: int, agi: int, **extra) -> dict:
    return {
        "year": year, "status": status, "mode": mode, "qualifyingChildrenCount": tier,
        "earnedIncomeCents": earned, "agiCents": agi, "investmentIncomeCents": 0, "combatPayCents": 0,
        "electNontaxableCombatPay": False, "allRequiredSsnsValidForEmployment": True,
        "meetsAgeAndResidencyRules": True, "mfsSeparatedSpouseException": False, **extra,
    }


def _phase_in_edges(year: int, tier: int) -> list[int]:
    yp = EIC_PARAMS[year]
    bps, ei_amt = EIC_CREDIT_RATE_BPS[tier], yp["eiAmt"][tier]
    max_scaled = yp["maxCredit"][tier] * 10_000 if year >= 2024 else ei_amt * bps
    lowers = range(0, ei_amt + 5_000, 5_000)
    edges = {low for low in lowers if (low + 4_900) * bps >= max_scaled > (low - 100) * bps}
    edges |= {
        low for low in lowers
        if _nearest_dollar_cents((low + 2_500) * bps, 10_000) != _nearest_dollar_cents((low + 2_501) * bps, 10_000)
    }
    crossing = min((low for low in lowers if (low + 4_900) * bps >= max_scaled), default=0)
    return sorted(edges | {crossing - 5_000, crossing, crossing + 5_000} - {-5_000})[:12]


def _eic_rows() -> list[dict]:
    rows = []
    for year in _EIC_YEARS:
        yp = EIC_PARAMS[year]
        for tier in range(4):
            for status in ("single", "mfj") if year == 2025 else ("single",):
                joint = status == "mfj"
                start = (yp["startJoint"] if joint else yp["startOther"])[tier]
                end = (yp["endJoint"] if joint else yp["endOther"])[tier]
                ei_amt = yp["eiAmt"][tier]
                for mode in ROUNDING_MODES:
                    pairs = [(ei_amt, ei_amt), (ei_amt - 100, ei_amt - 100), (start, start), (start + 100, 0), (start + 5_000, 0),
                             (start + 5_000, start + 5_000), (end - 1, end - 1), (end - 100, end - 100), (end - 5_000, end - 5_000),
                             (end - 100, 0), (end, end - 1), (end - 1, 0), (end + 100, end + 100), (start - 100, start + 100)]
                    pairs += [(edge, edge) for edge in _phase_in_edges(year, tier)]
                    rows += [_eic_row(year, status, mode, tier, earned, agi) for earned, agi in pairs if earned > 0]
    for mode in ROUNDING_MODES:
        for kids, claimable, other, inv in ((0, True, False, 0), (1, True, False, 0), (0, False, True, 0), (1, False, True, 0),
                                            (0, True, True, 1_500_000), (0, True, False, 1_500_000), (1, True, False, 1_500_000)):
            rows.append(_eic_row(2025, "single", mode, kids, 900_000, 900_000, canBeClaimedAsDependent=claimable,
                                 isQualifyingChildOfAnother=other, investmentIncomeCents=inv))
    rows.append(_eic_row(2025, "mfs", "cents", 0, 900_000, 900_000, mfsSeparatedSpouseException=True))
    rows.append(_eic_row(2025, "single", "cents", 1, 1, 1))
    rows.append(_eic_row(2025, "single", "wholeDollar", 1, 49, 0))
    rows.append(_eic_row(2025, "single", "wholeDollar", 1, 100_000, EIC_PARAMS[2025]["endOther"][1]))
    return rows


def _f8863_rows() -> list[dict]:
    rows = []
    for status in ("single", "mfj"):
        for mode in ROUNDING_MODES:
            for credit_type, expenses in (("aotc", 1), ("aotc", 0), ("llc", 5), ("llc", 0), ("aotc", 3)):
                student = {"id": "s1", "creditType": credit_type, "qualifiedExpensesCents": expenses, "meetsAotcEligibility": True}
                rows.append({"year": 2025, "status": status, "mode": mode, "agi": 0, "taxLimit": 500_000,
                             "underAge24KiddieTaxIneligible": False, "students": [student]})
    student = {"id": "s1", "creditType": "aotc", "qualifiedExpensesCents": 100_000, "meetsAotcEligibility": True}
    rows.append({"year": 2025, "status": "single", "mode": "cents", "agi": 0, "taxLimit": 0,
                 "underAge24KiddieTaxIneligible": False, "students": [student]})
    return rows


def add_mutation_boundary_rows(tables: list[dict], qdcg_cases: list[dict], worksheets: dict, extra_forms: dict, z3_eic: list[dict]) -> None:
    qdcg_cases.extend(_qdcg_rows(tables))
    worksheets["se"].extend(_se_rows(tables))
    worksheets["scheduleA"].extend(schedule_a_boundary_rows(tables))
    extra_forms["socialSecurity"].extend([*_ss_rows(), *social_security_boundary_rows()])
    extra_forms["eic"].extend([*z3_eic, *_eic_rows()])
    extra_forms["form8863"].extend(_f8863_rows())
    add_hsa_amt_passive_boundary_rows(tables, worksheets, extra_forms)
