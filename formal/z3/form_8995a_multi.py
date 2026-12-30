"""Multi-trade QBI model, aggregation assignment, and concrete evaluator for Form 8995-A."""

from __future__ import annotations

from z3 import And, BoolVal, If, IntVal, Not, Or, is_true, simplify
from common import (
    _abs, _line_nonneg, _line_signed,
    _max0, _min2, _round_div_rel, _round_nonneg, concrete_values,
)
from z3_rounding import _alloc_hamilton_z3


def _signed_round_div(num, den, mode: str):
    if mode == "cents":
        mag = (2 * _abs(num) + den) / (2 * den)
        return If(And(num < 0, mag > 0), -mag, mag)
    mag = ((_abs(num) + 50 * den) / (100 * den)) * 100
    return If(And(num < 0, mag > 0), -mag, mag)


def trade_component_z3(net_qbi, wages, ubia, excess, phase, mode: str):
    tent = _round_nonneg(net_qbi, 5, mode)
    w_lim = _round_nonneg(wages, 2, mode)
    wu_lim = _round_nonneg(wages, 4, mode) + _round_nonneg(ubia, 40, mode)
    greater = If(w_lim > wu_lim, w_lim, wu_lim)
    limited = _min2(tent, greater)
    in_phase = And(excess > 0, excess < phase)
    phased = If(
        And(in_phase, tent > greater),
        tent - _round_nonneg((tent - greater) * excess, phase, mode),
        IntVal(0),
    )
    return If(net_qbi <= 0, IntVal(0), If(excess <= 0, tent, If(limited > phased, limited, phased)))


def aggregation_assignment_z3(
    trade_sstbs: list,
    agg_specs: list[dict],
    *,
    reject_sstb: bool = True,
    reject_duplicate_trade: bool = True,
    isolate_duplicate_label: bool = True,
    require_two_members: bool = True,
):
    n_trades = len(trade_sstbs)
    assigned = [BoolVal(False)] * n_trades
    group_keys = [IntVal(0)] * n_trades
    accepted_list = []
    warnings = []
    prev_accepted: list[tuple] = []
    for agg_idx, agg in enumerate(agg_specs):
        members = agg["members"]
        member_count = sum((If(m, IntVal(1), IntVal(0)) for m in members), IntVal(0))
        too_few = Or(agg["missing"], member_count < 2) if require_two_members else BoolVal(False)
        has_sstb = Or(*[And(m, s) for m, s in zip(members, trade_sstbs)]) if (reject_sstb and n_trades) else BoolVal(False)
        has_dup_trade = Or(*[And(m, a) for m, a in zip(members, assigned)]) if (reject_duplicate_trade and n_trades) else BoolVal(False)
        warn_ignored = too_few
        warn_sstb = And(Not(too_few), has_sstb)
        warn_dup_trade = And(Not(too_few), Not(has_sstb), has_dup_trade)
        accepted = And(Not(too_few), Not(has_sstb), Not(has_dup_trade))
        prior_same_label = (
            Or(*[And(prev_acc, prev_lbl == agg["label"]) for prev_acc, prev_lbl in prev_accepted])
            if prev_accepted
            else BoolVal(False)
        )
        warn_dup_id = And(accepted, prior_same_label)
        key = IntVal(agg_idx + 1) if isolate_duplicate_label else agg["label"]
        group_keys = [If(And(accepted, members[i]), key, group_keys[i]) for i in range(n_trades)]
        assigned = [Or(assigned[i], And(accepted, members[i])) for i in range(n_trades)]
        accepted_list.append(accepted)
        prev_accepted.append((accepted, agg["label"]))
        warnings.append({
            "ignored": warn_ignored,
            "sstbRejected": warn_sstb,
            "duplicateTrade": warn_dup_trade,
            "duplicateId": warn_dup_id,
            "key": key,
        })
    return {
        "groupKeys": group_keys,
        "assigned": assigned,
        "accepted": accepted_list,
        "warnings": warnings,
    }


def _is_zero_literal(expr) -> bool:
    return isinstance(expr, int) and expr == 0 or (isinstance(expr, type(IntVal(0))) and expr.eq(IntVal(0)))


