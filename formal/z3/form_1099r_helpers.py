"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/core/form-1099r-helpers.ts."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import (
    ROOT,
    CheckError,
    _max0,
    _min2,
    concrete_values,
    expect_counterexample,
    prove,
)

NON_PENALTY_CODES = frozenset({"2", "3", "4", "7", "8", "G", "H", "N", "P", "Q", "R"})
NON_TAXABLE_DEFAULT_CODES = frozenset({"G", "H", "N", "Q", "R"})
EXCESS_RETURN_CODES = frozenset({"8", "P"})
ROTH_IRA_CODES = frozenset({"J", "Q", "T"})
ROTH_DISTRIBUTION_CODES = frozenset({"B", "J", "Q", "T"})
PENALTY_FREE_AGE = 61
LABELED_BOX7_PREFIX_RE = re.compile(r"^([A-Z0-9](?:(?:\s*[,/-]\s*|\s+)?[A-Z0-9])?)\s*(?:\(|[-–—:]\s+)")
ISO_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
ACCOUNT_NAMES = ("non_ira_plan", "traditional_ira", "simple_ira", "roth_ira")
GATE_WARNING_CODES = {
    "01": "FORM_5329_CODE_01_PUBLIC_SAFETY_DATE_INELIGIBLE",
    "20": "FORM_5329_CODE_20_DATE_INELIGIBLE",
    "24": "FORM_5329_CODE_24_YEAR_INELIGIBLE",
}
GATE_PARAM_KEYS = {
    "01": "publicSafety25YearAfterYmd",
    "20": "terminalIllnessAfterYmd",
    "24": "longTermCareAfterYmd",
}


def _parse_box7_codes(raw: str) -> list[str]:
    trimmed = raw.strip().upper()
    compact = re.sub(r"[\s,/-]+", "", trimmed)
    if 1 <= len(compact) <= 2 and re.fullmatch(r"[A-Z0-9]+", compact):
        return list(compact)
    labeled = LABELED_BOX7_PREFIX_RE.match(trimmed)
    if not labeled or not labeled.group(1):
        return []
    prefix = re.sub(r"[\s,/-]+", "", labeled.group(1))
    return list(prefix) if 1 <= len(prefix) <= 2 and re.fullmatch(r"[A-Z0-9]+", prefix) else []


def _account_and_excess_model(
    has_roth_ira_code,
    has_code_s,
    ira_sep_simple,
    is_roth_conv,
    has_excess_code,
    has_roth_dist_code,
    mutant: str | None = None,
):
    acct = If(
        has_roth_ira_code,
        IntVal(3),
        If(has_code_s, IntVal(2), If(Or(ira_sep_simple, is_roth_conv), IntVal(1), IntVal(0))),
    )
    is_ira = acct != 0
    is_excess = And(has_excess_code, is_ira if mutant == "drop_roth_dist_code_excess" else Or(is_ira, has_roth_dist_code))
    law = And(
        acct >= 0,
        acct <= 3,
        Implies(has_roth_ira_code, acct == 3),
        Implies(And(Not(has_roth_ira_code), has_code_s), acct == 2),
        Implies(And(Not(has_roth_ira_code), Not(has_code_s), Or(ira_sep_simple, is_roth_conv)), acct == 1),
        Implies(And(Not(has_roth_ira_code), Not(has_code_s), Not(ira_sep_simple), Not(is_roth_conv)), acct == 0),
        Implies(Not(has_excess_code), Not(is_excess)),
        Implies(And(has_excess_code, Or(is_ira, has_roth_dist_code)), is_excess),
    )
    return dict(acct=acct, isIra=is_ira, isExcess=is_excess), law


def _taxable_model(
    gross,
    rollover,
    has_box2a,
    box2a,
    has_non_taxable_default,
    is_excess_return,
    mutant: str | None = None,
):
    net = gross - rollover if mutant == "drop_net_floor" else _max0(gross - rollover)
    box2a_val = box2a if mutant == "drop_box2a_clamp" else _min2(box2a, net)
    zero_default = has_non_taxable_default if mutant == "drop_excess_zero" else Or(has_non_taxable_default, is_excess_return)
    taxable = If(has_box2a, box2a_val, If(zero_default, IntVal(0), net))
    law = And(
        net >= 0,
        net <= gross,
        taxable >= 0,
        taxable <= net,
        Implies(has_box2a, taxable <= box2a),
        Implies(And(Not(has_box2a), Or(has_non_taxable_default, is_excess_return)), taxable == 0),
        Implies(And(Not(has_box2a), Not(has_non_taxable_default), Not(is_excess_return)), taxable == net),
    )
    return dict(nonRolloverGrossCents=net, taxableCents=taxable), law


