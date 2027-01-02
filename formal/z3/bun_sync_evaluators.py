"""Single-AST Z3 evaluator registry and chunked replay jobs for the Bun synchronization harness."""

from __future__ import annotations

import proof_cache
from cases import worksheet_expected
from common import CheckError
from credit_waterfall import credit_waterfall_expected
from eic import eic_expected
from form_1116 import form_1116_expected
from form_1116_baskets import form_1116_baskets_expected
from form_2210 import form_2210_expected
from form_2441 import form_2441_expected
from form_6251 import form_6251_expected
from form_8582 import form_8582_activities_expected
from form_8606 import form_8606_expected, retirement_expected
from form_8839 import form_8839_expected
from form_8863 import form_8863_expected
from form_8880 import form_8880_expected
from form_8949_adjustments import form_8949_adjustments_expected
from form_8959 import form_8959_expected
from form_8960 import form_8960_expected
from form_8962 import form_8962_expected
from form_8995a import qbi_expected, qbi_multi_trade_expected
from obbb import obbb_deductions_expected
from printed_tariff import printed_tariff_expected
from qdcg import qdcg_expected
from reconciler_tasks import RECONCILER_EVALUATORS
from schedule_d import schedule_d_expected
from schedule_d_worksheet import schedule_d_worksheet_expected
from social_security import social_security_expected
from tapers import taper_expected
from loss_amendment_tasks import LOSS_AMENDMENT_EVALUATORS
from business_loss_qbi_credit_sync import form_461_sync_expected, _worksheet_b_sync_expected
from form_collection_expansion_sync import form_collection_expansion_sync_expected
from federal_state_allocations import federal_state_allocations_sync_expected
from safe_harbor_calculators import safe_harbor_calculators_sync_expected
from section_501c18d import section_501c18d_sync_expected
from form_1099r_helpers import form_1099r_helpers_sync_expected
from form_8962_helpers import form_8962_helpers_sync_expected
from health_giving_calculators import health_giving_calculators_sync_expected
from core_federal_sync_tasks import CORE_FEDERAL_SYNC_EVALUATORS
from capital_deferral_sync_tasks import CAPITAL_DEFERRAL_SYNC_EVALUATORS
from credit_carryover_sync_tasks import CREDIT_CARRYOVER_SYNC_CHUNK_SIZES, CREDIT_CARRYOVER_SYNC_EVALUATORS
from credits_forms_sync_tasks import CREDITS_FORMS_SYNC_EVALUATORS
from business_deductions_sync_tasks import BUSINESS_DEDUCTIONS_SYNC_EVALUATORS
from capital_assets_sync_tasks import CAPITAL_ASSETS_SYNC_CHUNK_SIZES, CAPITAL_ASSETS_SYNC_EVALUATORS
from business_property_sync_tasks import BUSINESS_PROPERTY_SYNC_CHUNK_SIZES, BUSINESS_PROPERTY_SYNC_EVALUATORS
from individual_return_sync_tasks import INDIVIDUAL_RETURN_SYNC_CHUNK_SIZES, INDIVIDUAL_RETURN_SYNC_EVALUATORS
from state_sync_tasks import STATE_SYNC_EVALUATORS
from graduated_ab_sync_tasks import GRADUATED_AB_SYNC_EVALUATORS
from graduated_c_sync_tasks import GRADUATED_C_SYNC_EVALUATORS

_WORKSHEET_MODULES = frozenset({"scheduleA", "hsa", "dependent", "se", "form8582"})
_CHUNK_SIZES: dict[str, int] = {
    "qbi": 60, "qdcg": 60, "scheduleDWorksheet": 60, "scheduleA": 80, "hsa": 60, "dependent": 100,
    "form8582": 120, "form6251": 80, "form2210": 100, "form8582Activities": 30, "qbiMulti": 45,
    "form8839": 40, "form8863": 60, "form8880": 80, "eic": 80, "creditWaterfall": 60,
    **CREDIT_CARRYOVER_SYNC_CHUNK_SIZES,
    **CAPITAL_ASSETS_SYNC_CHUNK_SIZES,
    **BUSINESS_PROPERTY_SYNC_CHUNK_SIZES,
    **INDIVIDUAL_RETURN_SYNC_CHUNK_SIZES,
}

