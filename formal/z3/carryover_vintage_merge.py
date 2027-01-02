"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/carryover-vintage-merge.ts."""

from __future__ import annotations

from pathlib import Path

from z3 import And, If, Implies, Int, IntVal, Not

from carryover_vintage_merge_cases import carryover_vintage_merge_sync_cases
from common import CheckError, _max0, expect_counterexample, prove
from graduated_replay import replay_bun_cases

MAX_FTC_VINTAGES = 32
FTC_VINTAGE_EXPIRY_YEARS = 10

CONFLICT_WARN = (
    "Conflicting foreign tax credit carryover vintages were kept from the existing return. "
    "Verify Form 1116 carryover amounts before filing."
)
SCALAR_WARN = (
    "Incoming foreign tax credit carryover vintages were skipped for a basket that already has a scalar carryforward balance. "
    "Verify Form 1116 carryovers before filing."
)
LIMIT_WARN = (
    "Foreign tax credit carryover vintage list reached the 32-entry limit; some incoming vintages were not added. "
    "Consolidate or remove expired vintages and verify Form 1116 carryovers before filing."
)


def _vintage_expiry_and_cap_model(tax_year, v_year, ex_count, active_new, mutant: str | None = None):
    expired = (tax_year - v_year >= FTC_VINTAGE_EXPIRY_YEARS) if mutant == "ten_year_expired" else (tax_year - v_year > FTC_VINTAGE_EXPIRY_YEARS)
    overflow = _max0(ex_count + active_new - MAX_FTC_VINTAGES)
    final_count = If(ex_count + active_new <= MAX_FTC_VINTAGES, ex_count + active_new, IntVal(MAX_FTC_VINTAGES))
    law = And(
        Implies(tax_year - v_year == 10, Not(expired)),
        Implies(tax_year - v_year == 11, expired),
        final_count <= MAX_FTC_VINTAGES,
        Implies(ex_count + active_new > MAX_FTC_VINTAGES, overflow == ex_count + active_new - MAX_FTC_VINTAGES),
    )
    return dict(expired=expired, overflow=overflow, finalCount=final_count), law


def prove_carryover_vintage_merge() -> None:
    ty, vy, ec, an = Int("vm_ty"), Int("vm_vy"), Int("vm_ec"), Int("vm_an")
    pre = [ty >= 2020, ty <= 2035, vy >= 2000, vy <= 2035, ec >= 0, ec <= 40, an >= 0, an <= 40]
    _, law = _vintage_expiry_and_cap_model(ty, vy, ec, an)
    prove("FTC vintage 10-year expiry and 32-entry cap", [*pre, Not(law)])
    _, mlaw = _vintage_expiry_and_cap_model(ty, vy, ec, an, "ten_year_expired")
    expect_counterexample("FTC vintage expiry ten_year_expired", [*pre, Not(mlaw)])



def _basket_scalar(scalars: dict | None, basket: str) -> int:
    if not scalars:
        return 0
    if basket == "passive":
        return scalars.get("priorForeignTaxCreditCarryforwardCents") or 0
    if basket == "general":
        return scalars.get("priorForeignGeneralTaxCreditCarryforwardCents") or 0
    return scalars.get("priorForeignBranchTaxCreditCarryforwardCents") or 0


def _group_v(rows: list[dict]) -> dict[str, dict]:
    groups: dict[str, dict] = {}
    for v in rows:
        key = f"{v['basket']}:{v['taxYear']}"
        if key in groups:
            groups[key]["rows"].append(dict(v))
        else:
            groups[key] = dict(key=key, basket=v["basket"], taxYear=v["taxYear"], rows=[dict(v)])
    return groups


def _consolidate_g(g: dict) -> dict:
    if len(g["rows"]) <= 1:
        return g
    return {**g, "rows": [dict(basket=g["basket"], taxYear=g["taxYear"], amountCents=sum(r["amountCents"] for r in g["rows"]))]}


def _is_expired(g: dict, ty: int | None) -> bool:
    return ty is not None and ty - g["taxYear"] > FTC_VINTAGE_EXPIRY_YEARS


