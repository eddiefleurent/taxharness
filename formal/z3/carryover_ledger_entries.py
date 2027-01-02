"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/carryover-ledger-entries.ts."""

from __future__ import annotations

import copy
import json
from pathlib import Path

from z3 import And, If, Implies, Int, Not

from carryover_ledger_entries_cases import carryover_ledger_entries_sync_cases
from common import CheckError, _max0, expect_counterexample, prove
from graduated_replay import replay_bun_cases

MAX_LEDGER_ENTRIES = 12_000
CHARITY_WARN = (
    "Imported charitable contribution carryover total differs from existing detailed ledger rows. "
    "Existing dated and categorized rows were kept for review."
)
PASSIVE_WARN = (
    "Imported passive activity loss carryover total differs from existing detailed ledger rows. "
    "Existing activity-level rows were kept for review."
)
KEY_WARN = (
    "Conflicting carryover ledger entries were kept from the existing return. "
    "Verify which prior-year carryover ledger is correct."
)
SCALAR_WARN = (
    "Conflicting carryover ledger entries did not match the retained carryforward balance and were not added. "
    "Verify carryover balances before filing."
)
LIMIT_WARN = (
    "Carryover ledger reached the maximum entry limit; some incoming rows were not added. "
    "Verify carryover balances before filing."
)

SCALAR_FIELDS = (
    ("shortTerm", lambda d: d.get("priorShortTermLossCarryforwardCents")),
    ("longTerm", lambda d: d.get("priorLongTermLossCarryforwardCents")),
    ("qbi", lambda d: d.get("priorQbiLossCarryforwardCents")),
    ("sstb", lambda d: d.get("priorQbiSstbLossCarryforwardCents")),
    ("amt", lambda d: d.get("priorYearAmtCreditCents")),
    ("ira", lambda d: (d.get("form8606") or {}).get("priorBasisCents")),
    ("spouseIra", lambda d: (d.get("spouseForm8606") or {}).get("priorBasisCents")),
    ("passive", lambda d: d.get("priorYearNonActivePassiveLossCents")),
)
SINGLE_SCALAR_KINDS = frozenset(("shortTerm", "longTerm", "qbi", "sstb", "amt", "ira", "spouseIra"))
CHARITY_KINDS = frozenset(("charityCash", "charityNonCash", "charityConservation"))
FTC_KINDS = frozenset(("ftcPassive", "ftcGeneral", "ftcForeignBranch"))


def _bounded_replace_model(kept_len, repl_len, mutant: str | None = None):
    avail = (MAX_LEDGER_ENTRIES - kept_len) if mutant == "drop_cap_floor" else _max0(MAX_LEDGER_ENTRIES - kept_len)
    inserted = If(repl_len < avail, repl_len, avail)
    overflow = repl_len - inserted
    final_len = kept_len + inserted
    law = And(
        avail >= 0,
        inserted >= 0,
        overflow >= 0,
        Implies(kept_len <= MAX_LEDGER_ENTRIES, final_len <= MAX_LEDGER_ENTRIES),
        Implies(kept_len > MAX_LEDGER_ENTRIES, inserted == 0),
        inserted + overflow == repl_len,
    )
    return dict(available=avail, inserted=inserted, overflow=overflow, finalLen=final_len), law


def prove_carryover_ledger_entries() -> None:
    kl, rl = Int("le_kl"), Int("le_rl")
    pre = [kl >= 0, kl <= MAX_LEDGER_ENTRIES + 50, rl >= 0, rl <= 500]
    _, law = _bounded_replace_model(kl, rl)
    prove("Carryover ledger bounded replacement cap", [*pre, Not(law)])
    _, mlaw = _bounded_replace_model(kl, rl, "drop_cap_floor")
    expect_counterexample("Carryover ledger replacement drop_cap_floor", [*pre, Not(mlaw)])


def _is_detailed(row: dict) -> bool:
    return row.get("originYear") is not None or row.get("source") is not None


def _identity(row: dict) -> str:
    w = row.get("wash") if row["kind"] == "wash" else None
    return json.dumps([
        row["kind"],
        row.get("originYear"),
        row.get("source"),
        row.get("lossCategory"),
        w.get("acquisitionId") if w else None,
        w.get("lossLotId") if w else None,
    ], separators=(",", ":"))


def _row_eq(a: dict, b: dict) -> bool:
    return a == b


def _push_unique(lst: list[str], msg: str) -> None:
    if msg not in lst:
        lst.append(msg)