def qbi_multi_trade_model(
    trades: list[dict],
    prior_loss,
    taxable,
    gain,
    reit,
    threshold,
    phase,
    mode: str,
    *,
    prior_sstb=0,
    year_has_min_qbi: bool = False,
    alloc_ratio_vars: list | None = None,
    sstb_alloc_ratio_vars: list | None = None,
    group_keys: list[int] | None = None,
    group_alloc_ratio_vars: dict[int, list] | None = None,
    tie_ranks: list[int] | None = None,
    unit_tie_ranks: list[int] | None = None,
    pool_loss_wages: bool = False,
    skip_loss_netting: bool = False,
    ignore_material_part: bool = False,
    independent_loss_rounding: bool = False,
    strand_prior_sstb: bool = True,
    include_stranded_in_total_cf: bool = True,
    cap_prior_sstb_by_total: bool = True,
    independent_group_comp_rounding: bool = False,
):
    excess = taxable - threshold
    lined_prior = _line_nonneg(prior_loss, mode)
    use_prior_sstb = not _is_zero_literal(prior_sstb)
    lined_prior_sstb = _line_nonneg(prior_sstb, mode) if use_prior_sstb else IntVal(0)

    scaled_rows = []
    for t in trades:
        raw_qbi = _line_signed(t["qbi"], mode)
        raw_w = _line_nonneg(t["wages"], mode)
        raw_u = _line_nonneg(t["ubia"], mode)
        sstb = t["sstb"]

        def _scale(val, s=sstb):
            return If(Or(Not(s), excess <= 0), val, If(excess >= phase, 0, _signed_round_div(val * (phase - excess), phase, mode)))

        scaled_rows.append({
            "qbi": _scale(raw_qbi),
            "wages": _scale(raw_w),
            "ubia": _scale(raw_u),
            "sstb": sstb,
            "matPart": t["matPart"],
        })

    groups: dict[tuple[str, int], list[int]] = {}
    for idx in range(len(scaled_rows)):
        gk = group_keys[idx] if group_keys is not None else 0
        key = ("group", gk) if gk > 0 else ("single", idx)
        groups.setdefault(key, []).append(idx)

    units = []
    for (kind, gk), members in groups.items():
        units.append({
            "kind": kind,
            "gk": gk,
            "members": members,
            "isSstb": scaled_rows[members[0]]["sstb"] if len(members) == 1 else BoolVal(False),
            "qbi": sum(scaled_rows[i]["qbi"] for i in members),
            "wages": sum(scaled_rows[i]["wages"] for i in members),
            "ubia": sum(scaled_rows[i]["ubia"] for i in members),
            "memberNeg": sum(_max0(-scaled_rows[i]["qbi"]) for i in members),
        })

    u_ranks = unit_tie_ranks if unit_tie_ranks is not None else (tie_ranks if len(units) == len(scaled_rows) else None)
    pos_weights = [_max0(u["qbi"]) for u in units]
    total_pos = sum(pos_weights)
    total_neg = sum(_max0(-u["qbi"]) for u in units)
    prior_total = _max0(lined_prior)

    if use_prior_sstb:
        prior_sstb_eff = _min2(prior_total, _max0(lined_prior_sstb)) if cap_prior_sstb_by_total else _max0(lined_prior_sstb)
        prior_non_sstb = (prior_total - prior_sstb_eff) if strand_prior_sstb else prior_total
        sstb_weights = [If(u["isSstb"], _max0(u["qbi"]), IntVal(0)) for u in units]
        pos_sstb = sum(sstb_weights)
        sstb_applied_total = _min2(prior_sstb_eff, pos_sstb) if strand_prior_sstb else IntVal(0)
        stranded_sstb = (prior_sstb_eff - sstb_applied_total) if strand_prior_sstb else IntVal(0)
        sstb_applied, sstb_alloc_c = _alloc_hamilton_z3(sstb_applied_total, sstb_weights, mode, sstb_alloc_ratio_vars, u_ranks)
        adjusted_weights = [pos_weights[i] - sstb_applied[i] for i in range(len(units))]
    else:
        prior_sstb_eff = IntVal(0)
        prior_non_sstb = prior_total
        sstb_applied_total = IntVal(0)
        stranded_sstb = IntVal(0)
        sstb_applied = [IntVal(0)] * len(units)
        sstb_alloc_c = BoolVal(True)
        adjusted_weights = pos_weights

    loss_pool = total_neg + prior_non_sstb
    adjusted_pos = sum(adjusted_weights)
    net_nonpos = And(loss_pool > 0, adjusted_pos <= loss_pool)
    carry_out = If(net_nonpos, loss_pool - adjusted_pos, IntVal(0)) + (stranded_sstb if include_stranded_in_total_cf else IntVal(0))
    pooled_loss_wages = sum(If(r["qbi"] < 0, r["wages"], IntVal(0)) for r in scaled_rows) if pool_loss_wages else IntVal(0)

    if independent_loss_rounding:
        ratio_constraints = []
        pool_shares = []
        den = If(adjusted_pos > 0, adjusted_pos, IntVal(1))
        for idx in range(len(units)):
            rv = alloc_ratio_vars[idx] if alloc_ratio_vars is not None else None
            raw_alloc, c = _round_div_rel(loss_pool * adjusted_weights[idx], den, mode, rv)
            ratio_constraints.append(c)
            pool_shares.append(If(And(Not(net_nonpos), adjusted_weights[idx] > 0, loss_pool > 0), _min2(adjusted_weights[idx], raw_alloc), IntVal(0)))
        pool_alloc_c = And(*ratio_constraints) if ratio_constraints else BoolVal(True)
    else:
        pool_shares, pool_alloc_c = _alloc_hamilton_z3(loss_pool, adjusted_weights, mode, alloc_ratio_vars, u_ranks)

    pool_allocated = [
        IntVal(0) if skip_loss_netting else If(net_nonpos, adjusted_weights[idx], If(loss_pool > 0, pool_shares[idx], IntVal(0)))
        for idx in range(len(units))
    ]
    unit_alloc_losses = [
        IntVal(0) if skip_loss_netting else (sstb_applied[idx] + pool_allocated[idx])
        for idx in range(len(units))
    ]
    unit_net_qbis = [
        If(Or(net_nonpos, adjusted_weights[idx] <= 0), IntVal(0), adjusted_weights[idx] - pool_allocated[idx])
        for idx in range(len(units))
    ]

    alloc_losses: list = [IntVal(0)] * len(scaled_rows)
    net_qbis: list = [IntVal(0)] * len(scaled_rows)
    components: list = [IntVal(0)] * len(scaled_rows)
    group_constraints = []
    for u_idx, unit in enumerate(units):
        members = unit["members"]
        g_net_qbi = unit_net_qbis[u_idx]
        if unit["kind"] == "single" or len(members) == 1:
            idx = members[0]
            alloc_losses[idx] = unit_alloc_losses[u_idx]
            net_qbis[idx] = g_net_qbi
            eff_w = unit["wages"] + (pooled_loss_wages if idx == 0 else IntVal(0))
            components[idx] = trade_component_z3(g_net_qbi, eff_w, unit["ubia"], excess, phase, mode)
        else:
            m_pos = [_max0(scaled_rows[i]["qbi"]) for i in members]
            m_ranks = [tie_ranks[i] for i in members] if tie_ranks is not None else None
            g_total_loss = unit["memberNeg"] + unit_alloc_losses[u_idx]
            loss_shares, lc = _alloc_hamilton_z3(g_total_loss, m_pos, mode, None, m_ranks)
            group_constraints.append(lc)
            for pos, idx in enumerate(members):
                alloc_losses[idx] = If(g_net_qbi <= 0, m_pos[pos], loss_shares[pos])
                net_qbis[idx] = If(g_net_qbi <= 0, IntVal(0), m_pos[pos] - loss_shares[pos])
            g_comp = If(g_net_qbi > 0, trade_component_z3(g_net_qbi, unit["wages"], unit["ubia"], excess, phase, mode), IntVal(0))
            m_weights = [net_qbis[i] for i in members]
            rvs = group_alloc_ratio_vars.get(unit["gk"]) if group_alloc_ratio_vars is not None else None
            if independent_group_comp_rounding:
                g_den = If(g_net_qbi > 0, g_net_qbi, IntVal(1))
                for pos, idx in enumerate(members):
                    rv = rvs[pos] if rvs is not None else None
                    raw_s, c = _round_div_rel(g_comp * m_weights[pos], g_den, mode, rv)
                    group_constraints.append(c)
                    components[idx] = If(g_comp > 0, raw_s, IntVal(0))
            else:
                shares, gc = _alloc_hamilton_z3(g_comp, m_weights, mode, rvs, m_ranks)
                group_constraints.append(gc)
                for pos, idx in enumerate(members):
                    components[idx] = If(g_comp > 0, shares[pos], IntVal(0))

    out_trades = [
        {
            "scaledQbiCents": scaled_rows[idx]["qbi"],
            "allocatedLossCents": alloc_losses[idx],
            "netQbiCents": net_qbis[idx],
            "componentCents": components[idx],
            "matPart": scaled_rows[idx]["matPart"],
            "scaledW2WagesCents": scaled_rows[idx]["wages"], "scaledUbiaCents": scaled_rows[idx]["ubia"], "isSstb": scaled_rows[idx]["sstb"],
        }
        for idx in range(len(scaled_rows))
    ]
    business = sum(t["componentCents"] for t in out_trades)
    reit_comp = _round_nonneg(reit, 5, mode)
    total_comp = business + reit_comp
    income_lim = _round_nonneg(_max0(taxable - gain), 5, mode)
    active_net = sum(t["netQbiCents"] if ignore_material_part else If(t["matPart"], t["netQbiCents"], IntVal(0)) for t in out_trades)
    min_ded = If(And(BoolVal(year_has_min_qbi), active_net >= 100_000), IntVal(40_000), IntVal(0))
    std_ded = _min2(total_comp, income_lim)
    deduction = If(min_ded > std_ded, min_ded, std_ded)
    all_constraints = And(sstb_alloc_c, pool_alloc_c, *group_constraints) if group_constraints else And(sstb_alloc_c, pool_alloc_c)
    return {
        "ratioConstraints": all_constraints,
        "totalPos": total_pos,
        "totalLoss": loss_pool,
        "currentNeg": total_neg,
        "priorTotal": prior_total,
        "priorSstbEff": prior_sstb_eff,
        "sstbAppliedTotal": sstb_applied_total,
        "sstbApplied": sstb_applied,
        "strandedSstb": stranded_sstb,
        "adjustedPos": adjusted_pos,
        "business": business,
        "incomeLimit": income_lim,
        "activeNet": active_net,
        "qbiDeductionCents": deduction,
        "qbiLossCarryforwardOutCents": carry_out,
        "qbiSstbLossCarryforwardOutCents": stranded_sstb,
        "trades": out_trades,
    }


