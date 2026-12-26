"""Lowers structured Schedule E rental properties and Schedule K-1 passive items to Form 8582 activity rows."""

from __future__ import annotations

from z3 import IntVal

from common import _line_nonneg, _line_signed, concrete_cents


def _lined(cents: int, mode: str, signed: bool = False) -> int:
    line = _line_signed if signed else _line_nonneg
    return concrete_cents({"v": line(IntVal(cents), mode)})["v"]


def _property_net(prop: dict, mode: str) -> int:
    return (
        _lined(prop.get("rentsReceivedCents", 0), mode)
        + _lined(prop.get("royaltiesReceivedCents", 0), mode)
        - _lined(prop.get("expensesCents", 0), mode)
    )


def _property_activity(prop: dict, index: int, mode: str) -> tuple[dict, dict]:
    name = prop.get("address") or prop.get("name") or f"Rental property {index + 1}"
    meta = {"name": name, "sourceKind": "schedule_e_property", "sourceIndex": index}
    if "id" in prop:
        meta["id"] = prop["id"]
    activity = {
        "currentIncomeOrLossCents": _property_net(prop, mode),
        "priorSuspendedLossCents": prop.get("priorSuspendedLossCents", 0),
        "activeRentalParticipation": prop.get("activeRentalParticipation", True),
        "disposedInFull": prop.get("disposedInFull", False),
        **{k: prop[k] for k in ("materialParticipation", "selfRentalRecharacterization", "averageGuestStayDays", "section162RentalBusiness") if k in prop},
    }
    return activity, meta


def _k1_activity(k1: dict, index: int, mode: str) -> tuple[dict, dict] | None:
    income = _lined(k1.get("passiveIncomeCents", 0), mode)
    loss = _lined(k1.get("passiveLossCents", 0), mode)
    if income == 0 and loss == 0 and _lined(k1.get("priorSuspendedLossCents", 0), mode) <= 0:
        return None
    meta = {"name": k1["entityName"], "sourceKind": "k1", "sourceIndex": index}
    if "id" in k1:
        meta["id"] = k1["id"]
    activity = {
        "currentIncomeOrLossCents": income - loss,
        "priorSuspendedLossCents": k1.get("priorSuspendedLossCents", 0),
        "activeRentalParticipation": False,
        "disposedInFull": k1.get("disposedInFull", False),
    }
    return activity, meta


def _oil_gas_activity(prop: dict, index: int) -> tuple[dict, dict]:
    name = prop.get("propertyName") or f"Oil & Gas Working Interest {index + 1}"
    meta = {"name": name, "sourceKind": "oil_gas_working_interest", "sourceIndex": index}
    if "id" in prop:
        meta["id"] = prop["id"]
    activity = {
        "currentIncomeOrLossCents": prop["netOilGasIncomeCents"],
        "priorSuspendedLossCents": 0,
        "activeRentalParticipation": False,
        "disposedInFull": False,
    }
    return activity, meta


def lowered_sources(case: dict) -> dict:
    mode = case["mode"]
    props, k1s, oil_gas = case.get("properties", []), case.get("k1s", []), case.get("passiveOilGasWorkingInterests", [])
    structured = bool(props or k1s or oil_gas)
    activities = []
    for index, activity in enumerate(case.get("activities", [])):
        meta = {k: activity[k] for k in ("id", "name") if k in activity}
        if structured:
            meta.update({"sourceKind": "passive_activity", "sourceIndex": index})
        activities.append((activity, meta))
    royalties = case.get("portfolioRoyalties", 0)
    additional = case.get("additionalRental", 0)
    for index, prop in enumerate(props):
        if prop.get("isRoyalty"):
            royalties += _property_net(prop, mode)
        else:
            activities.append(_property_activity(prop, index, mode))
    for index, k1 in enumerate(k1s):
        additional += (
            _lined(k1.get("nonpassiveIncomeCents", 0), mode)
            - _lined(k1.get("nonpassiveLossCents", 0), mode)
            - _lined(k1.get("section179Cents", 0), mode)
        )
        lowered = _k1_activity(k1, index, mode)
        if lowered is not None:
            activities.append(lowered)
    for index, prop in enumerate(oil_gas):
        activities.append(_oil_gas_activity(prop, index))
    if structured and not case.get("activities"):
        additional += _lined(case.get("scalarScheduleE", 0), mode, signed=True)
    return {"activities": activities, "additionalRental": additional, "portfolioRoyalties": royalties}