_DIRECT_EVALUATORS = {
    "qbi": qbi_expected,
    "carry": schedule_d_expected,
    "form1116": form_1116_expected,
    "form1116Baskets": form_1116_baskets_expected,
    "form8606": form_8606_expected,
    "retirement": retirement_expected,
    "form2210": form_2210_expected,
    "form2441": form_2441_expected,
    "obbb": obbb_deductions_expected,
    "qbiMulti": qbi_multi_trade_expected,
    "form8582Activities": form_8582_activities_expected,
    "form8962": form_8962_expected,
    "socialSecurity": social_security_expected,
    "tapers": taper_expected,
    "printedTariffs": printed_tariff_expected,
    "form8959": form_8959_expected,
    "form8960": form_8960_expected,
    "form8949": form_8949_adjustments_expected,
    "form8880": form_8880_expected,
    "form8863": form_8863_expected,
    "form8839": form_8839_expected,
    "eic": eic_expected,
    "form461": form_461_sync_expected, "schedule8812WorksheetB": _worksheet_b_sync_expected, "formCollectionExpansion": form_collection_expansion_sync_expected, "federalStateAllocations": federal_state_allocations_sync_expected,
    "safeHarborCalculators": safe_harbor_calculators_sync_expected, "section501c18d": section_501c18d_sync_expected, "form1099rHelpers": form_1099r_helpers_sync_expected,
    "form8962Helpers": form_8962_helpers_sync_expected, "healthGivingCalculators": health_giving_calculators_sync_expected,
    **GRADUATED_AB_SYNC_EVALUATORS,
    **LOSS_AMENDMENT_EVALUATORS, **RECONCILER_EVALUATORS, **CORE_FEDERAL_SYNC_EVALUATORS, **CREDITS_FORMS_SYNC_EVALUATORS, **CAPITAL_DEFERRAL_SYNC_EVALUATORS,
    **CREDIT_CARRYOVER_SYNC_EVALUATORS,
    **BUSINESS_DEDUCTIONS_SYNC_EVALUATORS,
    **CAPITAL_ASSETS_SYNC_EVALUATORS,
    **BUSINESS_PROPERTY_SYNC_EVALUATORS,
    **INDIVIDUAL_RETURN_SYNC_EVALUATORS,
    **STATE_SYNC_EVALUATORS,
    **GRADUATED_C_SYNC_EVALUATORS,
}


def eval_sync_chunk(job: tuple[str, int, list[dict], dict[tuple[int, str], dict] | None]) -> tuple[str, int, list]:
    kind, chunk_index, cases, table_map = job
    if kind in ("qdcg", "scheduleDWorksheet", "form6251", "creditWaterfall"):
        if table_map is None:
            raise CheckError(5, f"{kind} requires table_map")
        if kind == "qdcg":
            out = [qdcg_expected(c["ti"], c["ncg"], table_map[(c["year"], c["status"])]["ordinary"], table_map[(c["year"], c["status"])]["ltcg"], c["mode"]) for c in cases]
        elif kind == "scheduleDWorksheet":
            out = [schedule_d_worksheet_expected(c["ti"], c["ncg"], c["s1250"], c["rate28"], table_map[(c["year"], c["status"])]["ordinary"], table_map[(c["year"], c["status"])]["ltcg"], c["mode"], c.get("line10Cap")) for c in cases]
        elif kind == "form6251":
            out = [form_6251_expected(c, table_map[(c["year"], c["status"])]["ltcg"]) for c in cases]
        else:
            out = [credit_waterfall_expected(c, table_map[(c["year"], c["status"])]) for c in cases]
    elif kind in _WORKSHEET_MODULES:
        out = [worksheet_expected(kind, c) for c in cases]
    elif kind in _DIRECT_EVALUATORS:
        out = [_DIRECT_EVALUATORS[kind](c) for c in cases]
    else:
        raise CheckError(5, f"unknown bun_sync module {kind}")
    return kind, chunk_index, out


def reuse_sync_chunk(job: tuple[str, int, list[dict], dict[tuple[int, str], dict] | None]) -> tuple[str, int, list]:
    kind, chunk_index, cases, table_map = job
    tables = None if table_map is None else [[year, status, table] for (year, status), table in table_map.items()]
    name, args = f"row chunk {kind}", [cases, tables]
    entry = proof_cache.lookup(name, args)
    if entry is not None:
        proof_cache.replay(name, entry, announce=False)
        return kind, chunk_index, entry["value"]
    if not proof_cache.enabled():
        return kind, chunk_index, eval_sync_chunk(job)[2]
    with proof_cache.capture() as captured:
        values = eval_sync_chunk(job)[2]
    proof_cache.finish(name, args, values, captured)
    return kind, chunk_index, values


