"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/crypto-1099da-lots.ts wallet basis assignment."""

from __future__ import annotations

import re
from functools import cmp_to_key

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or

from capital_assets_sync_common import SHARE_SCALE, date_parts, day_of, first_text, micro_units, own_ids, scalar
from common import _abs, _max0, _min2, expect_counterexample, prove
from crypto_1099da_lots import dust_absorption_model, missing_basis_predicate_z3, pro_rata_crypto_z3
from sync_dates import date_before_z3
from wallet_basis_sync_cases import wallet_basis_sync_cases as wallet_basis_sync_cases

SPLIT_FIELDS = ("adjustmentCents", "washSaleDisallowedCents", "esppOrdinaryIncomeCents", "washBasisAdjustmentCents", "basisReductionCents")
WITHHOLDING = ("box4FedWithheldCents", "state", "box16StateWithholdingCents")
COPY_SUFFIX = re.compile(r"#\d+$")
PIECE_SUFFIX = re.compile(r"(#lot-\d+)+$")
TOKENIZED_ACCOUNT = re.compile(r"^<[a-z0-9_]+_[0-9a-f]+>$", re.I)
MASKED_ACCOUNT_PREFIX = re.compile(r"^(?:\*+|•+|#+|…|\.{2,}|x{2,})[\s._-]*[^\W_]{0,4}$", re.I)
MASK_SYMBOLS = re.compile(r"[*•…]|##|\.{2,}|(?<![^\W\d_])x{2,}(?![^\W\d_])", re.I)
SHORT_SUFFIX_AFTER_MARK = re.compile(r"(?:(?<![^\W\d_])x|#)[\s._-]*\d{1,4}$", re.I)
LABELED_LAST_FOUR_SUFFIX = re.compile(r"\b(?:ending\s+in|last[\s-]*(?:4|four))\b(.*)$", re.I)
LEADING_MASK_TOKENS = re.compile(r"^(?:[*•#….\s_-]|x{2,}|x(?=[\s._-]|$|[*•#….\d]))+", re.I)
LAST_FOUR_ACCOUNT = re.compile(r"^\*{4}[^\W_]{4}$")


def share_z3(total, part, whole: int, *, signed: bool = True):
    """Half-up share of a signed amount, rounding losses and gains symmetrically."""
    if not signed:
        return pro_rata_crypto_z3(total, part, whole)
    size = pro_rata_crypto_z3(_abs(total), part, whole)
    return If(total < 0, -size, size)


def costlier_z3(a: dict, b: dict, *, unknown_last: bool = True):
    """Highest-cost-first order on unit cost; lots without a known cost come last."""
    known = a["cost"] * b["units"] > b["cost"] * a["units"]
    return And(a["known"], Or(Not(b["known"]), known)) if unknown_last else known


def prove_wallet_basis_sync() -> None:
    total, first, second = Ints("wb_total wb_first wb_second")
    for whole in (2, 3, 7):
        dom = [total >= -1_000_000, total <= 1_000_000, first >= 0, second >= 0, first + second == whole]
        prove(f"wallet basis shares are sign-symmetric and bounded (whole={whole})", [
            *dom, Not(And(share_z3(-total, first, whole) == -share_z3(total, first, whole), _abs(share_z3(total, first, whole)) <= _abs(total),
                          share_z3(total, first + second, whole) == total)),
        ])
    expect_counterexample("wallet basis unsigned rounding drifts on losses", [first == 1, total < 0, Not(share_z3(-total, first, 2, signed=False) == -share_z3(total, first, 2, signed=False))])
    lots = [dict(zip(("cost", "units"), Ints(f"wb_c{i} wb_u{i}"), strict=True)) for i in range(3)]
    flags = [BoolVal(True), BoolVal(True), BoolVal(False)]
    for lot, known in zip(lots, flags, strict=True):
        lot["known"] = known
    dom = [And(lot["units"] > 0, lot["units"] <= 50, lot["cost"] >= 0, lot["cost"] <= 1_000) for lot in lots]
    prove("wallet highest-cost order is asymmetric and puts unknown cost last", [
        *dom, Not(And(Not(And(costlier_z3(lots[0], lots[1]), costlier_z3(lots[1], lots[0]))), costlier_z3(lots[0], lots[2]), Not(costlier_z3(lots[2], lots[0])))),
    ])
    expect_counterexample("wallet highest-cost order ignoring unknown cost", [*dom, Not(costlier_z3(lots[0], lots[2], unknown_last=False))])
    need, held, used = Ints("wb_need wb_held wb_used")
    drawn = _min2(need, _max0(held - used))
    prove("wallet inventory is never overdrawn", [need >= 0, used >= 0, used <= held, Not(And(drawn >= 0, used + drawn <= held, Implies(drawn < need, used + drawn == held)))])
    expect_counterexample("wallet inventory ignoring prior sales", [need >= 0, used >= 0, used <= held, Not(used + _min2(need, held) <= held)])


