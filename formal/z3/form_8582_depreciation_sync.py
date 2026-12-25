"""Z3 model, proofs, and certified Bun-sync cases for src/tax/form-8582-depreciation.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or, Sum

from common import _max0, concrete_values, expect_counterexample, prove, zmax
from rental_safe_harbors_sync import str_activity_model


def eic_schedule_e_model(
    items: list[tuple],
    is_re_pro,
    eic_base,
    mutant: str | None = None,
) -> dict:
    """IRC 32(i): aggregate EIC investment income from Schedule E rentals and passive K-1s."""
    rent_terms = [eic_base]
    other_terms: list = []
    for is_k1, has_res, non_passive, mat_part, is_str_np, sec162, net in items:
        k1_keep = And(has_res, is_k1, Not(non_passive))
        other_terms.append(If(k1_keep, net, IntVal(0)))
        re_biz = BoolVal(False) if mutant == "ignore_repro" else And(is_re_pro, mat_part)
        str_biz = BoolVal(False) if mutant == "ignore_str" else is_str_np
        sec162_biz = And(non_passive, sec162)
        is_biz = Or(re_biz, str_biz, sec162_biz)
        rent_keep = And(has_res, Not(is_k1), Not(is_biz))
        rent_terms.append(If(rent_keep, net, IntVal(0)))
    rent_sum = Sum(rent_terms)
    other_sum = Sum(other_terms) if other_terms else IntVal(0)
    total = _max0(rent_sum + other_sum) if mutant == "net_rent_and_other" else _max0(rent_sum) + _max0(other_sum)
    return {"total": total, "rentBucket": _max0(rent_sum), "otherBucket": _max0(other_sum)}


def prove_form_8582_depreciation_sync() -> None:
    base, n0, n1 = Ints("f8582d_base f8582d_n0 f8582d_n1")
    is_re = Bool("f8582d_re")
    k0, np0, mp0, str0, s162_0 = Bool("f8582d_k0"), Bool("f8582d_np0"), Bool("f8582d_mp0"), Bool("f8582d_str0"), Bool("f8582d_s162_0")
    k1, np1, mp1, str1, s162_1 = Bool("f8582d_k1"), Bool("f8582d_np1"), Bool("f8582d_mp1"), Bool("f8582d_str1"), Bool("f8582d_s162_1")
    items = [
        (k0, BoolVal(True), np0, mp0, str0, s162_0, n0),
        (k1, BoolVal(True), np1, mp1, str1, s162_1, n1),
    ]

    def eic_law(mutant):
        r = eic_schedule_e_model(items, is_re, base, mutant)
        nonneg = r["total"] >= 0
        repro_excl = Implies(And(Not(k0), is_re, mp0, Not(k1), is_re, mp1, base == 0), r["total"] == 0)
        str_excl = Implies(And(Not(k0), str0, Not(k1), str1, base == 0), r["total"] == 0)
        separate_floors = Implies(And(Not(k0), Not(is_re), Not(str0), Not(s162_0), k1, Not(np1), base == 0, n0 < 0, n1 > 0), r["total"] == n1)
        return And(nonneg, repro_excl, str_excl, separate_floors)

    prove("form_8582_depreciation eic schedule E aggregation", [Not(eic_law(None))])
    for mut in ("ignore_repro", "ignore_str", "net_rent_and_other"):
        expect_counterexample(f"form_8582_depreciation eic {mut}", [Not(eic_law(mut))])

    dep, linked, pool = Ints("f8582d_dep f8582d_linked f8582d_pool")
    combined_dep = zmax(dep, linked + pool)
    prove(
        "form_8582_depreciation combined property floor",
        [dep >= 0, linked >= 0, pool >= 0, Not(And(combined_dep >= dep, combined_dep >= linked + pool))],
    )


def _is_royalty(prop: dict) -> bool:
    return bool(prop.get("isRoyalty")) or prop.get("propertyType") == "6" or (prop.get("royaltiesReceivedCents", 0) > 0 and prop.get("rentsReceivedCents", 0) == 0)


def _is_used_as_residence(prop: dict) -> bool:
    fair = prop.get("fairRentalDays")
    personal = prop.get("personalUseDays", 0)
    return fair is not None and personal > 14 and personal * 10 > fair


def _is_280a_eligible(prop: dict) -> bool:
    return not _is_royalty(prop) and prop.get("propertyType") not in ("4", "5")


def _is_masters(prop: dict) -> bool:
    fair = prop.get("fairRentalDays")
    return _is_280a_eligible(prop) and _is_used_as_residence(prop) and fair is not None and 1 <= fair < 15


def _is_280a(prop: dict) -> bool:
    return _is_280a_eligible(prop) and _is_used_as_residence(prop) and not _is_masters(prop)


def _apply_depreciation_expected(case: dict) -> dict:
    f4562 = case["form4562"]
    misc = case["miscRentsCents"]
    props = case.get("props")
    passives = case.get("passiveActivities")
    if not f4562 or f4562["scheduleEDepreciationCents"] <= 0:
        return {
            "propDepreciations": [p["depreciationCents"] for p in props] if props is not None else None,
            "passiveIncomes": [a["currentIncomeOrLossCents"] for a in passives] if passives is not None else None,
            "additionalRentalCents": misc,
            "warnings": [],
        }
    prop_list = props or []
    linked_prop: dict[int, int] = {}
    linked_passive: dict[int, int] = {}
    unlinked = 0
    for asset in f4562["assets"]:
        if asset["activity"] != "scheduleE":
            continue
        cents = concrete_values({"v": _max0(IntVal(asset["totalDepreciationCents"]))})["v"]
        if cents == 0:
            continue
        idx = asset.get("activityIndex")
        if idx is not None and len(prop_list) == 0:
            linked_passive[idx] = linked_passive.get(idx, 0) + cents
        elif idx is not None:
            linked_prop[idx] = linked_prop.get(idx, 0) + cents
        else:
            unlinked += cents
    if not linked_prop and not linked_passive and unlinked == 0:
        unlinked = f4562["scheduleEDepreciationCents"]
    addl = misc
    passive_incomes = [a["currentIncomeOrLossCents"] for a in passives] if passives is not None else None
    targets: dict[int, int] = {}
    routed: dict[int, int] = {}
    pool = unlinked
    warnings: list[dict] = []
    for idx, cents in linked_prop.items():
        if not (0 <= idx < len(prop_list)):
            warnings.append({"kind": "oob_prop", "cents": cents, "index": idx, "count": len(prop_list)})
            pool += cents
            continue
        if _is_royalty(prop_list[idx]):
            pool += cents
            continue
        routed[idx] = cents
        targets[idx] = concrete_values({"v": zmax(IntVal(prop_list[idx]["depreciationCents"]), IntVal(cents))})["v"]
    for idx, cents in linked_passive.items():
        if passive_incomes is None or not (0 <= idx < len(passive_incomes)):
            warnings.append({"kind": "oob_passive", "cents": cents, "index": idx, "count": len(passive_incomes or [])})
            addl -= cents
        else:
            passive_incomes[idx] -= cents
    if pool > 0:
        non_royalty = [i for i, p in enumerate(prop_list) if not _is_royalty(p)]
        if len(non_royalty) == 1:
            i = non_royalty[0]
            targets[i] = concrete_values({"v": zmax(IntVal(prop_list[i]["depreciationCents"]), IntVal(routed.get(i, 0) + pool))})["v"]
        elif len(prop_list) > 0 and len(non_royalty) == 0:
            warnings.append({"kind": "all_royalty", "cents": pool})
            addl -= pool
        elif len(prop_list) > 0:
            warnings.append({"kind": "multi_unlinked", "cents": pool})

            def elig(i: int) -> bool:
                return not _is_masters(prop_list[i]) and not _is_280a(prop_list[i])

            chosen = (
                next((i for i in non_royalty if elig(i) and prop_list[i]["depreciationCents"] == 0 and routed.get(i, 0) == 0), None)
                or next((i for i in non_royalty if elig(i) and prop_list[i]["depreciationCents"] == 0), None)
                or next((i for i in non_royalty if elig(i)), None)
                or non_royalty[0]
            )
            if chosen is None:
                chosen = non_royalty[0]
            targets[chosen] = concrete_values({"v": zmax(IntVal(prop_list[chosen]["depreciationCents"]), IntVal(routed.get(chosen, 0) + pool))})["v"]
        elif passive_incomes:
            passive_incomes[0] -= pool
        else:
            addl -= pool
    prop_deps = [targets.get(i, p["depreciationCents"]) for i, p in enumerate(prop_list)] if props is not None else None
    return {
        "propDepreciations": prop_deps,
        "passiveIncomes": passive_incomes,
        "additionalRentalCents": addl,
        "warnings": warnings,
    }


def _eic_expected(case: dict) -> dict:
    items = []
    for idx, act in enumerate(case["activities"]):
        res = case["results"][idx] if idx < len(case["results"]) else None
        is_k1 = act["activityKind"] in ("k1_partnership", "k1_scorp")
        stay = act.get("averageGuestStayDays")
        str_np = str_activity_model(
            BoolVal(act["activityKind"] == "royalty"),
            BoolVal(stay is not None),
            IntVal(stay or 0),
            BoolVal(bool(act.get("materialParticipation"))),
        )["nonPassive"]
        items.append((
            BoolVal(is_k1),
            BoolVal(res is not None),
            BoolVal(bool(res["treatedAsNonPassive"])) if res else BoolVal(False),
            BoolVal(bool(act.get("materialParticipation"))),
            str_np,
            BoolVal(bool(act.get("section162RentalBusiness"))),
            IntVal(res["netScheduleECents"]) if res else IntVal(0),
        ))
    m = eic_schedule_e_model(items, BoolVal(case["isRePro"]), IntVal(case["eicBaseCents"]))
    return {"eicCents": concrete_values(m)["total"]}


def form_8582_depreciation_sync_cases() -> list[dict]:
    return [
        {"kind": "apply", "miscRentsCents": 50_000, "props": [{"depreciationCents": 10_000}], "passiveActivities": None, "form4562": None},
        {"kind": "apply", "miscRentsCents": 50_000, "props": [{"depreciationCents": 10_000}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 0, "assets": [
            {"activity": "scheduleE", "activityIndex": 0, "totalDepreciationCents": 20_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 50_000, "props": [{"depreciationCents": 0}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 1, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 1},
        ]}},
        {"kind": "apply", "miscRentsCents": 50_000, "props": [{"depreciationCents": 0}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 501, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 1},
            {"activity": "scheduleE", "totalDepreciationCents": 500},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": None, "passiveActivities": [{"currentIncomeOrLossCents": 50_000}], "form4562": {"scheduleEDepreciationCents": 10_000, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 10_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 10_000, "props": [{"depreciationCents": 5_000, "isRoyalty": True}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 20_000, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 20_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 50_000, "props": [{"depreciationCents": 10_000}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 40_000, "assets": [
            {"activity": "scheduleC", "totalDepreciationCents": 90_000},
            {"activity": "scheduleE", "totalDepreciationCents": 0},
        ]}},
        {"kind": "apply", "miscRentsCents": 25_000, "props": None, "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 60_000, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 60_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 25_000, "props": None, "passiveActivities": [{"currentIncomeOrLossCents": 200_000}, {"currentIncomeOrLossCents": 150_000}], "form4562": {"scheduleEDepreciationCents": 110_000, "assets": [
            {"activity": "scheduleE", "activityIndex": 1, "totalDepreciationCents": 30_000},
            {"activity": "scheduleE", "activityIndex": 1, "totalDepreciationCents": 20_000},
            {"activity": "scheduleE", "activityIndex": 5, "totalDepreciationCents": 15_000},
            {"activity": "scheduleE", "totalDepreciationCents": 45_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 25_000, "props": [], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 30_000, "assets": [
            {"activity": "scheduleE", "activityIndex": 0, "totalDepreciationCents": 30_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 10_000, "props": [{"depreciationCents": 20_000, "isRoyalty": True}, {"depreciationCents": 5_000, "isRoyalty": True}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 80_000, "assets": [
            {"activity": "scheduleE", "activityIndex": 0, "totalDepreciationCents": 30_000},
            {"activity": "scheduleE", "totalDepreciationCents": 50_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": [{"depreciationCents": 100_000}, {"depreciationCents": 0, "isRoyalty": True}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 120_000, "assets": [
            {"activity": "scheduleE", "activityIndex": 0, "totalDepreciationCents": 40_000},
            {"activity": "scheduleE", "activityIndex": 0, "totalDepreciationCents": 30_000},
            {"activity": "scheduleE", "activityIndex": 1, "totalDepreciationCents": 25_000},
            {"activity": "scheduleE", "activityIndex": 9, "totalDepreciationCents": 15_000},
            {"activity": "scheduleE", "totalDepreciationCents": 10_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": [{"depreciationCents": 0, "fairRentalDays": 10, "personalUseDays": 20}, {"depreciationCents": 0}, {"depreciationCents": 0}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 70_000, "assets": [
            {"activity": "scheduleE", "activityIndex": 1, "totalDepreciationCents": 20_000},
            {"activity": "scheduleE", "totalDepreciationCents": 50_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": [{"depreciationCents": 0, "fairRentalDays": 30, "personalUseDays": 20}, {"depreciationCents": 10_000}, {"depreciationCents": 0}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 90_000, "assets": [
            {"activity": "scheduleE", "activityIndex": 2, "totalDepreciationCents": 40_000},
            {"activity": "scheduleE", "totalDepreciationCents": 50_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": [{"depreciationCents": 0, "fairRentalDays": 10, "personalUseDays": 20}, {"depreciationCents": 10_000}, {"depreciationCents": 20_000}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 60_000, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 60_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": [{"depreciationCents": 0, "fairRentalDays": 10, "personalUseDays": 20}, {"depreciationCents": 0, "fairRentalDays": 30, "personalUseDays": 20}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 55_000, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 55_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": [{"depreciationCents": 100_000}, {"depreciationCents": 100_000}], "passiveActivities": None, "form4562": {"scheduleEDepreciationCents": 40_000, "assets": [
            {"activity": "scheduleE", "activityIndex": 0, "totalDepreciationCents": 40_000},
        ]}},
        {"kind": "apply", "miscRentsCents": 0, "props": None, "passiveActivities": [], "form4562": {"scheduleEDepreciationCents": 25_000, "assets": [
            {"activity": "scheduleE", "totalDepreciationCents": 25_000},
        ]}},
        {"kind": "eic", "isRePro": False, "eicBaseCents": 10_000, "activities": [
            {"activityKind": "k1_partnership", "materialParticipation": False},
            {"activityKind": "k1_partnership", "materialParticipation": True},
            {"activityKind": "k1_scorp", "materialParticipation": False},
            {"activityKind": "k1_scorp", "materialParticipation": True},
            {"activityKind": "rental", "materialParticipation": False},
            {"activityKind": "rental", "materialParticipation": True, "averageGuestStayDays": 5},
            {"activityKind": "rental", "materialParticipation": False, "section162RentalBusiness": True},
            {"activityKind": "rental", "materialParticipation": False},
        ], "results": [
            {"treatedAsNonPassive": False, "netScheduleECents": 30_000},
            {"treatedAsNonPassive": True, "netScheduleECents": 40_000},
            {"treatedAsNonPassive": False, "netScheduleECents": 20_000},
            {"treatedAsNonPassive": True, "netScheduleECents": 50_000},
            {"treatedAsNonPassive": False, "netScheduleECents": 15_000},
            {"treatedAsNonPassive": True, "netScheduleECents": 60_000},
            {"treatedAsNonPassive": True, "netScheduleECents": 70_000},
        ]},
        {"kind": "eic", "isRePro": True, "eicBaseCents": -50_000, "activities": [
            {"activityKind": "rental", "materialParticipation": True},
            {"activityKind": "rental", "materialParticipation": False},
            {"activityKind": "k1_partnership", "materialParticipation": False},
        ], "results": [
            {"treatedAsNonPassive": True, "netScheduleECents": 80_000},
            {"treatedAsNonPassive": False, "netScheduleECents": 20_000},
            {"treatedAsNonPassive": False, "netScheduleECents": 45_000},
        ]},
        {"kind": "eic", "isRePro": False, "eicBaseCents": 35_000, "activities": [
            {"activityKind": "rental", "materialParticipation": False, "section162RentalBusiness": True},
            {"activityKind": "k1_scorp", "materialParticipation": False},
        ], "results": [
            {"treatedAsNonPassive": False, "netScheduleECents": 25_000},
            {"treatedAsNonPassive": False, "netScheduleECents": -100_000},
        ]},
        {"kind": "eic", "isRePro": True, "eicBaseCents": 0, "activities": [
            {"activityKind": "rental", "materialParticipation": True, "section162RentalBusiness": False},
        ], "results": [
            {"treatedAsNonPassive": False, "netScheduleECents": 100_000},
        ]},
        {"kind": "eic", "isRePro": False, "eicBaseCents": 0, "activities": [
            {"activityKind": "rental", "materialParticipation": True, "section162RentalBusiness": False},
        ], "results": [
            {"treatedAsNonPassive": False, "netScheduleECents": 100_000},
        ]},
    ]


def form_8582_depreciation_sync_expected(case: dict) -> dict:
    if case["kind"] == "apply":
        return _apply_depreciation_expected(case)
    return _eic_expected(case)