def build_sync_jobs(
    qdcg_cases: list[dict],
    sch_d_ws_cases: list[dict],
    qbi_cases: list[dict],
    carry_cases: list[dict],
    worksheets: dict[str, list[dict]],
    extra_forms: dict[str, list[dict]],
    tapers: list[dict],
    printed_tariffs: list[dict],
    tables: list[dict],
) -> list[tuple[str, int, list[dict], dict[tuple[int, str], dict] | None]]:
    table_map = {(item["year"], item["status"]): item for item in tables}
    series: list[tuple[str, list[dict], bool]] = [
        ("hsa", worksheets["hsa"], False),
        ("scheduleA", worksheets["scheduleA"], False),
        ("qdcg", qdcg_cases, True),
        ("scheduleDWorksheet", sch_d_ws_cases, True),
        ("form6251", extra_forms["form6251"], True),
        ("form2210", extra_forms["form2210"], False),
        ("form8582Activities", extra_forms["form8582Activities"], False),
        ("qbiMulti", extra_forms["qbiMulti"], False),
        ("dependent", worksheets["dependent"], False),
        ("form8582", worksheets["form8582"], False),
        ("se", worksheets["se"], False),
        ("form8962", extra_forms["form8962"], False),
        ("form2441", extra_forms["form2441"], False),
        ("qbi", qbi_cases, False),
        ("carry", carry_cases, False),
        ("tapers", tapers, False),
        ("printedTariffs", printed_tariffs, False),
        ("obbb", extra_forms["obbb"], False),
        ("form1116", extra_forms["form1116"], False),
        ("form1116Baskets", extra_forms["form1116Baskets"], False),
        ("retirement", extra_forms["retirement"], False),
        ("socialSecurity", extra_forms["socialSecurity"], False),
        ("form8606", extra_forms["form8606"], False),
        ("form8839", extra_forms["form8839"], False),
        ("form8863", extra_forms["form8863"], False),
        ("form8880", extra_forms["form8880"], False),
        ("eic", extra_forms["eic"], False),
        ("creditWaterfall", extra_forms["creditWaterfall"], True),
        ("form8959", extra_forms["form8959"], False),
        ("form8960", extra_forms["form8960"], False),
        ("form8949", extra_forms["form8949"], False),
        *((k, extra_forms[k], False) for k in LOSS_AMENDMENT_EVALUATORS), *((k, extra_forms[k], False) for k in RECONCILER_EVALUATORS), *((k, extra_forms[k], False) for k in CORE_FEDERAL_SYNC_EVALUATORS), *((k, extra_forms[k], False) for k in (*CREDITS_FORMS_SYNC_EVALUATORS, *CAPITAL_DEFERRAL_SYNC_EVALUATORS)),
        *((k, extra_forms[k], False) for k in CREDIT_CARRYOVER_SYNC_EVALUATORS),
        *((k, extra_forms[k], False) for k in BUSINESS_DEDUCTIONS_SYNC_EVALUATORS),
        *((k, extra_forms[k], False) for k in CAPITAL_ASSETS_SYNC_EVALUATORS),
        *((k, extra_forms[k], False) for k in BUSINESS_PROPERTY_SYNC_EVALUATORS),
        *((k, extra_forms[k], False) for k in INDIVIDUAL_RETURN_SYNC_EVALUATORS),
        *((k, extra_forms[k], False) for k in STATE_SYNC_EVALUATORS),
        *((k, extra_forms[k], False) for k in GRADUATED_C_SYNC_EVALUATORS),
        ("form461", extra_forms["form461"], False), ("schedule8812WorksheetB", extra_forms["schedule8812WorksheetB"], False), ("formCollectionExpansion", extra_forms["formCollectionExpansion"], False), ("federalStateAllocations", extra_forms["federalStateAllocations"], False),
        *((k, extra_forms[k], False) for k in ("safeHarborCalculators", "section501c18d", "form1099rHelpers", "form8962Helpers", "healthGivingCalculators")),
        *((k, extra_forms[k], False) for k in GRADUATED_AB_SYNC_EVALUATORS),
    ]
    jobs: list[tuple[str, int, list[dict], dict[tuple[int, str], dict] | None]] = []
    for kind, cases, needs_tables in series:
        chunk_size = _CHUNK_SIZES.get(kind, max(1, len(cases)))
        tmap = table_map if needs_tables else None
        for idx, start in enumerate(range(0, len(cases), chunk_size)):
            jobs.append((kind, idx, cases[start:start + chunk_size], tmap))
    return jobs