def _wallet(row: dict) -> str:
    return f"{row.get('broker', 'Broker').strip().lower()}\0{(row.get('accountId') or '').strip().lower()}"


def _canonical_account(account_id: str) -> dict | None:
    trimmed = account_id.strip()
    if trimmed == "" or TOKENIZED_ACCOUNT.fullmatch(trimmed) is not None:
        return None
    labeled = LABELED_LAST_FOUR_SUFFIX.search(trimmed)
    if re.fullmatch(r"\d{1,4}", re.sub(r"[\s._-]", "", trimmed)) is not None:
        masked = True
    elif labeled is not None:
        masked = re.fullmatch(r"\d{1,4}", re.sub(r"\D", "", labeled.group(1))) is not None
    elif len(re.sub(r"\D", "", trimmed)) > 4:
        masked = False
    else:
        masked = any(pattern.search(trimmed) is not None for pattern in (MASKED_ACCOUNT_PREFIX, MASK_SYMBOLS, SHORT_SUFFIX_AFTER_MARK))
    visible = (labeled.group(1) if labeled is not None else trimmed) if masked else trimmed
    visible = LEADING_MASK_TOKENS.sub("", visible, count=1)
    characters = [char for char in visible if char.isalnum()]
    suffix = "" if not masked and len(characters) <= 4 else "".join(characters[-4:]).lower()
    return {"accountId": f"****{suffix}", "masked": masked}


def _last_four(row: dict) -> tuple[str, bool] | None:
    account_id = row.get("accountId")
    if account_id is None:
        return None
    canonical = _canonical_account(account_id)
    if canonical is None or LAST_FOUR_ACCOUNT.fullmatch(canonical["accountId"]) is None:
        return None
    return _wallet({**row, "accountId": canonical["accountId"]}), canonical["masked"]


def _wallet_matcher(lots: list[dict], acquisitions: list[dict]):
    wallets: dict[str, dict] = {}
    for row in [*lots, *acquisitions]:
        last_four = _last_four(row)
        if last_four is None:
            continue
        key, masked = last_four
        wallet = wallets.setdefault(key, {"hasMasked": False, "fullAccounts": set()})
        if masked:
            wallet["hasMasked"] = True
        else:
            wallet["fullAccounts"].add(_wallet(row))

    def match(row: dict) -> str:
        last_four = _last_four(row)
        wallet = wallets.get(last_four[0]) if last_four is not None else None
        return last_four[0] if last_four is not None and wallet is not None and wallet["hasMasked"] and len(wallet["fullAccounts"]) <= 1 else _wallet(row)

    return match


def _asset(row: dict) -> str:
    return first_text(row.get("symbol"), row.get("cusip"), row.get("description", "Lot"))


def _missing_basis(lot: dict) -> bool:
    return scalar(missing_basis_predicate_z3(
        BoolVal(lot.get("source", "crypto") == "crypto"), BoolVal(lot.get("reportedOn1099B") is not False), IntVal(lot["proceedsCents"]),
        IntVal(lot["costBasisCents"]), BoolVal(lot.get("covered", False)), BoolVal("basisAcquisitionId" in lot),
    ))


class _Holding:
    """One purchased lot; every draw re-prices the cumulative share so cents are conserved."""

    def __init__(self, row: dict, units: int, day: int, entered: str, wallet_of) -> None:
        self.row, self.units, self.day, self.entered = row, units, day, entered
        self.key, self.cost, self.used, self.spent = (wallet_of(row), _asset(row)), row.get("costBasisCents"), 0, 0

    @property
    def open(self) -> int:
        return self.units - self.used

    def draw(self, units: int) -> int:
        self.used += units
        if self.cost is None:
            return 0
        before, self.spent = self.spent, scalar(share_z3(IntVal(self.cost), IntVal(self.used), self.units))
        return self.spent - before


