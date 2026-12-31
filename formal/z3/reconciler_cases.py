"""Concrete Bun-sync differential replay cases for the six reconciler families and basisReductionCents."""

from __future__ import annotations

from rollover_cases import prior_packet_rollover_cases, wash_sale_rollover_cases
from common import ROUNDING_MODES
from k1_cases import k1_qbi_cases, k1_self_employment_cases, schedule_k1_cases
from pass_through_gains import pass_through_gains_cases
from section_904j import section_904j_cases
from wash_sale_budget import wash_sale_budget_cases
from form_2555 import form_2555_cases
from foreign_assets import foreign_assets_cases
from passthrough_cases import form_6198_cases, form_7203_cases, form_8801_cases


def form8949_basis_reduction_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        for spec in (
            {"kind": "lot", "proceedsCents": 1_200_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 0, "basisReductionCents": 150_000},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 200_000, "esppOrdinaryIncomeCents": 0, "basisReductionCents": 50_000},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 80_000, "washBasisAdjustmentCents": 20_000, "basisReductionCents": 100_000},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 30_000, "washBasisAdjustmentCents": 10_000, "basisReductionCents": 90_000},
            {"kind": "lot", "proceedsCents": 800_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 0, "basisReductionCents": 50_000, "adjustmentCents": 100_000, "adjustmentCode": "W"},
        ):
            cases.append({"mode": mode, **spec})
    return cases