def carryover_vintage_merge_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "isFtcKind":
        return dict(result=case["carryKind"] in ("ftcPassive", "ftcGeneral", "ftcForeignBranch"))
    if kind == "mergeDated":
        cap = case.get("cap", 100)
        nxt = [dict(r) for r in case["merged"]]
        key_conflicts = 0
        overflow = 0
        buckets: dict[str, list[dict]] = {}
        for r in case["incoming"]:
            if r["kind"] not in ("ftcPassive", "ftcGeneral", "ftcForeignBranch") or r.get("originYear") is None:
                continue
            key = f"{r['kind']}:{r['originYear']}"
            buckets.setdefault(key, []).append(r)
        for in_rows in buckets.values():
            sample = in_rows[0]
            ex_rows = [r for r in nxt if r["kind"] == sample["kind"] and r.get("originYear") == sample["originYear"]]
            if not ex_rows:
                for r in in_rows:
                    if len(nxt) < cap:
                        nxt.append(dict(r))
                    else:
                        overflow += 1
            elif case["policy"] == "overwrite_incoming":
                kept = [r for r in nxt if not (r["kind"] == sample["kind"] and r.get("originYear") == sample["originYear"])]
                avail = max(0, cap - len(kept))
                ins = [dict(r) for r in in_rows[:avail]]
                nxt = kept + ins
                overflow += len(in_rows) - len(ins)
            elif sum(r["amountCents"] for r in ex_rows) != sum(r["amountCents"] for r in in_rows):
                key_conflicts += 1
        return dict(next=nxt, keyConflicts=key_conflicts, overflow=overflow)
    if kind == "mergeVintages":
        existing = case["existing"]
        incoming = case["incoming"]
        opts = case["options"]
        if not incoming:
            return dict(vintages=[dict(v) for v in existing] if existing is not None else None, changed=False, warnings=[], conflicts=0)
        base = existing or []
        blocked: set[str] = set()
        eligible: list[dict] = []
        for v in incoming:
            if opts["policy"] == "keep_existing" and _basket_scalar(opts.get("existingScalars"), v["basket"]) > 0:
                blocked.add(v["basket"])
                continue
            eligible.append(v)
        ex_map = _group_v(base)
        in_map = _group_v(eligible)
        new_groups: list[dict] = []
        same_conflicts = 0
        for key, ig in in_map.items():
            eg = ex_map.get(key)
            if not eg:
                new_groups.append(ig)
            elif opts["policy"] == "overwrite_incoming":
                eg["rows"] = [dict(v) for v in ig["rows"]]
            else:
                if sum(r["amountCents"] for r in eg["rows"]) != sum(r["amountCents"] for r in ig["rows"]):
                    same_conflicts += 1
        kept_ex = list(ex_map.values())
        pending_new = new_groups
        overflow = 0
        if sum(len(g["rows"]) for g in kept_ex) + sum(len(g["rows"]) for g in pending_new) <= MAX_FTC_VINTAGES:
            final_rows: list[dict] = []
            emitted: set[str] = set()
            for r in base:
                key = f"{r['basket']}:{r['taxYear']}"
                ig = in_map.get(key)
                if ig and opts["policy"] == "overwrite_incoming":
                    if key not in emitted:
                        emitted.add(key)
                        final_rows.extend(dict(v) for v in ig["rows"])
                else:
                    final_rows.append(dict(r))
            for r in eligible:
                if f"{r['basket']}:{r['taxYear']}" not in ex_map:
                    final_rows.append(dict(r))
        else:
            kept_ex = [_consolidate_g(g) for g in kept_ex]
            pending_new = [_consolidate_g(g) for g in pending_new]
            ty = opts.get("taxYear")
            if ty is not None:
                active_new = [g for g in pending_new if not _is_expired(g, ty)]
                expired_new = [g for g in pending_new if _is_expired(g, ty)]
                ov_active = sum(len(g["rows"]) for g in kept_ex) + sum(len(g["rows"]) for g in active_new) - MAX_FTC_VINTAGES
                if ov_active > 0 and active_new:
                    exp_items = sorted([(g["taxYear"], idx, g) for idx, g in enumerate(kept_ex) if _is_expired(g, ty)])
                    dropped: set[int] = set()
                    freed = 0
                    for _, idx, g in exp_items:
                        if freed >= ov_active:
                            break
                        dropped.add(idx)
                        freed += len(g["rows"])
                    kept_ex = [g for idx, g in enumerate(kept_ex) if idx not in dropped]
                pending_new = active_new + expired_new
            final_rows = []
            for g in kept_ex:
                for r in g["rows"]:
                    if len(final_rows) < MAX_FTC_VINTAGES:
                        final_rows.append(r)
            for g in pending_new:
                if len(final_rows) + len(g["rows"]) <= MAX_FTC_VINTAGES:
                    final_rows.extend(g["rows"])
                else:
                    overflow += len(g["rows"])
        warnings: list[str] = []
        if same_conflicts > 0:
            warnings.append(CONFLICT_WARN)
        if blocked:
            warnings.append(SCALAR_WARN)
        if overflow > 0:
            warnings.append(LIMIT_WARN)
        return dict(
            vintages=final_rows if final_rows else None,
            changed=base != final_rows,
            warnings=warnings,
            conflicts=same_conflicts + len(blocked) + overflow,
        )
    raise CheckError(3, f"unknown carryover_vintage_merge case kind {kind}")


def replay_carryover_vintage_merge() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_carryover_vintage_merge.js"),
        carryover_vintage_merge_sync_cases(),
        carryover_vintage_merge_sync_expected,
        "carryover-vintage-merge",
    )