def _replace_pred(merged: list[dict], pred, replacement: list[dict]) -> tuple[list[dict], int]:
    kept: list[dict] = []
    insert_at = -1
    for r in merged:
        if pred(r):
            if insert_at < 0:
                insert_at = len(kept)
        else:
            kept.append(r)
    if insert_at < 0:
        insert_at = len(kept)
    avail = 0 if len(kept) >= MAX_LEDGER_ENTRIES else MAX_LEDGER_ENTRIES - len(kept)
    ins = [copy.deepcopy(r) for r in replacement[:avail]]
    kept[insert_at:insert_at] = ins
    return kept, len(replacement) - len(ins)


def _append_bounded(merged: list[dict], rows: list[dict]) -> int:
    ov = 0
    for r in rows:
        if len(merged) < MAX_LEDGER_ENTRIES:
            merged.append(copy.deepcopy(r))
        else:
            ov += 1
    return ov


def _merge_keyed_subset(ex_rows: list[dict], in_rows: list[dict]) -> tuple[list[dict], int]:
    keys = [_identity(r) for r in ex_rows]
    claimed: set[int] = set()
    added: list[dict] = []
    conflicts = 0
    for r in in_rows:
        k = _identity(r)
        idx = next((i for i, ek in enumerate(keys) if i not in claimed and ek == k), -1)
        if idx >= 0:
            claimed.add(idx)
            if not _row_eq(ex_rows[idx], r):
                conflicts += 1
        else:
            added.append(r)
    return added, conflicts


def _reconcile_agg(merged, incoming, pred, cross_kind, policy, warn_msg, warnings):
    ex_rows = [r for r in merged if pred(r)]
    in_rows = [r for r in incoming if pred(r)]
    if not ex_rows or not in_rows:
        return False, merged, 0, 0
    ex_det = any(_is_detailed(r) for r in ex_rows)
    in_det = any(_is_detailed(r) for r in in_rows)
    ex_tot = sum(r["amountCents"] for r in ex_rows)
    in_tot = sum(r["amountCents"] for r in in_rows)
    if (ex_det and not in_det) or (
        cross_kind and not ex_det and not in_det and any(r["kind"] != "charityCash" for r in ex_rows) and all(r["kind"] == "charityCash" for r in in_rows)
    ):
        if ex_tot != in_tot:
            _push_unique(warnings, warn_msg)
            return True, merged, (1 if policy == "keep_existing" else 0), 0
        return True, merged, 0, 0
    if not ex_det and in_det:
        if policy == "overwrite_incoming" or ex_tot == in_tot:
            nxt, ov = _replace_pred(merged, pred, in_rows)
            return True, nxt, ov, ov
        _push_unique(warnings, warn_msg)
        return True, merged, 1, 0
    return False, merged, 0, 0


def _expand(rows, repeat):
    out = [copy.deepcopy(r) for r in (rows or [])]
    if repeat:
        for i in range(repeat["count"]):
            item = copy.deepcopy(repeat["template"])
            item["source"] = f"{repeat['prefix']}{i}"
            out.append(item)
    return out


