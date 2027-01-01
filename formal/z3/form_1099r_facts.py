"""What a Form 1099-R says about itself: box 7 codes, IRA status and the amount paid out."""

from __future__ import annotations

import re

NON_PENALTY_CODES = frozenset({"2", "3", "4", "7", "8", "G", "H", "N", "P", "Q", "R"})
NON_TRADITIONAL_CODES = frozenset({"4", "8", "G", "H", "J", "N", "P", "Q", "R", "T"})
ROTH_IRA_CODES = frozenset({"J", "Q", "T"})
_ROLLOVER_CODES, _EXCESS_RETURN_CODES = frozenset("GHNQR"), frozenset("8P")
_LABELED_BOX7_RE = re.compile(r"^([A-Z0-9](?:(?:\s*[,/-]\s*|\s+)?[A-Z0-9])?)\s*(?:\(|[-–—:]\s+)")


def parse_box7_codes(raw: str) -> tuple[str, ...]:
    trimmed = raw.strip().upper()
    compact = re.sub(r"[\s,/-]+", "", trimmed)
    if re.fullmatch(r"[A-Z0-9]{1,2}", compact):
        return tuple(compact)
    m = _LABELED_BOX7_RE.match(trimmed)
    prefix = re.sub(r"[\s,/-]+", "", m.group(1)) if m else ""
    return tuple(prefix) if re.fullmatch(r"[A-Z0-9]{1,2}", prefix) else ()


def omitted_box2a_is_zero(codes: tuple[str, ...], is_ira: bool) -> bool:
    return bool(_ROLLOVER_CODES & set(codes)) or bool(_EXCESS_RETURN_CODES & set(codes)) and (is_ira or bool(set("BJQT") & set(codes)))


def is_early(form: dict, age: int | None) -> bool:
    if form.get("isRothConversion"):
        return False
    if age is not None and age >= 61:
        return False
    codes = parse_box7_codes(form["box7DistributionCode"])
    if any(c in NON_PENALTY_CODES for c in codes):
        return False
    if "1" in codes or "J" in codes or "S" in codes:
        return True
    return bool(form.get("recipientUnderAge59Half"))


def net_gross(f: dict) -> int:
    return max(0, int(f["box1GrossDistributionCents"]) - int(f.get("rolloverCents", 0)))


def is_roth_ira(f: dict) -> bool:
    return any(c in ROTH_IRA_CODES for c in parse_box7_codes(f["box7DistributionCode"]))


def is_simple_ira(f: dict) -> bool:
    codes = parse_box7_codes(f["box7DistributionCode"])
    return not any(c in ROTH_IRA_CODES for c in codes) and "S" in codes


def any_ira(f: dict) -> bool:
    codes = parse_box7_codes(f["box7DistributionCode"])
    return any(c in ROTH_IRA_CODES for c in codes) or "S" in codes or bool(f.get("iraSepSimple")) or bool(f.get("isRothConversion"))


def is_covered(f: dict) -> bool:
    return any_ira(f) and not f.get("isRothConversion") and not any(c in NON_TRADITIONAL_CODES for c in parse_box7_codes(f["box7DistributionCode"]))
