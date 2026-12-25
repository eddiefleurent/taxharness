"""Single-AST Bun-vs-Z3 concrete synchronization harness."""

from __future__ import annotations

import concurrent.futures
import json
import os
import shutil
import subprocess
from pathlib import Path

from cases import assert_federal_replay_witnesses, extra_form_cases, extract_z3_witnesses, federal_credits_surtax_cases, worksheet_cases, worksheet_expected
from non_joint_spouse_cases import non_joint_spouse_extra_cases
from common import CheckError, ROOT, ROUNDING_MODES, env_int
from federal_conservation import add_conservation_rows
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
from form_8960 import form_8960_derived_cases, form_8960_expected
from form_8962 import form_8962_expected
from form_8995a import qbi_expected, qbi_multi_trade_expected
from mutation_boundary_cases import add_mutation_boundary_rows
from obbb import obbb_deductions_expected
from printed_tariff import printed_tariff_cases, printed_tariff_expected
from qbi_boundary_cases import qbi_boundary_cases, qbi_multi_boundary_cases
from qdcg import qdcg_expected
from reconciler_cases import form8949_basis_reduction_cases, reconciler_extra_cases
from reconciler_tasks import RECONCILER_EVALUATORS, RECONCILER_SYNC_SPECS
from schedule_d import schedule_d_expected
from schedule_d_worksheet import schedule_d_worksheet_cases, schedule_d_worksheet_expected
from social_security import social_security_expected
from tapers import taper_cases, taper_expected
from loss_amendment_cases import loss_amendment_extra_cases
from loss_amendment_tasks import LOSS_AMENDMENT_EVALUATORS, LOSS_AMENDMENT_SYNC_SPECS
from business_loss_qbi_credit_sync import form_461_sync_cases, form_461_sync_expected, worksheet_b_sync_cases, _worksheet_b_sync_expected
from form_collection_expansion_sync import form_collection_expansion_sync_cases, form_collection_expansion_sync_expected
from federal_state_allocations import federal_state_allocations_sync_cases, federal_state_allocations_sync_expected
from core_federal_sync_tasks import CORE_FEDERAL_SYNC_EVALUATORS, CORE_FEDERAL_SYNC_SPECS, core_federal_sync_cases
from capital_deferral_sync_tasks import CAPITAL_DEFERRAL_SYNC_EVALUATORS, CAPITAL_DEFERRAL_SYNC_SPECS, capital_deferral_sync_cases
from credits_forms_sync_tasks import CREDITS_FORMS_SYNC_EVALUATORS, CREDITS_FORMS_SYNC_SPECS, credits_forms_sync_cases

_WORKSHEET_MODULES = frozenset({"scheduleA", "hsa", "dependent", "se", "form8582"})
_CHUNK_SIZES: dict[str, int] = {
    "qbi": 60, "qdcg": 60, "scheduleDWorksheet": 60, "scheduleA": 80, "hsa": 60, "dependent": 100,
    "form8582": 120, "form6251": 80, "form2210": 100, "form8582Activities": 30, "qbiMulti": 45,
    "form8839": 40, "form8863": 60, "form8880": 80, "eic": 80, "creditWaterfall": 60,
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
    **LOSS_AMENDMENT_EVALUATORS, **RECONCILER_EVALUATORS, **CORE_FEDERAL_SYNC_EVALUATORS, **CREDITS_FORMS_SYNC_EVALUATORS, **CAPITAL_DEFERRAL_SYNC_EVALUATORS,
}


def _eval_sync_chunk(job: tuple[str, int, list[dict], dict[tuple[int, str], dict] | None]) -> tuple[str, int, list]:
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


def _build_sync_jobs(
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
        ("form461", extra_forms["form461"], False), ("schedule8812WorksheetB", extra_forms["schedule8812WorksheetB"], False), ("formCollectionExpansion", extra_forms["formCollectionExpansion"], False), ("federalStateAllocations", extra_forms["federalStateAllocations"], False),
    ]
    jobs: list[tuple[str, int, list[dict], dict[tuple[int, str], dict] | None]] = []
    for kind, cases, needs_tables in series:
        chunk_size = _CHUNK_SIZES.get(kind, max(1, len(cases)))
        tmap = table_map if needs_tables else None
        for idx, start in enumerate(range(0, len(cases), chunk_size)):
            jobs.append((kind, idx, cases[start:start + chunk_size], tmap))
    return jobs