def carryover_ledger_entries_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "pushUnique":
        lst = list(case["list"])
        _push_unique(lst, case["message"])
        return dict(list=lst)
    if kind == "reconcileScalars":
        ledger = case["ledger"]
        retained = case["retained"]
        conflicting: list[str] = []
        for skind, reader in SCALAR_FIELDS:
            amt = reader(retained)
            if amt is None or amt <= 0:
                continue
            rows = [r for r in ledger["entries"] if r["kind"] == skind]
            if not rows:
                continue
            if sum(r["amountCents"] for r in rows) != amt:
                conflicting.append(skind)
        if not conflicting:
            return dict(ledger=ledger, conflictingKinds=[])
        cset = set(conflicting)
        return dict(
            ledger={**ledger, "entries": [r for r in ledger["entries"] if r["kind"] not in cset]},
            conflictingKinds=conflicting,
        )
    if kind == "merge":
        existing = _expand(case.get("existing"), case.get("existingRepeat"))
        incoming = _expand(case.get("incoming"), case.get("incomingRepeat"))
        opts = case["options"]
        cleared = set(opts.get("clearedKinds") or [])
        merged = [copy.deepcopy(r) for r in existing if r["kind"] not in cleared]
        filt_in = [r for r in incoming if r["kind"] not in cleared] if cleared else incoming
        cleared_from_in = len(filt_in) != len(incoming)
        warnings: list[str] = []
        handled: set[str] = set()
        key_c = scalar_c = agg_c = ov_c = 0
        policy = opts["policy"]

        if opts.get("reconcileAggregates"):
            h, merged, c, o = _reconcile_agg(merged, filt_in, lambda r: r["kind"] in CHARITY_KINDS, True, policy, CHARITY_WARN, warnings)
            if h:
                agg_c += c
                ov_c += o
                handled.update(CHARITY_KINDS)
            h, merged, c, o = _reconcile_agg(merged, filt_in, lambda r: r["kind"] == "passive", False, policy, PASSIVE_WARN, warnings)
            if h:
                agg_c += c
                ov_c += o
                handled.add("passive")

        retained_s = opts.get("retainedScalars")
        for skind, reader in SCALAR_FIELDS:
            if skind in handled:
                continue
            in_rows = [r for r in filt_in if r["kind"] == skind]
            if not in_rows:
                continue
            ex_rows = [r for r in merged if r["kind"] == skind]
            ret_amt = reader(retained_s) if retained_s else None
            has_ret = ret_amt is not None and ret_amt > 0
            is_single = skind in SINGLE_SCALAR_KINDS
            if policy == "overwrite_incoming" and is_single:
                merged, o = _replace_pred(merged, lambda r, k=skind: r["kind"] == k, in_rows)
                ov_c += o
                handled.add(skind)
                continue
            if policy == "keep_existing" and has_ret:
                ex_tot = sum(r["amountCents"] for r in ex_rows)
                in_tot = sum(r["amountCents"] for r in in_rows)
                if not ex_rows:
                    if in_tot == ret_amt:
                        ov_c += _append_bounded(merged, in_rows)
                    else:
                        scalar_c += 1
                else:
                    added, kc = _merge_keyed_subset(ex_rows, in_rows)
                    if not added:
                        key_c += kc
                    else:
                        comb = ex_tot + sum(r["amountCents"] for r in added)
                        if kc == 0 and comb == ret_amt:
                            ov_c += _append_bounded(merged, added)
                        elif in_tot != ret_amt or ex_tot != ret_amt or kc > 0:
                            scalar_c += 1
                handled.add(skind)
                continue
            if policy == "keep_existing" and not has_ret and is_single and ex_rows:
                if any(_is_detailed(r) for r in ex_rows) != any(_is_detailed(r) for r in in_rows):
                    if sum(r["amountCents"] for r in ex_rows) != sum(r["amountCents"] for r in in_rows):
                        key_c += 1
                    handled.add(skind)

        # Dated FTC rows
        ftc_buckets: dict[str, list[dict]] = {}
        for r in filt_in:
            if r["kind"] in FTC_KINDS and r.get("originYear") is not None:
                ftc_buckets.setdefault(f"{r['kind']}:{r['originYear']}", []).append(r)
        for in_g in ftc_buckets.values():
            s = in_g[0]
            sk, sy = s["kind"], s["originYear"]

            def pred(r, k=sk, y=sy):
                return r["kind"] == k and r.get("originYear") == y

            ex_g = [r for r in merged if pred(r)]
            if not ex_g:
                ov_c += _append_bounded(merged, in_g)
            elif policy == "overwrite_incoming":
                merged, o = _replace_pred(merged, pred, in_g)
                ov_c += o
            elif sum(r["amountCents"] for r in ex_g) != sum(r["amountCents"] for r in in_g):
                key_c += 1

        init_len = len(merged)
        ex_keys = [_identity(r) for r in merged]
        claimed: set[int] = set()
        for r in filt_in:
            if r["kind"] in handled:
                continue
            if r["kind"] in FTC_KINDS and r.get("originYear") is not None:
                continue
            k = _identity(r)
            idx = next((i for i in range(init_len) if i not in claimed and ex_keys[i] == k), -1)
            if idx >= 0:
                claimed.add(idx)
                if policy == "overwrite_incoming":
                    if not _row_eq(merged[idx], r):
                        merged[idx] = copy.deepcopy(r)
                elif not _row_eq(merged[idx], r):
                    key_c += 1
                continue
            if len(merged) < MAX_LEDGER_ENTRIES:
                merged.append(copy.deepcopy(r))
            else:
                ov_c += 1

        if key_c > 0:
            _push_unique(warnings, KEY_WARN)
        if scalar_c > 0:
            _push_unique(warnings, SCALAR_WARN)
        if ov_c > 0:
            _push_unique(warnings, LIMIT_WARN)
        res = dict(
            entries=merged,
            warnings=warnings,
            changed=existing != merged,
            conflicts=key_c + scalar_c + agg_c + ov_c,
            clearedFromIncoming=cleared_from_in,
            overflowed=ov_c > 0,
        )
        if case.get("summarizeLarge"):
            return dict(
                entryCount=len(merged),
                headEntries=merged[:3],
                tailEntries=merged[-3:],
                warnings=warnings,
                changed=res["changed"],
                conflicts=res["conflicts"],
                clearedFromIncoming=cleared_from_in,
                overflowed=res["overflowed"],
            )
        return res
    raise CheckError(3, f"unknown carryover_ledger_entries case kind {kind}")


def replay_carryover_ledger_entries() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_carryover_ledger_entries.js"),
        carryover_ledger_entries_sync_cases(),
        carryover_ledger_entries_sync_expected,
        "carryover-ledger-entries",
    )
