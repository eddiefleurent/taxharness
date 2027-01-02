"""Concrete case payload shared by the TypeScript engine and the single-AST Z3 evaluators."""

from __future__ import annotations

from cases import extra_form_cases, extract_z3_witnesses, federal_credits_surtax_cases, worksheet_cases
from non_joint_spouse_cases import non_joint_spouse_extra_cases
from common import ROUNDING_MODES
from federal_conservation import add_conservation_rows
from form_8960 import form_8960_derived_cases
from mutation_boundary_cases import add_mutation_boundary_rows
from printed_tariff import printed_tariff_cases
from qbi_boundary_cases import qbi_boundary_cases, qbi_multi_boundary_cases
from reconciler_cases import form8949_basis_reduction_cases, reconciler_extra_cases
from residual_boundary_cases import add_residual_boundary_rows
from schedule_d_worksheet import schedule_d_worksheet_cases
from tapers import taper_cases
from loss_amendment_cases import loss_amendment_extra_cases
from business_loss_qbi_credit_sync import form_461_sync_cases, worksheet_b_sync_cases
from form_collection_expansion_sync import form_collection_expansion_sync_cases
from federal_state_allocations import federal_state_allocations_sync_cases
from safe_harbor_calculators import safe_harbor_calculators_sync_cases
from section_501c18d import section_501c18d_sync_cases
from form_1099r_helpers import form_1099r_helpers_sync_cases
from form_8962_helpers import form_8962_helpers_sync_cases
from health_giving_calculators import health_giving_calculators_sync_cases
from holding_period import holding_period_sync_cases
from form_1040_balance import form_1040_balance_sync_cases
from core_federal_sync_tasks import core_federal_sync_cases
from capital_deferral_sync_tasks import capital_deferral_sync_cases
from credit_carryover_sync_tasks import credit_carryover_sync_cases
from credits_forms_sync_tasks import credits_forms_sync_cases
from business_deductions_sync_tasks import business_deductions_sync_cases
from capital_assets_sync_tasks import capital_assets_sync_cases
from business_property_sync_tasks import business_property_sync_cases
from individual_return_sync_tasks import individual_return_sync_cases
from state_sync_tasks import state_sync_cases


