"""Row-by-row engine-versus-Z3 comparison for every replayed form section."""

from __future__ import annotations

from collections.abc import Callable

from common import CheckError
from reconciler_tasks import RECONCILER_SYNC_SPECS
from loss_amendment_tasks import LOSS_AMENDMENT_SYNC_SPECS
from core_federal_sync_tasks import CORE_FEDERAL_SYNC_SPECS
from capital_deferral_sync_tasks import CAPITAL_DEFERRAL_SYNC_SPECS
from credit_carryover_sync_tasks import CREDIT_CARRYOVER_SYNC_SPECS
from credits_forms_sync_tasks import CREDITS_FORMS_SYNC_SPECS
from business_deductions_sync_tasks import BUSINESS_DEDUCTIONS_SYNC_SPECS
from capital_assets_sync_tasks import CAPITAL_ASSETS_SYNC_SPECS
from business_property_sync_tasks import BUSINESS_PROPERTY_SYNC_SPECS
from individual_return_sync_tasks import INDIVIDUAL_RETURN_SYNC_SPECS
from state_sync_tasks import STATE_SYNC_SPECS

EXTRA_SYNC_SPECS = (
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
    ("safeHarborCalculators", "Safe-harbor calculator rows (small landlord cap/allowed, rental proration, tier capping)"), ("section501c18d", "IRC 501(c)(18)(D) rows across both modes"), ("form1099rHelpers", "Form 1099-R helper rows (Box 7 parsing, account classification, taxable amount, early penalty, date gates)"),
    ("form8962Helpers", "Form 8962 helper rows (IRC 36B interpolation, TY2026 400% cliff, Line 28 repayment caps)"), ("healthGivingCalculators", "Health-giving calculator rows (IRC 213(d)(10) LTC age caps, prior-used cap subtraction, ABLE poverty caps)"), ("holdingPeriod", "Holding-period rows (Hinnant civil day, date parsing, IRC 1222(3) classifier)"), ("form1040Balance", "Form 1040 balance rows (Line 1a, 34, 35a, 37, and 38 reconciliation across both modes)"),
    *LOSS_AMENDMENT_SYNC_SPECS, *RECONCILER_SYNC_SPECS, *CORE_FEDERAL_SYNC_SPECS, *CREDITS_FORMS_SYNC_SPECS, *CAPITAL_DEFERRAL_SYNC_SPECS,
    *CREDIT_CARRYOVER_SYNC_SPECS,
    *BUSINESS_DEDUCTIONS_SYNC_SPECS,
    *CAPITAL_ASSETS_SYNC_SPECS,
    *BUSINESS_PROPERTY_SYNC_SPECS,
    *INDIVIDUAL_RETURN_SYNC_SPECS,
    *STATE_SYNC_SPECS,
)


def compare_rows(label: str, cases: list[dict], engine: list, model: list) -> None:
    for case, got, want in zip(cases, engine, model, strict=True):
        if got != want:
            raise CheckError(5, f"{label} model mismatch {case}: engine {got} model {want}")


def compare_extra_forms(extra_forms: dict[str, list[dict]], actual: dict[str, list], expected_for: Callable[[str], list]) -> None:
    for key, label in EXTRA_SYNC_SPECS:
        for case, got, want in zip(extra_forms[key], actual[key], expected_for(key), strict=True):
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