def _oldest(holding: _Holding) -> tuple[int, str]:
    return holding.day, holding.row["id"]


def _costliest(holdings: list[_Holding]) -> list[_Holding]:
    def terms(holding: _Holding) -> dict:
        return {"cost": IntVal(holding.cost or 0), "units": IntVal(holding.units), "known": BoolVal(holding.cost is not None)}

    def compare(a: _Holding, b: _Holding) -> int:
        return -1 if scalar(costlier_z3(terms(a), terms(b))) else 1 if scalar(costlier_z3(terms(b), terms(a))) else 0

    return sorted(sorted(holdings, key=_oldest), key=cmp_to_key(compare))


def _holdings(acquisitions: list[dict], wallet_of) -> list[_Holding]:
    held: list[_Holding] = []
    for row, given in zip(own_ids(acquisitions), acquisitions, strict=True):
        units, day = micro_units(row.get("quantity")), day_of(row["dateAcquired"])
        if units is not None and day is not None:
            held.append(_Holding(row, units, day, given["id"], wallet_of))
    return held


def _source_rank(name: str | None, day: int, holding: _Holding) -> int | None:
    """How well a purchase fits the one a filled sale names: its id on its day, a shared id on that day, then its id alone."""
    if name is None:
        return 0 if holding.day == day else None
    exact, related = holding.row["id"] == name, holding.entered in (name, COPY_SUFFIX.sub("", name))
    if holding.day == day and (exact or related):
        return 0 if exact else 1
    return 2 if exact else None


def _consume_known(lots: list[dict], holdings: list[_Holding], wallet_of) -> None:
    known = [lot for lot in lots if lot.get("source", "crypto") == "crypto" and not _missing_basis(lot)]
    for lot in sorted(known, key=lambda row: ("basisAcquisitionId" not in row, row.get("dateSold") or "", row["id"])):
        need, day = micro_units(lot.get("quantity")), day_of(lot.get("dateAcquired"))
        if need is None or day is None:
            continue
        pool = [holding for holding in sorted(holdings, key=_oldest) if holding.key == (wallet_of(lot), _asset(lot))]
        ranks = [_source_rank(lot.get("basisAcquisitionId"), day, holding) for holding in pool]
        for holding, rank in zip(pool, ranks, strict=True):
            if rank is not None and rank == min(other for other in ranks if other is not None):
                drawn = scalar(_min2(IntVal(need), IntVal(holding.open)))
                holding.draw(drawn)
                need -= drawn


def _choose(lot: dict, sold: int, holdings: list[_Holding], options: dict, wallet_of) -> list[_Holding]:
    usable = [h for h in holdings if h.key == (wallet_of(lot), _asset(lot)) and h.day <= sold and h.open > 0]
    chosen = options.get("specificIds", {})
    picks = chosen.get(lot["id"], chosen.get(PIECE_SUFFIX.sub("", lot["id"])))
    if picks is not None:
        return [holding for name in picks for holding in usable if name in (holding.row["id"], holding.entered)]
    return _costliest(usable) if options.get("method") == "hifo" else sorted(usable, key=_oldest)


def _pieces(units: int, chosen: list[_Holding]) -> list[dict]:
    pieces: list[dict] = []
    for holding in chosen:
        drawn = scalar(_min2(IntVal(units), IntVal(holding.open)))
        if drawn > 0:
            pieces.append({"holding": holding, "units": drawn, "cost": holding.draw(drawn), "priced": holding.cost is not None})
            units -= drawn
    dust = dust_absorption_model(IntVal(units), IntVal(len(pieces)), BoolVal(bool(pieces) and pieces[-1]["priced"]))
    if scalar(dust["didAbsorb"]):
        pieces[-1]["units"] += units
    elif units > 0:
        pieces.append({"holding": None, "units": units, "cost": 0, "priced": False})
    return pieces