def _early_model(
    is_roth_conv,
    has_age,
    age,
    has_non_penalty_code,
    has_code_1_or_s,
    under_59_half,
    has_exception,
    mutant: str | None = None,
):
    age_exempt = BoolVal(False) if mutant == "drop_age_61_exemption" else And(has_age, age >= PENALTY_FREE_AGE)
    conv_exempt = BoolVal(False) if mutant == "drop_roth_conv_exemption" else is_roth_conv
    early = And(
        Not(conv_exempt),
        Not(age_exempt),
        Not(has_non_penalty_code),
        Or(has_code_1_or_s, under_59_half),
    )
    subject = early if mutant == "drop_exception_override" else And(Not(has_exception), early)
    law = And(
        Implies(is_roth_conv, Not(early)),
        Implies(And(has_age, age >= PENALTY_FREE_AGE), Not(early)),
        Implies(has_non_penalty_code, Not(early)),
        Implies(has_exception, Not(subject)),
        Implies(subject, early),
    )
    return dict(isEarly=early, isSubject=subject), law


def _date_gate_model(has_cutoff, has_date, valid_iso, date_ymd, cutoff_ymd, date_year, cutoff_year, mutant: str | None = None):
    cmp_ok = date_ymd >= cutoff_ymd if mutant == "allow_equal_cutoff" else date_ymd > cutoff_ymd
    allowed = If(Not(has_cutoff), BoolVal(True), And(has_date, valid_iso, cmp_ok, date_year == cutoff_year))
    law = And(
        Implies(Not(has_cutoff), allowed),
        Implies(And(has_cutoff, Not(has_date)), Not(allowed)),
        Implies(And(has_cutoff, Not(valid_iso)), Not(allowed)),
        Implies(And(has_cutoff, date_ymd <= cutoff_ymd), Not(allowed)),
        Implies(And(has_cutoff, date_year != cutoff_year), Not(allowed)),
    )
    return dict(allowed=allowed), law


def prove_form_1099r_helpers() -> None:
    hr, hs, ira, rc, he, hrd = Bool("r_hr"), Bool("r_hs"), Bool("r_ira"), Bool("r_rc"), Bool("r_he"), Bool("r_hrd")
    _, acct_law = _account_and_excess_model(hr, hs, ira, rc, he, hrd)
    prove("Form 1099-R account classification and excess return", [Not(acct_law)])
    _, acct_mut = _account_and_excess_model(hr, hs, ira, rc, he, hrd, "drop_roth_dist_code_excess")
    expect_counterexample("Form 1099-R drop_roth_dist_code_excess", [Not(acct_mut)])

    gross, roll, box2a = Int("r_gross"), Int("r_roll"), Int("r_box2a")
    hb2, hntd, iex = Bool("r_hb2"), Bool("r_hntd"), Bool("r_iex")
    pre_tax = [gross >= 0, gross <= 10_000_000, roll >= 0, roll <= 10_000_000, box2a >= 0, box2a <= 10_000_000]
    _, tax_law = _taxable_model(gross, roll, hb2, box2a, hntd, iex)
    prove("Form 1099-R nonRollover1099RGrossCents and taxableAmountFor1099R", [*pre_tax, Not(tax_law)])
    for mutant in ("drop_net_floor", "drop_box2a_clamp", "drop_excess_zero"):
        _, mlaw = _taxable_model(gross, roll, hb2, box2a, hntd, iex, mutant)
        expect_counterexample(f"Form 1099-R {mutant}", [*pre_tax, Not(mlaw)])

    age = Int("r_age")
    ha, hnp, h1s, u59, hexp = Bool("r_ha"), Bool("r_hnp"), Bool("r_h1s"), Bool("r_u59"), Bool("r_hexp")
    pre_early = [age >= 0, age <= 120]
    _, early_law = _early_model(rc, ha, age, hnp, h1s, u59, hexp)
    prove("Form 1099-R isEarlyDistribution and isSubjectToEarlyDistributionPenalty", [*pre_early, Not(early_law)])
    for mutant in ("drop_age_61_exemption", "drop_roth_conv_exemption", "drop_exception_override"):
        _, mlaw = _early_model(rc, ha, age, hnp, h1s, u59, hexp, mutant)
        expect_counterexample(f"Form 1099-R {mutant}", [*pre_early, Not(mlaw)])

    hc, hd, vi = Bool("dg_hc"), Bool("dg_hd"), Bool("dg_vi")
    dymd, cymd, dyr, cyr = Int("dg_dymd"), Int("dg_cymd"), Int("dg_dyr"), Int("dg_cyr")
    pre_dg = [dymd >= 20200101, dymd <= 20301231, cymd >= 20200101, cymd <= 20301231, dyr >= 2020, dyr <= 2030, cyr >= 2020, cyr <= 2030]
    _, dg_law = _date_gate_model(hc, hd, vi, dymd, cymd, dyr, cyr)
    prove("Form 1099-R checkForm5329DateGate", [*pre_dg, Not(dg_law)])
    _, dg_mut = _date_gate_model(hc, hd, vi, dymd, cymd, dyr, cyr, "allow_equal_cutoff")
    expect_counterexample("Form 1099-R allow_equal_cutoff", [*pre_dg, Not(dg_mut)])


