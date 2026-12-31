"""Z3 proofs and concrete evaluator for Form 5329 Part I (IRC 72(t) early distribution tax)."""

from __future__ import annotations

from z3 import And, If, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_cents
from form_1099r_facts import (
    NON_PENALTY_CODES, NON_TRADITIONAL_CODES, any_ira, is_covered, is_early, is_simple_ira, net_gross, omitted_box2a_is_zero, parse_box7_codes,
)

FORM_5329_PARAMS: dict[int, dict[str, int | bool | None]] = {
    2022: {"homebuyer": 1_000_000, "birth": 500_000, "disaster": 2_200_000, "domestic": 0, "emergency": 0, "ltc": 0, "ps25After": 20221229, "c20After": 20221229, "ltcAfter": None, "rmdAge": 72, "rmdStdNum": 1, "rmdStdDen": 2, "rmdRedNum": 1, "rmdRedDen": 2, "rmdRedAvail": False},
    2023: {"homebuyer": 1_000_000, "birth": 500_000, "disaster": 2_200_000, "domestic": 0, "emergency": 0, "ltc": 0, "ps25After": None, "c20After": None, "ltcAfter": None, "rmdAge": 73, "rmdStdNum": 1, "rmdStdDen": 4, "rmdRedNum": 1, "rmdRedDen": 10, "rmdRedAvail": True},
    2024: {"homebuyer": 1_000_000, "birth": 500_000, "disaster": 2_200_000, "domestic": 1_000_000, "emergency": 100_000, "ltc": 0, "ps25After": None, "c20After": None, "ltcAfter": None, "rmdAge": 73, "rmdStdNum": 1, "rmdStdDen": 4, "rmdRedNum": 1, "rmdRedDen": 10, "rmdRedAvail": True},
    2025: {"homebuyer": 1_000_000, "birth": 500_000, "disaster": 2_200_000, "domestic": 1_030_000, "emergency": 100_000, "ltc": 250_000, "ps25After": None, "c20After": None, "ltcAfter": 20251229, "rmdAge": 73, "rmdStdNum": 1, "rmdStdDen": 4, "rmdRedNum": 1, "rmdRedDen": 10, "rmdRedAvail": True},
    2026: {"homebuyer": 1_000_000, "birth": 500_000, "disaster": 2_200_000, "domestic": 1_050_000, "emergency": 100_000, "ltc": 260_000, "ps25After": None, "c20After": None, "ltcAfter": None, "rmdAge": 73, "rmdStdNum": 1, "rmdStdDen": 4, "rmdRedNum": 1, "rmdRedDen": 10, "rmdRedAvail": True},
}


def _after_ymd(dist_date: str | None, after_ymd: int | None) -> bool:
    if after_ymd is None:
        return True
    digits = dist_date[:4] + dist_date[5:7] + dist_date[8:10] if dist_date and len(dist_date) == 10 and dist_date[4] == "-" and dist_date[7] == "-" else ""
    return digits.isdigit() and int(digits) > after_ymd and int(digits[:4]) == after_ymd // 10000


def _max2(a, b):
    return If(a >= b, a, b)


def part1_two_form_code09_model(t1, p1, t2, p2, mode: str, *, prescan: bool = True):
    a, pa = _line_nonneg(t1, mode), _line_nonneg(p1, mode)
    b, pb = _line_nonneg(t2, mode), _line_nonneg(p2, mode)
    cap = IntVal(1_000_000)
    if prescan:
        prior = _max2(pa, pb)
        total_cap = _max0(cap - prior)
        excl = _min2(a + b, total_cap)
    else:
        rem1 = _max0(cap - pa)
        e1 = _min2(a, rem1)
        prior2 = _max2(pa, pb)
        rem2 = _max0(cap - prior2 - e1)
        e2 = _min2(b, rem2)
        excl = e1 + e2
    subj = a + b - excl
    tax = _round_nonneg(subj, 10, mode)
    return {"excluded": excl, "subject": subj, "tax": tax}


def part1_two_form_code22_model(t1, v1, t2, v2, annual_cap: int, mode: str, *, separate_vested: bool = True):
    a, va = _line_nonneg(t1, mode), _round_nonneg(_line_nonneg(v1, mode), 2, mode)
    b, vb = _line_nonneg(t2, mode), _round_nonneg(_line_nonneg(v2, mode), 2, mode)
    cap = IntVal(annual_cap)
    if separate_vested:
        elig_a = _min2(a, va)
        elig_b = _min2(b, vb)
        excl = _min2(elig_a + elig_b, cap)
    else:
        rem1 = _min2(cap, va)
        e1 = _min2(a, rem1)
        rem2 = _max0(_min2(cap, vb) - e1)
        e2 = _min2(b, rem2)
        excl = e1 + e2
    subj = a + b - excl
    tax = _round_nonneg(subj, 10, mode)
    return {"excluded": excl, "subject": subj, "tax": tax}


