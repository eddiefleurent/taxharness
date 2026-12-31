"""Certified Bun-sync replay cases for src/tax/form-1099q.ts."""

from __future__ import annotations

from common import ROUNDING_MODES


def _f(
    acct="529", gross=1_000_000, earn=400_000, basis=600_000, qual=0, cred=0, req=0, prior=0,
    pen=0, owner="primary", exp_ira=None, comp=None, age=None, acct15=None, unseas=None,
):
    row = {
        "accountType": acct, "owner": owner, "box1GrossDistributionCents": gross,
        "box2EarningsCents": earn, "box3BasisCents": basis,
        "qualifiedEducationExpensesCents": qual, "educationCreditClaimedExpensesCents": cred,
        "rothRolloverCents": req, "priorRothRolloverCents": prior, "penaltyExceptionAmountCents": pen,
    }
    if exp_ira is not None:
        row["beneficiaryIraContributionsCents"] = exp_ira
    if comp is not None:
        row["beneficiaryTaxableCompensationCents"] = comp
    if age is not None:
        row["beneficiaryAge"] = age
    if acct15 is not None:
        row["accountMaintainedAtLeast15Years"] = acct15
    if unseas is not None:
        row["unseasonedRolloverCents"] = unseas
    return row


def _ret(
    p_wages=0, s_wages=0, p_se=0, s_se=0, p_hse=0, s_hse=0,
    p_seret=None, s_seret=None, p_feie=None, s_feie=None,
    p_age=None, s_age=None,
):
    ic = {
        "primaryWagesCents": p_wages, "spouseWagesCents": s_wages,
        "primarySeProfitCents": p_se, "spouseSeProfitCents": s_se,
        "primaryDeductibleHalfSeTaxCents": p_hse, "spouseDeductibleHalfSeTaxCents": s_hse,
    }
    if p_seret is not None:
        ic["primarySeRetirementDeductionCents"] = p_seret
    if s_seret is not None:
        ic["spouseSeRetirementDeductionCents"] = s_seret
    if p_feie is not None:
        ic["primaryExcludedForeignEarnedIncomeCents"] = p_feie
    if s_feie is not None:
        ic["spouseExcludedForeignEarnedIncomeCents"] = s_feie
    out = {"iraComp": ic}
    if p_age is not None:
        out["primaryAge"] = p_age
    if s_age is not None:
        out["spouseAge"] = s_age
    return out