def form_1099r_helpers_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for raw in ("", "1", " 7 ", "1B", "J-8", "P / 1", "1 (Early distribution)", "8B: Excess", "ABC", "123 (bad)", "??"):
        cases.append(dict(kind="parseBox7", raw=raw))
    for form in (
        dict(box7DistributionCode="Q", iraSepSimple=False, isRothConversion=False),
        dict(box7DistributionCode="J8", iraSepSimple=False, isRothConversion=False),
        dict(box7DistributionCode="S", iraSepSimple=False, isRothConversion=False),
        dict(box7DistributionCode="7", iraSepSimple=True, isRothConversion=False),
        dict(box7DistributionCode="2", iraSepSimple=False, isRothConversion=True),
        dict(box7DistributionCode="7", iraSepSimple=False, isRothConversion=False),
        dict(box7DistributionCode="8B", iraSepSimple=False, isRothConversion=False),
        dict(box7DistributionCode="P", iraSepSimple=True, isRothConversion=False),
        dict(box7DistributionCode="8", iraSepSimple=False, isRothConversion=False),
        dict(),
    ):
        cases.append(dict(kind="account", form=form))
    for form in (
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box7DistributionCode="7"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=200_000, box7DistributionCode="7"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=700_000, box7DistributionCode="7"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=100_000, box2aTaxableAmountCents=600_000, box7DistributionCode="7"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=100_000, box2aTaxableAmountCents=250_000, box7DistributionCode="G"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box7DistributionCode="G"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box7DistributionCode="Q"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box7DistributionCode="BQ"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box2aTaxableAmountCents=120_000, box7DistributionCode="Q"),
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box7DistributionCode="8", iraSepSimple=True),
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box7DistributionCode="8B", iraSepSimple=False),
        dict(box1GrossDistributionCents=500_000, rolloverCents=0, box7DistributionCode="8", iraSepSimple=False),
        dict(box1GrossDistributionCents=500_000, box7DistributionCode="8"),
        dict(box1GrossDistributionCents=500_000),
    ):
        cases.append(dict(kind="taxable", form=form))
    for form, age in (
        (dict(box7DistributionCode="1", isRothConversion=False, recipientUnderAge59Half=False, earlyDistributionException=False), None),
        (dict(box7DistributionCode="1", isRothConversion=False, recipientUnderAge59Half=False, earlyDistributionException=True), None),
        (dict(box7DistributionCode="S", isRothConversion=False, recipientUnderAge59Half=False, earlyDistributionException=False), 55),
        (dict(box7DistributionCode="1", isRothConversion=False, recipientUnderAge59Half=False, earlyDistributionException=False), 61),
        (dict(box7DistributionCode="1", isRothConversion=False, recipientUnderAge59Half=False, earlyDistributionException=False), 60),
        (dict(box7DistributionCode="1", isRothConversion=True, recipientUnderAge59Half=True, earlyDistributionException=False), 40),
        (dict(box7DistributionCode="7", isRothConversion=False, recipientUnderAge59Half=True, earlyDistributionException=False), 40),
        (dict(box7DistributionCode="J", isRothConversion=False, recipientUnderAge59Half=True, earlyDistributionException=False), 40),
        (dict(box7DistributionCode="J", isRothConversion=False, recipientUnderAge59Half=False, earlyDistributionException=False), 40),
    ):
        cases.append(dict(kind="early", form=form, age=age))
    for code, dist_date, after_ymd in (
        ("01", "2022-12-30", 20221229),
        ("01", "2022-12-29", 20221229),
        ("01", "2023-01-15", 20221229),
        ("01", None, 20221229),
        ("01", "bad-date", 20221229),
        ("20", "2022-12-30", 20221229),
        ("20", None, None),
        ("24", "2025-12-30", 20251229),
        ("24", "2025-12-29", 20251229),
    ):
        cases.append(dict(kind="dateGate", code=code, distributionDate=dist_date, afterYmd=after_ymd))
    return cases