def bun_check(tables: list[dict], witness: dict) -> None:
    bun = shutil.which("bun") or str(Path.home() / ".bun" / "bin" / "bun")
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
    extra_forms = {**extra_form_cases(tables), **federal_credits_surtax_cases(tables), **loss_amendment_extra_cases(), **reconciler_extra_cases(), **non_joint_spouse_extra_cases(), **core_federal_sync_cases(), **credits_forms_sync_cases(), **capital_deferral_sync_cases()}
    extra_forms["form461"], extra_forms["schedule8812WorksheetB"], extra_forms["formCollectionExpansion"], extra_forms["federalStateAllocations"] = form_461_sync_cases(), worksheet_b_sync_cases(), form_collection_expansion_sync_cases(), federal_state_allocations_sync_cases()
    extra_forms["form8949"].extend(form8949_basis_reduction_cases())
    add_conservation_rows(extra_forms, carry_cases)
    extra_forms["form6251"].extend(z3_w["form6251"])
    extra_forms["qbiMulti"].extend(qbi_multi_boundary_cases(tables))
    extra_forms["form2210"].extend(z3_w["form2210"])
    extra_forms["form8839"].extend(z3_w["form8839"])
    add_mutation_boundary_rows(tables, qdcg_cases, worksheets, extra_forms, z3_w["eic"])
    extra_forms["creditWaterfall"].extend(z3_w["creditWaterfall"])
    extra_forms["form8960"].extend(form_8960_derived_cases(tables))
    sch_d_ws_cases = schedule_d_worksheet_cases(tables)
    tapers = taper_cases()
    printed_tariffs = printed_tariff_cases()
    script = (Path(__file__).parent / "bun_sync_runner.js").read_text()
    payload = {
        "qdcg": qdcg_cases, "scheduleDWorksheet": sch_d_ws_cases, "qbi": qbi_cases, "carry": carry_cases,
        "worksheets": worksheets, "extraForms": extra_forms, "tapers": tapers, "printedTariffs": printed_tariffs,
    }
    payload_json = json.dumps(payload)
    jobs = _build_sync_jobs(qdcg_cases, sch_d_ws_cases, qbi_cases, carry_cases, worksheets, extra_forms, tapers, printed_tariffs, tables)
    sync_workers = env_int("TAXHARNESS_BUN_SYNC_WORKERS", min(8, os.cpu_count() or 4))
    chunk_results: dict[str, dict[int, list]] = {}

    def _run_engine() -> subprocess.CompletedProcess[str]:
        return subprocess.run([bun, "-e", script], input=payload_json, text=True, capture_output=True, cwd=ROOT, check=False)

    if sync_workers == 1:
        proc = _run_engine()
        for job in jobs:
            kind, chunk_index, values = _eval_sync_chunk(job)
            chunk_results.setdefault(kind, {})[chunk_index] = values
    else:
        with concurrent.futures.ProcessPoolExecutor(max_workers=sync_workers) as pool:
            futures = [pool.submit(_eval_sync_chunk, job) for job in jobs]
            proc = _run_engine()
            for future in futures:
                kind, chunk_index, values = future.result()
                chunk_results.setdefault(kind, {})[chunk_index] = values

    if proc.returncode != 0:
        raise CheckError(5, f"bun sync failed:\n{proc.stderr}")
    actual = json.loads(proc.stdout)

    def _expected_for(kind: str) -> list:
        by_chunk = chunk_results.get(kind, {})
        merged: list = []
        for idx in sorted(by_chunk):
            merged.extend(by_chunk[idx])
        return merged

    for case, got, want in zip(qdcg_cases, actual["qdcg"], _expected_for("qdcg"), strict=True):
        if got != want:
            raise CheckError(5, f"qdcg model mismatch {case}: engine {got} model {want}")
    for case, got, want in zip(sch_d_ws_cases, actual["scheduleDWorksheet"], _expected_for("scheduleDWorksheet"), strict=True):
        if got != want:
            raise CheckError(5, f"scheduleDWorksheet model mismatch {case}: engine {got} model {want}")
    for case, got, want in zip(qbi_cases, actual["qbi"], _expected_for("qbi"), strict=True):
        if got != want:
            raise CheckError(5, f"qbi model mismatch {case}: engine {got} model {want}")
    for case, got, want in zip(carry_cases, actual["carry"], _expected_for("carry"), strict=True):
        if got != want:
            raise CheckError(5, f"schedule-d model mismatch {case}: engine {got} model {want}")
    if actual["qbi"][0]["qbiDeductionCents"] != 1:
        raise CheckError(4, f"CHANGED finding qbi-floor on the engine: {actual['qbi'][0]}")
    print("finding: engine QBI cents deduction is 1 on taxable income 3 and gain 0; floor(0.20 * 3) is 0")
    witness_rows = [
        row for case, row in zip(qdcg_cases, actual["qdcg"], strict=True)
        if case["year"] == witness["year"]
        and case["status"] == witness["status"]
        and case["mode"] == "wholeDollar"
        and case["ncg"] == witness["gain"]
        and case["ti"] in (witness["taxable"], witness["taxable"] + 1)
    ]
    if [row["incomeTaxCents"] for row in witness_rows] != [witness["before"], witness["after"]]:
        raise CheckError(4, f"CHANGED finding qdcg-whole-dollar on the engine: {witness_rows}")
    dollar_step = {
        case["ti"]: row["incomeTaxCents"]
        for case, row in zip(qdcg_cases, actual["qdcg"], strict=True)
        if case["year"] == 2022
        and case["status"] == "mfs"
        and case["mode"] == "wholeDollar"
        and case["ncg"] == 400
        and case["ti"] in (25_860_000, 25_860_100)
    }
    if dollar_step != {25_860_000: 6_426_300, 25_860_100: 6_426_200}:
        raise CheckError(4, f"CHANGED finding qdcg-whole-dollar $1 step: {dollar_step}")
    print("finding: engine whole-dollar QDCG 2022 mfs gain 400 tax 6426300 -> 6426200 on the $1 step")
    print(f"sync: bun matched single Z3 AST on {len(qdcg_cases)} QDCG, {len(sch_d_ws_cases)} Sch D worksheet, {len(qbi_cases)} QBI, {len(carry_cases)} carry rows across all 20 year/status pairs and both modes")
    for module, cases in worksheets.items():
        for case, got, want in zip(cases, actual[module], _expected_for(module), strict=True):
            if got != want:
                raise CheckError(5, f"{module} model mismatch {case}: engine {got} model {want}")
        print(f"sync: bun matched single Z3 AST on {len(cases)} {module} rows across all 20 year/status pairs and both modes")
    extra_sync_specs = (
        ("form1116", "form1116 rows across both modes"),
        ("form1116Baskets", "form1116Baskets rows across both modes"),
        ("form6251", "form6251 rows across all 20 year/status pairs and both modes"),
        ("form8606", "form8606 rows across both modes"),
        ("retirement", "Form 8606/5329 reconciliation rows (including MFJ spouseForm8606 and mixed Code 1 + Code S)"),
        ("form2210", "form2210 rows across all 20 year/status pairs and both modes (including negative prior AGI)"),
        ("form2441", "form2441 rows across all 20 year/status pairs and both modes"),
        ("obbb", "obbb rows across all 20 year/status pairs and both modes"),
        ("qbiMulti", "multi-trade QBI rows across both modes"),
        ("form8582Activities", "activity-level Form 8582 rows across both modes"),
        ("form8962", "Form 8962 PTC rows across 2022-2026 and both modes"),
        ("socialSecurity", "IRC § 86 Social Security rows across all statuses and both modes"),
        ("form8959", "Form 8959 Additional Medicare rows across all 20 year/status pairs and both modes"),
        ("form8960", "Form 8960 NIIT rows across all 20 year/status pairs and both modes"),
        ("form8949", "Form 8949 capital adjustment rows (ESPP & wash sales) across both modes"),
        ("form8880", "Form 8880 Saver's Credit rows across all 20 year/status pairs and both modes"),
        ("form8863", "Form 8863 Education Credit rows across all 20 year/status pairs and both modes"),
        ("form8839", "Form 8839 Adoption Credit rows across all 20 year/status pairs and both modes"),
        ("eic", "Schedule EIC rows across all 20 year/status pairs and both modes"),
        ("creditWaterfall", "federal nonrefundable credit waterfall rows across all 20 year/status pairs and both modes"),
        ("form461", "Form 461 rows across statuses, modes, and carryforward merge paths"), ("schedule8812WorksheetB", "Schedule 8812 Worksheet B rows across both modes"), ("formCollectionExpansion", "Form collection expansion rows (1098/ISO/1099-C/1099-LTC)"), ("federalStateAllocations", "Federal-state allocation rows (rents/SS/capital/student loan/adjusted TMT)"),
        *LOSS_AMENDMENT_SYNC_SPECS, *RECONCILER_SYNC_SPECS, *CORE_FEDERAL_SYNC_SPECS, *CREDITS_FORMS_SYNC_SPECS, *CAPITAL_DEFERRAL_SYNC_SPECS,
    )
    for key, label in extra_sync_specs:
        for case, got, want in zip(extra_forms[key], actual[key], _expected_for(key), strict=True):
            if key == "socialSecurity" and "boundaryExpected" in case and got["taxableCents"] != case["boundaryExpected"]:
                raise CheckError(5, f"IRC 86 boundary mismatch {case}: engine {got}")
            if got != want:
                raise CheckError(5, f"{key} model mismatch {case}: engine {got} model {want}")
            if key == "eic" and case.get("eicDisqualPrecedenceWitness") and (got["creditCents"] != 0 or got["disqualificationReason"] != want["disqualificationReason"] or got["disqualificationReason"] != case["expectedDisqualifiedReason"]):
                raise CheckError(5, f"eic disqualification precedence mismatch {case}: engine {got} model {want}")
            if key == "form8863":
                # Per-student tentative amounts (from the proven form_8863 AST) must
                # match the engine student-by-student and sum to the return total;
                # refundable/nonrefundable totals are the aggregate fields in `got`.
                if got["studentTotals"] != want["studentTotals"] or got["perStudentAotcCents"] != want["perStudentAotcCents"]:
                    raise CheckError(5, f"form8863 per-student mismatch {case}: engine {got} model {want}")
                if sum(t["tentativeAotcCents"] for t in got["studentTotals"]) != got["tentativeAotcCents"]:
                    raise CheckError(5, f"form8863 per-student total mismatch {case}: engine {got} model {want}")
                two_eligible = (
                    [s["qualifiedExpensesCents"] for s in case["students"]] == [400_000, 400_000]
                    and all(s["creditType"] == "aotc" and s["meetsAotcEligibility"] for s in case["students"])
                )
                if two_eligible and (got["perStudentAotcCents"] != [250_000, 250_000] or got["tentativeAotcCents"] != 500_000):
                    raise CheckError(5, f"form8863 two-eligible-student replay mismatch {case}: engine {got} model {want}")
                asym = ([s["qualifiedExpensesCents"] for s in case["students"]] == [400_000, 100_000]
                        and all(s["creditType"] == "aotc" and s["meetsAotcEligibility"] for s in case["students"]))
                by_id = {t["id"]: t["tentativeAotcCents"] for t in got["studentTotals"]}
                if asym and (by_id != {"asym-s1": 250_000, "asym-s2": 100_000}
                             or got["perStudentAotcCents"] != [250_000, 100_000] or got["tentativeAotcCents"] != 350_000):
                    raise CheckError(5, f"form8863 asymmetric two-student replay mismatch {case}: engine {got} model {want}")
            if key == "creditWaterfall" and case.get("simultaneousAmtAptcMtcWitness"):
                for field in ("amtCents", "excessAptcRepaymentCents", "priorYearMinTaxCreditCents"):
                    if not (got[field] > 0 and want[field] > 0 and got[field] == want[field]):
                        raise CheckError(5, f"creditWaterfall simultaneous witness {field} not strictly positive in mode {case['mode']}: engine {got} model {want}")
            if key == "creditWaterfall" and case.get("mortgageReducesAdoptionWitness"):
                if not (got["mortgageInterestCreditCents"] > 0 and 0 < got["adoptionNonrefundableCreditCents"] < 700_000):
                    raise CheckError(5, f"creditWaterfall mortgage-reduces-adoption witness fails in mode {case['mode']}: engine {got}")
        print(f"sync: bun matched single Z3 AST on {len(extra_forms[key])} {label}")
    assert_federal_replay_witnesses(extra_forms, actual, _expected_for)
    for case, got, want in zip(tapers, actual["tapers"], _expected_for("tapers"), strict=True):
        if got != want:
            raise CheckError(5, f"taper model mismatch {case}: engine {got} model {want}")
    print(f"sync: bun matched single Z3 AST on {len(tapers)} taper combinator rows (linear, stepped, ratio across all rounding modes & bases)")
    for case, got, want in zip(printed_tariffs, actual["printedTariffs"], _expected_for("printedTariffs"), strict=True):
        if got != want:
            raise CheckError(5, f"printedTariff model mismatch {case}: engine {got} model {want}")
    print(f"sync: bun matched single Z3 AST on {len(printed_tariffs)} printed-tariff rows ($100 MN bands & $50/$25 two-tier bands)")
    capture = os.environ.get("TAXHARNESS_BUN_SYNC_CAPTURE")
    if capture:
        Path(capture).write_text(json.dumps({"payload": payload, "certified": actual}))
        print(f"sync: certified Z3-matched replay oracle written to {capture}")
