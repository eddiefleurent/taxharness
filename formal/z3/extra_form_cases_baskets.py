"""Concrete Bun-sync cases for Form 1116 baskets and Form 8995-A SSTB-loss/aggregation."""

from __future__ import annotations

from common import ROUNDING_MODES


def form_1116_baskets_cases() -> list[dict]:
    cases = [{"mode": "cents", "scale": values} for values in (
        (1, 1, 1), (4, 1, 5), (4, 3, 0), (4, -1, 5), (4, 8, 5), (-1, 2, 5), (100, 25, 200),
    )]
    assets = {"foreignPassiveAssetsCents": 1, "foreignGeneralAssetsCents": 2, "foreignBranchAssetsCents": 3, "foreignSection951aAssetsCents": 4}
    for basket in ("passive", "general", "foreignBranch", "section951a"):
        for mortgage, investment, fields in ((0, 0, assets), (0, 1, {**assets, "worldwideTotalAssetsCents": 0}),
                                              (1, 0, {**assets, "worldwideTotalAssetsCents": 1}), (1, 1, {"worldwideTotalAssetsCents": 10})):
            cases.append({"mode": "cents", "year": 2025, "status": "single", "basket": basket, "assets": fields, "gross": 600_000,
                          "itemized": {"mortgageInterestCents": mortgage, "investmentInterestCents": investment}})
    for mode in ROUNDING_MODES:
        for spec in (
            # Direct credit path: below cap, above cap, and blocked by prior carryforward.
            {"year": 2025, "status": "single", "foreignTaxPaidCents": 25_000,
             "totalIncomeCents": 10_000_000, "deductionCents": 1_500_000,
             "taxableIncomeBeforeFloorCents": 8_500_000, "incomeTaxCents": 1_500_000},
            {"year": 2025, "status": "mfj", "foreignTaxPaidCents": 55_000,
             "totalIncomeCents": 15_000_000, "deductionCents": 3_000_000,
             "taxableIncomeBeforeFloorCents": 12_000_000, "incomeTaxCents": 2_000_000},
            {"year": 2025, "status": "single", "foreignTaxPaidCents": 45_000,
             "totalIncomeCents": 10_000_000, "deductionCents": 1_500_000,
             "taxableIncomeBeforeFloorCents": 8_500_000, "incomeTaxCents": 1_500_000},
            {"year": 2025, "status": "single", "foreignTaxPaidCents": 20_000,
             "priorForeignTaxCreditCarryforwardCents": 5_000,
             "totalIncomeCents": 10_000_000, "deductionCents": 1_500_000,
             "taxableIncomeBeforeFloorCents": 8_500_000, "incomeTaxCents": 1_500_000},
            # Passive-only Form 1116 (no general basket).
            {"year": 2025, "status": "single", "foreignPassiveIncomeCents": 2_000_050,
             "foreignTaxPaidCents": 350_050, "priorForeignTaxCreditCarryforwardCents": 50_050,
             "totalIncomeCents": 10_000_000, "deductionCents": 1_500_000,
             "taxableIncomeBeforeFloorCents": 8_500_000, "incomeTaxCents": 1_700_000},
            # General-only Form 1116 (no passive basket).
            {"year": 2025, "status": "single", "foreignGeneralIncomeCents": 3_000_050,
             "foreignGeneralTaxPaidCents": 500_050, "priorForeignGeneralTaxCreditCarryforwardCents": 100_050,
             "totalIncomeCents": 12_000_000, "deductionCents": 1_500_000,
             "taxableIncomeBeforeFloorCents": 10_500_000, "incomeTaxCents": 2_100_000},
            # Combined passive + general below regular tax (no cap applied).
            {"year": 2025, "status": "mfj", "foreignPassiveIncomeCents": 2_000_050,
             "foreignTaxPaidCents": 250_050, "foreignGeneralIncomeCents": 3_000_050,
             "foreignGeneralTaxPaidCents": 350_050,
             "totalIncomeCents": 20_000_000, "deductionCents": 3_000_000,
             "taxableIncomeBeforeFloorCents": 17_000_000, "incomeTaxCents": 3_000_000},
            # Combined passive + general above regular tax (cap applied + exact proportional reduction).
            {"year": 2025, "status": "single", "foreignPassiveIncomeCents": 6_000_050,
             "foreignTaxPaidCents": 1_200_050, "priorForeignTaxCreditCarryforwardCents": 50_000,
             "foreignGeneralIncomeCents": 5_000_050, "foreignGeneralTaxPaidCents": 1_100_050,
             "priorForeignGeneralTaxCreditCarryforwardCents": 25_050,
             "totalIncomeCents": 11_000_100, "deductionCents": 1_500_000,
             "taxableIncomeBeforeFloorCents": 9_500_100, "incomeTaxCents": 1_500_050},
            # Combined above regular tax with odd-cent regular tax cap and remainder adjustment.
            {"year": 2025, "status": "single", "foreignPassiveIncomeCents": 8_000_000,
             "foreignTaxPaidCents": 900_000, "foreignGeneralIncomeCents": 8_000_000,
             "foreignGeneralTaxPaidCents": 900_000,
             "totalIncomeCents": 10_000_000, "deductionCents": 0,
             "taxableIncomeBeforeFloorCents": 10_000_000, "incomeTaxCents": 1_000_001},
        ):
            cases.append({"mode": mode, **spec})
    return cases