def _line_val(x: int, mode: str) -> int:
    return concrete_cents({"v": _line_nonneg(IntVal(x), mode)})["v"]


def _rate_val(x: int, num: int, den: int, mode: str) -> int:
    return concrete_cents({"v": _round_nonneg(IntVal(x) * num, den, mode)})["v"]


def share_disaster_limit(forms: list[dict], paid: dict[int, int], taxable_of, limit: int, age: int | None, mode: str) -> dict[int, int]:
    """One $22,000 limit per disaster, given first to the payments with the least after-tax money, so entry order never matters."""
    def rank(idx: int) -> tuple[int, int, int]:
        rate = (25 if is_simple_ira(forms[idx]) else 10) if is_early(forms[idx], age) else 0
        return paid[idx] - taxable_of(forms[idx]), -paid[idx], -rate

    used: dict[str, int] = {}
    shares = {}
    for idx in sorted(paid, key=rank):
        key = forms[idx].get("disasterId") or "default"
        room = max(0, limit - _line_val(forms[idx].get("priorDisasterExclusionUsedCents", 0), mode) - used.get(key, 0))
        shares[idx] = min(paid[idx], room)
        used[key] = used.get(key, 0) + shares[idx]
    return shares


def evaluate_owner_part1_concrete(
    forms: list[dict], year: int, mode: str, age: int | None, form8606: dict | None = None
) -> dict:
    yp = FORM_5329_PARAMS[year]

    def form_taxable(f: dict) -> int:
        codes, is_ira, gross = parse_box7_codes(f["box7DistributionCode"]), any_ira(f), net_gross(f)
        if form8606 is not None and is_covered(f):
            tot = int(form8606["traditionalIraDistributionsCents"])
            if tot <= 0:
                return 0
            clamped = min(gross, tot)
            return _rate_val(int(form8606["taxableTraditionalIraDistributionsCents"]), clamped, tot, mode)
        raw = (
            min(int(f["box2aTaxableAmountCents"]), gross)
            if f.get("box2aTaxableAmountCents") is not None
            else (0 if omitted_box2a_is_zero(codes, is_ira) else gross)
        )
        return _line_val(raw, mode)

    hb_prior = 0
    ba_children = 0
    for f in forms:
        if f.get("isRothConversion") or f.get("qualifiedDisasterRecoveryDistribution") or not is_early(f, age):
            continue
        code = f.get("earlyDistributionExceptionCode")
        if code == "09" and any_ira(f):
            hb_prior = max(hb_prior, _line_val(f.get("priorHomebuyerExclusionUsedCents", 0), mode))
        if code == "19":
            ba_children = max(ba_children, f.get("birthOrAdoptionChildCount", 1))

    prealloc: dict[int, int] = {}

    def alloc_det(target: str, total_cap: int, per_cap, req_ira: bool) -> None:
        cands = []
        for idx, f in enumerate(forms):
            if f.get("isRothConversion") or f.get("qualifiedDisasterRecoveryDistribution") or not is_early(f, age):
                continue
            if f.get("earlyDistributionExceptionCode") != target:
                continue
            if req_ira and not any_ira(f):
                continue
            taxable = form_taxable(f)
            elig = min(taxable, per_cap(f, taxable))
            cands.append((idx, is_simple_ira(f), f["id"], elig))
        cands.sort(key=lambda c: (0 if c[1] else 1, c[2], -c[3]))
        rem = max(0, total_cap)
        for idx, _s, _fid, elig in cands:
            got = min(elig, rem)
            prealloc[idx] = got
            rem -= got

    alloc_det("09", max(0, int(yp["homebuyer"]) - hb_prior), lambda _f, t: t, True)
    alloc_det("19", int(yp["birth"]) * ba_children, lambda _f, t: t, False)
    if int(yp["domestic"]) > 0:
        alloc_det(
            "22",
            int(yp["domestic"]),
            lambda f, _t: _rate_val(_line_val(f["vestedPlanBalanceCents"], mode), 1, 2, mode)
            if f.get("vestedPlanBalanceCents") is not None else int(yp["domestic"]),
            False,
        )

    ten_parts: list[int] = []
    simple_parts: list[int] = []
    excl_parts: list[int] = []
    used_codes: set[str] = set()
    has_uncoded = False
    disaster_def = 0
    disaster_def_ira = 0
    disaster_dist = 0
    disaster_lines: list[dict[str, int]] = []
    disaster = [idx for idx, f in enumerate(forms) if f.get("qualifiedDisasterRecoveryDistribution") and not f.get("isRothConversion")]
    disaster_paid = {idx: _line_val(net_gross(forms[idx]), mode) - forms[idx].get("outsideIncomeCents", 0) for idx in disaster}
    within_limit = share_disaster_limit(forms, disaster_paid, form_taxable, int(yp["disaster"]), age, mode)
    emg_used = 0
    emg_count = 0
    ltc_used = 0
    by_form_id: dict[str, dict] = {}
    warnings: list[str] = []

    has_disaster_elect_out = False
    has_disaster_spread = False
    for f in forms:
        if f.get("isRothConversion") or not f.get("qualifiedDisasterRecoveryDistribution"):
            continue
        if f.get("electOutOfThreeYearDisasterSpread"):
            has_disaster_elect_out = True
        else:
            has_disaster_spread = True
    if has_disaster_elect_out and has_disaster_spread:
        warnings.append("FORM_5329_DISASTER_MIXED_ELECT_OUT")

    for idx, f in enumerate(forms):
        if f.get("isRothConversion"):
            continue
        is_simple = is_simple_ira(f)
        is_ira = any_ira(f)
        early = is_early(f, age)
        taxable = form_taxable(f)

        if f.get("qualifiedDisasterRecoveryDistribution"):
            paid, qualified = disaster_paid[idx], within_limit[idx]
            if form8606 is not None and is_covered(f):
                elig = _rate_val(taxable, qualified, paid, mode) if paid else 0
            elif any_ira(f):
                elig = min(taxable, qualified)
            else:
                elig = max(0, qualified - (paid - taxable))
            form_def = 0
            if qualified > 0:
                disaster_dist += qualified
                if elig > 0 and not has_disaster_elect_out:
                    cur = _rate_val(elig, 1, 3, mode)
                    form_def = elig - cur
                    disaster_def += form_def
                    if is_ira:
                        disaster_def_ira += form_def
                    warnings.append("FORM_5329_DISASTER_THREE_YEAR_SPREAD")
                warnings.append("FORM_5329_DISASTER_FORM_8915F")
            subj = max(0, taxable - elig) if early else 0
            fpen = _rate_val(subj, 1, 4, mode) if is_simple else _rate_val(subj, 1, 10, mode)
            if elig > 0 or subj > 0:
                (simple_parts if is_simple else ten_parts).append(subj)
                by_form_id[f["id"]] = {"excludedCents": elig, "penaltyCents": fpen, "exceptionCode": None, "disasterDeferredIncomeCents": form_def}
            disaster_lines.append({
                "paidCents": paid + f.get("outsideIncomeCents", 0), "qualifiedCents": qualified, "qualifiedTaxableCents": elig,
                "excessTaxableCents": taxable - elig, "deferredCents": form_def,
            })
            continue

        if not early:
            continue
        excl = 0
        code = f.get("earlyDistributionExceptionCode")
        if code:
            if code == "01":
                if is_ira:
                    warnings.append("FORM_5329_CODE_01_EMPLOYER_PLAN_ONLY")
                elif f.get("isPublicSafetyEmployee"):
                    if age is not None and age >= 50:
                        excl = taxable
                    elif (f.get("publicSafetyYearsOfService") or 0) >= 25:
                        if _after_ymd(f.get("distributionDate"), yp["ps25After"]):
                            excl = taxable
                        else:
                            warnings.append("FORM_5329_CODE_01_PUBLIC_SAFETY_DATE_INELIGIBLE")
                    elif age is None:
                        excl = taxable
                    else:
                        warnings.append("FORM_5329_CODE_01_PUBLIC_SAFETY_INELIGIBLE")
                elif age is None or age >= 55:
                    excl = taxable
                else:
                    warnings.append("FORM_5329_CODE_01_AGE_INELIGIBLE")
            elif code in ("02", "11", "21"):
                excl = taxable
            elif code == "20":
                if _after_ymd(f.get("distributionDate"), yp["c20After"]):
                    excl = taxable
                else:
                    warnings.append("FORM_5329_CODE_20_DATE_INELIGIBLE")
            elif code == "06":
                if is_ira:
                    warnings.append("FORM_5329_CODE_06_EMPLOYER_PLAN_ONLY")
                else:
                    excl = taxable
            elif code == "09":
                if not is_ira:
                    warnings.append("FORM_5329_CODE_09_IRA_ONLY")
                else:
                    excl = prealloc.get(idx, 0)
            elif code == "19":
                excl = prealloc.get(idx, 0)
            elif code == "22":
                if int(yp["domestic"]) <= 0:
                    warnings.append("FORM_5329_CODE_22_YEAR_INELIGIBLE")
                else:
                    excl = prealloc.get(idx, 0)
            elif code == "23":
                if int(yp["emergency"]) <= 0:
                    warnings.append("FORM_5329_CODE_23_YEAR_INELIGIBLE")
                else:
                    emg_count += 1
                    if emg_count > 1:
                        warnings.append("FORM_5329_CODE_23_ONE_PER_YEAR")
                    else:
                        ecap = int(yp["emergency"])
                        vlim = max(0, _line_val(f["vestedPlanBalanceCents"], mode) - ecap) if f.get("vestedPlanBalanceCents") is not None else ecap
                        rem = max(0, min(ecap, vlim) - emg_used)
                        excl = min(taxable, rem)
                        emg_used += excl
            elif code == "24":
                if int(yp["ltc"]) <= 0 or not _after_ymd(f.get("distributionDate"), yp["ltcAfter"]):
                    warnings.append("FORM_5329_CODE_24_YEAR_INELIGIBLE")
                elif is_ira:
                    warnings.append("FORM_5329_CODE_24_EMPLOYER_PLAN_ONLY")
                else:
                    ann_rem = max(0, int(yp["ltc"]) - ltc_used)
                    vlim = _rate_val(_line_val(f["vestedPlanBalanceCents"], mode), 1, 10, mode) if f.get("vestedPlanBalanceCents") is not None else ann_rem
                    plim = _line_val(f["longTermCarePremiumsPaidCents"], mode) if f.get("longTermCarePremiumsPaidCents") is not None else ann_rem
                    excl = min(taxable, min(ann_rem, vlim, plim))
                    ltc_used += excl
            if excl > 0:
                used_codes.add(code)
        elif f.get("earlyDistributionException"):
            excl = taxable
            if excl > 0:
                has_uncoded = True

        subj = max(0, taxable - excl)
        fpen = _rate_val(subj, 1, 4, mode) if is_simple else _rate_val(subj, 1, 10, mode)
        excl_parts.append(excl)
        (simple_parts if is_simple else ten_parts).append(subj)
        by_form_id[f["id"]] = {"excludedCents": excl, "penaltyCents": fpen, "exceptionCode": code if (code and excl > 0) else None, "disasterDeferredIncomeCents": 0}

    ten_base = _line_val(sum(ten_parts), mode)
    simple_base = _line_val(sum(simple_parts), mode)
    line2 = _line_val(sum(excl_parts), mode)
    line3 = ten_base + simple_base
    line1 = line3 + line2
    line4 = _rate_val(ten_base, 1, 10, mode) + _rate_val(simple_base, 1, 4, mode)
    exc_code = None if has_uncoded else (next(iter(used_codes)) if len(used_codes) == 1 else ("99" if len(used_codes) > 1 else None))
    return {
        "line1EarlyDistributionsCents": line1, "line2ExcludedAmountCents": line2, "line2ExceptionCode": exc_code,
        "line3SubjectToTaxCents": line3, "line4AdditionalTaxCents": line4, "tenPercentBaseCents": ten_base,
        "twentyFivePercentBaseCents": simple_base, "hasActivity": line1 > 0 or line4 > 0,
        "disasterDeferredIncomeCents": disaster_def, "disasterDeferredIraIncomeCents": disaster_def_ira,
        "disasterDistributionCents": disaster_dist, "byFormId": by_form_id, "disasterLines": disaster_lines,
        "warningCodes": warnings, "warningLabels": ["1099-R"] * len(warnings),
    }