def form_1099r_helpers_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "parseBox7":
        return dict(codes=_parse_box7_codes(case["raw"]))
    if kind == "account":
        form = case["form"]
        codes = _parse_box7_codes(form.get("box7DistributionCode", ""))
        fields, _ = _account_and_excess_model(
            BoolVal(any(c in ROTH_IRA_CODES for c in codes)),
            BoolVal("S" in codes),
            BoolVal(bool(form.get("iraSepSimple", False))),
            BoolVal(bool(form.get("isRothConversion", False))),
            BoolVal(any(c in EXCESS_RETURN_CODES for c in codes)),
            BoolVal(any(c in ROTH_DISTRIBUTION_CODES for c in codes)),
        )
        vals = concrete_values(fields)
        acct = ACCOUNT_NAMES[vals["acct"]]
        return dict(
            account=acct,
            isRothIra=acct == "roth_ira",
            isSimpleIra=acct == "simple_ira",
            isIra=bool(vals["isIra"]),
            isExcessReturn=bool(vals["isExcess"]),
        )
    if kind == "taxable":
        form = case["form"]
        codes = _parse_box7_codes(form.get("box7DistributionCode", "7"))
        acct_fields, _ = _account_and_excess_model(
            BoolVal(any(c in ROTH_IRA_CODES for c in codes)),
            BoolVal("S" in codes),
            BoolVal(bool(form.get("iraSepSimple", False))),
            BoolVal(bool(form.get("isRothConversion", False))),
            BoolVal(any(c in EXCESS_RETURN_CODES for c in codes)),
            BoolVal(any(c in ROTH_DISTRIBUTION_CODES for c in codes)),
        )
        has_box2a = "box2aTaxableAmountCents" in form
        fields, _ = _taxable_model(
            IntVal(form["box1GrossDistributionCents"]),
            IntVal(form.get("rolloverCents", 0)),
            BoolVal(has_box2a),
            IntVal(form.get("box2aTaxableAmountCents", 0)),
            BoolVal(any(c in NON_TAXABLE_DEFAULT_CODES for c in codes)),
            acct_fields["isExcess"],
        )
        return concrete_values(fields)
    if kind == "early":
        form = case["form"]
        codes = _parse_box7_codes(form.get("box7DistributionCode", ""))
        age = case["age"]
        fields, _ = _early_model(
            BoolVal(bool(form.get("isRothConversion", False))),
            BoolVal(age is not None),
            IntVal(0 if age is None else age),
            BoolVal(any(c in NON_PENALTY_CODES for c in codes)),
            BoolVal("1" in codes or "J" in codes or "S" in codes),
            BoolVal(bool(form.get("recipientUnderAge59Half", False))),
            BoolVal(bool(form.get("earlyDistributionException", False))),
        )
        vals = concrete_values(fields)
        return dict(isEarly=bool(vals["isEarly"]), isSubject=bool(vals["isSubject"]))
    if kind == "dateGate":
        dist_date = case["distributionDate"]
        after_ymd = case["afterYmd"]
        match = ISO_DATE_RE.match(dist_date) if isinstance(dist_date, str) else None
        date_ymd = int(f"{match.group(1)}{match.group(2)}{match.group(3)}") if match else 0
        date_year = int(match.group(1)) if match else 0
        cutoff_year = int(str(after_ymd)[:4]) if after_ymd is not None else 0
        fields, _ = _date_gate_model(
            BoolVal(after_ymd is not None),
            BoolVal(bool(dist_date)),
            BoolVal(match is not None),
            IntVal(date_ymd),
            IntVal(0 if after_ymd is None else after_ymd),
            IntVal(date_year),
            IntVal(cutoff_year),
        )
        allowed = bool(concrete_values(fields)["allowed"])
        return dict(allowed=allowed, warningCodes=[] if allowed else [GATE_WARNING_CODES[case["code"]]], asksForDate=[] if allowed else [not dist_date])
    raise CheckError(3, f"unknown form_1099r_helpers case kind {kind}")


def replay_form_1099r_helpers() -> None:
    cases = form_1099r_helpers_sync_cases()
    runner = Path(__file__).with_name("bun_sync_form_1099r_helpers.js")
    try:
        result = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(cases),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"form-1099r-helpers Bun replay failed: {exc}") from exc
    if result.returncode:
        raise CheckError(3, f"form-1099r-helpers Bun replay failed: {result.stderr or result.stdout}")
    rows = json.loads(result.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"form-1099r-helpers incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = form_1099r_helpers_sync_expected(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"form-1099r-helpers engine drift {case}: engine {got} model {want}")
    print(f"  form-1099r-helpers replay: {len(cases)} engine cases")
