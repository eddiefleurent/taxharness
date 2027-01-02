"""Cluster C cases and expected results for the shared Bun replay."""

from box14_ny import box14_ny_sync_cases, box14_ny_sync_expected
from capital_lot_withholding import capital_lot_withholding_sync_cases, capital_lot_withholding_sync_expected
from form_1040_lines import form_1040_lines_sync_cases, form_1040_lines_sync_expected
from form_8962_params import form_8962_params_sync_cases, form_8962_params_sync_expected
from health_giving_params import health_giving_params_sync_cases, health_giving_params_sync_expected
from info_return_totals import info_return_totals_sync_cases, info_return_totals_sync_expected
from param_indexing import param_indexing_sync_cases, param_indexing_sync_expected
from tier_zero import tier_zero_sync_cases, tier_zero_sync_expected
from w2_box12_evidence import w2_box12_evidence_sync_cases, w2_box12_evidence_sync_expected


def graduated_c_sync_cases() -> dict[str, list[dict]]:
    return {
        "box14Ny": box14_ny_sync_cases(),
        "capitalLotWithholding": capital_lot_withholding_sync_cases(),
        "form1040Lines": form_1040_lines_sync_cases(),
        "form8962Params": form_8962_params_sync_cases(),
        "healthGivingParams": health_giving_params_sync_cases(),
        "infoReturnTotals": info_return_totals_sync_cases(),
        "paramIndexing": param_indexing_sync_cases(),
        "tierZero": tier_zero_sync_cases(),
        "w2Box12Evidence": w2_box12_evidence_sync_cases(),
    }


GRADUATED_C_SYNC_EVALUATORS = {
    "box14Ny": box14_ny_sync_expected,
    "capitalLotWithholding": capital_lot_withholding_sync_expected,
    "form1040Lines": form_1040_lines_sync_expected,
    "form8962Params": form_8962_params_sync_expected,
    "healthGivingParams": health_giving_params_sync_expected,
    "infoReturnTotals": info_return_totals_sync_expected,
    "paramIndexing": param_indexing_sync_expected,
    "tierZero": tier_zero_sync_expected,
    "w2Box12Evidence": w2_box12_evidence_sync_expected,
}

GRADUATED_C_COMPARE_SPECS = (
    ("box14Ny", "NY W-2 Box 14 taxable codes and addback precedence"),
    ("capitalLotWithholding", "Capital lot withholding totals and split-piece allocation"),
    ("form1040Lines", "Form 1040 and Schedule 2 line revisions and Medicare allocation"),
    ("form8962Params", "Form 8962 applicable figures, regional thresholds and repayment caps"),
    ("healthGivingParams", "Health and giving annual parameters and LTC premium caps"),
    ("infoReturnTotals", "Information-return totals, statutory wages and linked Schedule C receipts"),
    ("paramIndexing", "Parameter policy resolution, indexing and amendment drift"),
    ("tierZero", "Tier-zero payment application and refund or amount owed"),
    ("w2Box12Evidence", "W-2 Box 12 owner scope, evidence and combat pay election"),
)