def _term(lot: dict, holding: _Holding) -> str:
    bought = date_parts(holding.row["dateAcquired"])
    sold = date_parts(lot["dateSold"])
    if bought is None or sold is None:
        return lot.get("term", "short")
    anniversary = tuple(IntVal(part) for part in (bought[0] + 1, *bought[1:]))
    return "long" if scalar(date_before_z3(anniversary, tuple(IntVal(part) for part in sold))) else "short"


def _view(lot: dict) -> dict:
    keys = ("id", "proceedsCents", "costBasisCents", "dateAcquired", "term", "basisAcquisitionId", "quantity", *SPLIT_FIELDS, *WITHHOLDING)
    return {key: lot.get(key, {"term": "short", "washSaleDisallowedCents": 0}.get(key)) for key in keys}


def _cumulative(total: int, units: int, drawn: int, whole: int) -> int:
    """Difference of cumulative shares, so pieces always sum to the original amount."""
    return scalar(share_z3(IntVal(total), IntVal(units), whole) - share_z3(IntVal(total), IntVal(units - drawn), whole))


def wallet_basis_sync_expected(case: dict) -> dict:
    lots, options = case["lots"], case.get("options", {})
    acquisitions = case.get("acquisitions", [])
    wallet_of = _wallet_matcher(lots, acquisitions) if case.get("maskedWallets") else _wallet
    holdings = _holdings(acquisitions, wallet_of)
    _consume_known(lots, holdings, wallet_of)
    output, appended = [_view(lot) for lot in lots], []
    assignments, shortfalls = [], []
    names = {lot["id"] for lot in lots}
    eligible: list[tuple] = []
    for index, lot in enumerate(lots):
        whole, sold = micro_units(lot.get("quantity")), day_of(lot.get("dateSold"))
        if _missing_basis(lot) and whole is not None and sold is not None:
            eligible.append((sold, lot["id"], index, whole))
    for sold, name, index, whole in sorted(eligible):
        lot = {"washSaleDisallowedCents": 0, **lots[index]}
        pieces = _pieces(whole, _choose(lot, sold, holdings, options, wallet_of))
        matched = any(piece["priced"] for piece in pieces)
        running, suffix = 0, 1
        for position, piece in enumerate(pieces):
            running += piece["units"]
            proceeds = _cumulative(lot["proceedsCents"], running, piece["units"], whole)
            row_id = name
            while matched and position > 0 and row_id in names:
                suffix += 1
                row_id = f"{name}#lot-{suffix}"
            names.add(row_id)
            row = {key: value for key, value in lot.items() if position == 0 or key not in WITHHOLDING}
            row |= {key: _cumulative(lot[key], running, piece["units"], whole) for key in SPLIT_FIELDS if key in lot}
            row |= {"id": row_id, "proceedsCents": proceeds, "quantity": piece["units"] / SHARE_SCALE}
            holding = piece["holding"]
            where = {"disposalId": name, "rowId": row_id, "wallet": _wallet(lot), "assetKey": _asset(lot), "microUnits": piece["units"], "proceedsCents": proceeds}
            if piece["priced"]:
                bought = holding.row["dateAcquired"]
                row |= {"costBasisCents": piece["cost"], "dateAcquired": bought, "term": _term(lot, holding), "basisAcquisitionId": holding.row["id"]}
                assignments.append({**where, "acquisitionId": holding.row["id"], "costBasisCents": piece["cost"], "acquiredDate": bought})
            else:
                shortfalls.append({**where, "lotIndex": index, **({"missingBasisAcquisitionId": holding.row["id"]} if holding else {})})
            if matched and position == 0:
                output[index] = _view(row)
            elif matched:
                appended.append(_view(row))
    group_order = list(dict.fromkeys(holding.key for holding in holdings))
    remaining = [
        {"acquisitionId": h.row["id"], "wallet": h.key[0], "assetKey": h.key[1], "microUnits": h.open, **({} if h.cost is None else {"costBasisCents": h.cost - h.spent})}
        for h in sorted(holdings, key=lambda holding: group_order.index(holding.key))
    ]
    return {
        "missingBasis": [_missing_basis(lot) for lot in lots], "lots": [*output, *appended], "assignments": assignments,
        "shortfalls": shortfalls, "remaining": remaining, "sortAlgorithmIndependent": True,
    }