def form_1099q_sync_cases() -> list[dict]:
    base = [
        {"year": 2025, "status": "single", "forms": None},
        {"year": 2025, "status": "single", "forms": []},
        {"year": 2023, "status": "single", "forms": [_f(req=300_000)]},
        {"year": 2024, "status": "single", "forms": [_f(req=700_000)]},
        {"year": 2026, "status": "single", "forms": [_f(req=750_000)]},
        {"year": 2025, "status": "single", "forms": [_f(acct="rothRolled529", req=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(acct="coverdell", req=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=0, earn=100_000, basis=0)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1, earn=1, basis=0, qual=0)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=0, basis=1_000_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=1, basis=999_999)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, qual=200_000, cred=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, qual=600_050, cred=100_050, pen=50_050)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, qual=900_000, req=400_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, pen=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, pen=399_990)]},
        {"year": 2025, "status": "single", "forms": [_f(req=100_000, prior=3_500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=100_000, prior=3_499_999)]},
        {"year": 2025, "status": "single", "forms": [_f(req=100_000, prior=3_499_900)]},
        {"year": 2025, "status": "single", "forms": [_f(req=1, prior=3_500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_001)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=1)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=200_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=900_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=0)], "ira": {"primary": {"trad": 300_000, "roth": 200_000}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000)], "ira": {"primary": {"trad": 150_050, "roth": 250_050}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000)], "ira": {"spouse": {"trad": 400_000, "roth": 0}}},
        {"year": 2025, "status": "single", "forms": [_f(owner="primary", req=500_000), _f(owner="spouse", req=500_000)]},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=500_000), _f(owner="spouse", req=500_000)]},
        {
            "year": 2025, "status": "mfj",
            "forms": [_f(owner="primary", req=700_000), _f(owner="spouse", req=700_000, prior=3_200_000)],
            "ira": {"primary": {"trad": 100_000, "roth": 100_000}, "spouse": {"trad": 50_000, "roth": 150_000}},
        },
        {"year": 2025, "status": "single", "forms": [_f(req=400_000, exp_ira=100_000, prior=3_000_000), _f(req=400_000, exp_ira=200_000, prior=3_100_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=500_000, prior=3_200_000), _f(req=500_000, prior=3_100_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, exp_ira=0)]},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, exp_ira=100_000)]},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=500_000)], "ira": {"primary": {"trad": 500_000, "roth": 0}, "spouse": {"trad": 0, "roth": 0}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000), _f(req=100_000)]},
        # Compensation, age 50+ catch-up, explicit overrides, seasoning, and warning detail boundaries
        {"year": 2025, "status": "single", "forms": [_f(req=700_000)], "ctx": {"primary": {"comp": 0, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=100_000)], "ctx": {"primary": {"comp": 400_000, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000)], "ctx": {"primary": {"comp": 700_000, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000)], "ctx": {"primary": {"comp": 5_000_000, "age50": True}}},
        {"year": 2026, "status": "single", "forms": [_f(req=860_000)], "ctx": {"primary": {"comp": 5_000_000, "age50": True}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, comp=0, age=22)], "ctx": {"primary": {"comp": 5_000_000, "age50": True}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, age=22)], "ctx": {"primary": {"comp": 5_000_000, "age50": True}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, age=50)]},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, age=49)]},
        {"year": 2025, "status": "single", "forms": [_f(req=400_000, age=55), _f(req=400_000, age=25)]},
        {"year": 2025, "status": "single", "forms": [_f(req=200_000, comp=400_000), _f(req=300_000, comp=200_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=500_000, acct15=False)], "ctx": {"primary": {"comp": 5_000_000, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=600_000, unseas=200_000)], "ctx": {"primary": {"comp": 5_000_000, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, unseas=1)]},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, unseas=0)]},
        # calculateForm1099QsForReturn / buildForm1099QBeneficiaryContext cases
        {"year": 2025, "status": "single", "forms": [_f(req=100_000)], "ret": _ret(p_se=100_000, p_age=55)},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000)], "ret": _ret(p_wages=500_000, p_se=200_000, p_hse=10_000, p_seret=50_000, p_feie=100_000)},
        {"year": 2025, "status": "mfj", "qss": True, "forms": [_f(req=500_000)], "ret": _ret(p_wages=0, s_wages=500_000)},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="spouse", req=100_000)], "ret": _ret(p_wages=0, s_se=100_000)},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=500_000)], "ret": _ret(p_wages=0, s_wages=500_000)},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="spouse", req=500_000)], "ret": _ret(p_wages=500_000, s_wages=0)},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=500_000), _f(owner="spouse", req=500_000)], "ret": _ret(p_wages=300_000, s_wages=300_000)},
        {
            "year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=500_000)],
            "ira": {"spouse": {"trad": 800_000, "roth": 0}},
            "ret": _ret(p_wages=100_000, s_wages=900_000, s_age=55),
        },
        {
            "year": 2025, "status": "mfj", "forms": [_f(owner="spouse", req=500_000)],
            "ira": {"primary": {"trad": 800_000, "roth": 0}},
            "ret": _ret(p_wages=900_000, s_wages=100_000, p_age=55),
        },
        {
            "year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=100_000)],
            "ira": {"spouse": {"trad": 200_000, "roth": 0}},
            "ret": _ret(p_wages=0, s_wages=200_000),
        },
        {
            "year": 2025, "status": "mfj", "forms": [_f(owner="spouse", req=100_000)],
            "ira": {"primary": {"trad": 200_000, "roth": 0}},
            "ret": _ret(p_wages=200_000, s_wages=0),
        },
    ]
    return [{"mode": mode, **r} for mode in ROUNDING_MODES for r in base]