def qbi_multi_trade_expected(case: dict) -> dict:
    raw_trades = case["trades"]
    z_trades = [
        {
            "qbi": IntVal(t["qbiCents"]),
            "wages": IntVal(t["w2WagesCents"]),
            "ubia": IntVal(t["ubiaCents"]),
            "sstb": BoolVal(t["isSstb"]),
            "matPart": BoolVal(t["materialParticipation"]),
        }
        for t in raw_trades
    ]
    aggregations = case.get("aggregations") or []
    index_by_id = {t["id"]: idx for idx, t in enumerate(raw_trades) if t.get("id") is not None}
    label_ids: dict[str, int] = {}
    agg_labels: dict[int, str] = {}
    agg_specs = []
    for agg_idx, agg in enumerate(aggregations):
        label = agg.get("id") or agg.get("name") or f"aggregation-{agg_idx + 1}"
        if label not in label_ids:
            label_ids[label] = len(label_ids) + 1
        agg_labels[agg_idx + 1] = label
        missing = any(tid not in index_by_id for tid in agg["tradeIds"])
        member_indices = {index_by_id[tid] for tid in agg["tradeIds"] if tid in index_by_id}
        agg_specs.append({
            "members": [BoolVal(i in member_indices) for i in range(len(raw_trades))],
            "missing": BoolVal(missing),
            "label": IntVal(label_ids[label]),
        })
    assign = aggregation_assignment_z3([t["sstb"] for t in z_trades], agg_specs)
    concrete_keys = [simplify(k).as_long() for k in assign["groupKeys"]]
    warning_codes: list[str] = []
    for w in assign["warnings"]:
        if is_true(simplify(w["ignored"])):
            warning_codes.append("QBI_AGGREGATION_IGNORED")
        if is_true(simplify(w["sstbRejected"])):
            warning_codes.append("QBI_AGGREGATION_SSTB_REJECTED")
        if is_true(simplify(w["duplicateTrade"])):
            warning_codes.append("QBI_AGGREGATION_DUPLICATE_TRADE")
        if is_true(simplify(w["duplicateId"])):
            warning_codes.append("QBI_AGGREGATION_DUPLICATE_ID")

    tie_keys = [
        (
            f'{t.get("id") or ""}\x00{t.get("name") or ""}\x00{t["qbiCents"]}\x00{t["w2WagesCents"]}\x00{t["ubiaCents"]}\x00{1 if t["isSstb"] else 0}\x00{1 if t["materialParticipation"] else 0}',
            idx,
        )
        for idx, t in enumerate(raw_trades)
    ]
    tie_ranks = [0] * len(raw_trades)
    for rank, idx in enumerate(sorted(range(len(raw_trades)), key=lambda i: tie_keys[i])):
        tie_ranks[idx] = rank
    u_groups: dict[tuple[str, int], list[int]] = {}
    for idx, gk in enumerate(concrete_keys if aggregations else [0] * len(raw_trades)):
        u_groups.setdefault(("group", gk) if gk > 0 else ("single", idx), []).append(idx)
    u_keys = [("\x01".join(sorted(tie_keys[i][0] for i in ms)), ui) for ui, ms in enumerate(u_groups.values())]
    unit_tie_ranks = [0] * len(u_keys)
    for rank, ui in enumerate(sorted(range(len(u_keys)), key=lambda i: u_keys[i])):
        unit_tie_ranks[ui] = rank

    res = qbi_multi_trade_model(
        z_trades,
        IntVal(case["prior"]),
        IntVal(case["taxable"]),
        IntVal(case["gain"]),
        IntVal(case["reit"]),
        IntVal(case["threshold"]),
        IntVal(case["phase"]),
        case["mode"],
        prior_sstb=IntVal(case.get("priorSstb", 0)),
        year_has_min_qbi=case["year"] >= 2026,
        group_keys=concrete_keys if aggregations else None,
        tie_ranks=tie_ranks,
        unit_tie_ranks=unit_tie_ranks,
    )
    trade_results = []
    for idx, tr in enumerate(res["trades"]):
        row = concrete_values({
            "scaledQbiCents": tr["scaledQbiCents"],
            "allocatedLossCents": tr["allocatedLossCents"],
            "netQbiCents": tr["netQbiCents"],
            "componentCents": tr["componentCents"],
            "materialParticipation": tr["matPart"],
            **{key: tr[key] for key in ("scaledW2WagesCents", "scaledUbiaCents", "isSstb")},
        })
        if raw_trades[idx].get("id") is not None:
            row["id"] = raw_trades[idx]["id"]
        if raw_trades[idx].get("name") is not None:
            row["name"] = raw_trades[idx]["name"]
        if concrete_keys[idx] > 0:
            row["aggregationId"] = agg_labels[concrete_keys[idx]]
        trade_results.append(row)
    out = {
        **concrete_values({
            "qbiDeductionCents": res["qbiDeductionCents"],
            "qbiLossCarryforwardOutCents": res["qbiLossCarryforwardOutCents"],
            "qbiSstbLossCarryforwardOutCents": res["qbiSstbLossCarryforwardOutCents"],
        }),
        "tradeResults": trade_results,
    }
    if warning_codes:
        out["warningCodes"] = warning_codes
    return out