def form_5329_part1_expected(case: dict) -> dict:
    return evaluate_owner_part1_concrete(case["forms"], case["year"], case["mode"], case.get("age"), case.get("form8606"))


def prove_form_5329_part1(prove, expect_counterexample) -> None:
    t1, p1, t2, p2, v1, v2 = Ints("p1T1 p1P1 p1T2 p1P2 p1V1 p1V2")
    dom = [t1 >= 0, p1 >= 0, t2 >= 0, p2 >= 0, v1 >= 0, v2 >= 0]
    for mode in ROUNDING_MODES:
        hb_fwd = part1_two_form_code09_model(t1, p1, t2, p2, mode, prescan=True)
        hb_rev = part1_two_form_code09_model(t2, p2, t1, p1, mode, prescan=True)
        prove(f"form-5329-part1 code 09 {mode} permutation invariance and lifetime cap", [
            *dom, Not(And(hb_fwd["excluded"] == hb_rev["excluded"], hb_fwd["tax"] == hb_rev["tax"], hb_fwd["excluded"] <= 1_000_000, hb_fwd["excluded"] + hb_fwd["subject"] == _line_nonneg(t1, mode) + _line_nonneg(t2, mode))),
        ])
        hb_bad_f = part1_two_form_code09_model(t1, p1, t2, p2, mode, prescan=False)
        hb_bad_r = part1_two_form_code09_model(t2, p2, t1, p1, mode, prescan=False)
        expect_counterexample(f"form-5329-part1 code 09 mutant in-loop max breaks permutation invariance {mode}", [*dom, Not(hb_bad_f["excluded"] == hb_bad_r["excluded"])])

        da_fwd = part1_two_form_code22_model(t1, v1, t2, v2, 1_030_000, mode, separate_vested=True)
        da_rev = part1_two_form_code22_model(t2, v2, t1, v1, 1_030_000, mode, separate_vested=True)
        prove(f"form-5329-part1 code 22 {mode} permutation invariance and annual cap", [
            *dom, Not(And(da_fwd["excluded"] == da_rev["excluded"], da_fwd["tax"] == da_rev["tax"], da_fwd["excluded"] <= 1_030_000, da_fwd["excluded"] + da_fwd["subject"] == _line_nonneg(t1, mode) + _line_nonneg(t2, mode))),
        ])
        da_bad_f = part1_two_form_code22_model(t1, v1, t2, v2, 1_030_000, mode, separate_vested=False)
        da_bad_r = part1_two_form_code22_model(t2, v2, t1, v1, 1_030_000, mode, separate_vested=False)
        expect_counterexample(f"form-5329-part1 code 22 mutant sequential cap mixing breaks permutation invariance {mode}", [*dom, Not(da_bad_f["excluded"] == da_bad_r["excluded"])])

    g, r, tot, tx = Ints("p1Gross p1Roll p1Tot p1Tx")
    rdom = [g >= 0, r >= 0, tot > 0, tx >= 0, tx <= tot]
    for mode in ROUNDING_MODES:
        net = _max0(g - r)
        alloc = _round_nonneg(tx * _min2(net, tot), tot, mode)
        raw_alloc = _round_nonneg(tx * _min2(g, tot), tot, mode)
        prove(
            f"form-5329-part1 form8606 rollover exclusion and bounded allocation {mode}",
            [*rdom, Not(And(alloc >= 0, alloc <= raw_alloc, If(r >= g, And(alloc == 0, _round_nonneg(alloc, 10, mode) == 0), True)))],
        )
        expect_counterexample(
            f"form-5329-part1 mutant raw box1 gross penalizes full rollover {mode}",
            [*rdom, r >= g, Not(raw_alloc == 0)],
        )

    for is_ira, code in [(i, c) for i in (True, False) for c in ("N", "R", "8", "P", "18", "81", "1P", "P1", "J8", "JP", "B8", "BP", "2 (EARLY)", "G (ROLLOVER)", "J8 (EXCESS)")]:
        tokens = parse_box7_codes(code)
        exempt_multi = any(c in NON_PENALTY_CODES for c in tokens)
        non_trad = any(c in NON_TRADITIONAL_CODES for c in tokens)
        default_zero = omitted_box2a_is_zero(tokens, is_ira)
        b2 = IntVal(0) if default_zero else _min2(tx, g)
        for mode in ROUNDING_MODES:
            pen_ok = IntVal(0) if exempt_multi else _round_nonneg(_line_nonneg(b2, mode), 10, mode)
            prove(f"form-5329-part1 box7 {code} ira={is_ira} {mode} exempts penalty and bypasses form8606", [*rdom, Not(And(exempt_multi, pen_ok == 0, If(default_zero, b2 == 0, b2 <= g), If(code != "2 (EARLY)", non_trad, True)))])
            old_ok = code in {"G", "H"} or (len(code) == 1 and code in {"2", "3", "4", "7", "Q"})
            pen_bad = IntVal(0) if old_ok else _round_nonneg(_line_nonneg(_min2(tx, g), mode), 10, mode)
            expect_counterexample(f"form-5329-part1 mutant box7 {code} ira={is_ira} penalizes exempt code {mode}", [*rdom, Not(pen_bad == 0)])
            if default_zero:
                tax_bad = IntVal(0) if code in {"G", "H"} else _line_nonneg(g, mode)
                expect_counterexample(f"form-5329-part1 mutant omitted box2a {code} ira={is_ira} defaults to gross {mode}", [*rdom, Not(tax_bad == 0)])