def qbi_sstb_and_aggregation_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        for spec in (
            # Multi-trade prior SSTB loss: partial absorption + stranding, non-SSTB isolated.
            {"year": 2025, "status": "single", "taxable": 12_000_000, "gain": 0, "reit": 0,
             "prior": 500_050, "priorSstb": 300_050, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "t1", "qbiCents": 120_050, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": True, "materialParticipation": True},
                 {"id": "t2", "qbiCents": 400_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ]},
            # Multi-trade prior SSTB loss: SSTB fully phased out -> entire prior SSTB stranded, non-SSTB unaffected.
            {"year": 2025, "status": "single", "taxable": 30_000_000, "gain": 0, "reit": 0,
             "prior": 400_050, "priorSstb": 400_050, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "s1", "qbiCents": 500_000, "w2WagesCents": 200_000, "ubiaCents": 0, "isSstb": True, "materialParticipation": True},
                 {"id": "n1", "qbiCents": 1_000_050, "w2WagesCents": 600_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ]},
            # Multi-trade prior SSTB loss: two SSTBs share prior SSTB loss proportionally.
            {"year": 2025, "status": "single", "taxable": 15_000_000, "gain": 0, "reit": 0,
             "prior": 333_333, "priorSstb": 333_333, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "s1", "qbiCents": 200_050, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": True, "materialParticipation": True},
                 {"id": "s2", "qbiCents": 400_050, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": True, "materialParticipation": True},
             ]},
            # Valid 2-trade non-SSTB aggregation pooling wages/UBIA above phase-in.
            {"year": 2025, "status": "single", "taxable": 35_000_000, "gain": 0, "reit": 0,
             "prior": 0, "priorSstb": 0, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "a", "name": "Alpha", "qbiCents": 10_000_050, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "b", "name": "Beta", "qbiCents": 5_000_050, "w2WagesCents": 6_000_050, "ubiaCents": 2_000_000, "isSstb": False, "materialParticipation": True},
             ],
             "aggregations": [{"id": "grp-1", "tradeIds": ["a", "b"]}]},
            # Valid 3-trade aggregation in phase-in band with exact proportional component distribution.
            {"year": 2025, "status": "single", "taxable": 22_230_000, "gain": 0, "reit": 0,
             "prior": 0, "priorSstb": 0, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "a", "qbiCents": 3_333_333, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "b", "qbiCents": 3_333_333, "w2WagesCents": 1_000_000, "ubiaCents": 4_000_000, "isSstb": False, "materialParticipation": True},
                 {"id": "c", "qbiCents": 3_333_333, "w2WagesCents": 2_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ],
             "aggregations": [{"id": "grp-3", "tradeIds": ["a", "b", "c"]}]},
            # Rejected aggregations: missing ID, SSTB included, duplicate trade reuse.
            {"year": 2025, "status": "single", "taxable": 35_000_000, "gain": 0, "reit": 0,
             "prior": 0, "priorSstb": 0, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "t1", "qbiCents": 5_000_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "t2", "qbiCents": 2_000_000, "w2WagesCents": 4_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "t3", "qbiCents": 3_000_000, "w2WagesCents": 5_000_000, "ubiaCents": 0, "isSstb": True, "materialParticipation": True},
                 {"id": "t4", "qbiCents": 4_000_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ],
             "aggregations": [
                 {"id": "missing-ref", "tradeIds": ["t1", "nope"]},
                 {"id": "sstb-bad", "tradeIds": ["t1", "t3"]},
                 {"id": "valid-12", "tradeIds": ["t1", "t2"]},
                 {"id": "dup-trade", "tradeIds": ["t2", "t4"]},
             ]},
            # Duplicate aggregation label on disjoint non-SSTB pairs: both accepted, never cross-pooled.
            {"year": 2025, "status": "single", "taxable": 35_000_000, "gain": 0, "reit": 0,
             "prior": 0, "priorSstb": 0, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "a1", "qbiCents": 6_000_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "a2", "qbiCents": 2_000_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "b1", "qbiCents": 1_000_000, "w2WagesCents": 8_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "b2", "qbiCents": 1_000_000, "w2WagesCents": 2_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ],
             "aggregations": [
                 {"id": "shared-label", "tradeIds": ["a1", "a2"]},
                 {"id": "shared-label", "tradeIds": ["b1", "b2"]},
             ]},
            # Net-positive aggregation with a loss member + unaggregated positive trade (zero loss leakage).
            {"year": 2025, "status": "single", "taxable": 35_000_000, "gain": 0, "reit": 0,
             "prior": 0, "priorSstb": 0, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "g1", "qbiCents": 10_000_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "g2", "qbiCents": -4_000_000, "w2WagesCents": 10_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "solo", "qbiCents": 6_000_000, "w2WagesCents": 6_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ],
             "aggregations": [{"id": "net-pos-grp", "tradeIds": ["g1", "g2"]}]},
            # Net-negative aggregation + unaggregated positive trade (zero phantom deduction, only net loss enters Schedule C).
            {"year": 2025, "status": "single", "taxable": 35_000_000, "gain": 0, "reit": 0,
             "prior": 0, "priorSstb": 0, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "g1", "qbiCents": 3_000_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "g2", "qbiCents": -5_000_000, "w2WagesCents": 10_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "solo", "qbiCents": 6_000_000, "w2WagesCents": 10_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ],
             "aggregations": [{"id": "net-neg-grp", "tradeIds": ["g1", "g2"]}]},
            # Equal-QBI aggregated pair + solo trade with 1-cent prior loss (tests unit tie-key ordering).
            {"year": 2025, "status": "single", "taxable": 12_000_000, "gain": 0, "reit": 0,
             "prior": 1, "priorSstb": 0, "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"id": "z1", "qbiCents": 600, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "a1", "qbiCents": 400, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"id": "m1", "qbiCents": 1_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ],
             "aggregations": [{"id": "tie-grp", "tradeIds": ["z1", "a1"]}]},
        ):
            cases.append({"mode": mode, **spec})
    return cases
