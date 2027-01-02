"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/carryover-ledger.ts."""

from __future__ import annotations

from pathlib import Path

from z3 import And, If, Implies, Int, Not

from carryover_ledger_cases import ALL_CARRY_KINDS, carryover_ledger_sync_cases
from common import CheckError, expect_counterexample, prove
from graduated_replay import replay_bun_cases


def _expiry_rules_model(next_year, origin_year, mutant: str | None = None):
    ftc_exp = (next_year - origin_year >= 10) if mutant == "ftc_10_expired" else (next_year - origin_year > 10)
    ord_exp = (next_year - origin_year >= 5) if mutant == "charity_5_expired" else (next_year - origin_year > 5)
    con_exp = (next_year - origin_year >= 15) if mutant == "cons_15_expired" else (next_year - origin_year > 15)
    law = And(
        Implies(next_year - origin_year == 5, Not(ord_exp)),
        Implies(next_year - origin_year == 6, ord_exp),
        Implies(next_year - origin_year == 10, Not(ftc_exp)),
        Implies(next_year - origin_year == 11, ftc_exp),
        Implies(next_year - origin_year == 15, Not(con_exp)),
        Implies(next_year - origin_year == 16, con_exp),
    )
    return dict(ftcExpired=ftc_exp, ordCharityExpired=ord_exp, consCharityExpired=con_exp), law


def _carryback_and_depreciation_model(v_amt, carryback, dep_basis, macrs_basis, rem_basis, mutant: str | None = None):
    cb_applied = If(v_amt < carryback, v_amt, carryback)
    after_cb = (v_amt - carryback) if mutant == "uncapped_carryback" else (v_amt - cb_applied)
    prior_exp = dep_basis - macrs_basis
    prior_dep = dep_basis - rem_basis
    law = And(
        after_cb >= 0,
        after_cb <= v_amt,
        Implies(carryback >= v_amt, after_cb == 0),
        Implies(macrs_basis <= dep_basis, prior_exp >= 0),
        Implies(rem_basis <= dep_basis, prior_dep >= 0),
    )
    return dict(afterCarryback=after_cb, priorExpensing=prior_exp, priorDepreciation=prior_dep), law


def prove_carryover_ledger() -> None:
    ny, oy = Int("cl_ny"), Int("cl_oy")
    pre = [ny >= 2020, ny <= 2035, oy >= 1995, oy <= 2035]
    _, law = _expiry_rules_model(ny, oy)
    prove("Carryover ledger statutory expiry windows (5/10/15 yr)", [*pre, Not(law)])
    for mut in ("ftc_10_expired", "charity_5_expired", "cons_15_expired"):
        _, ml = _expiry_rules_model(ny, oy, mut)
        expect_counterexample(f"Carryover ledger expiry {mut}", [*pre, Not(ml)])

    va, cb, db, mb, rb = Int("cl_va"), Int("cl_cb"), Int("cl_db"), Int("cl_mb"), Int("cl_rb")
    pre2 = [va >= 0, cb >= 0, db >= 0, mb >= 0, rb >= 0]
    _, law2 = _carryback_and_depreciation_model(va, cb, db, mb, rb)
    prove("Carryover ledger FTC carryback cap and depreciation basis", [*pre2, Not(law2)])
    _, ml2 = _carryback_and_depreciation_model(va, cb, db, mb, rb, "uncapped_carryback")
    expect_counterexample("Carryover ledger uncapped_carryback", [*pre2, Not(ml2)])


def _fmt_usd(cents: int) -> str:
    sign = "-" if cents < 0 else ""
    a = abs(cents)
    return f"{sign}${a // 100:,}.{a % 100:02d}"


def _add_warn(warnings: list[str], msg: str) -> None:
    if msg not in warnings:
        warnings.append(msg)