def reconciler_extra_cases() -> dict[str, list[dict]]:
    return {
        "washSaleRollover": wash_sale_rollover_cases(),
        "priorPacketRollover": prior_packet_rollover_cases(),
        "form7203": form_7203_cases(),
        "form6198": form_6198_cases(),
        "scheduleK1": schedule_k1_cases(),
        "k1SelfEmployment": k1_self_employment_cases(),
        "k1Qbi": k1_qbi_cases(),
        "passThroughGains": pass_through_gains_cases(),
        "section904j": section_904j_cases(),
        "form2555": form_2555_cases(),
        "foreignAssets": foreign_assets_cases(),
        "form8801": form_8801_cases(),
        "washSaleChains": [
            {"kind": "pro_rata_3lot", "lossCents": 100, "u1": 1, "u2": 1, "u3": 1, "whole": 3},
            {"kind": "pro_rata_3lot", "lossCents": 1_000, "u1": 1, "u2": 2, "u3": 2, "whole": 7},
            {"kind": "pro_rata_3lot", "lossCents": 100, "u1": 1, "u2": 1, "u3": 0, "whole": 3},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_230, "repSoldDay": 20_250, "sameAccount": False, "isCrypto": False},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_231, "repSoldDay": 20_250, "sameAccount": False, "isCrypto": False},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_190, "repSoldDay": 20_200, "sameAccount": False, "isCrypto": False},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_180, "repSoldDay": 20_190, "sameAccount": False, "isCrypto": False},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_210, "repSoldDay": 20_250, "sameAccount": False, "isCrypto": True},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_210, "repSoldDay": 20_250, "sameAccount": False, "isCrypto": False, "isMarkToMarket": True},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_210, "repSoldDay": 20_250, "sameAccount": False, "isCrypto": False, "lossIsMarkToMarket": True},
            {"kind": "eligibility", "lossSoldDay": 20_200, "repAcqDay": 20_210, "repSoldDay": 20_250, "sameAccount": False, "isCrypto": False, "repIsMarkToMarket": True},
            {"kind": "link", "disallowedCents": 50_000, "lossSoldDay": 20_200, "pieceAcqDay": 20_100, "repAcqDay": 20_210, "repIra": False},
            {"kind": "link", "disallowedCents": 50_000, "lossSoldDay": 20_200, "pieceAcqDay": 20_100, "repAcqDay": 20_210, "repIra": True},
            *wash_sale_budget_cases(),
        ],
        "crypto1099daLots": [
            {"kind": "missing_basis", "isCrypto": True, "reportedOn1099B": True, "proceedsCents": 100_000, "costBasisCents": 0, "covered": False, "hasBasisAcquisitionId": False},
            {"kind": "missing_basis", "isCrypto": True, "reportedOn1099B": None, "proceedsCents": 100_000, "costBasisCents": 0, "covered": False, "hasBasisAcquisitionId": False},
            {"kind": "missing_basis", "isCrypto": True, "reportedOn1099B": False, "proceedsCents": 100_000, "costBasisCents": 0, "covered": False, "hasBasisAcquisitionId": False},
            {"kind": "missing_basis", "isCrypto": True, "reportedOn1099B": True, "proceedsCents": 100_000, "costBasisCents": 0, "covered": False, "hasBasisAcquisitionId": True},
            {"kind": "missing_basis", "isCrypto": True, "reportedOn1099B": True, "proceedsCents": 100_000, "costBasisCents": 0, "covered": True, "hasBasisAcquisitionId": False},
            {"kind": "wallet_order", "method": "fifo", "dispWallet": 1, "dispUnits": 1_000_000, "dispSoldDay": 20_200, "w1": 1, "d1": 20_100, "u1": 1_000_000, "c1": 300_000, "w2": 1, "d2": 20_150, "u2": 1_000_000, "c2": 800_000},
            {"kind": "wallet_order", "method": "hifo", "dispWallet": 1, "dispUnits": 1_000_000, "dispSoldDay": 20_200, "w1": 1, "d1": 20_100, "u1": 1_000_000, "c1": 300_000, "w2": 1, "d2": 20_150, "u2": 1_000_000, "c2": 800_000},
            {"kind": "wallet_order", "method": "hifo", "dispWallet": 1, "dispUnits": 1_000_000, "dispSoldDay": 20_200, "w1": 2, "d1": 20_100, "u1": 1_000_000, "c1": 900_000, "w2": 1, "d2": 20_150, "u2": 1_000_000, "c2": 400_000},
            {"kind": "basis_take", "costCents": 100, "take1": 1, "take2": 2, "wholeUnits": 3},
            {"kind": "basis_take", "costCents": 1_000, "take1": 3, "take2": 4, "wholeUnits": 7},
            {"kind": "dust", "needed": 1, "chunkCount": 1, "hasLastInventory": True},
            {"kind": "dust", "needed": 2, "chunkCount": 1, "hasLastInventory": True},
        ],
        "equityCompReconciler": [
            {"kind": "lot", "plan": "rsu", "qualifying": False, "actualCostCents": 0, "acquisitionFmvCents": 1_000_000, "proceedsCents": 1_200_000, "reportedBasisCents": 0},
            {"kind": "lot", "plan": "rsu", "qualifying": False, "actualCostCents": 0, "acquisitionFmvCents": 1_000_000, "proceedsCents": 1_200_000, "reportedBasisCents": 1_300_000},
            {"kind": "lot", "plan": "nso", "qualifying": False, "actualCostCents": 200_000, "acquisitionFmvCents": 700_000, "proceedsCents": 900_000, "reportedBasisCents": 200_000},
            {"kind": "lot", "plan": "iso", "qualifying": True, "actualCostCents": 200_000, "acquisitionFmvCents": 700_000, "proceedsCents": 900_000, "reportedBasisCents": 500_000},
            {"kind": "lot", "plan": "iso", "qualifying": False, "actualCostCents": 200_000, "acquisitionFmvCents": 700_000, "proceedsCents": 500_000, "reportedBasisCents": 200_000},
            {"kind": "lot", "plan": "espp", "qualifying": True, "actualCostCents": 850_000, "acquisitionFmvCents": 1_000_000, "proceedsCents": 1_100_000, "grantFmvCents": 1_000_000, "grantDateOptionPriceCents": 850_000, "reportedBasisCents": 850_000},
            {"kind": "lot", "plan": "espp", "qualifying": False, "actualCostCents": 850_000, "acquisitionFmvCents": 1_000_000, "proceedsCents": 950_000, "reportedBasisCents": 850_000},
            {"kind": "w2_shortfall", "incPrimary": 500_000, "incSpouse": 300_000, "incUnknown": 200_000, "evPrimary": 600_000, "evSpouse": 200_000},
            {"kind": "w2_shortfall", "incPrimary": 500_000, "incSpouse": 300_000, "incUnknown": 100_000, "evPrimary": 600_000, "evSpouse": 350_000},
        ],
        "form8949Allocation": [
            *[
                {
                    "mode": mode, "term": term, "source": source, "covered": False,
                    "lots": [
                        {"proceedsCents": 3620000, "costBasisCents": 0, "adjustmentCents": -3500000, "corrected": 3500000},
                        {"proceedsCents": 90000, "costBasisCents": 85000, "adjustmentCents": -9000, "corrected": 100000,
                         "adjustmentCode": "BW", "washSaleDisallowedCents": 6000},
                        {"proceedsCents": 12000, "costBasisCents": 8000, "adjustmentCents": -150, "adjustmentCode": "O"},
                    ],
                }
                for mode in ROUNDING_MODES for term in ("short", "long") for source in ("1099-b", "crypto")
            ],
            {
                "mode": "wholeDollar",
                "lots": [
                    {"proceedsCents": 10_040, "costBasisCents": 5_040, "adjustmentCents": 0},
                    {"proceedsCents": 10_040, "costBasisCents": 5_040, "adjustmentCents": -140},
                    {"proceedsCents": 10_040, "costBasisCents": 5_040, "adjustmentCents": 240},
                ],
            },
            {
                "mode": "wholeDollar",
                "lots": [
                    {"proceedsCents": 10_060, "costBasisCents": 10_030, "adjustmentCents": -50},
                    {"proceedsCents": 10_060, "costBasisCents": 10_030, "adjustmentCents": -50},
                    {"proceedsCents": 10_060, "costBasisCents": 10_030, "adjustmentCents": 150},
                ],
            },
            {
                "mode": "cents",
                "lots": [
                    {"proceedsCents": 10_040, "costBasisCents": 5_040, "adjustmentCents": 10},
                    {"proceedsCents": 10_040, "costBasisCents": 5_040, "adjustmentCents": -20},
                    {"proceedsCents": 10_040, "costBasisCents": 5_040, "adjustmentCents": 30},
                ],
            },
            *({"mode": mode, "short": short, "long": held} for mode in ("cents", "wholeDollar") for short, held in ((0, 0), (1, 0), (11, 12), (12, 11), (23, 1))),
        ],
        "pipelineCrossfoot": [
            {"kind": "dominance", "form": "w2", "box1": 100_000, "box2": 120_000, "voided": False},
            {"kind": "dominance", "form": "w2", "box1": 100_000, "box2": 120_000, "voided": True},
            {"kind": "dominance", "form": "w2", "box1": 100_000, "states": [{"box16": 40_000, "box17": 50_000}, {"box16": 40_000, "box17": 40_000}], "locals": [{"box18": 30_000, "box19": 35_000}, {"box18": 30_000, "box19": 30_000}], "voided": False},
            {"kind": "dominance", "form": "w2", "box1": 100_000, "states": [{"box17": 100_000}, {"box17": 100_001}], "locals": [{"box19": 100_000}, {"box19": 100_001}], "voided": False},
            {"kind": "dominance", "form": "w2", "states": [{"box17": 0}, {"box17": 1}], "locals": [{"box19": 0}, {"box19": 1}], "voided": False},
            {"kind": "dominance", "form": "w2", "box1": 100_000, "states": [{"box16": 40_000, "box17": 50_000}], "locals": [{"box18": 30_000, "box19": 35_000}], "voided": True},
            {"kind": "dominance", "form": "1099r", "box1": 100_000, "box2a": 110_000, "box4": 120_000, "voided": False},
            {"kind": "dominance", "form": "1099div", "box1a": 100_000, "box1b": 120_000, "box2a": 50_000, "box4": 160_000, "voided": False},
            {"kind": "dominance", "form": "1099int", "box1": 50_000, "box3": 30_000, "box8": 20_000, "box4": 100_000, "voided": False},
            {"kind": "dominance", "form": "1099int", "box1": 50_000, "box3": 30_000, "box8": 20_000, "box4": 100_001, "voided": False},
            {"kind": "interval", "value": 100, "rounded": True, "nonnegative": False},
            {"kind": "interval", "value": 0, "rounded": True, "nonnegative": False},
            {"kind": "interval", "value": 0, "rounded": True, "nonnegative": True},
            {"kind": "interval", "value": -100, "rounded": True, "nonnegative": False},
            {"kind": "signed_sum", "terms": [{"value": 100, "sign": 1}, {"value": 100, "sign": 1}, {"value": 300, "sign": -1}]},
            {"kind": "signed_sum", "terms": [{"value": 100, "sign": 1}, {"value": 100, "sign": 1}, {"value": 200, "sign": -1}]},
        ],
        "pipelineDedupeLots": [
            {
                "extracted": [
                    {"verified": True, "key": 1, "owner": 1},
                    {"verified": True, "key": 1, "owner": 2},
                    {"verified": False, "key": 1, "owner": 1},
                ],
                "structured": [
                    {"verified": True, "key": 1, "owner": 1},
                    {"verified": True, "key": 1, "owner": 1},
                ],
            },
            {
                "extracted": [
                    {"verified": True, "key": 1, "owner": 1},
                    {"verified": True, "key": 1, "owner": 1},
                    {"verified": True, "key": 2, "owner": 1},
                ],
                "structured": [
                    {"verified": True, "key": 1, "owner": 1},
                    {"verified": True, "key": 1, "owner": 2},
                ],
            },
        ],
        "disabilityRetirement": [
            {
                "kind": "earned",
                "includesSpouseWages": True,
                "mode": "cents",
                "rows": [
                    {"disability": True, "isIra": False, "owner": "primary", "taxableCents": 120_050},
                    {"disability": True, "isIra": False, "owner": "spouse", "taxableCents": 80_025},
                ],
            },
            {
                "kind": "earned",
                "includesSpouseWages": False,
                "mode": "wholeDollar",
                "rows": [
                    {"disability": True, "isIra": False, "owner": "primary", "taxableCents": 120_050},
                    {"disability": True, "isIra": False, "owner": "spouse", "taxableCents": 80_025},
                ],
            },
            {
                "kind": "earned",
                "includesSpouseWages": True,
                "filterOwner": "spouse",
                "mode": "cents",
                "rows": [
                    {"disability": True, "isIra": True, "owner": "spouse", "taxableCents": 50_000},
                    {"disability": True, "isIra": False, "owner": "spouse", "taxableCents": 90_000},
                ],
            },
            {
                "kind": "review",
                "includesSpouseWages": True,
                "owner": "primary",
                "iraSepSimple": False,
                "isRothConversion": False,
                "startsWithS": False,
                "flagUndefined": True,
                "startsWith3": True,
                "grossCents": 50_000,
            },
            {
                "kind": "review",
                "includesSpouseWages": True,
                "owner": "primary",
                "iraSepSimple": False,
                "isRothConversion": False,
                "startsWithS": False,
                "flagUndefined": False,
                "startsWith3": True,
                "grossCents": 50_000,
            },
        ],
        "form8582Depreciation": [
            {
                "props": [
                    {"depreciationCents": 500_000, "isRoyalty": False, "isExcluded": False},
                    {"depreciationCents": 0, "isRoyalty": True, "isExcluded": False},
                ],
                "linkedIdx": 0,
                "linkedCents": 200_000,
                "unlinkedCents": 400_000,
            },
            {
                "props": [
                    {"depreciationCents": 500_000, "isRoyalty": False, "isExcluded": False},
                    {"depreciationCents": 100_000, "isRoyalty": False, "isExcluded": False},
                ],
                "linkedIdx": 0,
                "linkedCents": 200_000,
                "unlinkedCents": 400_000,
            },
            {
                "props": [
                    {"depreciationCents": 300_000, "isRoyalty": False, "isExcluded": False},
                    {"depreciationCents": 0, "isRoyalty": True, "isExcluded": False},
                ],
                "linkedIdx": 5,
                "linkedCents": 450_000,
                "unlinkedCents": 0,
            },
            {
                "props": [
                    {"depreciationCents": 0, "isRoyalty": True, "isExcluded": False},
                    {"depreciationCents": 0, "isRoyalty": True, "isExcluded": False},
                ],
                "linkedIdx": 0,
                "linkedCents": 0,
                "unlinkedCents": 250_000,
            },
        ],
        "form8863Merge": [
            {
                "baseCount": 1,
                "baseSample": {"name": 1, "ssn": 1, "order": 0},
                "incoming": [
                    {"name": 1, "ssn": 1, "order": 1},
                    {"name": 2, "ssn": 2, "order": 0},
                ],
            },
            {
                "baseCount": 20,
                "baseSample": {"name": 1, "ssn": 1, "order": 0},
                "incoming": [
                    {"name": 1, "ssn": 1, "order": 1},
                    {"name": 1, "ssn": 1, "order": 0},
                ],
            },
            {
                "baseCount": 19,
                "baseSample": {"name": 1, "ssn": 1, "order": 0},
                "incoming": [
                    {"name": 2, "ssn": 2, "order": 0},
                    {"name": 3, "ssn": 3, "order": 1},
                ],
            },
            {
                "baseCount": 0,
                "baseSample": {"name": 0, "ssn": 0, "order": 0},
                "incoming": [
                    {"name": 1, "ssn": 0, "order": 0, "exp": 400_000, "cred": 0, "inst": 1},
                    {"name": 1, "ssn": 0, "order": 1, "exp": 400_000, "cred": 0, "inst": 1},
                ],
            },
            {
                "baseCount": 0,
                "baseSample": {"name": 0, "ssn": 0, "order": 0},
                "incoming": [
                    {"name": 1, "ssn": 0, "order": 0, "exp": 400_000, "cred": 0, "inst": 1},
                    {"name": 1, "ssn": 0, "order": 0, "exp": 500_000, "cred": 0, "inst": 1},
                ],
            },
            {
                "baseCount": 0,
                "baseSample": {"name": 0, "ssn": 0, "order": 0},
                "incoming": [
                    {"name": 1, "ssn": 1, "order": 0, "exp": 400_000, "cred": 0, "inst": 1},
                    {"name": 1, "ssn": 1, "order": 1, "exp": 400_000, "cred": 0, "inst": 1},
                ],
            },
        ],
        "pipelineDedupe": [
            {
                "kind": "1099r_pair",
                "fedBaseEq": True,
                "excEq": False,
                "disasterEq": True,
                "disabilityEq": True,
                "stateAPresent": False,
                "stateBPresent": False,
                "stateEq": True,
                "sameDoc": True,
            },
            {
                "kind": "1099r_pair",
                "fedBaseEq": True,
                "excEq": True,
                "disasterEq": False,
                "disabilityEq": True,
                "stateAPresent": False,
                "stateBPresent": False,
                "stateEq": True,
                "sameDoc": True,
            },
            {
                "kind": "1099r_pair",
                "fedBaseEq": True,
                "excEq": True,
                "disasterEq": True,
                "disabilityEq": True,
                "stateAPresent": False,
                "stateBPresent": True,
                "stateEq": False,
                "sameDoc": True,
            },
            {
                "kind": "info_dedupe_by",
                "rows": [
                    {"key": 1, "identity": 1},
                    {"key": 1, "identity": 1},
                    {"key": 1, "identity": 2},
                ],
            },
        ],
    }