def build_sync_payload(tables: list[dict], witness: dict) -> dict:
    z3_w = extract_z3_witnesses(tables)

    qdcg_cases = list(z3_w["qdcg"])
    for table in tables:
        for mode in ROUNDING_MODES:
            for ti, ncg in (
                (0, 0),
                (499, 0),
                (2_500, 400),
                (9_999_900, 50_000),
                (10_000_000, 50_000),
                (table["ltcg"][0], 50_000),
                (table["ltcg"][1], 334),
                (table["ltcg"][1] + 1, 334),
            ):
                qdcg_cases.append({"year": table["year"], "status": table["status"], "ti": ti, "ncg": ncg, "mode": mode})
    for ti, ncg in ((witness["taxable"], 400), (witness["taxable"] + 100, 400)):
        qdcg_cases.append({"year": witness["year"], "status": witness["status"], "ti": ti, "ncg": ncg, "mode": "wholeDollar"})

    t25_single = next(t for t in tables if t["year"] == 2025 and t["status"] == "single")
    qbi_cases = [
        {"mode": "cents", "year": 2025, "status": "single", "taxable": 3, "gain": 0,
         "scheduleC": 10_000, "halfSe": 0, "prior": 0, "wages": 0, "ubia": 0, "reit": 0,
         "sstb": False, "matPart": False, "threshold": t25_single["threshold"], "phase": t25_single["phase"]},
        *z3_w["qbi"],
    ]
    for table in tables:
        thr, ph = table["threshold"], table["phase"]
        for mode in ROUNDING_MODES:
            row = {"mode": mode, "year": table["year"], "status": table["status"], "threshold": thr, "phase": ph}
            qbi_cases.extend([
                {**row, "taxable": thr + ph // 2, "gain": 0, "scheduleC": 500_050, "halfSe": 35_000,
                 "prior": 50_000, "wages": 120_050, "ubia": 200_000, "reit": 10_050, "sstb": True, "matPart": True},
                {**row, "taxable": thr + ph + 100, "gain": 0, "scheduleC": -1_000, "halfSe": 0,
                 "prior": 5_000, "wages": 9_000_000, "ubia": 9_000_000, "reit": 0, "sstb": True, "matPart": False},
                {**row, "taxable": 25_000, "gain": 0, "scheduleC": 150_000, "halfSe": 0,
                 "prior": 0, "wages": 0, "ubia": 0, "reit": 0, "sstb": False, "matPart": True},
                {**row, "taxable": 100_000, "gain": 0, "scheduleC": 100_000, "halfSe": 0,
                 "prior": 0, "wages": 0, "ubia": 0, "reit": 0, "sstb": False, "matPart": False},
            ])
    for mode in ROUNDING_MODES:
        row = {"mode": mode, "year": 2025, "status": "single", "threshold": t25_single["threshold"], "phase": t25_single["phase"]}
        qbi_cases.extend([
            {**row, "taxable": 12_000_000, "gain": 0, "scheduleC": 600_050, "halfSe": 0,
             "prior": 300_050, "priorSstb": 200_050, "wages": 0, "ubia": 0, "reit": 0, "sstb": False, "matPart": True},
            {**row, "taxable": 12_000_000, "gain": 0, "scheduleC": 600_050, "halfSe": 0,
             "prior": 300_050, "priorSstb": 200_050, "wages": 0, "ubia": 0, "reit": 0, "sstb": True, "matPart": True},
            {**row, "taxable": 12_000_000, "gain": 0, "scheduleC": 600_050, "halfSe": 0,
             "prior": 150_050, "priorSstb": 400_050, "wages": 0, "ubia": 0, "reit": 0, "sstb": False, "matPart": True},
        ])

    qbi_cases.extend(qbi_boundary_cases(tables))
    carry_cases = list(z3_w["carry"])
    for table in tables:
        cap = 150_000 if table["status"] == "mfs" else 300_000
        for mode in ROUNDING_MODES:
            for st, lt, ti in (
                (-1_000_000, 0, -50_000),
                (-100_000, -500_000, 5_000_000),
                (100_000, -250_000, 0),
                (40_000, 10_000, -10),
            ):
                carry_cases.append({"year": table["year"], "status": table["status"], "mode": mode, "st": st, "lt": lt, "ti": ti, "cap": cap})

    worksheets = worksheet_cases(tables)
    extra_forms = {**extra_form_cases(tables), **federal_credits_surtax_cases(tables), **loss_amendment_extra_cases(), **reconciler_extra_cases(), **non_joint_spouse_extra_cases(), **core_federal_sync_cases(), **credits_forms_sync_cases(), **capital_deferral_sync_cases(), **credit_carryover_sync_cases(), **business_deductions_sync_cases(), **capital_assets_sync_cases(), **business_property_sync_cases(), **individual_return_sync_cases(), **state_sync_cases()}
    extra_forms["form461"], extra_forms["schedule8812WorksheetB"], extra_forms["formCollectionExpansion"], extra_forms["federalStateAllocations"] = form_461_sync_cases(), worksheet_b_sync_cases(), form_collection_expansion_sync_cases(), federal_state_allocations_sync_cases()
    extra_forms["safeHarborCalculators"], extra_forms["section501c18d"], extra_forms["form1099rHelpers"] = safe_harbor_calculators_sync_cases(), section_501c18d_sync_cases(), form_1099r_helpers_sync_cases()
    extra_forms["form8962Helpers"], extra_forms["healthGivingCalculators"], extra_forms["holdingPeriod"], extra_forms["form1040Balance"] = form_8962_helpers_sync_cases(), health_giving_calculators_sync_cases(), holding_period_sync_cases(), form_1040_balance_sync_cases()
    extra_forms["form8949"].extend(form8949_basis_reduction_cases())
    add_conservation_rows(extra_forms, carry_cases)
    extra_forms["form6251"].extend(z3_w["form6251"])
    extra_forms["qbiMulti"].extend(qbi_multi_boundary_cases(tables))
    extra_forms["form2210"].extend(z3_w["form2210"])
    extra_forms["form8839"].extend(z3_w["form8839"])
    add_mutation_boundary_rows(tables, qdcg_cases, worksheets, extra_forms, z3_w["eic"])
    add_residual_boundary_rows(tables, worksheets, extra_forms)
    extra_forms["creditWaterfall"].extend(z3_w["creditWaterfall"])
    extra_forms["form8960"].extend(form_8960_derived_cases(tables))
    sch_d_ws_cases = schedule_d_worksheet_cases(tables)
    tapers = taper_cases()
    printed_tariffs = printed_tariff_cases()
    return {
        "qdcg": qdcg_cases, "scheduleDWorksheet": sch_d_ws_cases, "qbi": qbi_cases, "carry": carry_cases,
        "worksheets": worksheets, "extraForms": extra_forms, "tapers": tapers, "printedTariffs": printed_tariffs,
    }