def carryover_ledger_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "totals":
        entries = case["entries"]
        return {k: sum(r["amountCents"] for r in entries if r["kind"] == k) for k in ALL_CARRY_KINDS}
    if kind == "rollForward":
        inp = case["input"]
        res = case["result"]
        f = res["federal"]
        if f["taxYear"] != inp["taxYear"] or inp["filingStatus"] != res["filingStatus"] or res.get("invariants"):
            return dict(error="Check source year, status and calculation invariants before rolling forward.")
        tax_year = inp["taxYear"] + 1
        entries: list[dict] = []
        warnings: list[str] = []
        prior = inp.get("carryoverLedger")
        if not prior or prior.get("provenance") == "user_attested":
            _add_warn(warnings, "Prior history is incomplete. Verify opening balances against filed returns; missing amounts are unknown, not confirmed zero.")
        if res.get("warnings"):
            _add_warn(warnings, "Review source-year calculation warnings before relying on opening balances.")

        def add(ckind: str, amt: int | None, source: str | None = None, origin_year: int | None = None):
            if amt is not None and amt > 0:
                row: dict = dict(kind=ckind, amountCents=amt, provenance="calculated")
                if source is not None:
                    row["source"] = source
                if origin_year is not None:
                    row["originYear"] = origin_year
                entries.append(row)
            return amt

        sd = f["scheduleD"]
        st = add("shortTerm", sd["shortTermCapitalLossCarryforwardCents"])
        lt = add("longTerm", sd["longTermCapitalLossCarryforwardCents"])
        qbi = add("qbi", f["qbiLossCarryforwardOutCents"])
        sstb = add("sstb", f["qbiSstbLossCarryforwardOutCents"])
        amt = add("amt", (f.get("form8801") or {}).get("nextYearCreditAvailableCents", f["amtCreditCarryforwardOutCents"]))
        f2210 = dict(priorYearTaxCents=max(0, f["totalTaxCents"]), priorYearAgiCents=f["agiCents"], priorYearFilingStatus=res["filingStatus"])

        nol = None
        if f.get("nolCarryforward") and f["nolCarryforward"]["carryforwardOutCents"] > 0:
            add("nol", f["nolCarryforward"]["carryforwardOutCents"])
            nol = dict(
                pre2018CarryforwardCents=f["nolCarryforward"]["pre2018CarryforwardOutCents"],
                post2017CarryforwardCents=f["nolCarryforward"]["post2017CarryforwardOutCents"],
            )
        f8606 = dict(priorBasisCents=add("ira", f["form8606"]["remainingBasisCarryforwardCents"])) if f.get("form8606") else None
        sp8606 = dict(priorBasisCents=add("spouseIra", f["spouseForm8606"]["remainingBasisCarryforwardCents"])) if f.get("spouseForm8606") else None

        # transferActivities
        amounts: dict[str, int] = {}
        for i, a in enumerate((f.get("form8582") or {}).get("activities") or []):
            src = f"{a.get('sourceKind') or 'passive_activity'}:{a['sourceIndex'] if a.get('sourceIndex') is not None else i}"
            amounts[src] = a["disallowedCarryforwardOutCents"]
            if a["disallowedCarryforwardOutCents"]:
                entries.append(dict(kind="passive", amountCents=a["disallowedCarryforwardOutCents"], source=src, provenance="calculated"))
        pa_seed = [
            dict(id=a["id"], name=a["name"], activityKind=a["activityKind"], currentIncomeOrLossCents=0, priorSuspendedLossCents=amounts.get(f"passive_activity:{i}", 0), activeRentalParticipation=a["activeRentalParticipation"])
            for i, a in enumerate(inp.get("passiveActivities") or [])
        ] or None
        se_seed_list = []
        for i, a in enumerate(inp.get("scheduleEProperties") or []):
            row = dict(id=a["id"], name=a["name"], address=a["address"], propertyType=a["propertyType"], isRoyalty=a["isRoyalty"], activeRentalParticipation=a["activeRentalParticipation"], priorSuspendedLossCents=amounts.get(f"schedule_e_property:{i}", 0))
            frd = a.get("fairRentalDays")
            pud = a.get("personalUseDays")
            if frd is not None or pud is not None:
                ny = tax_year
                max_days = 366 if ((ny % 4 == 0 and ny % 100 != 0) or ny % 400 == 0) else 365
                if frd is not None:
                    row["fairRentalDays"] = min(frd, max_days)
                if pud is not None:
                    rem = max(0, max_days - row.get("fairRentalDays", 0))
                    row["personalUseDays"] = min(pud, rem)
                _add_warn(warnings, "Rental and personal use days were copied from last year. Replace them with this year's days before filing.")
            se_seed_list.append(row)
        se_seed = se_seed_list or None
        k1_seed = [
            dict(id=a["id"], entityName=a["entityName"], entityType=a["entityType"], priorSuspendedLossCents=amounts.get(f"k1:{i}", 0))
            for i, a in enumerate(inp.get("k1s") or [])
        ] or None
        k1_off = len(inp.get("k1s") or [])
        sk1_seed = [
            {
                "id": a["id"], "entityName": a["entityName"], "form": a["form"],
                **({"ein": a["ein"]} if a.get("ein") else {}),
                "materialParticipation": a["materialParticipation"],
                "priorSuspendedPassiveLossCents": amounts.get(f"k1:{k1_off + i}", 0),
            }
            for i, a in enumerate(inp.get("scheduleK1s") or [])
        ] or None
        non_act_passive = None
        if not f.get("form8582") and f.get("passiveLossDisallowedCents"):
            entries.append(dict(kind="passive", amountCents=f["passiveLossDisallowedCents"], source="aggregate", provenance="user_attested"))
            _add_warn(warnings, "Allocate the aggregate suspended loss by activity before claiming Form 8582. No active participation was assumed.")
            non_act_passive = f["passiveLossDisallowedCents"]
        if amounts:
            _add_warn(warnings, "Check Form 8582 activity identities, participation, dispositions and current income before filing.")

        # transferForeign
        ftc_vintages: list[dict] = []
        for basket, ckind, form_key, scalar_key in (
            ("passive", "ftcPassive", "form1116", "priorForeignTaxCreditCarryforwardCents"),
            ("general", "ftcGeneral", "form1116General", "priorForeignGeneralTaxCreditCarryforwardCents"),
            ("foreign_branch", "ftcForeignBranch", "form1116ForeignBranch", "priorForeignBranchTaxCreditCarryforwardCents"),
        ):
            form = f.get(form_key)
            scalar = inp.get(scalar_key, 0)
            cb = ((form or {}).get("generalCarryback") or {}).get("carrybackCents", 0)

            def keep_v(v: dict, _ck=ckind, _cb=cb):
                amt_c = v["amountCents"] - min(v["amountCents"], _cb) if v["taxYear"] == inp["taxYear"] else v["amountCents"]
                if amt_c:
                    ftc_vintages.append({**v, "amountCents": amt_c})
                    entries.append(dict(kind=_ck, originYear=v["taxYear"], amountCents=amt_c, provenance="calculated"))

            prior_v = [v for v in (inp.get("foreignTaxCreditVintages") or []) if v["basket"] == basket]
            rem = (form.get("vintages") or {}).get("remainingVintages") if form and form.get("vintages") else (prior_v if not form else [])
            for v in rem:
                if inp["taxYear"] + 1 - v["taxYear"] > 10:
                    _add_warn(warnings, "Expired Form 1116 vintages were excluded after ten years.")
                else:
                    keep_v(v)
            if not (form and form.get("vintages")):
                bal = form["carryforwardOutCents"] if form else scalar
                cur = max(0, form["foreignTaxPaidCents"] - form["allowedCreditCents"]) if form else 0
                undated = bal - cur
                if undated > 0:
                    entries.append(dict(kind=ckind, amountCents=undated, provenance="user_attested"))
                    _add_warn(warnings, "Confirm the origin years of undated Form 1116 balances. They are recorded but not claimed.")
                if cur > 0:
                    keep_v(dict(basket=basket, taxYear=inp["taxYear"], amountCents=cur))
            if cb > 0:
                _add_warn(
                    warnings,
                    f"{_fmt_usd(cb)} of the {inp['taxYear']} {basket} Form 1116 excess was carried back to {inp['taxYear'] - 1} and left out of the carryforward. Claim it on an amended {inp['taxYear'] - 1} return.",
                )
        if ftc_vintages:
            _add_warn(warnings, "Verify Form 1116 Schedule B, basket limits and any actual carryback before using these amounts.")

        # Prior entries
        for r in (prior or {}).get("entries") or []:
            rk = r["kind"]
            oy = r.get("originYear")
            if rk in ("charityCash", "charityNonCash"):
                if oy is not None and tax_year - oy > 5:
                    _add_warn(warnings, "Expired ordinary charitable carryovers were excluded after five years.")
                    continue
                entries.append({**r, "provenance": "user_attested"})
            elif rk == "charityConservation":
                if oy is not None and tax_year - oy > 15:
                    _add_warn(warnings, "Expired conservation easement carryovers were excluded after fifteen years.")
                    continue
                entries.append({**r, "provenance": "user_attested"})
            elif (rk == "wash" and not sd.get("washSaleRollover")) or (rk.startswith("ftc") and oy is None):
                entries.append({**r, "provenance": "user_attested"})
                _add_warn(warnings, "Reconcile prior unconfirmed lots or undated credits against actual sales and usage; remove settled entries before rolling again.")

        sa = f.get("scheduleA") or {}
        add("charityCash", sa.get("charitableCashCarryoverOutCents"), None, inp["taxYear"])
        add("charityNonCash", sa.get("charitableNonCashCarryoverOutCents"), None, inp["taxYear"])
        add("charityConservation", sa.get("charitableConservationCarryoverOutCents"), None, inp["taxYear"])
        if any(r["kind"].startswith("charity") for r in entries):
            _add_warn(warnings, "Verify prior usage and Schedule A limits. Ordinary charitable vintages are tracked separately, not added as new gifts.")

        rollover = sd.get("washSaleRollover")
        if rollover:
            for item in rollover.get("remaining") or []:
                w = {k: v for k, v in item.items() if k not in ("basisAdjustmentCents", "originYear")}
                row = dict(kind="wash", amountCents=item["basisAdjustmentCents"], wash=w, provenance="user_attested")
                if item.get("originYear"):
                    row["originYear"] = item["originYear"]
                entries.append(row)
            if rollover.get("remaining"):
                _add_warn(warnings, "Deferred wash-sale basis on replacement shares not sold this year carries forward. Confirm the shares are still held.")
            if any(h.get("reason") == "broker_adjusted" for h in (rollover.get("held") or [])):
                _add_warn(warnings, "Deferred wash-sale basis matched a broker-adjusted sale and was not added again. Confirm the broker's basis includes it.")
        if any(r["kind"] == "wash" for r in entries):
            _add_warn(warnings, "Match deferred wash lots to replacement sales, check broker adjustments and apply basis only once.")

        f4562_seed = None
        dep_in = inp.get("form4562")
        if f.get("form4562") and dep_in:
            if len(f["form4562"]["assets"]) > len(dep_in["assets"]):
                return dict(error="Computed asset has no matching source asset.")
            s179 = add("section179", f["form4562"]["section179CarryforwardOutCents"])
            assets_out = []
            for i, a in enumerate(f["form4562"]["assets"]):
                add("depreciation", a["remainingBasisCents"], str(i))
                assets_out.append(dict(
                    owner=a["owner"],
                    placedInServiceYear=a["placedInServiceYear"],
                    method=a["method"],
                    convention=a["convention"],
                    priorExpensingCents=a["depreciableBasisCents"] - a["macrsBasisCents"],
                    priorDepreciationCents=a["depreciableBasisCents"] - a["remainingBasisCents"],
                    section179ElectedCents=0,
                    bonusEligible=False,
                    priorYearSection179CarryforwardCents=0,
                ))
            f4562_seed = dict(
                priorYearSection179CarryforwardCents=s179,
                includeW2WagesInSection179Limit=dep_in.get("includeW2WagesInSection179Limit", True),
                assets=assets_out,
            )
            _add_warn(warnings, "Verify business use, asset dispositions, prior bonus, Section 179 and the remaining depreciation schedule.")
        elif f.get("form4562") and f["form4562"]["section179CarryforwardOutCents"] > 0:
            f4562_seed = dict(
                assets=[],
                priorYearSection179CarryforwardCents=add("section179", f["form4562"]["section179CarryforwardOutCents"]),
                includeW2WagesInSection179Limit=True,
            )
            _add_warn(warnings, "Verify business use, asset dispositions, prior bonus, Section 179 and the remaining depreciation schedule.")

        f6252_seed = None
        if f.get("form6252") and inp.get("form6252"):
            sale = f["form6252"]
            add("installment", sale["remainingDeferredGainCents"])
            paid = sale["priorYearPaymentsReceivedCents"] + sale["currentYearTotalPaymentsCents"]
            if sale["remainingDeferredGainCents"] or paid < sale["contractPriceCents"]:
                f6252_seed = dict(
                    isYearOfSale=False,
                    priorYearPaymentsReceivedCents=paid,
                    paymentsReceivedCurrentYearCents=0,
                )

        prov = (
            "user_attested"
            if (not prior or prior.get("provenance") == "user_attested" or any(r["provenance"] == "user_attested" for r in entries))
            else "calculated"
        )
        return dict(
            error=None,
            taxYear=tax_year,
            priorShortTermLossCarryforwardCents=st,
            priorLongTermLossCarryforwardCents=lt,
            priorQbiLossCarryforwardCents=qbi,
            priorQbiSstbLossCarryforwardCents=sstb,
            priorYearAmtCreditCents=amt,
            priorYearNonActivePassiveLossCents=non_act_passive,
            form2210=f2210,
            nolCarryforward=nol,
            form8606=f8606,
            spouseForm8606=sp8606,
            passiveActivities=pa_seed,
            scheduleEProperties=se_seed,
            k1s=k1_seed,
            scheduleK1s=sk1_seed,
            foreignTaxCreditVintages=ftc_vintages or None,
            form4562=f4562_seed,
            form6252=f6252_seed,
            provenance=prov,
            sourceYear=inp["taxYear"],
            entries=entries,
            warnings=warnings,
        )
    raise CheckError(3, f"unknown carryover_ledger case kind {kind}")


def replay_carryover_ledger() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_carryover_ledger.js"),
        carryover_ledger_sync_cases(),
        carryover_ledger_sync_expected,
        "carryover-ledger",
    )
